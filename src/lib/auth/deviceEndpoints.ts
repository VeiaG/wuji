import {
  createAuthToken,
  type AuthenticatedUser,
  type Endpoint,
  type PayloadRequest,
} from 'payload'
import { getServerSideURL } from '@/lib/getURL'
import {
  claimDevice,
  DEVICE_CODE_TTL_SECONDS,
  DEVICE_POLL_INTERVAL_SECONDS,
  findPendingDevice,
  formatUserCode,
  resolveDevice,
  startDeviceLogin,
  type DeviceLookup,
} from './deviceLogin'

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

const readBody = async (req: PayloadRequest): Promise<Record<string, unknown>> => {
  const body: unknown = await req.json?.().catch(() => null)
  return body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
}

const lookupResponse = (result: DeviceLookup) => {
  if (result.ok) return json({ client_name: result.device.clientName })
  return result.reason === 'blocked'
    ? json({ error: 'Забагато спроб. Зачекайте 10 хвилин.' }, 429)
    : json({ error: 'Код не знайдено або він уже не діє. Отримайте новий на пристрої.' }, 404)
}

const unauthorized = () => json({ error: 'Спершу увійдіть в акаунт' }, 401)

/**
 * POST /api/users/device/start  { client_name? }
 * Пристрій просить коди. Назви полів і помилок — як у RFC 8628, але тіло запиту в JSON.
 */
const deviceStart: Endpoint = {
  path: '/device/start',
  method: 'post',
  handler: async (req) => {
    const { client_name: clientName } = await readBody(req)
    const { deviceCode, userCode } = await startDeviceLogin(req.payload, clientName)
    const verificationUri = `${getServerSideURL().replace(/\/$/, '')}/link`
    const formatted = formatUserCode(userCode)

    return json({
      device_code: deviceCode,
      user_code: formatted,
      verification_uri: verificationUri,
      // це посилання показувати як QR
      verification_uri_complete: `${verificationUri}?code=${formatted}`,
      expires_in: DEVICE_CODE_TTL_SECONDS,
      interval: DEVICE_POLL_INTERVAL_SECONDS,
    })
  },
}

/** POST /api/users/device/lookup  { user_code } — хто просить доступ (для сторінки /link) */
const deviceLookup: Endpoint = {
  path: '/device/lookup',
  method: 'post',
  handler: async (req) => {
    if (!req.user) return unauthorized()
    const { user_code: userCode } = await readBody(req)
    return lookupResponse(await findPendingDevice(req.payload, String(req.user.id), userCode))
  },
}

/** POST /api/users/device/resolve  { user_code, approve } — рішення людини */
const deviceResolve: Endpoint = {
  path: '/device/resolve',
  method: 'post',
  handler: async (req) => {
    if (!req.user) return unauthorized()
    const { user_code: userCode, approve } = await readBody(req)
    if (typeof approve !== 'boolean')
      return json({ error: 'Очікується { user_code, approve }' }, 400)
    return lookupResponse(await resolveDevice(req.payload, String(req.user.id), userCode, approve))
  },
}

/**
 * POST /api/users/device/token  { device_code }
 * Поки немає рішення — 400 `authorization_pending`. Після підтвердження — `{ token, exp, user }`,
 * як у звичайному вході. Токен слати в `Authorization: JWT <token>`, подовжувати через
 * `/api/users/refresh-token`.
 */
const deviceToken: Endpoint = {
  path: '/device/token',
  method: 'post',
  handler: async (req) => {
    const { payload } = req
    const { device_code: deviceCode } = await readBody(req)
    if (typeof deviceCode !== 'string' || !deviceCode)
      return json({ error: 'invalid_request' }, 400)

    const claim = await claimDevice(payload, deviceCode)
    if (claim.status === 'pending') return json({ error: 'authorization_pending' }, 400)
    if (claim.status === 'denied') return json({ error: 'access_denied' }, 400)
    if (claim.status !== 'approved') return json({ error: 'expired_token' }, 400)

    // Сирий документ, а не payload.findByID: createAuthToken записує користувача назад
    // цілим, тож поля не мають бути ані популяризовані, ані обрізані доступом
    const user = await payload.db.findOne<AuthenticatedUser>({
      collection: 'users',
      where: { id: { equals: claim.userId } },
      req,
    })
    if (!user?.email) return json({ error: 'access_denied' }, 400)

    const { exp, token } = await createAuthToken({
      type: 'device',
      collectionConfig: payload.collections.users.config,
      email: user.email,
      label: claim.clientName,
      req,
      user,
    })

    return json({
      token,
      exp,
      user: { id: user.id, email: user.email, nickname: user.nickname },
    })
  },
}

export const deviceEndpoints: Endpoint[] = [deviceStart, deviceLookup, deviceResolve, deviceToken]
