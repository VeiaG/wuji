import type { AdminViewServerProps } from 'payload'
import { formatAdminURL } from 'payload/shared'
import { redirect } from 'next/navigation'
import { DefaultTemplate } from '@payloadcms/ui/rsc'
import { Banner, Gutter } from '@payloadcms/ui'
import { getUpdateWhere } from '@/lib/updateAccess'
import { checkRole } from '@/collections/access/checkRole'
import { dailyLimitFor, tokensUsedToday } from '@/lib/assistant/usage'
import { ChapterAssistantClient } from './ChapterAssistant.client'

const PATH = '/chapter-assistant'

// ШІ-асистент правок у розділах книги: /admin/chapter-assistant?book=<id>
export const ChapterAssistant = async ({
  initPageResult,
  params,
  searchParams,
  viewActions,
}: AdminViewServerProps) => {
  const { req, permissions } = initPageResult
  const { payload } = req
  const adminRoute = payload.config.routes.admin

  // Кастомні view Payload не закриває перевіркою canAccessAdmin — робимо це самі
  if (!req.user) {
    redirect(
      `${formatAdminURL({ adminRoute, path: payload.config.admin.routes.login })}?redirect=${encodeURIComponent(PATH)}`,
    )
  }
  if (!permissions.canAccessAdmin) {
    redirect(formatAdminURL({ adminRoute, path: payload.config.admin.routes.unauthorized }))
  }
  const user = req.user

  const settings = await payload.findGlobal({ slug: 'ai-settings', depth: 0, overrideAccess: true })
  const isAdmin = checkRole(['admin'], user)
  let unavailable: string | null = null
  if (!settings.enabled) {
    unavailable = isAdmin
      ? 'ШІ-асистента вимкнено. Увімкніть його в «Налаштуваннях ШІ».'
      : 'ШІ-асистента поки вимкнено.'
  } else if (!process.env.ANTHROPIC_API_KEY) {
    unavailable = isAdmin
      ? 'Не задано ключ API: додайте ANTHROPIC_API_KEY у змінні середовища.'
      : 'ШІ-асистент поки недоступний.'
  }

  // Лише книги, які користувач може редагувати — за правилами access.update колекції
  const booksWhere = unavailable ? null : await getUpdateWhere(payload, user, 'books')
  const books = booksWhere
    ? (
        await payload.find({
          overrideAccess: true,
          collection: 'books',
          where: booksWhere,
          select: { title: true },
          sort: 'title',
          limit: 0,
          pagination: false,
          depth: 0,
        })
      ).docs.map((b) => ({ value: String(b.id), label: b.title }))
    : []

  const requested = typeof searchParams?.book === 'string' ? searchParams.book : null
  const initialBookId = books.some((b) => b.value === requested) ? requested : null

  const limit = dailyLimitFor(user, settings)
  const used = limit === null ? 0 : await tokensUsedToday(payload, String(user.id))

  return (
    <DefaultTemplate
      i18n={req.i18n}
      locale={initPageResult.locale}
      params={params}
      payload={payload}
      permissions={permissions}
      searchParams={searchParams}
      user={user}
      req={req}
      visibleEntities={initPageResult.visibleEntities}
      viewActions={viewActions}
    >
      {unavailable ? (
        <Gutter>
          <Banner type="warning">{unavailable}</Banner>
        </Gutter>
      ) : books.length > 0 ? (
        <ChapterAssistantClient
          books={books}
          initialBookId={initialBookId}
          initialUsage={{ used, limit }}
        />
      ) : (
        <Gutter>
          <Banner type="warning">Немає книг, які ви можете редагувати.</Banner>
        </Gutter>
      )}
    </DefaultTemplate>
  )
}
