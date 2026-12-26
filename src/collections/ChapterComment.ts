import type { CollectionConfig } from 'payload'
import adminsAndUserByField from './access/adminsAndUserByField'
import { anyone } from './access/anyone'
import { hiddenUnlessRole } from './access/hidden'
import { notifyCommentReply } from './hooks/notifyCommentReply'
import { notifyBookOwnerComment } from './hooks/notifyBookOwnerComment'
import { enforceOwnUser } from './hooks/enforceOwnUser'

export const ChapterComment: CollectionConfig = {
  slug: 'chapterComments',
  labels: {
    singular: {
      en: 'Chapter Comment',
      uk: 'Коментар до розділу',
    },
    plural: {
      en: 'Chapter Comments',
      uk: 'Коментарі до розділів',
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
      name: 'chapter',
      type: 'relationship',
      relationTo: 'bookChapters',
      required: true,
      label: {
        en: 'Chapter',
        uk: 'Розділ',
      },
    },
    {
      name: 'content',
      type: 'textarea',
      required: true,
      maxLength: 512,
      minLength: 1,
      label: {
        en: 'Content',
        uk: 'Зміст',
      },
    },
    {
      name: 'children',
      type: 'join',
      collection: 'chapterComments',
      on: 'parent',
      maxDepth: 2,
      label: {
        en: 'Replies',
        uk: 'Відповіді',
      },
      defaultLimit: 0,
    },
  ],
  hooks: {
    afterChange: [notifyCommentReply, notifyBookOwnerComment],
    beforeChange: [enforceOwnUser],
  },
  versions: false,
  authorship: false,
}
