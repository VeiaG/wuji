import type { CollectionConfig } from 'payload'
import adminsAndUserByField from './access/adminsAndUserByField'
import { anyone } from './access/anyone'
import { hiddenUnlessRole } from './access/hidden'
import { updateRatingAfterChange, updateRatingAfterDelete } from './hooks/updateRating'
import { enforceOwnUser } from './hooks/enforceOwnUser'

export const Reviews: CollectionConfig = {
  slug: 'reviews',
  labels: {
    singular: {
      en: 'Review',
      uk: 'Відгук',
    },
    plural: {
      en: 'Reviews',
      uk: 'Відгуки',
    },
  },
  access: {
    read: anyone,
    create: ({ req: { user } }) => {
      return !!user
    },
    update: adminsAndUserByField('user'),
    delete: adminsAndUserByField('user'),
  },
  indexes: [
    {
      fields: ['user', 'book'],
      unique: true,
    },
  ],
  admin: {
    hidden: hiddenUnlessRole(['admin']),
    useAsTitle: 'content',
  },
  defaultSort: 'createdAt',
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
      name: 'content',
      type: 'textarea',
      required: true,
      maxLength: 1024,
      minLength: 1,
      label: {
        en: 'Content',
        uk: 'Зміст',
      },
    },
    {
      name: 'rating',
      type: 'number',
      required: true,
      min: 1,
      max: 5,
      label: {
        en: 'Rating',
        uk: 'Рейтинг',
      },
    },
  ],
  hooks: {
    beforeChange: [enforceOwnUser],
    afterChange: [updateRatingAfterChange],
    afterDelete: [updateRatingAfterDelete],
  },
  versions: false,
  authorship: false,
}
