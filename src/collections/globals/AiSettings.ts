import { GlobalConfig } from 'payload'
import { admins } from '../access/admins'
import { hiddenUnlessRole } from '../access/hidden'

export const DEFAULT_AI_MODEL = 'claude-haiku-5-5'

/**
 * Глобал «Налаштування ШІ» — модель і ліміти ШІ-асистента правок у розділах
 * (/admin/chapter-assistant). Лише для адмінів: і читання, і зміна. Ключ API — у env
 * (`ANTHROPIC_API_KEY`), тут його немає.
 */
const AiSettings: GlobalConfig = {
  slug: 'ai-settings',
  label: {
    en: 'AI Settings',
    uk: 'Налаштування ШІ',
  },
  admin: {
    hidden: hiddenUnlessRole(['admin']),
  },
  access: {
    read: admins,
    update: admins,
  },
  fields: [
    {
      name: 'enabled',
      type: 'checkbox',
      defaultValue: false,
      label: {
        en: 'Enable the chapter assistant',
        uk: 'Увімкнути ШІ-асистента',
      },
    },
    {
      type: 'row',
      fields: [
        {
          name: 'model',
          type: 'text',
          required: true,
          defaultValue: DEFAULT_AI_MODEL,
          label: {
            en: 'Model',
            uk: 'Модель',
          },
          admin: {
            description: {
              en: 'Anthropic model id, e.g. claude-haiku-5-5 or claude-sonnet-5-5.',
              uk: 'Ідентифікатор моделі Anthropic, напр. claude-haiku-5-5 або claude-sonnet-5-5.',
            },
          },
        },
        {
          name: 'effort',
          type: 'select',
          required: true,
          defaultValue: 'medium',
          options: [
            { label: 'low', value: 'low' },
            { label: 'medium', value: 'medium' },
            { label: 'high', value: 'high' },
            { label: 'xhigh', value: 'xhigh' },
          ],
          label: {
            en: 'Effort',
            uk: 'Зусилля (effort)',
          },
          admin: {
            description: {
              en: 'How much the model thinks: higher is more careful and more expensive.',
              uk: 'Наскільки ретельно модель думає: вище — уважніше й дорожче.',
            },
          },
        },
      ],
    },
    {
      name: 'dailyTokenLimit',
      type: 'group',
      label: {
        en: 'Daily token limit',
        uk: 'Денний ліміт токенів',
      },
      admin: {
        description: {
          en: 'Input + output tokens per user per day (Kyiv time). Empty — no limit. Admins are never limited.',
          uk: 'Вхідні + вихідні токени на користувача за день (за Києвом). Порожньо — без ліміту. На адмінів ліміт не діє.',
        },
      },
      fields: [
        {
          type: 'row',
          fields: [
            {
              name: 'editor',
              type: 'number',
              min: 0,
              label: { en: 'Editor', uk: 'Редактор' },
            },
            {
              name: 'writer',
              type: 'number',
              min: 0,
              label: { en: 'Writer', uk: 'Письменник' },
            },
          ],
        },
      ],
    },
  ],
}

export default AiSettings
