import type { MongooseAdapter } from '@payloadcms/db-mongodb'
import type { CollectionConfig, Payload } from 'payload'
import { admins } from './access/admins'
import { hiddenUnlessRole } from './access/hidden'

/** Скільки зберігати записи: для денного ліміту потрібна лише поточна доба */
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000

export const AI_USAGE_SLUG = 'aiUsage'

/**
 * Витрати токенів ШІ-асистентом: один документ на кожен крок моделі (зокрема й адмінів — щоб
 * бачити реальну вартість). Пише лише route асистента через Local API (overrideAccess); денний
 * ліміт рахується сумою за сьогодні. Старі записи прибирає TTL-індекс на `expiresAt`.
 */
const AiUsage: CollectionConfig = {
  slug: AI_USAGE_SLUG,
  labels: {
    singular: { en: 'AI usage record', uk: 'Витрата ШІ' },
    plural: { en: 'AI usage', uk: 'Витрати ШІ' },
  },
  admin: {
    useAsTitle: 'model',
    defaultColumns: ['user', 'book', 'model', 'inputTokens', 'outputTokens', 'createdAt'],
    hidden: hiddenUnlessRole(['admin']),
  },
  access: {
    read: admins,
    create: () => false,
    update: () => false,
    delete: admins,
  },
  indexes: [{ fields: ['user', 'createdAt'] }],
  fields: [
    {
      name: 'user',
      type: 'relationship',
      relationTo: 'users',
      required: true,
      label: { en: 'User', uk: 'Користувач' },
    },
    {
      name: 'book',
      type: 'relationship',
      relationTo: 'books',
      label: { en: 'Book', uk: 'Книга' },
    },
    {
      name: 'model',
      type: 'text',
      required: true,
      label: { en: 'Model', uk: 'Модель' },
    },
    {
      type: 'row',
      fields: [
        {
          name: 'inputTokens',
          type: 'number',
          defaultValue: 0,
          label: { en: 'Input tokens', uk: 'Вхідні токени' },
          admin: { description: { en: 'Without cached', uk: 'Без кешованих' } },
        },
        {
          name: 'cachedTokens',
          type: 'number',
          defaultValue: 0,
          label: { en: 'Cached tokens', uk: 'Кешовані токени' },
        },
        {
          name: 'outputTokens',
          type: 'number',
          defaultValue: 0,
          label: { en: 'Output tokens', uk: 'Вихідні токени' },
        },
      ],
    },
    {
      name: 'expiresAt',
      type: 'date',
      // не required: інакше тип create вимагав би поле, хоча defaultValue його й так ставить
      defaultValue: () => new Date(Date.now() + RETENTION_MS).toISOString(),
      label: { en: 'Expires at', uk: 'Видалиться' },
      admin: { readOnly: true, date: { pickerAppearance: 'dayAndTime' } },
    },
  ],
}

/**
 * TTL-індекс: Mongo сам видаляє записи, щойно настає `expiresAt`. Конфіг поля TTL оголосити
 * не дає, тож створюємо в onInit. Ідемпотентний: Mongo повертає наявний індекс, якщо збігаються
 * ім'я, ключ і опції. Без нього старі записи просто лишаються — старт не валимо.
 */
export async function ensureAiUsageExpiryIndex(payload: Payload): Promise<void> {
  try {
    const model = (payload.db as MongooseAdapter).collections?.[AI_USAGE_SLUG]
    await model?.collection.createIndex(
      { expiresAt: 1 },
      { name: 'expiresAt_ttl', expireAfterSeconds: 0 },
    )
  } catch (error) {
    payload.logger.error({ err: error, msg: 'Не вдалося створити TTL-індекс витрат ШІ' })
  }
}

export default AiUsage
