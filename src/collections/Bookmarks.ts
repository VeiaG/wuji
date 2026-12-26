import type { CollectionConfig } from 'payload'
import adminsAndUserByField from './access/adminsAndUserByField'
import { hiddenUnlessRole } from './access/hidden'
import { enforceOwnUser } from './hooks/enforceOwnUser'

export const Bookmarks: CollectionConfig = {
  slug: 'bookmarks',
  labels: {
    singular: {
      en: 'Bookmark',
      uk: 'Закладка',
    },
    plural: {
      en: 'Bookmarks',
      uk: 'Закладки',
    },
  },
  access: {
    read: adminsAndUserByField('user'),
    create: ({ req: { user } }) => {
      return !!user
    },
    update: adminsAndUserByField('user'),
    delete: adminsAndUserByField('user'),
  },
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
  ],
  hooks: {
    beforeChange: [enforceOwnUser],
  },
  versions: false,
  authorship: false,
}
