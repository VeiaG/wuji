import { paragraphHunks, wordStats, type DiffPair, type Hunk } from './diff'
import type { ChangedRow } from './draft'

// Рев'ю чернетки — спільне для асистента розділів і розбору скарг. Клієнт імпортує звідси
// лише типи.

/** Для скількох розділів рахувати diff — як у «Пошуку і заміні» */
export const MAX_PREVIEW_CHAPTERS = 250

export type Verdict = 'resolved' | 'rejected'

export type ReviewComplaint = {
  id: string
  selectedText: string
  description: string | null
  /** рішення асистента; користувач може змінити його перед застосуванням */
  verdict: Verdict | null
  /** чому так вирішено — для користувача */
  note: string | null
  href: string
}

/** Зміни тексту розділу */
export type TextChange = {
  titleChange: DiffPair | null
  hunks: Hunk[]
  moreHunks: number
  /** слів прибрано / додано (назва + текст); 0 без попереднього перегляду */
  removed: number
  added: number
  /** diff не рахувався — розділ поза першими MAX_PREVIEW_CHAPTERS */
  noPreview: boolean
}

export type ReviewItem = {
  /** ключ для вибору й застосування */
  key: string
  /** підпис над назвою: «Розділ 12» або «Книга · розділ 12» */
  heading: string
  /** коротка позначка в списку: номер розділу */
  short: string
  /** назва розділу, якою вона буде після застосування */
  title: string
  href: string | null
  /** зміни тексту; null — розділ не змінювався (лише рішення по скаргах) */
  change: TextChange | null
  /** розділ змінили поза чернеткою після її створення — застосування його пропустить */
  conflict: boolean
  complaints?: ReviewComplaint[]
}

export type Fail = { ok: false; error: string }
export type ReviewLoad = { ok: true; items: ReviewItem[] } | Fail
/** `note` — що сталося, для асистента: він дізнається з наступним повідомленням */
export type ReviewResult = { ok: true; applied: number; skipped: number; note: string } | Fail

export function textChange(row: ChangedRow, preview: boolean): TextChange {
  const titleChange =
    row.title !== row.baseTitle ? { before: row.baseTitle, after: row.title } : null
  if (!preview) {
    return { titleChange, hunks: [], moreHunks: 0, removed: 0, added: 0, noPreview: true }
  }
  const { hunks, more, stats } = paragraphHunks(row.baseText, row.text)
  const t = titleChange ? wordStats(titleChange.before, titleChange.after) : null
  return {
    titleChange,
    hunks,
    moreHunks: more,
    removed: stats.removed + (t?.removed ?? 0),
    added: stats.added + (t?.added ?? 0),
    noPreview: false,
  }
}

/** Перелік для нотатки асистенту: перші 12 і скільки ще */
export const listForNote = (xs: string[]) =>
  xs.length > 12 ? `${xs.slice(0, 12).join(', ')} і ще ${xs.length - 12}` : xs.join(', ')
