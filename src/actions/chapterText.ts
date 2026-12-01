'use server'

import { createPayloadRequest, getPayload } from 'payload'
import config from '@payload-config'
import { headers as getHeaders } from 'next/headers'
import type { SerializedEditorState } from '@payloadcms/richtext-lexical/lexical'
import {
  convertLexicalToMarkdown,
  convertMarkdownToLexical,
  editorConfigFactory,
} from '@payloadcms/richtext-lexical'
import { withUpdateAccess } from '@/lib/updateAccess'
import { buildRegex, makeSnippet, replaceAll, type Snippet } from '@/lib/textReplace'
import type { BookChapter } from '@/payload-types'

// Обмеження на довжину regex-патерну, щоб уникнути дорогих/небезпечних виразів
// (catastrophic backtracking) при синхронній заміні по всьому тексту розділів.
const MAX_REGEX_PATTERN_LENGTH = 500
// Скільки збігів одного розділу показувати в попередньому перегляді
const MAX_PREVIEWS_PER_CHAPTER = 20
// Для скількох розділів віддавати фрагменти: решта — лише лічильники, щоб не роздувати
// відповідь і не вішати адмінку рендером тисяч diff-ів
const MAX_PREVIEW_CHAPTERS = 250

export type ChapterTextInput = {
  /** id книги, в розділах якої виконується заміна */
  bookId: string
  /** що шукати */
  find: string
  /** на що замінювати (порожній рядок = видалення) */
  replace: string
  /** інтерпретувати `find` як регулярний вираз */
  useRegex?: boolean
  /** враховувати регістр */
  caseSensitive?: boolean
  /**
   * Підлаштовувати регістр заміни під знайдений текст: «слово» → «заміна»,
   * «Слово» → «Заміна», «СЛОВО» → «ЗАМІНА». Має сенс лише коли регістр
   * не враховується, інакше ігнорується.
   */
  preserveCase?: boolean
  /** true — лише попередній перегляд, зміни не зберігаються */
  dryRun: boolean
}

export type MatchPreview = {
  before: Snippet
  /** той самий фрагмент після заміни */
  after: Snippet
}

export type ChapterTextResult = {
  id: string
  title: string
  /** кількість збігів у розділі */
  count: number
  /** перші MAX_PREVIEWS_PER_CHAPTER збігів; порожньо для розділів понад MAX_PREVIEW_CHAPTERS */
  previews: MatchPreview[]
}

export type ChapterTextResponse =
  | {
      ok: true
      dryRun: boolean
      chapters: ChapterTextResult[]
      totalMatches: number
      changedChapters: number
    }
  | { ok: false; error: string }

/**
 * Глобальна заміна по тексту всіх розділів книги.
 *
 * Кожен розділ конвертуємо Lexical -> Markdown і замінюємо по markdown
 * регулярним виразом або буквально; при збереженні конвертуємо Markdown -> Lexical назад.
 * Зручно для видалення артефактів перекладу простою заміною на порожній рядок.
 *
 * Round-trip через markdown може бути неточним для складного форматування, тому
 * спершу завжди варто виконати `dryRun` (попередній перегляд), і лише потім зберігати.
 *
 * Доступ — правила `access.update` колекцій books і bookChapters: працюємо лише з
 * розділами, які користувач і так міг би зберегти в адмінці.
 */
export async function chapterText(input: ChapterTextInput): Promise<ChapterTextResponse> {
  const { bookId, find, useRegex = false, caseSensitive = false, dryRun } = input
  const replace = input.replace ?? ''
  // При врахуванні регістру збіг завжди має той самий регістр, що й запит,
  // тож підлаштовувати нічого — режим ігноруємо.
  const preserveCase = !caseSensitive && Boolean(input.preserveCase)

  if (!bookId) return { ok: false, error: 'Не вибрано книгу' }
  if (!find) return { ok: false, error: 'Поле «Знайти» не може бути порожнім' }
  if (useRegex && find.length > MAX_REGEX_PATTERN_LENGTH) {
    return {
      ok: false,
      error: `Регулярний вираз задовгий (максимум ${MAX_REGEX_PATTERN_LENGTH} символів)`,
    }
  }

  const payload = await getPayload({ config })
  const { user } = await payload.auth({ headers: await getHeaders() })
  if (!user) return { ok: false, error: 'Потрібно увійти' }
  const req = await createPayloadRequest({ payload, user })

  const bookWhere = await withUpdateAccess(req, 'books', { id: { equals: bookId } })
  const book = bookWhere
    ? (
        await payload.find({
          collection: 'books',
          where: bookWhere,
          limit: 1,
          depth: 0,
          select: { title: true },
          req,
        })
      ).docs[0]
    : undefined
  if (!book) return { ok: false, error: 'Книгу не знайдено або немає доступу до її редагування' }

  const chaptersWhere = await withUpdateAccess(req, 'bookChapters', { book: { equals: book.id } })
  if (!chaptersWhere) return { ok: false, error: 'Немає доступу до редагування розділів' }

  let regex: RegExp
  try {
    regex = buildRegex(find, useRegex, caseSensitive)
  } catch {
    return { ok: false, error: 'Некоректний регулярний вираз' }
  }

  const editorConfig = await editorConfigFactory.default({ config: payload.config })

  // update-access уже вбудовано в where; Local API за замовчуванням не накладає read-access
  const chaptersRes = await payload.find({
    collection: 'bookChapters',
    where: chaptersWhere,
    select: { title: true, content: true },
    sort: '_bookChapters_chapters_order',
    limit: 0,
    depth: 0,
    req,
  })

  const results: ChapterTextResult[] = []
  let totalMatches = 0

  for (const chapter of chaptersRes.docs) {
    let markdown: string
    try {
      markdown = convertLexicalToMarkdown({
        data: chapter.content as SerializedEditorState,
        editorConfig,
      })
    } catch (error) {
      payload.logger.error({
        err: error,
        msg: `chapterText: не вдалося конвертувати ${chapter.id}`,
      })
      continue
    }

    const outcome = replaceAll(markdown, regex, replace, {
      useRegex,
      preserveCase,
      maxPositions: results.length < MAX_PREVIEW_CHAPTERS ? MAX_PREVIEWS_PER_CHAPTER : 0,
    })
    const { count } = outcome
    if (count === 0) continue

    if (!dryRun) {
      const lexicalJSON = convertMarkdownToLexical({ editorConfig, markdown: outcome.text })
      // Останній рубіж: update сам ще раз перевіряє access для цього користувача
      await payload.update({
        collection: 'bookChapters',
        id: chapter.id,
        data: { content: lexicalJSON as unknown as BookChapter['content'] },
        overrideAccess: false,
        req,
        context: { skipRecountingChapters: true },
      })
    }

    const previews = outcome.positions.map((p) => ({
      before: makeSnippet(markdown, p.index, p.length),
      after: makeSnippet(outcome.text, p.newIndex, p.newLength),
    }))

    totalMatches += count
    results.push({ id: String(chapter.id), title: chapter.title, count, previews })
  }

  return {
    ok: true,
    dryRun,
    chapters: results,
    totalMatches,
    changedChapters: results.length,
  }
}
