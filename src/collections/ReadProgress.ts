import type { CollectionConfig } from 'payload'
import adminsAndUserByField from './access/adminsAndUserByField'
import { hiddenUnlessRole } from './access/hidden'
import adminsAndUserOrPublic from './access/adminsAndUserOrPublic'
import { enforceOwnUser } from './hooks/enforceOwnUser'

export const ReadProgress: CollectionConfig = {
  slug: 'readProgress',
  labels: {
    singular: {
      en: 'Read Progress',
      uk: 'Прогрес читання',
    },
    plural: {
      en: 'Read Progresses',
      uk: 'Прогреси читання',
    },
  },
  access: {
    read: adminsAndUserOrPublic('user'),
    create: ({ req: { user } }) => {
      return !!user
    },
    update: adminsAndUserByField('user'),
    delete: adminsAndUserByField('user'),
  },
  indexes: [
    {
      // для агрегації "Набувають популярності" на головній
      fields: ['updatedAt', 'chapter'],
    },
  ],
  admin: {
    hidden: hiddenUnlessRole(['admin']),
  },
  fields: [
    {
      name: 'user',
      type: 'relationship',
      relationTo: 'users',
      required: true,
      label: {
        en: 'User',
        uk: 'Користувач',
      },
    },
    {
      name: 'book',
      type: 'relationship',
      relationTo: 'books',
      required: true,
      label: {
        en: 'Book',
        uk: 'Книга',
      },
    },
    {
      name: 'chapter',
      type: 'number',
      required: true,
      label: {
        en: 'Chapter',
        uk: 'Розділ',
      },
    },
  ],
  hooks: {
    beforeChange: [enforceOwnUser],
  },
  versions: false,
  authorship: false,
}
