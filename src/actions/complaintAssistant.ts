'use server'

import { getPayload } from 'payload'
import config from '@payload-config'
import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'
import { checkRole } from '@/collections/access/checkRole'
import { ChatId, changedRows, rebase, revertDraft } from '@/lib/assistant/draft'
import {
  clearVerdicts,
  complaintDraftFile,
  markDone,
  openedMeta,
  pendingComplaints,
  type ReviewComplaintRow,
} from '@/lib/assistant/complaintDraft'
import { adminHref, liveUpdatedAt, saveChapter } from '@/lib/assistant/chapters'
import {
  MAX_PREVIEW_CHAPTERS,
  listForNote,
  textChange,
  type ReviewItem,
  type ReviewLoad,
  type ReviewResult,
  type Verdict,
} from '@/lib/assistant/review'

const Keys = z.array(z.string().regex(/^[\w-]{1,64}$/)).max(1000)
const Verdicts = z.record(z.string(), z.enum(['resolved', 'rejected']).nullable())
const OPEN_STATUSES = new Set(['pending', 'reviewing'])

const STATUS_LABEL: Record<Verdict, string> = { resolved: 'виправлено', rejected: 'відхилено' }

async function context(chatId: string) {
  const parsed = ChatId.safeParse(chatId)
  if (!parsed.success) return { ok: false as const, error: 'Некоректний id розмови' }
  const payload = await getPayload({ config })
  const { user } = await payload.auth({ headers: await getHeaders() })
  if (!user) return { ok: false as const, error: 'Потрібно увійти' }
  if (!checkRole(['admin'], user)) {
    return { ok: false as const, error: 'Розбір скарг доступний лише адмінам' }
  }
  const file = complaintDraftFile({ userId: String(user.id), chatId: parsed.data })
  return { ok: true as const, payload, user, file }
}

type Payload = Awaited<ReturnType<typeof getPayload>>

async function bookTitles(payload: Payload, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map()
  const res = await payload.find({
    overrideAccess: true,
    collection: 'books',
    where: { id: { in: ids } },
    select: { title: true },
    limit: 0,
    pagination: false,
    depth: 0,
  })
  return new Map(res.docs.map((b) => [String(b.id), b.title]))
}

/** Змінені розділи й рішення по скаргах, згруповані за розділом */
export async function getComplaintReview(chatId: string): Promise<ReviewLoad> {
  const ctx = await context(chatId)
  if (!ctx.ok) return ctx
  if (!ctx.file) return { ok: true, items: [] }
  const { payload, file } = ctx

  const rows = changedRows(file)
  const changed = new Map(
    rows.map((r, i) => [String(r.chapter), { row: r, preview: i < MAX_PREVIEW_CHAPTERS }]),
  )
  const complaints = pendingComplaints(file)
  const byChapter = new Map<string, ReviewComplaintRow[]>()
  for (const c of complaints) byChapter.set(c.chapter, [...(byChapter.get(c.chapter) ?? []), c])

  // розділ у рев'ю, якщо в ньому змінено текст або є хоч одне рішення
  const keys = [
    ...new Set([...complaints.filter((c) => c.verdict).map((c) => c.chapter), ...changed.keys()]),
  ]
  const meta = openedMeta(file)
  const titles = await bookTitles(payload, [...new Set([...meta.values()].map((m) => m.book))])
  const live = await liveUpdatedAt(
    payload,
    null,
    rows.map((r) => r.id),
  )

  const items = keys.map((key): ReviewItem => {
    const ch = changed.get(key)
    const cs = byChapter.get(key) ?? []
    const number = meta.get(key)?.number ?? cs[0]?.number ?? null
    const book = titles.get(meta.get(key)?.book ?? '') ?? cs[0]?.bookTitle ?? ''
    return {
      key,
      heading: `${book} · розділ ${number ?? '?'}`,
      short: String(number ?? '?'),
      title: ch?.row.title ?? cs[0]?.chapterTitle ?? '',
      href: adminHref(payload, 'bookChapters', key),
      change: ch ? textChange(ch.row, ch.preview) : null,
      conflict: ch ? live.get(ch.row.id) !== ch.row.updatedAt : false,
      complaints: cs.map((c) => ({
        id: c.id,
        selectedText: c.selectedText,
        description: c.description,
        verdict: c.verdict,
        note: c.note,
        href: adminHref(payload, 'complaints', c.id),
      })),
    }
  })
  return { ok: true, items }
}

/**
 * Застосовує вибрані розділи: текст (якщо змінений) і статуси скарг за рішеннями. Розділ, змінений
 * поза чернеткою, пропускається цілком — разом зі скаргами, бо виправлення не записане.
 * `verdicts` — рішення, змінені користувачем у рев'ю (решта — як вирішив асистент).
 */
export async function applyComplaintReview(
  chatId: string,
  keys: string[],
  verdicts: Record<string, Verdict | null>,
): Promise<ReviewResult> {
  const ctx = await context(chatId)
  if (!ctx.ok) return ctx
  if (!ctx.file) return { ok: false, error: 'Чернетку не знайдено — можливо, вона застаріла' }
  const { payload, user, file } = ctx
  const picked = Keys.parse(keys)
  const overrides = Verdicts.parse(verdicts)

  const rows = new Map(changedRows(file, picked).map((r) => [String(r.chapter), r]))
  const live = await liveUpdatedAt(
    payload,
    null,
    [...rows.values()].map((r) => r.id),
  )
  const complaints = pendingComplaints(file)
  const meta = openedMeta(file)
  const label = (key: string) => {
    const c = complaints.find((x) => x.chapter === key)
    const number = meta.get(key)?.number ?? c?.number
    return `${c?.bookTitle ? `${c.bookTitle}, ` : ''}розділ ${number ?? key} (${key})`
  }

  const savedChapters: string[] = []
  const statusNotes: string[] = []
  const skipped: string[] = []
  let applied = 0

  for (const key of picked) {
    const row = rows.get(key)
    if (row) {
      const liveAt = live.get(row.id)
      if (liveAt !== row.updatedAt) {
        skipped.push(
          `${label(key)}: ${liveAt ? 'розділ змінили після створення чернетки' : 'розділ видалено'}`,
        )
        continue
      }
      try {
        const title = row.title.trim()
        const updatedAt = await saveChapter(payload, user, row.id, title, row.text)
        rebase(file, row.chapter, title, row.text, updatedAt)
        savedChapters.push(label(key))
      } catch (error) {
        skipped.push(`${label(key)}: ${error instanceof Error ? error.message : String(error)}`)
        continue
      }
    }

    const done: string[] = []
    for (const c of complaints.filter((x) => x.chapter === key)) {
      const verdict = c.id in overrides ? overrides[c.id] : c.verdict
      if (!verdict) continue
      const current = await payload
        .findByID({
          overrideAccess: true,
          collection: 'complaints',
          id: c.id,
          select: { status: true },
          depth: 0,
        })
        .catch(() => null)
      if (!current || !OPEN_STATUSES.has(current.status)) {
        statusNotes.push(`${c.id}: уже розглянута поза розмовою`)
        done.push(c.id)
        continue
      }
      try {
        // від імені адміна: хук notifyComplaintResolved сповістить автора скарги
        await payload.update({
          collection: 'complaints',
          id: c.id,
          data: { status: verdict },
          overrideAccess: false,
          user,
          depth: 0,
        })
        statusNotes.push(`${c.id}: ${STATUS_LABEL[verdict]}`)
        done.push(c.id)
      } catch (error) {
        skipped.push(`скарга ${c.id}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    markDone(file, done)
    applied++
  }

  const parts = [
    savedChapters.length ? `Збережено розділи: ${listForNote(savedChapters)}.` : '',
    statusNotes.length ? `Статуси скарг: ${statusNotes.join('; ')}.` : '',
    skipped.length ? `Не застосовано: ${skipped.join('; ')}.` : '',
  ].filter(Boolean)
  return {
    ok: true,
    applied,
    skipped: skipped.length,
    note: `[${parts.join(' ') || 'Нічого не застосовано.'}]`,
  }
}

/** Повертає розділи чернетки до збереженого стану й знімає рішення з їхніх скарг */
export async function discardComplaintReview(
  chatId: string,
  keys: string[],
): Promise<ReviewResult> {
  const ctx = await context(chatId)
  if (!ctx.ok) return ctx
  const picked = Keys.parse(keys)
  if (ctx.file) {
    revertDraft(ctx.file, picked)
    clearVerdicts(ctx.file, picked)
  }
  return {
    ok: true,
    applied: picked.length,
    skipped: 0,
    note: `[Я відкинув правки й рішення в розділах: ${listForNote(picked)}.]`,
  }
}
