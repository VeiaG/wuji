import crypto from 'crypto'
import type { MongooseAdapter } from '@payloadcms/db-mongodb'
import type { Payload } from 'payload'

/**
 * Вхід за кодом для пристроїв, де незручно набирати пароль (OAuth Device Flow, RFC 8628).
 *
 * Пристрій отримує два коди: короткий показує людині, довгий секрет лишає собі. Людина
 * підтверджує короткий код на `/link`, де вона вже залогінена, а пристрій за секретом
 * забирає токен. Самого короткого коду для входу не досить.
 *
 * Запити живуть лічені хвилини й потрібні лише цим ендпоінтам, тож лежать в окремій
 * колекції Mongo, а не в колекції Payload: так їх немає в REST, адмінці й MCP.
 */

const COLLECTION = 'deviceLogins'
export const DEVICE_CODE_TTL_SECONDS = 10 * 60
/** Як часто пристрою варто питати про підтвердження */
export const DEVICE_POLL_INTERVAL_SECONDS = 5

const USER_CODE_LENGTH = 8
const MAX_CLIENT_NAME_LENGTH = 40
const DEFAULT_CLIENT_NAME = 'Невідомий пристрій'

type DeviceLogin = {
  /** sha256 секрету: з копії бази увійти не вийде */
  deviceCodeHash: string
  userCode: string
  clientName: string
  status: 'approved' | 'denied' | 'pending'
  userId?: string
  createdAt: Date
  expiresAt: Date
}

export type PendingDevice = { userCode: string; clientName: string }

const devices = (payload: Payload) =>
  (payload.db as unknown as MongooseAdapter).connection.collection<DeviceLogin>(COLLECTION)

const hash = (value: string) => crypto.createHash('sha256').update(value).digest('hex')

const isDuplicateKey = (error: unknown) => (error as { code?: unknown } | null)?.code === 11000

/** Лишає самі цифри; `null`, якщо це не схоже на код */
export const normalizeUserCode = (value: unknown): null | string => {
  if (typeof value !== 'string') return null
  const digits = value.replace(/\D/g, '')
  return digits.length === USER_CODE_LENGTH ? digits : null
}

export const formatUserCode = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`

/** Назву дає сам пристрій, тож довіряти їй не можна: прибираємо невидимі символи й зайву довжину */
const cleanClientName = (value: unknown): string => {
  if (typeof value !== 'string') return DEFAULT_CLIENT_NAME
  const name = value.replace(/\p{C}/gu, '').replace(/\s+/g, ' ').trim()
  return name.slice(0, MAX_CLIENT_NAME_LENGTH) || DEFAULT_CLIENT_NAME
}

/** Викликається в onInit. Унікальність коду тримає індекс, а старі запити прибирає TTL */
export async function ensureDeviceLoginIndexes(payload: Payload): Promise<void> {
  try {
    await devices(payload).createIndexes([
      { key: { deviceCodeHash: 1 }, unique: true },
      { key: { userCode: 1 }, unique: true },
      { key: { expiresAt: 1 }, expireAfterSeconds: 0 },
    ])
  } catch (error) {
    payload.logger.error({ err: error, msg: 'Не вдалося створити індекси входу за кодом' })
  }
}

export async function startDeviceLogin(payload: Payload, clientName: unknown) {
  const deviceCode = crypto.randomBytes(32).toString('base64url')
  const createdAt = new Date()

  for (let attempt = 0; ; attempt++) {
    const userCode = crypto
      .randomInt(10 ** USER_CODE_LENGTH)
      .toString()
      .padStart(USER_CODE_LENGTH, '0')
    try {
      await devices(payload).insertOne({
        deviceCodeHash: hash(deviceCode),
        userCode,
        clientName: cleanClientName(clientName),
        status: 'pending',
        createdAt,
        expiresAt: new Date(createdAt.getTime() + DEVICE_CODE_TTL_SECONDS * 1000),
      })
      return { deviceCode, userCode }
    } catch (error) {
      // такий короткий код саме зайнятий — беремо інший
      if (!isDuplicateKey(error) || attempt >= 4) throw error
    }
  }
}

// Невдалі спроби вгадати код, на користувача. У пам'яті процесу: контейнер один,
// а після перезапуску однаково доведеться вгадувати чужий код, що живе 10 хвилин
const MAX_FAILURES = 10
const failures = new Map<string, { count: number; resetAt: number }>()

const isBlocked = (userId: string): boolean => {
  const entry = failures.get(userId)
  if (!entry) return false
  if (entry.resetAt <= Date.now()) {
    failures.delete(userId)
    return false
  }
  return entry.count >= MAX_FAILURES
}

const recordFailure = (userId: string) => {
  const now = Date.now()
  for (const [key, entry] of failures) if (entry.resetAt <= now) failures.delete(key)
  const entry = failures.get(userId)
  if (entry) entry.count++
  else failures.set(userId, { count: 1, resetAt: now + DEVICE_CODE_TTL_SECONDS * 1000 })
}

export type DeviceLookup =
  | { ok: false; reason: 'blocked' | 'not_found' }
  | { ok: true; device: PendingDevice }

const NOT_FOUND: DeviceLookup = { ok: false, reason: 'not_found' }
const BLOCKED: DeviceLookup = { ok: false, reason: 'blocked' }

/** Пристрій, що чекає на підтвердження з цим кодом */
export async function findPendingDevice(
  payload: Payload,
  userId: string,
  rawCode: unknown,
): Promise<DeviceLookup> {
  if (isBlocked(userId)) return BLOCKED
  const userCode = normalizeUserCode(rawCode)
  if (!userCode) return NOT_FOUND

  const found = await devices(payload).findOne({
    userCode,
    status: 'pending',
    expiresAt: { $gt: new Date() },
  })
  if (!found) {
    recordFailure(userId)
    return NOT_FOUND
  }
  return { ok: true, device: { userCode, clientName: found.clientName } }
}

/** Рішення людини. Діє лише перше: умова `pending` і запис — одна атомарна операція */
export async function resolveDevice(
  payload: Payload,
  userId: string,
  rawCode: unknown,
  approve: boolean,
): Promise<DeviceLookup> {
  if (isBlocked(userId)) return BLOCKED
  const userCode = normalizeUserCode(rawCode)
  if (!userCode) return NOT_FOUND

  const updated = await devices(payload).findOneAndUpdate(
    { userCode, status: 'pending', expiresAt: { $gt: new Date() } },
    { $set: approve ? { status: 'approved', userId } : { status: 'denied' } },
  )
  if (!updated) {
    recordFailure(userId)
    return NOT_FOUND
  }
  return { ok: true, device: { userCode, clientName: updated.clientName } }
}

export type DeviceClaim =
  | { status: 'approved'; userId: string; clientName: string }
  | { status: 'denied' | 'expired' | 'pending' }

/** Пристрій питає за секретом. Після рішення запит видаляється, тож токен видається один раз */
export async function claimDevice(payload: Payload, deviceCode: string): Promise<DeviceClaim> {
  const active = { deviceCodeHash: hash(deviceCode), expiresAt: { $gt: new Date() } }

  const resolved = await devices(payload).findOneAndDelete({
    ...active,
    status: { $in: ['approved', 'denied'] },
  })
  if (resolved) {
    return resolved.status === 'approved' && resolved.userId
      ? { status: 'approved', userId: resolved.userId, clientName: resolved.clientName }
      : { status: 'denied' }
  }

  const pending = await devices(payload).findOne(active)
  return { status: pending ? 'pending' : 'expired' }
}
