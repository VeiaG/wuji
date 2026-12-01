import { CollectionConfig } from 'payload'
import { admins } from './access/admins'
import { hiddenUnlessRole } from './access/hidden'

/**
 * Витрати токенів ШІ-асистентом: один документ на кожен крок моделі. Пише лише route
 * асистента через Local API (overrideAccess); денний ліміт рахується сумою за сьогодні.
 */
const AiUsage: CollectionConfig = {
  slug: 'aiUsage',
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
  ],
}

export default AiUsage
