import {
  convertToModelMessages,
  hasToolCall,
  stepCountIs,
  streamText,
  tool,
  type InferUITools,
  type UIMessage,
} from 'ai'
import { createAnthropic } from '@ai-sdk/anthropic'
import { getPayload } from 'payload'
import config from '@payload-config'
import { z } from 'zod'
import {
  ChatId,
  EditInput,
  SQL_TABLE,
  SqlInput,
  draftRows,
  editDraft,
  ensureDraft,
  revertDraft,
  runSql,
} from '@/lib/assistant/draft'
import { ReadInput, SearchInput, readChapter, search } from '@/lib/assistant/search'
import { countedTokens, dailyLimitFor, recordUsage, tokensUsedToday } from '@/lib/assistant/usage'
import { resolveEditableBook } from '@/lib/updateAccess'
import { DEFAULT_AI_MODEL } from '@/collections/globals/AiSettings'

// Статичний сегмент має пріоритет над catch-all `api/[...slug]` Payload
export const dynamic = 'force-dynamic'
export const maxDuration = 300

const MAX_STEPS = 40

const ShowInput = z.object({
  summary: z
    .string()
    .describe(
      'For the user: what changed in the draft, with counts, and anything they should look at closely',
    ),
})
const RevertInput = z.object({
  chapters: z
    .array(z.number().int())
    .optional()
    .describe('Chapters to put back as they were; all changed chapters when left out'),
})

function makeTools(draft: () => Promise<string>) {
  return {
    search_chapters: tool({
      description:
        'Searches the chapters of the draft, titles and text. Returns hits with context, every distinct matched form with its count, and the chapters.',
      inputSchema: SearchInput,
      execute: async (input) => search(draftRows(await draft(), input), input),
    }),
    read_chapter: tool({
      description: "Reads part of a chapter's text as it is in the draft.",
      inputSchema: ReadInput,
      execute: async (input) =>
        readChapter(draftRows(await draft(), { only: input.chapter })[0], input),
    }),
    sql: tool({
      description: `Runs one SQLite statement on the draft: SELECT to find chapters by any condition at once, UPDATE chapters SET title/text to change many chapters in one go. Table: ${SQL_TABLE}. A SELECT returns at most 300 rows, long values cut.`,
      inputSchema: SqlInput,
      execute: async (input) => runSql(await draft(), input),
    }),
    edit_chapters: tool({
      description:
        "Literal edits in the draft: each replaces every occurrence of `find` in one chapter's title or text. For changes that need a different word form in each sentence.",
      inputSchema: EditInput,
      execute: async ({ edits }) => editDraft(await draft(), edits),
    }),
    revert_chapters: tool({
      description: 'Undoes your changes in the draft: puts chapters back as they were.',
      inputSchema: RevertInput,
      execute: async ({ chapters }) => revertDraft(await draft(), chapters),
    }),
    show_changes: tool({
      description:
        "Shows the user every change in the draft to review and apply. Call it when the task is done (or a large part of it), then stop: the user's answer comes as the next message.",
      inputSchema: ShowInput,
      execute: async ({ summary }) => ({ summary }),
    }),
  }
}

export type AssistantMessage = UIMessage<unknown, never, InferUITools<ReturnType<typeof makeTools>>>

// Нічого тут не може змінюватися в межах розмови: Anthropic прив'язує thinking-блоки до system.
// Зміна книги в інтерфейсі починає нову розмову.
const system = (
  title: string,
) => `You help edit the Ukrainian translation of the web novel "${title}". The user asks for changes across chapters, most often to replace an old translation of a name or term with a new one, or to clean up chapter titles and text.

You work on a draft: a copy of the novel's chapters made for this conversation. Every tool reads and changes the draft; the real chapters change only when the user reviews the draft and applies it.

How to work:
- Chapter text is Markdown. Keep the markup intact: **bold**, *italics*, list markers, blank lines between paragraphs. Change only words.
- Search before you change. A name appears in many grammatical forms (cases, number, adjective forms) and in older variants; search by stems with a regex (unicode mode, e.g. "Тяньлан\\p{L}*") and look at the "forms" of the result to see every spelling.
- sql finds chapters by conditions a text search cannot express, all at once (titles still in Latin script: WHERE latin_share(title) > 0.5; a title repeated as the first line of the text), and changes many chapters with one UPDATE when the change is the same everywhere, e.g. UPDATE chapters SET text = rest_lines(text) WHERE first_line(text) = title. Look with a SELECT before an UPDATE, and check the result after it.
- edit_chapters makes literal edits: "find" must be the exact current text (copy it from a search hit's "match" or from the chapter), "replace" is the new text in the right grammatical form for that sentence. Include neighbouring words in "find" when the form depends on them or when a bare word would hit unrelated places, and fix agreement of nearby words (adjectives, verbs, pronouns) if the new term has another gender or number. Edits that come back with an error changed nothing; fix them.
- Only change what the user asked for; leave everything else exactly as it is. A change that went wrong: revert_chapters, then do it again.
- Work through the whole task, then call show_changes once and stop. The user reviews the changes, applies or discards them chapter by chapter, and the next message tells you what happened. Applied chapters are saved; discarded ones are back as they were in the draft.
- Talk to the user in the language they write in (usually Ukrainian). Be brief: say what you found (counts, forms) and what you changed.`

/** Одна відповідь на користувача водночас (прод — один процес) */
const active = new Set<string>()

// useChat показує тіло невдалої відповіді як помилку, тож помилки — простим текстом
const fail = (message: string, status: number) => new Response(message, { status })

export async function POST(req: Request) {
  const payload = await getPayload({ config })
  const { user } = await payload.auth({ headers: req.headers })
  if (!user) return fail('Потрібно увійти', 401)

  const body = (await req.json()) as { id?: string; bookId?: string; messages: AssistantMessage[] }
  const chatId = ChatId.safeParse(body.id)
  if (!chatId.success) return fail('Розмова без коректного id', 400)

  const resolved = await resolveEditableBook(payload, user, body.bookId ?? '')
  if (!resolved.ok) return fail(resolved.error, 403)
  const { book, chaptersWhere } = resolved

  const settings = await payload.findGlobal({ slug: 'ai-settings', depth: 0, overrideAccess: true })
  if (!settings.enabled) return fail('ШІ-асистента вимкнено в налаштуваннях', 403)
  if (!process.env.ANTHROPIC_API_KEY) return fail('Не задано ключ API (ANTHROPIC_API_KEY)', 500)

  const userId = String(user.id)
  const limit = dailyLimitFor(user, settings)
  let used = limit === null ? 0 : await tokensUsedToday(payload, userId)
  if (limit !== null && used >= limit) {
    return fail('Денний ліміт ШІ вичерпано — спробуйте завтра', 429)
  }

  if (active.has(userId)) return fail('Асистент ще відповідає в іншій вкладці', 409)
  active.add(userId)
  const release = () => {
    active.delete(userId)
  }

  try {
    const key = { userId, bookId: book.id, chatId: chatId.data }
    let draft: Promise<string> | undefined
    const tools = makeTools(() => (draft ??= ensureDraft(payload, key, chaptersWhere)))
    const model = settings.model || DEFAULT_AI_MODEL

    const result = streamText({
      model: createAnthropic()(model),
      system: system(book.title),
      // thinking-блоки попередніх ходів передаються назад без змін
      messages: await convertToModelMessages(body.messages, { tools }),
      tools,
      maxOutputTokens: 32_000,
      providerOptions: {
        anthropic: {
          effort: settings.effort,
          thinking: { type: 'adaptive' },
          cacheControl: { type: 'ephemeral' },
        },
      },
      stopWhen: [
        stepCountIs(MAX_STEPS),
        hasToolCall('show_changes'),
        // бюджет рахується після кожного кроку, тож перевищення — щонайбільше один крок
        () => limit !== null && used >= limit,
      ],
      abortSignal: req.signal,
      onStepFinish: async (step) => {
        used += countedTokens(step.usage)
        await recordUsage(payload, { userId, bookId: book.id, model, usage: step.usage })
      },
      onFinish: release,
      onAbort: release,
      onError: release,
    })
    return result.toUIMessageStreamResponse({
      onError: (error) => (error instanceof Error ? error.message : String(error)),
    })
  } catch (error) {
    release()
    return fail(error instanceof Error ? error.message : String(error), 500)
  }
}
