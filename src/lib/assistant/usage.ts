import type { LanguageModelUsage } from 'ai'
import type { Payload } from 'payload'
import { checkRole } from '@/collections/access/checkRole'
import type { AiSetting, User } from '@/payload-types'

const TIME_ZONE = 'Europe/Kyiv'

/** Початок поточної доби за Києвом (UTC-момент) */
export function kyivDayStart(now = new Date()): Date {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: TIME_ZONE,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  )
  // скільки минуло від київської опівночі — віднімаємо від поточного моменту
  const sinceMidnight =
    (Number(parts.hour) * 3600 + Number(parts.minute) * 60 + Number(parts.second)) * 1000 +
    now.getMilliseconds()
  return new Date(now.getTime() - sinceMidnight)
}

/**
 * Денний ліміт токенів користувача: `null` — без ліміту. Адміни без ліміту завжди; з кількох
 * ролей береться найщедріша (роль без заданого ліміту = без ліміту).
 */
export function dailyLimitFor(user: User, settings: AiSetting): number | null {
  if (checkRole(['admin'], user)) return null
  const limits: (number | null)[] = []
  if (checkRole(['editor'], user)) limits.push(settings.dailyTokenLimit?.editor ?? null)
  if (checkRole(['writer'], user)) limits.push(settings.dailyTokenLimit?.writer ?? null)
  // view доступна лише тим, хто має update-доступ до книги, тож інших ролей тут не буває;
  // про всяк випадок — без ролі ліміт нульовий
  if (limits.length === 0) return 0
  if (limits.some((l) => l === null)) return null
  return Math.max(...(limits as number[]))
}

/**
 * Скільки токенів користувач витратив сьогодні. Рахуємо некешовані вхідні + вихідні:
 * кешовані читання коштують ~10% ціни, і з ними ліміт швидко «з'їдала» б сама історія чату.
 */
export async function tokensUsedToday(payload: Payload, userId: string): Promise<number> {
  const res = await payload.find({
    overrideAccess: true,
    collection: 'aiUsage',
    where: {
      and: [
        { user: { equals: userId } },
        { createdAt: { greater_than_equal: kyivDayStart().toISOString() } },
      ],
    },
    select: { inputTokens: true, outputTokens: true },
    limit: 0,
    pagination: false,
    depth: 0,
  })
  return res.docs.reduce((sum, d) => sum + (d.inputTokens ?? 0) + (d.outputTokens ?? 0), 0)
}

/** Токени кроку, що йдуть у ліміт (див. tokensUsedToday) */
export function countedTokens(usage: LanguageModelUsage): number {
  return billableInput(usage) + (usage.outputTokens ?? 0)
}

function billableInput(usage: LanguageModelUsage): number {
  const cached = usage.inputTokenDetails?.cacheReadTokens ?? 0
  return Math.max(0, (usage.inputTokens ?? 0) - cached)
}

export async function recordUsage(
  payload: Payload,
  args: { userId: string; bookId?: string; model: string; usage: LanguageModelUsage },
) {
  const { usage } = args
  await payload.create({
    overrideAccess: true,
    collection: 'aiUsage',
    data: {
      user: args.userId,
      book: args.bookId,
      model: args.model,
      inputTokens: billableInput(usage),
      cachedTokens: usage.inputTokenDetails?.cacheReadTokens ?? 0,
      outputTokens: usage.outputTokens ?? 0,
    },
  })
}
