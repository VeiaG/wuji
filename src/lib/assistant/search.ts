import { z } from 'zod'
import { escapeRegExp } from '@/lib/textReplace'
import type { DraftRow } from './draft'

// Пошук і читання розділів чернетки для асистента: він бачить власні зміни, а до справжніх
// розділів нічого не доходить, доки користувач не застосує чернетку.

const MAX_PATTERN = 300
const SNIPPET_CONTEXT = 80

export const SearchInput = z.object({
  query: z.string().min(1).describe('Text to find, or a regular expression when regex is true'),
  regex: z
    .boolean()
    .default(false)
    .describe(
      'JavaScript regex in unicode mode: \\p{L} matches any letter, \\b does not work with Cyrillic',
    ),
  caseSensitive: z.boolean().default(false),
  from: z.number().int().optional().describe('First chapter to search'),
  to: z.number().int().optional().describe('Last chapter to search'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(200)
    .default(60)
    .describe('Matches to return; totals always count everything'),
})

export interface SearchHit {
  chapter: number | string
  /** де знайдено: назва чи текст */
  in: 'title' | 'text'
  snippet: string
  /** точний знайдений текст — щоб скопіювати в правку */
  match: string
}

function buildSearch(input: SearchArgs): RegExp {
  if (input.query.length > MAX_PATTERN)
    throw new Error(`The query is too long (at most ${MAX_PATTERN} characters)`)
  try {
    return new RegExp(
      input.regex ? input.query : escapeRegExp(input.query),
      input.caseSensitive ? 'gu' : 'giu',
    )
  } catch (error) {
    throw new Error(
      `Not a valid regular expression: ${error instanceof Error ? error.message : error}`,
    )
  }
}

function snippet(text: string, index: number, length: number): string {
  const start = Math.max(0, index - SNIPPET_CONTEXT)
  const end = Math.min(text.length, index + length + SNIPPET_CONTEXT)
  return (start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '')
}

/** Шукає в назвах і тексті розділів чернетки */
type SearchArgs = Pick<z.infer<typeof SearchInput>, 'query' | 'regex' | 'caseSensitive' | 'limit'>

export function search(rows: DraftRow[], input: SearchArgs) {
  const regex = buildSearch(input)
  const hits: SearchHit[] = []
  const chapters = new Set<number | string>()
  /** Різні знайдені форми з кількістю: одразу видно всі написання й словоформи */
  const forms = new Map<string, number>()
  let total = 0
  for (const r of rows) {
    const fields: [SearchHit['in'], string][] = [
      ['title', r.title],
      ['text', r.text],
    ]
    for (const [field, text] of fields) {
      for (const m of text.matchAll(regex)) {
        if (!m[0]) continue
        total++
        chapters.add(r.index)
        forms.set(m[0], (forms.get(m[0]) ?? 0) + 1)
        if (hits.length < input.limit) {
          hits.push({
            chapter: r.index,
            in: field,
            match: m[0],
            snippet: snippet(text, m.index, m[0].length),
          })
        }
      }
    }
  }
  return {
    totalMatches: total,
    chapters: [...chapters],
    forms: Object.fromEntries([...forms].sort((a, b) => b[1] - a[1]).slice(0, 50)),
    hits,
    truncated: total > hits.length,
  }
}

export const ReadInput = z.object({
  chapter: z.number().int(),
  offset: z.number().int().min(0).default(0).describe('Character to start from'),
  length: z.number().int().min(100).max(12000).default(4000),
})

export function readChapter(
  r: DraftRow | undefined,
  input: Omit<z.infer<typeof ReadInput>, 'chapter'> & { chapter: number | string },
) {
  if (!r) throw new Error(`There is no chapter ${input.chapter}`)
  return {
    chapter: input.chapter,
    title: r.title,
    length: r.text.length,
    offset: input.offset,
    text: r.text.slice(input.offset, input.offset + input.length),
  }
}
