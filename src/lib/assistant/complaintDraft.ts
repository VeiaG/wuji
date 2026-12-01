import { mkdirSync } from 'node:fs'
import type { Payload, Where } from 'payload'
import type { SerializedEditorState } from '@payloadcms/richtext-lexical/lexical'
import { convertLexicalToMarkdown } from '@payloadcms/richtext-lexical'
import { z } from 'zod'
import { getEditorConfig } from '@/lib/editorConfig'
import { relationId } from '@/lib/relationId'
import {
  BASE_LOCK,
  BASE_UNLOCK,
  DIR,
  NOT_EMPTY_TRIGGER,
  cleanup,
  draftPath,
  exists,
  loadChapters,
  open,
  type DraftRow,
} from './draft'
import { search, SearchInput } from './search'
import type { Verdict } from './review'

// Чернетка розбору скарг: на відміну від асистента розділів, розділи з різних книг потрапляють
// сюди на вимогу (коли асистент відкриває розділ зі скаргами), ключ — id розділу. Поруч —
// скарги, які асистент бачив, з його рішеннями, і довідкові копії книг для пошуку («як це
// перекладено в інших розділах»), які не редагуються. SQL моделі тут немає: усе через
// інструменти.

/** Простір чернеток розбору скарг у draftPath */
const SPACE = 'complaints'
const OPEN_STATUSES = ['pending', 'reviewing']
const SNIPPET_CONTEXT = 120

const SCHEMA = `
CREATE TABLE chapters(chapter TEXT PRIMARY KEY, book TEXT NOT NULL, number INTEGER, title TEXT NOT NULL, text TEXT NOT NULL);
CREATE TABLE base(chapter TEXT PRIMARY KEY, id TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL, updatedAt TEXT);
CREATE TRIGGER chapters_no_delete BEFORE DELETE ON chapters BEGIN SELECT RAISE(ABORT, 'chapters cannot be deleted'); END;
CREATE TRIGGER chapters_fixed BEFORE UPDATE OF chapter ON chapters BEGIN SELECT RAISE(ABORT, 'only title and text can change'); END;
${NOT_EMPTY_TRIGGER}
CREATE TABLE complaints(
  id TEXT PRIMARY KEY, chapter TEXT NOT NULL, book TEXT NOT NULL, bookTitle TEXT, number INTEGER, chapterTitle TEXT,
  selectedText TEXT NOT NULL, description TEXT, verdict TEXT, note TEXT, done INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE library(book TEXT NOT NULL, chapter TEXT NOT NULL, number INTEGER, title TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY(book, chapter));
CREATE TABLE library_books(book TEXT PRIMARY KEY);
${BASE_LOCK}
`

export type ComplaintDraftKey = { userId: string; chatId: string }

const fileOf = (key: ComplaintDraftKey) => draftPath({ ...key, bookId: SPACE })

/** Чернетка розбору; порожня створюється одразу — розділи додаються на вимогу */
export function ensureComplaintDraft(key: ComplaintDraftKey): string {
  const file = fileOf(key)
  if (exists(file)) return file
  mkdirSync(DIR, { recursive: true })
  cleanup()
  const d = open(file)
  try {
    d.exec(SCHEMA)
  } finally {
    d.close()
  }
  return file
}

export function complaintDraftFile(key: ComplaintDraftKey): string | null {
  const file = fileOf(key)
  return exists(file) ? file : null
}

// ---- довідкові дані з MongoDB ----

/** Номери розділів книги за порядком (з 1, як у URL читалки) */
async function chapterNumbers(payload: Payload, bookId: string): Promise<Map<string, number>> {
  const res = await payload.find({
    overrideAccess: true,
    collection: 'bookChapters',
    where: { book: { equals: bookId } },
    select: { title: true },
    sort: '_bookChapters_chapters_order',
    limit: 0,
    pagination: false,
    depth: 0,
  })
  return new Map(res.docs.map((d, i) => [String(d.id), i + 1]))
}

type OpenComplaint = {
  id: string
  chapter: string
  book: string
  bookTitle: string
  number: number | null
  chapterTitle: string
  selectedText: string
  description: string | null
}

/** Відкриті скарги (pending / reviewing) з назвами книг і номерами розділів */
async function fetchOpenComplaints(
  payload: Payload,
  where: Where,
  limit: number,
): Promise<OpenComplaint[]> {
  const res = await payload.find({
    overrideAccess: true,
    collection: 'complaints',
    where: { and: [{ status: { in: OPEN_STATUSES } }, where] },
    select: { selectedText: true, description: true, chapter: true, book: true },
    sort: 'createdAt',
    limit,
    depth: 0,
  })
  const docs = res.docs.flatMap((c) => {
    const chapter = relationId(c.chapter)
    const book = relationId(c.book)
    return chapter && book ? [{ c, chapter: String(chapter), book: String(book) }] : []
  })
  const bookIds = [...new Set(docs.map((d) => d.book))]
  const chapterIds = [...new Set(docs.map((d) => d.chapter))]
  const [books, chapters, numbers] = await Promise.all([
    payload.find({
      overrideAccess: true,
      collection: 'books',
      where: { id: { in: bookIds } },
      select: { title: true },
      limit: 0,
      pagination: false,
      depth: 0,
    }),
    payload.find({
      overrideAccess: true,
      collection: 'bookChapters',
      where: { id: { in: chapterIds } },
      select: { title: true },
      limit: 0,
      pagination: false,
      depth: 0,
    }),
    Promise.all(bookIds.map(async (b) => [b, await chapterNumbers(payload, b)] as const)),
  ])
  const bookTitle = new Map(books.docs.map((b) => [String(b.id), b.title]))
  const chapterTitle = new Map(chapters.docs.map((c) => [String(c.id), c.title]))
  const numberOf = new Map(numbers)
  return docs.map(({ c, chapter, book }) => ({
    id: String(c.id),
    chapter,
    book,
    bookTitle: bookTitle.get(book) ?? '',
    number: numberOf.get(book)?.get(chapter) ?? null,
    chapterTitle: chapterTitle.get(chapter) ?? '',
    selectedText: c.selectedText,
    description: c.description ?? null,
  }))
}

/** Запам'ятовує скарги в чернетці (рішення вже відомих не чіпає) */
function remember(file: string, complaints: OpenComplaint[]) {
  const d = open(file)
  try {
    const ins = d.prepare(
      'INSERT OR IGNORE INTO complaints(id, chapter, book, bookTitle, number, chapterTitle, selectedText, description) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    d.exec('BEGIN')
    for (const c of complaints) {
      ins.run(
        c.id,
        c.chapter,
        c.book,
        c.bookTitle,
        c.number,
        c.chapterTitle,
        c.selectedText,
        c.description,
      )
    }
    d.exec('COMMIT')
  } finally {
    d.close()
  }
}

type DraftComplaint = {
  id: string
  chapter: string
  selectedText: string
  description: string | null
  verdict: Verdict | null
  note: string | null
  done: number
}

function draftComplaints(file: string, where = '', ...args: string[]): DraftComplaint[] {
  const d = open(file)
  try {
    return d
      .prepare(
        `SELECT id, chapter, selectedText, description, verdict, note, done FROM complaints ${where}`,
      )
      .all(...args) as unknown as DraftComplaint[]
  } finally {
    d.close()
  }
}

// ---- інструменти ----

export const ListInput = z.object({
  bookId: z.string().optional().describe('Only complaints about this book'),
  limit: z.number().int().min(1).max(30).default(10).describe('Chapters to return'),
})

/** Відкриті скарги, згруповані за розділом (найстаріші спершу) */
export async function listComplaints(
  payload: Payload,
  file: string,
  input: z.infer<typeof ListInput>,
) {
  const all = await fetchOpenComplaints(
    payload,
    input.bookId ? { book: { equals: input.bookId } } : {},
    500,
  )
  const handled = new Map(draftComplaints(file).map((c) => [c.id, c]))
  // застосовані в цій розмові вже не відкриті, але Mongo могла ще не встигнути — пропускаємо
  const open = all.filter((c) => !handled.get(c.id)?.done)

  const groups = new Map<string, OpenComplaint[]>()
  for (const c of open) groups.set(c.chapter, [...(groups.get(c.chapter) ?? []), c])
  const shown = [...groups.values()].slice(0, input.limit)
  remember(file, shown.flat())

  return {
    openComplaints: open.length,
    chaptersWithComplaints: groups.size,
    chapters: shown.map((cs) => ({
      chapterId: cs[0].chapter,
      book: { id: cs[0].book, title: cs[0].bookTitle },
      number: cs[0].number,
      title: cs[0].chapterTitle,
      complaints: cs.map((c) => ({
        id: c.id,
        selectedText: c.selectedText,
        description: c.description,
        verdict: handled.get(c.id)?.verdict ?? null,
      })),
    })),
  }
}

export const OpenInput = z.object({
  chapterId: z.string().describe('Chapter id from list_complaints or search_book'),
})

function snippetAround(text: string, find: string) {
  let index = text.indexOf(find)
  let length = find.length
  if (index < 0) {
    // виділення з читалки — простий текст: пробіли й переноси можуть не збігатися з markdown
    const words = find
      .trim()
      .split(/\s+/)
      .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    const m = words.length ? new RegExp(words.join('[\\s*_]+'), 'u').exec(text) : null
    if (!m) return { found: 0, context: null }
    index = m.index
    length = m[0].length
  }
  const start = Math.max(0, index - SNIPPET_CONTEXT)
  const end = Math.min(text.length, index + length + SNIPPET_CONTEXT)
  return {
    found: text.split(text.slice(index, index + length)).length - 1,
    context: (start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : ''),
  }
}

/** Додає розділ у чернетку (якщо ще немає) і показує його скарги з місцем у тексті */
export async function openChapter(
  payload: Payload,
  file: string,
  { chapterId }: z.infer<typeof OpenInput>,
) {
  let row = rowOf(file, chapterId)
  if (!row) {
    const doc = await payload
      .findByID({
        overrideAccess: true,
        collection: 'bookChapters',
        id: chapterId,
        select: { title: true, content: true, updatedAt: true, book: true },
        depth: 0,
      })
      .catch(() => null)
    if (!doc) throw new Error(`There is no chapter ${chapterId}`)
    const book = String(relationId(doc.book) ?? '')
    const number = (await chapterNumbers(payload, book)).get(chapterId) ?? null
    const text = convertLexicalToMarkdown({
      data: doc.content as SerializedEditorState,
      editorConfig: getEditorConfig(payload.config),
    }).trim()
    if (!text || !doc.title.trim()) throw new Error('The chapter is empty and cannot be edited')

    const d = open(file)
    try {
      d.exec('BEGIN')
      d.exec(BASE_UNLOCK)
      d.prepare('INSERT INTO chapters VALUES (?, ?, ?, ?, ?)').run(
        chapterId,
        book,
        number,
        doc.title,
        text,
      )
      d.prepare('INSERT INTO base VALUES (?, ?, ?, ?, ?)').run(
        chapterId,
        chapterId,
        doc.title,
        text,
        doc.updatedAt,
      )
      d.exec(BASE_LOCK)
      d.exec('COMMIT')
    } finally {
      d.close()
    }
    row = rowOf(file, chapterId)!
  }

  // скарги на розділ, яких асистент ще не бачив (напр. відкрив за посиланням зі скарги)
  remember(file, await fetchOpenComplaints(payload, { chapter: { equals: chapterId } }, 100))

  return {
    chapterId,
    book: row.book,
    number: row.number,
    title: row.title,
    length: row.text.length,
    complaints: draftComplaints(file, 'WHERE chapter = ? AND done = 0', chapterId).map((c) => ({
      id: c.id,
      selectedText: c.selectedText,
      description: c.description,
      verdict: c.verdict,
      ...snippetAround(row.text, c.selectedText),
    })),
  }
}

function rowOf(file: string, chapterId: string) {
  const d = open(file)
  try {
    return d
      .prepare('SELECT chapter, book, number, title, text FROM chapters WHERE chapter = ?')
      .get(chapterId) as
      | { chapter: string; book: string; number: number | null; title: string; text: string }
      | undefined
  } finally {
    d.close()
  }
}

/** Відкриті розділи чернетки для пошуку й читання */
export function openedRows(file: string, chapterId?: string): DraftRow[] {
  const d = open(file)
  try {
    const sql = `SELECT chapter AS "index", title, text FROM chapters${chapterId ? ' WHERE chapter = ?' : ''}`
    return d.prepare(sql).all(...(chapterId ? [chapterId] : [])) as unknown as DraftRow[]
  } finally {
    d.close()
  }
}

export const SearchBookInput = SearchInput.omit({ from: true, to: true }).extend({
  bookId: z.string().describe('The book to search'),
})

/**
 * Пошук по всіх розділах книги — як назва чи термін перекладені деінде. Книга копіюється в
 * чернетку при першому пошуку; ця копія лише для читання (правки — у відкритих розділах).
 */
export async function searchBook(
  payload: Payload,
  file: string,
  input: z.infer<typeof SearchBookInput>,
) {
  const d = open(file)
  try {
    if (!d.prepare('SELECT 1 FROM library_books WHERE book = ?').get(input.bookId)) {
      const rows = await loadChapters(payload, input.bookId, { book: { equals: input.bookId } })
      if (!rows.length) throw new Error(`The book ${input.bookId} has no chapters`)
      const ins = d.prepare('INSERT OR REPLACE INTO library VALUES (?, ?, ?, ?, ?)')
      d.exec('BEGIN')
      for (const r of rows) ins.run(input.bookId, r.id, r.chapter, r.title, r.text)
      d.prepare('INSERT INTO library_books VALUES (?)').run(input.bookId)
      d.exec('COMMIT')
    }
    const rows = d
      .prepare(
        'SELECT chapter AS "index", number, title, text FROM library WHERE book = ? ORDER BY number',
      )
      .all(input.bookId) as unknown as (DraftRow & { number: number })[]
    const numberOf = new Map(rows.map((r) => [r.index, r.number]))
    const res = search(rows, input)
    return {
      ...res,
      chapters: res.chapters.map((id) => ({ chapterId: id, number: numberOf.get(id) })),
      hits: res.hits.map((h) => ({ ...h, chapterId: h.chapter, chapter: numberOf.get(h.chapter) })),
    }
  } finally {
    d.close()
  }
}

export const VerdictsInput = z.object({
  verdicts: z
    .array(
      z.object({
        complaintId: z.string(),
        verdict: z
          .enum(['resolved', 'rejected', 'none'])
          .describe(
            'resolved: fixed (the fix is in the draft, or the text is already right as the reader wanted); rejected: not a real problem; none: undecided',
          ),
        note: z.string().max(500).optional().describe('Why, in a sentence, for the user'),
      }),
    )
    .min(1)
    .max(100),
})

/** Рішення по скаргах; застосуються разом з розділами після рев'ю */
export function setVerdicts(file: string, { verdicts }: z.infer<typeof VerdictsInput>) {
  const d = open(file)
  try {
    const known = d.prepare('SELECT done FROM complaints WHERE id = ?')
    const set = d.prepare('UPDATE complaints SET verdict = ?, note = ? WHERE id = ?')
    return {
      results: verdicts.map((v) => {
        const row = known.get(v.complaintId) as { done: number } | undefined
        if (!row) {
          return {
            complaintId: v.complaintId,
            error: 'Unknown complaint: list it or open its chapter first',
          }
        }
        if (row.done) return { complaintId: v.complaintId, error: 'Already applied' }
        set.run(v.verdict === 'none' ? null : v.verdict, v.note ?? null, v.complaintId)
        return { complaintId: v.complaintId, verdict: v.verdict }
      }),
    }
  } finally {
    d.close()
  }
}

// ---- рев'ю ----

export type ReviewComplaintRow = {
  id: string
  chapter: string
  bookTitle: string | null
  number: number | null
  chapterTitle: string | null
  selectedText: string
  description: string | null
  verdict: Verdict | null
  note: string | null
}

/** Незастосовані скарги чернетки */
export function pendingComplaints(file: string): ReviewComplaintRow[] {
  const d = open(file)
  try {
    return d
      .prepare(
        'SELECT id, chapter, bookTitle, number, chapterTitle, selectedText, description, verdict, note FROM complaints WHERE done = 0 ORDER BY rowid',
      )
      .all() as unknown as ReviewComplaintRow[]
  } finally {
    d.close()
  }
}

/** Скарги, статус яких уже записано: більше не з'являються в рев'ю */
export function markDone(file: string, ids: string[]) {
  const d = open(file)
  try {
    const set = d.prepare('UPDATE complaints SET done = 1 WHERE id = ?')
    d.exec('BEGIN')
    for (const id of ids) set.run(id)
    d.exec('COMMIT')
  } finally {
    d.close()
  }
}

/** Знімає рішення зі скарг розділів (коли користувач відкидає розділ) */
export function clearVerdicts(file: string, chapterIds: string[]) {
  const d = open(file)
  try {
    const set = d.prepare(
      'UPDATE complaints SET verdict = NULL, note = NULL WHERE chapter = ? AND done = 0',
    )
    d.exec('BEGIN')
    for (const id of chapterIds) set.run(id)
    d.exec('COMMIT')
  } finally {
    d.close()
  }
}

/** Книга й номер відкритих розділів */
export function openedMeta(file: string): Map<string, { book: string; number: number | null }> {
  const d = open(file)
  try {
    const rows = d.prepare('SELECT chapter, book, number FROM chapters').all() as unknown as {
      chapter: string
      book: string
      number: number | null
    }[]
    return new Map(rows.map((r) => [r.chapter, { book: r.book, number: r.number }]))
  } finally {
    d.close()
  }
}
