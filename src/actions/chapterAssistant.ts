'use server'

import { getPayload } from 'payload'
import config from '@payload-config'
import { headers as getHeaders } from 'next/headers'
import { z } from 'zod'
import { ChatId, changedRows, draftFile, rebase, revertDraft } from '@/lib/assistant/draft'
import { adminHref, liveUpdatedAt, saveChapter } from '@/lib/assistant/chapters'
import {
  MAX_PREVIEW_CHAPTERS,
  listForNote,
  textChange,
  type ReviewItem,
  type ReviewLoad,
  type ReviewResult,
} from '@/lib/assistant/review'
import { dailyLimitFor, tokensUsedToday } from '@/lib/assistant/usage'
import { resolveEditableBook } from '@/lib/updateAccess'

/** Ключі рев'ю асистента розділів — номери розділів рядком */
const Keys = z.array(z.string().regex(/^\d+$/)).max(10_000)

async function context(bookId: string, chatId: string) {
  const parsed = ChatId.safeParse(chatId)
  if (!parsed.success) return { ok: false as const, error: 'Некоректний id розмови' }
  const payload = await getPayload({ config })
  const { user } = await payload.auth({ headers: await getHeaders() })
  if (!user) return { ok: false as const, error: 'Потрібно увійти' }
  const resolved = await resolveEditableBook(payload, user, bookId)
  if (!resolved.ok) return resolved
  const file = draftFile({ userId: String(user.id), bookId: resolved.book.id, chatId: parsed.data })
  return { ok: true as const, payload, user, file, chaptersWhere: resolved.chaptersWhere }
}

/** Що змінить застосування чернетки, розділ за розділом */
export async function getDraftChanges(bookId: string, chatId: string): Promise<ReviewLoad> {
  const ctx = await context(bookId, chatId)
  if (!ctx.ok) return ctx
  if (!ctx.file) return { ok: true, items: [] }

  const rows = changedRows(ctx.file)
  const live = await liveUpdatedAt(
    ctx.payload,
    ctx.chaptersWhere,
    rows.map((r) => r.id),
  )
  const items = rows.map(
    (r, i): ReviewItem => ({
      key: String(r.chapter),
      heading: `Розділ ${r.chapter}`,
      short: String(r.chapter),
      title: r.title,
      href: adminHref(ctx.payload, 'bookChapters', r.id),
      change: textChange(r, i < MAX_PREVIEW_CHAPTERS),
      conflict: live.get(r.id) !== r.updatedAt,
    }),
  )
  return { ok: true, items }
}

/**
 * Записує вибрані розділи чернетки в справжні. Розділ, змінений поза чернеткою після її
 * створення, не перезаписується. Застосовані розділи стають новою базою чернетки.
 */
export async function applyDraftChanges(
  bookId: string,
  chatId: string,
  keys: string[],
): Promise<ReviewResult> {
  const ctx = await context(bookId, chatId)
  if (!ctx.ok) return ctx
  if (!ctx.file) return { ok: false, error: 'Чернетку не знайдено — можливо, вона застаріла' }
  const { payload, user, file } = ctx

  const rows = changedRows(file, Keys.parse(keys).map(Number))
  const live = await liveUpdatedAt(
    payload,
    ctx.chaptersWhere,
    rows.map((r) => r.id),
  )
  const applied: string[] = []
  const skipped: string[] = []

  for (const r of rows) {
    const liveAt = live.get(r.id)
    if (!liveAt) {
      skipped.push(`${r.chapter} (розділ видалено або немає доступу)`)
      continue
    }
    if (liveAt !== r.updatedAt) {
      skipped.push(`${r.chapter} (розділ змінили після створення чернетки)`)
      continue
    }
    try {
      const title = r.title.trim()
      const updatedAt = await saveChapter(payload, user, r.id, title, r.text)
      rebase(file, r.chapter, title, r.text, updatedAt)
      applied.push(String(r.chapter))
    } catch (error) {
      skipped.push(`${r.chapter} (${error instanceof Error ? error.message : String(error)})`)
    }
  }
  return {
    ok: true,
    applied: applied.length,
    skipped: skipped.length,
    note: `[Я застосував розділи: ${listForNote(applied) || 'жодного'}.${
      skipped.length ? ` Не застосовано: ${skipped.join(', ')}.` : ''
    }]`,
  }
}

/** Повертає вибрані розділи чернетки до збереженого стану */
export async function discardDraftChanges(
  bookId: string,
  chatId: string,
  keys: string[],
): Promise<ReviewResult> {
  const ctx = await context(bookId, chatId)
  if (!ctx.ok) return ctx
  const chapters = Keys.parse(keys)
  if (ctx.file) revertDraft(ctx.file, chapters.map(Number))
  return {
    ok: true,
    applied: chapters.length,
    skipped: 0,
    note: `[Я відкинув зміни в розділах: ${listForNote(chapters)}.]`,
  }
}

/** Скільки токенів лишилось на сьогодні (`limit: null` — без ліміту) */
export async function getAssistantUsage(): Promise<{ used: number; limit: number | null }> {
  const payload = await getPayload({ config })
  const { user } = await payload.auth({ headers: await getHeaders() })
  if (!user) return { used: 0, limit: 0 }
  const settings = await payload.findGlobal({ slug: 'ai-settings', depth: 0, overrideAccess: true })
  const limit = dailyLimitFor(user, settings)
  const used = limit === null ? 0 : await tokensUsedToday(payload, String(user.id))
  return { used, limit }
}
