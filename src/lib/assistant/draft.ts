import { spawn } from 'node:child_process'
import { mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Payload, Where } from 'payload'
import type { SerializedEditorState } from '@payloadcms/richtext-lexical/lexical'
import { convertLexicalToMarkdown } from '@payloadcms/richtext-lexical'
import { getEditorConfig } from '@/lib/editorConfig'
import { z } from 'zod'

// Чернетка асистента: копія розділів книги у файлі SQLite, один на розмову (як у ranobe-tl).
// Асистент читає й змінює лише чернетку (SQL і буквальні правки); користувач переглядає різницю
// і застосовує потрібне до справжніх розділів. Чернетка не має доступу до БД сайту, інших
// книг чи користувачів і захищає себе тригерами: рядки не додаються й не видаляються,
// змінюватись можуть лише назва й текст. SQL моделі виконується в дочірньому процесі, який
// вбивається після таймауту (воркер-тред не зупинити, поки працює SQLite).
//
// Чернетки живуть у /tmp контейнера: прод — один процес (Coolify, один контейнер), редеплой
// їх стирає, що прийнятно за 24-год терміну життя.

export const DIR = process.env.ASSISTANT_DRAFTS_DIR || path.join(tmpdir(), 'wuji-assistant')
/** Чернетки, яких не чіпали довше, видаляються при створенні нової */
const MAX_AGE_MS = 24 * 3600_000
const MAX_ROWS = 300
const MAX_CELL = 400
const TIMEOUT_MS = 20_000
/** Скільки розділів читати з MongoDB за раз при створенні чернетки */
const BATCH = 200

type Sqlite = typeof import('node:sqlite')
// завантажуємо під час виконання: бандлеру не треба знати про node:sqlite
const sqlite = () => process.getBuiltinModule('node:sqlite') as Sqlite

export const ChatId = z.string().regex(/^[\w-]{1,80}$/, 'Некоректний id розмови')

/** `bookId` — книга асистента розділів або інший простір чернеток (напр. `complaints`) */
export type DraftKey = { userId: string; bookId: string; chatId: string }

/** Ключ розділу в чернетці: номер у книзі (асистент розділів) або id розділу (скарги) */
export type ChapterKey = number | string

/** userId у назві — щоб чужий chatId не відкрив чужу чернетку */
export function draftPath({ userId, bookId, chatId }: DraftKey): string {
  const safe = (v: string) => v.replace(/[^\w-]/g, '')
  return path.join(DIR, `${safe(userId)}-${safe(bookId)}-${ChatId.parse(chatId)}.sqlite`)
}

export const NOT_EMPTY_TRIGGER =
  "CREATE TRIGGER chapters_not_empty BEFORE UPDATE OF title, text ON chapters WHEN NEW.title IS NULL OR trim(NEW.title) = '' OR NEW.text IS NULL OR trim(NEW.text) = '' BEGIN SELECT RAISE(ABORT, 'title and text cannot be empty'); END;"
export const NO_INSERT_TRIGGER =
  "CREATE TRIGGER chapters_no_insert BEFORE INSERT ON chapters BEGIN SELECT RAISE(ABORT, 'chapters cannot be added'); END;"

const SCHEMA = `
CREATE TABLE chapters(chapter INTEGER PRIMARY KEY, title TEXT NOT NULL, text TEXT NOT NULL);
-- розділи такими, як їх скопіювали (або востаннє застосували): з ними порівнюються зміни
CREATE TABLE base(chapter INTEGER PRIMARY KEY, id TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL, updatedAt TEXT);
CREATE TRIGGER chapters_no_delete BEFORE DELETE ON chapters BEGIN SELECT RAISE(ABORT, 'chapters cannot be deleted; set the text instead'); END;
CREATE TRIGGER chapters_fixed BEFORE UPDATE OF chapter ON chapters BEGIN SELECT RAISE(ABORT, 'only title and text can change'); END;
${NOT_EMPTY_TRIGGER}
`
export const BASE_LOCK = `
CREATE TRIGGER base_no_insert BEFORE INSERT ON base BEGIN SELECT RAISE(ABORT, 'base is read-only'); END;
CREATE TRIGGER base_no_update BEFORE UPDATE ON base BEGIN SELECT RAISE(ABORT, 'base is read-only'); END;
CREATE TRIGGER base_no_delete BEFORE DELETE ON base BEGIN SELECT RAISE(ABORT, 'base is read-only'); END;
`
export const BASE_UNLOCK =
  'DROP TRIGGER base_no_insert; DROP TRIGGER base_no_update; DROP TRIGGER base_no_delete;'

export function open(file: string) {
  const db = new (sqlite().DatabaseSync)(file)
  db.exec('PRAGMA busy_timeout = 10000')
  return db
}

export function cleanup() {
  try {
    for (const f of readdirSync(DIR)) {
      const p = path.join(DIR, f)
      if (Date.now() - statSync(p).mtimeMs > MAX_AGE_MS) rmSync(p, { force: true })
    }
  } catch {
    // нічого прибирати
  }
}

export function exists(file: string): boolean {
  try {
    return statSync(file).isFile()
  } catch {
    return false
  }
}

const creating = new Map<string, Promise<string>>()

/** Розділ книги, як його бачить чернетка */
export type SourceChapter = {
  chapter: number
  id: string
  title: string
  text: string
  updatedAt: string
}

/**
 * Розділи книги в markdown з 1-базовими номерами за порядком у книзі (як у URL читалки).
 * Номер рахується за всіма розділами книги, а в чернетку потрапляють лише ті, що проходять
 * `chaptersWhere` (update-access користувача).
 */
export async function loadChapters(
  payload: Payload,
  bookId: string,
  chaptersWhere: Where,
): Promise<SourceChapter[]> {
  const order = await payload.find({
    overrideAccess: true,
    collection: 'bookChapters',
    where: { book: { equals: bookId } },
    select: { title: true },
    sort: '_bookChapters_chapters_order',
    limit: 0,
    pagination: false,
    depth: 0,
  })
  const numberOf = new Map(order.docs.map((d, i) => [String(d.id), i + 1]))

  const editorConfig = getEditorConfig(payload.config)
  const out: SourceChapter[] = []
  for (let page = 1; ; page++) {
    const res = await payload.find({
      overrideAccess: true,
      collection: 'bookChapters',
      where: chaptersWhere,
      select: { title: true, content: true, updatedAt: true },
      sort: '_bookChapters_chapters_order',
      limit: BATCH,
      page,
      depth: 0,
    })
    for (const doc of res.docs) {
      const chapter = numberOf.get(String(doc.id))
      if (!chapter) continue
      try {
        const text = convertLexicalToMarkdown({
          data: doc.content as SerializedEditorState,
          editorConfig,
        }).trim()
        out.push({ chapter, id: String(doc.id), title: doc.title, text, updatedAt: doc.updatedAt })
      } catch (error) {
        payload.logger.error({ err: error, msg: `assistant: не вдалося конвертувати ${doc.id}` })
      }
    }
    if (!res.hasNextPage) break
  }
  return out
}

/** Чернетка розмови; створюється з розділів, якими вони є зараз, при першому зверненні */
export function ensureDraft(
  payload: Payload,
  key: DraftKey,
  chaptersWhere: Where,
): Promise<string> {
  const file = draftPath(key)
  if (exists(file)) return Promise.resolve(file)
  let p = creating.get(file)
  if (!p) {
    p = (async () => {
      mkdirSync(DIR, { recursive: true })
      cleanup()
      const rows = await loadChapters(payload, key.bookId, chaptersWhere)
      const tmp = `${file}.${process.pid}.tmp`
      rmSync(tmp, { force: true })
      const d = open(tmp)
      try {
        d.exec(SCHEMA)
        const ins = d.prepare('INSERT INTO chapters VALUES (?, ?, ?)')
        const base = d.prepare('INSERT INTO base VALUES (?, ?, ?, ?, ?)')
        d.exec('BEGIN')
        for (const r of rows) {
          // порожній розділ (напр. лише картинка) не пройде тригер — у чернетку не беремо
          if (!r.title.trim() || !r.text) continue
          ins.run(r.chapter, r.title, r.text)
          base.run(r.chapter, r.id, r.title, r.text, r.updatedAt)
        }
        d.exec('COMMIT')
        // вставка йде до тригерів, які її забороняють
        d.exec(NO_INSERT_TRIGGER)
        d.exec(BASE_LOCK)
      } finally {
        d.close()
      }
      renameSync(tmp, file)
      return file
    })().finally(() => creating.delete(file))
    creating.set(file, p)
  }
  return p
}

/** Чернетка вже є (рев'ю й застосування не створюють її заново) */
export function draftFile(key: DraftKey): string | null {
  const file = draftPath(key)
  return exists(file) ? file : null
}

export interface DraftRow {
  index: ChapterKey
  title: string
  text: string
}

/** Розділи чернетки, як їх бачать інструменти пошуку й читання */
export function draftRows(
  file: string,
  opts: { from?: number; to?: number; only?: number } = {},
): DraftRow[] {
  const d = open(file)
  try {
    const where = opts.only !== undefined ? 'WHERE chapter = ?' : 'WHERE chapter BETWEEN ? AND ?'
    const args = opts.only !== undefined ? [opts.only] : [opts.from ?? -1e9, opts.to ?? 1e9]
    return d
      .prepare(`SELECT chapter AS "index", title, text FROM chapters ${where} ORDER BY chapter`)
      .all(...args) as unknown as DraftRow[]
  } finally {
    d.close()
  }
}

// ---- SQL моделі ----

export const SqlInput = z.object({
  sql: z
    .string()
    .min(1)
    .max(4000)
    .describe(
      'One SQLite statement: SELECT (or WITH … SELECT) to look, UPDATE chapters SET title/text … to change the draft',
    ),
})

export const SQL_TABLE = `chapters(chapter INTEGER, title TEXT, text TEXT)
- chapter: chapter number (1-based, as in the reader); title: chapter title; text: chapter text in Markdown
- only title and text can be changed; neither can become empty
- extra functions: x REGEXP 'pattern' (JavaScript regex, unicode, case-sensitive), regexp_i(pattern, x) (case-insensitive),
  regexp_replace(x, pattern, replacement[, flags]) (JavaScript replace, flags default "gu"; $1, $& in the replacement),
  first_line(x), rest_lines(x) (x without its first non-empty line, trimmed), latin_share(x) (0..1: share of Latin letters among all letters)`

/** Інструкції, що вийшли б за межі чернетки або змінили б її структуру */
const FORBIDDEN =
  /\b(attach|detach|vacuum|pragma|create|drop|alter|insert|delete|reindex|analyze|begin|commit|rollback|savepoint|release|load_extension)\b|\breplace\s+into\b|\bupdate\s+base\b/

export function checkSql(sql: string): { error: string } | { update: boolean } {
  // у літералах і коментарях може бути що завгодно
  const code = sql
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .toLowerCase()
  if (!/^\s*(with|select|update)\b/.test(code))
    return { error: 'Only SELECT (or WITH … SELECT) and UPDATE chapters are allowed' }
  if (/;\s*\S/.test(code)) return { error: 'One statement at a time' }
  const bad = code.match(FORBIDDEN)
  if (bad) return { error: `"${bad[0]}" is not allowed: only SELECT and UPDATE chapters` }
  // у SQLite немає UPDATE всередині SELECT: слово означає, що це оновлення
  const update = /\bupdate\b/.test(code)
  if (update && !/\bupdate\s+(or\s+\w+\s+)?["`[]?chapters\b/.test(code))
    return { error: 'Only the table chapters can be updated' }
  return { update }
}

// Виконується в дочірньому процесі; звичайний CommonJS, щоб не потребував бандлінгу.
// Вхід — stdin, результат — stdout.
const CHILD = `
const { DatabaseSync } = require("node:sqlite");
const send = (m) => process.stdout.write(JSON.stringify(m));
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", () => {
try {
    const { file, sql, update, maxRows, maxCell } = JSON.parse(input);
    const db = new DatabaseSync(file);
    db.exec("PRAGMA busy_timeout = 10000");
    db.exec("PRAGMA hard_heap_limit = 536870912");
    const cache = new Map();
    const re = (p, flags) => {
        const key = flags + "/" + p;
        if (!cache.has(key)) cache.set(key, new RegExp(p, flags));
        return cache.get(key);
    };
    const firstIdx = (x) => String(x).split("\\n").findIndex((l) => l.trim());
    db.function("regexp", { deterministic: true }, (p, x) => (x == null ? null : re(String(p), "u").test(String(x)) ? 1 : 0));
    db.function("regexp_i", { deterministic: true }, (p, x) => (x == null ? null : re(String(p), "iu").test(String(x)) ? 1 : 0));
    db.function("regexp_replace", { deterministic: true, varargs: true }, (x, p, r, flags) =>
        x == null ? null : String(x).replace(re(String(p), flags == null ? "gu" : String(flags)), String(r ?? ""))
    );
    db.function("first_line", { deterministic: true }, (x) => {
        if (x == null) return null;
        const i = firstIdx(x);
        return i < 0 ? "" : String(x).split("\\n")[i].trim();
    });
    db.function("rest_lines", { deterministic: true }, (x) => {
        if (x == null) return null;
        const lines = String(x).split("\\n");
        const i = firstIdx(x);
        return i < 0 ? "" : lines.slice(i + 1).join("\\n").trim();
    });
    db.function("latin_share", { deterministic: true }, (x) => {
        if (x == null) return null;
        const letters = String(x).match(/\\p{L}/gu) || [];
        if (!letters.length) return 0;
        return letters.filter((l) => /\\p{Script=Latin}/u.test(l)).length / letters.length;
    });
    const stmt = db.prepare(sql);
    if (update) {
        const r = stmt.run();
        send({ ok: true, changed: Number(r.changes) });
        return;
    }
    const out = [];
    let total = 0;
    for (const row of stmt.iterate()) {
        total++;
        if (out.length < maxRows) {
            const r = {};
            for (const [k, v] of Object.entries(row)) r[k] = typeof v === "string" && v.length > maxCell ? v.slice(0, maxCell) + "…" : typeof v === "bigint" ? Number(v) : v;
            out.push(r);
        }
    }
    send({ ok: true, rows: out, total });
} catch (error) {
    send({ ok: false, error: error && error.message ? error.message : String(error) });
}
});
`

export type SqlResult =
  | { rows: Record<string, unknown>[]; totalRows: number; truncated: boolean }
  | { updated: number; chaptersChangedInDraft: number }
  | { error: string }

type ChildResult =
  | { ok: true; rows?: Record<string, unknown>[]; total?: number; changed?: number }
  | { ok: false; error: string }

/** Виконує інструкцію моделі на чернетці. Помилки повертаються як результат, який модель може виправити */
export async function runSql(file: string, input: z.infer<typeof SqlInput>): Promise<SqlResult> {
  const check = checkSql(input.sql)
  if ('error' in check) return check
  const result = await new Promise<ChildResult>((resolve) => {
    const child = spawn(process.execPath, ['--no-warnings', '-e', CHILD], {
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let out = ''
    let err = ''
    let settled = false
    const done = (r: ChildResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.kill('SIGKILL')
      resolve(r)
    }
    const timer = setTimeout(
      () =>
        done({
          ok: false,
          error: `The statement took longer than ${TIMEOUT_MS / 1000} s and was stopped (an UPDATE that was stopped changed nothing)`,
        }),
      TIMEOUT_MS,
    )
    child.stdout.setEncoding('utf8').on('data', (d: string) => (out += d))
    child.stderr.setEncoding('utf8').on('data', (d: string) => (err += d))
    child.on('error', (error) => done({ ok: false, error: error.message }))
    child.on('close', () => {
      try {
        done(JSON.parse(out))
      } catch {
        done({
          ok: false,
          error: `The query process failed: ${err.trim().slice(-500) || 'no output'}`,
        })
      }
    })
    child.stdin.on('error', () => {})
    child.stdin.end(
      JSON.stringify({
        file,
        sql: input.sql,
        update: check.update,
        maxRows: MAX_ROWS,
        maxCell: MAX_CELL,
      }),
    )
  })
  if (!result.ok) return { error: result.error }
  if (result.changed !== undefined)
    return { updated: result.changed, chaptersChangedInDraft: changedChapters(file).length }
  return {
    rows: result.rows ?? [],
    totalRows: result.total ?? 0,
    truncated: (result.total ?? 0) > (result.rows?.length ?? 0),
  }
}

// ---- буквальні правки ----

export const Edit = z.object({
  chapter: z.number().int(),
  field: z.enum(['title', 'text']).default('text'),
  find: z
    .string()
    .min(1)
    .describe(
      'Exact text as it is now in the chapter, copied from a search hit or the chapter text',
    ),
  replace: z.string().describe('What it becomes; may be empty'),
})
export type Edit = z.infer<typeof Edit>

export const EditInput = z.object({
  edits: z.array(Edit).min(1).max(200),
})

const count = (text: string, find: string) => (find ? text.split(find).length - 1 : 0)

/** Застосовує буквальні правки до чернетки по черзі; кожна замінює всі входження в полі */
export function editDraft(
  file: string,
  edits: { chapter: ChapterKey; field: 'title' | 'text'; find: string; replace: string }[],
) {
  const d = open(file)
  const results: {
    chapter: ChapterKey
    field: string
    find: string
    occurrences: number
    error?: string
  }[] = []
  try {
    const get = d.prepare('SELECT title, text FROM chapters WHERE chapter = ?')
    const set = d.prepare('UPDATE chapters SET title = ?, text = ? WHERE chapter = ?')
    d.exec('BEGIN')
    for (const e of edits) {
      const r = get.get(e.chapter) as { title: string; text: string } | undefined
      const res = { chapter: e.chapter, field: e.field, find: e.find, occurrences: 0 }
      if (!r) {
        results.push({ ...res, error: `There is no chapter ${e.chapter}` })
        continue
      }
      const text = e.field === 'title' ? r.title : r.text
      const n = count(text, e.find)
      if (!n) {
        results.push({
          ...res,
          error:
            'This text is not in the chapter (copy it exactly from a search hit or the chapter)',
        })
      } else if (e.find === e.replace) {
        results.push({ ...res, error: 'The replacement is the same text' })
      } else {
        const next = text.split(e.find).join(e.replace).trim()
        try {
          set.run(
            e.field === 'title' ? next : r.title,
            e.field === 'text' ? next : r.text,
            e.chapter,
          )
          results.push({ ...res, occurrences: n })
        } catch (error) {
          results.push({ ...res, error: error instanceof Error ? error.message : String(error) })
        }
      }
    }
    d.exec('COMMIT')
  } finally {
    d.close()
  }
  return { results, chaptersChangedInDraft: changedChapters(file).length }
}

// ---- рев'ю ----

function changedChapters(file: string): ChapterKey[] {
  const d = open(file)
  try {
    return (
      d
        .prepare(
          'SELECT c.chapter FROM chapters c JOIN base b USING (chapter) WHERE c.title IS NOT b.title OR c.text IS NOT b.text ORDER BY c.chapter',
        )
        .all() as { chapter: ChapterKey }[]
    ).map((r) => r.chapter)
  } finally {
    d.close()
  }
}

/** Повертає розділи чернетки до base (усі змінені, якщо не вказано) */
export function revertDraft(file: string, chapters?: ChapterKey[]) {
  const d = open(file)
  try {
    const sql =
      'UPDATE chapters SET title = b.title, text = b.text FROM base b WHERE b.chapter = chapters.chapter AND (chapters.title IS NOT b.title OR chapters.text IS NOT b.text)'
    d.exec('BEGIN')
    if (chapters) {
      const one = d.prepare(`${sql} AND chapters.chapter = ?`)
      for (const c of chapters) one.run(c)
    } else d.exec(sql)
    d.exec('COMMIT')
  } finally {
    d.close()
  }
  return { chaptersChangedInDraft: changedChapters(file).length }
}

export type ChangedRow = {
  chapter: ChapterKey
  id: string
  title: string
  text: string
  baseTitle: string
  baseText: string
  updatedAt: string | null
}

/** Змінені розділи чернетки разом з базою */
export function changedRows(file: string, chapters?: ChapterKey[]): ChangedRow[] {
  const d = open(file)
  try {
    const rows = d
      .prepare(
        'SELECT c.chapter, b.id, c.title, c.text, b.title AS baseTitle, b.text AS baseText, b.updatedAt FROM chapters c JOIN base b USING (chapter) WHERE c.title IS NOT b.title OR c.text IS NOT b.text ORDER BY c.chapter',
      )
      .all() as unknown as ChangedRow[]
    if (!chapters) return rows
    const wanted = new Set(chapters)
    return rows.filter((r) => wanted.has(r.chapter))
  } finally {
    d.close()
  }
}

/** Застосований розділ стає новою базою чернетки */
export function rebase(
  file: string,
  chapter: ChapterKey,
  title: string,
  text: string,
  updatedAt: string,
) {
  const d = open(file)
  try {
    d.exec(BASE_UNLOCK)
    d.prepare('UPDATE base SET title = ?, text = ?, updatedAt = ? WHERE chapter = ?').run(
      title,
      text,
      updatedAt,
      chapter,
    )
    d.exec(BASE_LOCK)
    d.prepare('UPDATE chapters SET title = ?, text = ? WHERE chapter = ?').run(title, text, chapter)
  } finally {
    d.close()
  }
}
