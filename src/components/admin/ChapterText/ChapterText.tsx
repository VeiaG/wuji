import type { AdminViewServerProps } from 'payload'
import { formatAdminURL } from 'payload/shared'
import { redirect } from 'next/navigation'
import { DefaultTemplate } from '@payloadcms/ui/rsc'
import { Banner, Gutter } from '@payloadcms/ui'
import { getUpdateWhere } from '@/lib/updateAccess'
import { ChapterTextClient } from './ChapterText.client'

export const CHAPTER_TEXT_PATH = '/chapter-text'

// Пошук і глобальна заміна по тексту розділів книги: /admin/chapter-text?book=<id>
export const ChapterText = async ({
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
      `${formatAdminURL({ adminRoute, path: payload.config.admin.routes.login })}?redirect=${encodeURIComponent(CHAPTER_TEXT_PATH)}`,
    )
  }
  if (!permissions.canAccessAdmin) {
    redirect(formatAdminURL({ adminRoute, path: payload.config.admin.routes.unauthorized }))
  }

  // Лише книги, які користувач може редагувати — за правилами access.update колекції
  const booksWhere = await getUpdateWhere(payload, req.user, 'books')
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
          req,
        })
      ).docs.map((b) => ({ value: String(b.id), label: b.title }))
    : []

  const requested = typeof searchParams?.book === 'string' ? searchParams.book : null
  const initialBookId = books.some((b) => b.value === requested) ? requested : null

  return (
    <DefaultTemplate
      i18n={req.i18n}
      locale={initPageResult.locale}
      params={params}
      payload={payload}
      permissions={permissions}
      searchParams={searchParams}
      user={req.user || undefined}
      req={req}
      visibleEntities={initPageResult.visibleEntities}
      viewActions={viewActions}
    >
      {books.length > 0 ? (
        <ChapterTextClient books={books} initialBookId={initialBookId} />
      ) : (
        <Gutter>
          <Banner type="warning">Немає книг, які ви можете редагувати.</Banner>
        </Gutter>
      )}
    </DefaultTemplate>
  )
}
