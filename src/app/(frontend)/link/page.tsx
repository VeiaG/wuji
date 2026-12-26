import type { Metadata } from 'next'
import { headers as getHeaders } from 'next/headers'
import { redirect } from 'next/navigation'
import { getPayload } from 'payload'
import config from '@payload-config'
import { Tile } from '@/components/bento'
import { DeviceLinkForm } from '@/components/device-link-form'
import { findPendingDevice, formatUserCode, normalizeUserCode } from '@/lib/auth/deviceLogin'

export const metadata: Metadata = {
  title: 'Вхід на пристрої',
  robots: { index: false },
}

export default async function LinkPage({
  searchParams,
}: {
  searchParams: Promise<{ code?: string | string[] }>
}) {
  const [{ code: rawCode }, headers, payload] = await Promise.all([
    searchParams,
    getHeaders(),
    getPayload({ config }),
  ])
  const code = normalizeUserCode(rawCode)
  const { user } = await payload.auth({ headers })

  if (!user) {
    const target = code ? `/link?code=${formatUserCode(code)}` : '/link'
    redirect(`/login?redirect=${encodeURIComponent(target)}`)
  }

  const lookup = code ? await findPendingDevice(payload, String(user.id), code) : null

  return (
    <div className="container-page pb-10 pt-6 md:pt-14">
      <Tile className="mx-auto w-full max-w-[440px] p-7 md:p-9">
        <DeviceLinkForm
          account={user.nickname}
          initialCode={code ? formatUserCode(code) : ''}
          initialDevice={lookup?.ok ? lookup.device.clientName : null}
          initialError={
            lookup && !lookup.ok
              ? lookup.reason === 'blocked'
                ? 'Забагато спроб. Зачекайте 10 хвилин.'
                : 'Код не знайдено або він уже не діє. Отримайте новий на пристрої.'
              : null
          }
        />
      </Tile>
    </div>
  )
}
