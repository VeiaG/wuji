'use server'

import { combineQueries, getPayload } from 'payload'
import config from '@payload-config'
import { headers as getHeaders } from 'next/headers'
import { convertMarkdownToLexical } from '@payloadcms/richtext-lexical'
import { getEditorConfig } from '@/lib/editorConfig'
import { z } from 'zod'
import { ChatId, changedRows, draftFile, rebase, revertDraft } from '@/lib/assistant/draft'
import { paragraphHunks, wordStats, type DiffPair, type Hunk } from '@/lib/assistant/diff'
import { dailyLimitFor, tokensUsedToday } from '@/lib/assistant/usage'
import { resolveEditableBook } from '@/lib/updateAccess'
import type { BookChapter } from '@/payload-types'

/** Для скількох розділів показувати diff — як у «Пошуку і заміні» */
const MAX_PREVIEW_CHAPTERS = 250

const Chapters = z.array(z.number().int()).max(10_000)

export type DraftChange = {
  chapter: number
  /** id документа розділу — для посилання в адмінку */
  id: string
  /** назва розділу, якою вона буде після застосування */
  title: string
  titleChange: DiffPair | null
  hunks: Hunk[]
  moreHunks: number
  /** слів прибрано / додано (назва + текст); 0 для розділів без попереднього перегляду */
  removed: number
  added: number
  /** diff не рахувався — розділ поза першими MAX_PREVIEW_CHAPTERS */
  noPreview: boolean
  /** розділ змінили поза чернеткою після її створення — застосування його пропустить */
  conflict: boolean
}

type Fail = { ok: false; error: string }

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

/** Живі `updatedAt` розділів, до яких користувач має update-доступ */
async function liveUpdatedAt(
  payload: Awaited<ReturnType<typeof getPayload>>,
  chaptersWhere: Parameters<typeof combineQueries>[0],
  ids: string[],
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map()
  const res = await payload.find({
    overrideAccess: true,
    collection: 'bookChapters',
    where: combineQueries({ id: { in: ids } }, chaptersWhere),
    select: { updatedAt: true },
    limit: 0,
    pagination: false,
    depth: 0,
  })
  return new Map(res.docs.map((d) => [String(d.id), d.updatedAt]))
}

/** Що змінить застосування чернетки, розділ за розділом */
export async function getDraftChanges(
  bookId: string,
  chatId: string,
): Promise<{ ok: true; changes: DraftChange[] } | Fail> {
  const ctx = await context(bookId, chatId)
  if (!ctx.ok) return ctx
  if (!ctx.file) return { ok: true, changes: [] }

  const rows = changedRows(ctx.file)
  const live = await liveUpdatedAt(
    ctx.payload,
    ctx.chaptersWhere,
    rows.map((r) => r.id),
  )
  const changes = rows.map((r, i): DraftChange => {
    const conflict = live.get(r.id) !== r.updatedAt
    const titleChange = r.title !== r.baseTitle ? { before: r.baseTitle, after: r.title } : null
    if (i >= MAX_PREVIEW_CHAPTERS) {
      return {
        chapter: r.chapter,
        id: r.id,
        title: r.title,
        titleChange,
        hunks: [],
        moreHunks: 0,
        removed: 0,
        added: 0,
        noPreview: true,
        conflict,
      }
    }
    const { hunks, more, stats } = paragraphHunks(r.baseText, r.text)
    const titleStats = titleChange
      ? wordStats(titleChange.before, titleChange.after)
      : { removed: 0, added: 0 }
    return {
      chapter: r.chapter,
      id: r.id,
      title: r.title,
      titleChange,
      hunks,
      moreHunks: more,
      removed: stats.removed + titleStats.removed,
      added: stats.added + titleStats.added,
      noPreview: false,
      conflict,
    }
  })
  return { ok: true, changes }
}

/**
 * Записує вибрані розділи чернетки в справжні. Розділ, змінений поза чернеткою після її
 * створення, не перезаписується. Застосовані розділи стають новою базою чернетки.
 */
export async function applyDraftChanges(
  bookId: string,
  chatId: string,
  chapters: number[],
): Promise<{ ok: true; applied: number[]; skipped: { chapter: number; reason: string }[] } | Fail> {
  const ctx = await context(bookId, chatId)
  if (!ctx.ok) return ctx
  if (!ctx.file) return { ok: false, error: 'Чернетку не знайдено — можливо, вона застаріла' }
  const { payload, user, file } = ctx

  const rows = changedRows(file, Chapters.parse(chapters))
  const live = await liveUpdatedAt(
    payload,
    ctx.chaptersWhere,
    rows.map((r) => r.id),
  )
  const editorConfig = getEditorConfig(payload.config)
  const applied: number[] = []
  const skipped: { chapter: number; reason: string }[] = []

  for (const r of rows) {
    const liveAt = live.get(r.id)
    if (!liveAt) {
      skipped.push({ chapter: r.chapter, reason: 'розділ видалено або немає доступу' })
      continue
    }
    if (liveAt !== r.updatedAt) {
      skipped.push({ chapter: r.chapter, reason: 'розділ змінили після створення чернетки' })
      continue
    }
    try {
      const content = convertMarkdownToLexical({ editorConfig, markdown: r.text })
      const updated = await payload.update({
        collection: 'bookChapters',
        id: r.id,
        data: {
          title: r.title.trim(),
          content: content as unknown as BookChapter['content'],
        },
        overrideAccess: false,
        user,
        depth: 0,
        context: { skipRecountingChapters: true },
      })
      rebase(file, r.chapter, r.title.trim(), r.text, updated.updatedAt)
      applied.push(r.chapter)
    } catch (error) {
      skipped.push({
        chapter: r.chapter,
        reason: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return { ok: true, applied, skipped }
}

/** Повертає вибрані розділи чернетки до збереженого стану */
export async function discardDraftChanges(
  bookId: string,
  chatId: string,
  chapters: number[],
): Promise<{ ok: true } | Fail> {
  const ctx = await context(bookId, chatId)
  if (!ctx.ok) return ctx
  if (ctx.file) revertDraft(ctx.file, Chapters.parse(chapters))
  return { ok: true }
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
