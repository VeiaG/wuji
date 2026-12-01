import type { AdminViewServerProps } from 'payload'
import { formatAdminURL } from 'payload/shared'
import { redirect } from 'next/navigation'
import { DefaultTemplate } from '@payloadcms/ui/rsc'
import { Banner, Gutter } from '@payloadcms/ui'
import { checkRole } from '@/collections/access/checkRole'
import { ComplaintAssistantClient } from './ComplaintAssistant.client'

const PATH = '/complaint-assistant'

// Розбір скарг з ШІ: /admin/complaint-assistant[?complaint=<id>]. Лише для адмінів.
export const ComplaintAssistant = async ({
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
  if (!permissions.canAccessAdmin || !checkRole(['admin'], req.user)) {
    redirect(formatAdminURL({ adminRoute, path: payload.config.admin.routes.unauthorized }))
  }

  const settings = await payload.findGlobal({ slug: 'ai-settings', depth: 0, overrideAccess: true })
  const unavailable = !settings.enabled
    ? 'ШІ-асистента вимкнено. Увімкніть його в «Налаштуваннях ШІ».'
    : !process.env.ANTHROPIC_API_KEY
      ? 'Не задано ключ API: додайте ANTHROPIC_API_KEY у змінні середовища.'
      : null

  const complaint = typeof searchParams?.complaint === 'string' ? searchParams.complaint : null
  const initialText =
    complaint && /^[\w-]{1,64}$/.test(complaint) ? `Розбери скаргу ${complaint}` : undefined

  return (
    <DefaultTemplate
      i18n={req.i18n}
      locale={initPageResult.locale}
      params={params}
      payload={payload}
      permissions={permissions}
      searchParams={searchParams}
      user={req.user}
      req={req}
      visibleEntities={initPageResult.visibleEntities}
      viewActions={viewActions}
    >
      {unavailable ? (
        <Gutter>
          <Banner type="warning">{unavailable}</Banner>
        </Gutter>
      ) : (
        // адміни без денного ліміту
        <ComplaintAssistantClient initialText={initialText} />
      )}
    </DefaultTemplate>
  )
}
