import {
  convertToModelMessages,
  hasToolCall,
  stepCountIs,
  streamText,
  type ToolSet,
  type UIMessage,
} from 'ai'
import { createAnthropic } from '@ai-sdk/anthropic'
import { getPayload, type Payload } from 'payload'
import config from '@payload-config'
import { DEFAULT_AI_MODEL } from '@/collections/globals/AiSettings'
import type { AiSetting, User } from '@/payload-types'
import { ChatId } from './draft'
import { countedTokens, dailyLimitFor, recordUsage, tokensUsedToday } from './usage'

// Спільне для route handlers асистентів: вхід, налаштування, денний ліміт, одна відповідь на
// користувача водночас і стрімінг відповіді моделі.

const MAX_STEPS = 40

/** useChat показує тіло невдалої відповіді як помилку, тож помилки — простим текстом */
export const fail = (message: string, status: number) => new Response(message, { status })

export type AgentRequest<M extends UIMessage> = {
  payload: Payload
  user: User
  userId: string
  chatId: string
  settings: AiSetting
  body: { id?: string; messages: M[] } & Record<string, unknown>
  limit: number | null
  used: number
}

/** Перевіряє вхід, налаштування й ліміт. Повертає Response, якщо далі йти не можна */
export async function prepareAgent<M extends UIMessage>(
  req: Request,
): Promise<AgentRequest<M> | Response> {
  const payload = await getPayload({ config })
  const { user } = await payload.auth({ headers: req.headers })
  if (!user) return fail('Потрібно увійти', 401)

  const body = (await req.json()) as AgentRequest<M>['body']
  const chatId = ChatId.safeParse(body.id)
  if (!chatId.success) return fail('Розмова без коректного id', 400)

  const settings = await payload.findGlobal({ slug: 'ai-settings', depth: 0, overrideAccess: true })
  if (!settings.enabled) return fail('ШІ-асистента вимкнено в налаштуваннях', 403)
  if (!process.env.ANTHROPIC_API_KEY) return fail('Не задано ключ API (ANTHROPIC_API_KEY)', 500)

  const userId = String(user.id)
  const limit = dailyLimitFor(user, settings)
  const used = limit === null ? 0 : await tokensUsedToday(payload, userId)
  if (limit !== null && used >= limit) {
    return fail('Денний ліміт ШІ вичерпано — спробуйте завтра', 429)
  }
  return { payload, user, userId, chatId: chatId.data, settings, body, limit, used }
}

/** Одна відповідь на користувача водночас (прод — один процес) */
const active = new Set<string>()

export async function streamAgent<M extends UIMessage>(
  req: Request,
  ctx: AgentRequest<M>,
  args: { system: string; tools: ToolSet; bookId?: string },
): Promise<Response> {
  const { payload, userId, settings, limit } = ctx
  if (active.has(userId)) return fail('Асистент ще відповідає в іншій вкладці', 409)
  active.add(userId)
  const release = () => {
    active.delete(userId)
  }

  try {
    let used = ctx.used
    const model = settings.model || DEFAULT_AI_MODEL
    const result = streamText({
      model: createAnthropic()(model),
      system: args.system,
      // thinking-блоки попередніх ходів передаються назад без змін
      messages: await convertToModelMessages(ctx.body.messages, { tools: args.tools }),
      tools: args.tools,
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
        await recordUsage(payload, { userId, bookId: args.bookId, model, usage: step.usage })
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
