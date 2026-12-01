import { diffArrays, diffWords } from 'diff'

/** Пара фрагментів «було / стало» для рендеру diff-компонентом адмінки */
export type DiffPair = { before: string; after: string }

/** Одне змінене місце тексту: суміжні змінені абзаци + по абзацу контексту з боків */
export type Hunk = DiffPair & {
  /** номер першого зміненого абзацу (з 1, у новому тексті) */
  paragraph: number
  contextBefore?: string
  contextAfter?: string
}

export type WordStats = { removed: number; added: number }

const MAX_HUNKS = 20
const MAX_CONTEXT = 300

const paragraphs = (text: string) =>
  text
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean)

const cut = (text: string, fromEnd: boolean) =>
  text.length <= MAX_CONTEXT
    ? text
    : fromEnd
      ? `…${text.slice(-MAX_CONTEXT)}`
      : `${text.slice(0, MAX_CONTEXT)}…`

const countWords = (text: string) => text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0

/** Скільки слів прибрано й додано між двома рядками */
export function wordStats(before: string, after: string): WordStats {
  const stats = { removed: 0, added: 0 }
  for (const part of diffWords(before, after)) {
    if (part.removed) stats.removed += countWords(part.value)
    else if (part.added) stats.added += countWords(part.value)
  }
  return stats
}

/**
 * Змінені місця тексту по абзацах. Слова всередині пари підсвічує вже сам diff-компонент
 * (getHTMLDiffComponents); лічильник слів рахується по всіх змінах, а не лише показаних.
 */
export function paragraphHunks(
  before: string,
  after: string,
): { hunks: Hunk[]; more: number; stats: WordStats } {
  const parts = diffArrays(paragraphs(before), paragraphs(after))
  const hunks: Hunk[] = []
  const stats = { removed: 0, added: 0 }
  let more = 0
  let paragraph = 1 // номер абзацу в новому тексті

  let i = 0
  while (i < parts.length) {
    if (!parts[i].added && !parts[i].removed) {
      paragraph += parts[i].value.length
      i++
      continue
    }
    // підряд removed + added — одна зміна
    const start = i
    const removed: string[] = []
    const added: string[] = []
    while (i < parts.length && (parts[i].added || parts[i].removed)) {
      if (parts[i].removed) removed.push(...parts[i].value)
      else added.push(...parts[i].value)
      i++
    }
    const pair = { before: removed.join('\n'), after: added.join('\n') }
    const s = wordStats(pair.before, pair.after)
    stats.removed += s.removed
    stats.added += s.added

    if (hunks.length >= MAX_HUNKS) more++
    else {
      const contextBefore = start > 0 ? parts[start - 1].value.at(-1) : undefined
      const contextAfter = i < parts.length ? parts[i].value[0] : undefined
      hunks.push({
        ...pair,
        paragraph,
        contextBefore: contextBefore && cut(contextBefore, true),
        contextAfter: contextAfter && cut(contextAfter, false),
      })
    }
    paragraph += added.length
  }
  return { hunks, more, stats }
}
