import type { CollectionConfig } from 'payload'
import { protectRoles } from './hooks/protectRoles'
import adminsAndUser, { adminsAndUserFieldAccess } from './access/adminsAndUser'
import { anyone } from './access/anyone'
import { admins, adminsFieldAccess } from './access/admins'
import { checkRole } from './access/checkRole'
import { hiddenUnlessRole } from './access/hidden'
import { getResetPasswordEmailHTML, getVerificationEmailHTML } from './emails'
import { slugField } from '@/fields/slug'
import { googleStrategy } from '@/lib/auth/strategy'
import { googleAuth, googleCallback, staleSession } from '@/lib/auth/endpoints'
import { deviceEndpoints } from '@/lib/auth/deviceEndpoints'
import { deleteOldUserUploads } from './hooks/deleteOldUserUploads'
import { enforceUserUploadOwnership } from './hooks/enforceUserUploadOwnership'

export const Users: CollectionConfig = {
  slug: 'users',
  admin: {
    useAsTitle: 'email',
    hidden: hiddenUnlessRole(['admin']),
  },
  labels: {
    plural: {
      en: 'Users',
      uk: 'Користувачі',
    },
    singular: {
      en: 'User',
      uk: 'Користувача',
    },
  },
  auth: {
    cookies: {
      domain: process.env.NODE_ENV === 'production' ? 'wuji.world' : 'localhost',
      sameSite: 'Lax',
      secure: process.env.NODE_ENV === 'production',
    },
    maxLoginAttempts: 5,
    strategies: [googleStrategy],
    // Payload v4 змінив дефолт auth.depth з 2 на 0 — без цього /me, /refresh-token
    // і req.user віддають avatar/banner як голі id. depth 1 достатньо для аплоадів;
    // bookAccess обмежений maxDepth: 0, щоб не тягнути книги на кожен запит.
    depth: 1,

    tokenExpiration: 2592000, // 30 days
    // verify: {
    //   generateEmailHTML: async ({ token, user }) => {
    //     const url = `https://wuji.world/verify?token=${token}`
    //     const userName = user?.nickname || user?.email

    //     return await getVerificationEmailHTML(url, userName)
    //   },
    // },
    verify: false,
    forgotPassword: {
      generateEmailHTML: async (args) => {
        if (!args) {
          return getResetPasswordEmailHTML('', '')
        }
        const { token, user } = args
        const url = `https://wuji.world/reset-password?token=${token}`
        const userName = user?.nickname || user?.email

        return await getResetPasswordEmailHTML(url, userName)
      },
    },
  },
  endpoints: [googleAuth, googleCallback, staleSession, ...deviceEndpoints],
  access: {
    read: anyone,
    create: anyone,
    update: adminsAndUser,
    delete: admins,
    admin: ({ req: { user } }) => checkRole(['admin', 'editor', 'writer'], user),
  },

  fields: [
    {
      label: 'Strategies',
      name: 'authStrategies',
      type: 'array',
      access: {
        // Google-токени користувачів не мають іти в MCP (зовнішній LLM-клієнт), зокрема
        // в популяризованих користувачах відгуків, коментарів тощо на будь-якій глибині
        read: (args) => args.req.payloadAPI !== 'MCP' && Boolean(adminsFieldAccess(args)),
      },
      fields: [
        {
          admin: {
            // hidden: true,
            readOnly: true,
          },
          name: 'providerUserId',
          type: 'text',
          access: {
            read: adminsFieldAccess,
            update: adminsFieldAccess,
            create: adminsFieldAccess,
          },
        },
        {
          admin: {
            // hidden: true,
            readOnly: true,
          },
          name: 'accessToken',
          type: 'text',
          access: {
            read: adminsFieldAccess,
            update: adminsFieldAccess,
            create: adminsFieldAccess,
          },
        },
        {
          admin: {
            // hidden: true,
            readOnly: true,
          },
          name: 'refreshToken',
          type: 'text',
          access: {
            read: adminsFieldAccess,
            update: adminsFieldAccess,
            create: adminsFieldAccess,
          },
        },
        {
          admin: {
            // hidden: true,
            readOnly: true,
          },
          name: 'tokenType',
          type: 'text',
          access: {
            read: adminsFieldAccess,
            update: adminsFieldAccess,
            create: adminsFieldAccess,
          },
        },
        {
          admin: {
            // hidden: true,
            readOnly: true,
          },
          name: 'idToken',
          type: 'text',
          access: {
            read: adminsFieldAccess,
            update: adminsFieldAccess,
            create: adminsFieldAccess,
          },
        },
        {
          admin: {
            // hidden: true,
            readOnly: true,
          },
          name: 'tokenExpiry',
          type: 'date',
          access: {
            read: adminsFieldAccess,
            update: adminsFieldAccess,
            create: adminsFieldAccess,
          },
        },
        {
          admin: {
            // hidden: true,
            readOnly: true,
          },
          name: 'authProvider',
          options: [
            {
              label: 'Google',
              value: 'google',
            },
          ],
          type: 'select',
          access: {
            read: adminsFieldAccess,
            update: adminsFieldAccess,
            create: adminsFieldAccess,
          },
        },
      ],
    },
    {
      name: 'email',
      type: 'email',
      required: true,
      unique: true,
      access: {
        read: adminsAndUserFieldAccess,
      },
    },
    {
      name: 'nickname',
      type: 'text',
      required: true,
      unique: true,
      maxLength: 20,
      minLength: 3,
      label: {
        en: 'Nickname',
        uk: 'Нікнейм',
      },
    },
    {
      name: 'roles',
      type: 'select',
      saveToJWT: true,
      hasMany: true,
      label: {
        en: 'Roles',
        uk: 'Ролі',
      },
      options: [
        {
          label: 'Admin',
          value: 'admin',
        },
        {
          label: 'Editor',
          value: 'editor',
        },
        {
          label: 'Writer',
          value: 'writer',
        },
        {
          label: 'User',
          value: 'user',
        },
        {
          label: 'Supporter',
          value: 'supporter',
        },
      ],
      defaultValue: ['user'],
      required: true,
      hooks: {
        beforeChange: [protectRoles],
      },
      access: {
        update: adminsFieldAccess,
      },
    },
    {
      name: 'bookAccess',
      type: 'relationship',
      relationTo: 'books',
      hasMany: true,
      maxDepth: 0,
      access: {
        read: adminsAndUserFieldAccess,
        update: adminsFieldAccess,
        create: adminsFieldAccess,
      },
      label: {
        en: 'Book Access',
        uk: 'Доступ до книг',
      },
      admin: {
        condition: (_, siblingData) => {
          if (siblingData?.roles?.includes('editor')) {
            return true
          }
          return false
        },
      },
    },
    {
      name: 'writtenBooks',
      type: 'join',
      collection: 'books',
      on: 'owner',
      label: {
        en: 'Written Books',
        uk: 'Написані книги',
      },
      admin: {
        condition: (_, siblingData) => {
          if (siblingData?.roles?.includes('writer')) {
            return true
          }
          return false
        },
      },
    },
    {
      name: 'avatar',
      type: 'upload',
      relationTo: 'user-uploads',
      // персоналізація профілю відкрита всім користувачам: кожен редагує лише
      // свій запис, а те, що файл належить саме йому, перевіряє
      // enforceUserUploadOwnership
      access: {
        read: () => true,
        update: adminsAndUserFieldAccess,
        create: adminsAndUserFieldAccess,
      },
      label: {
        en: 'Avatar',
        uk: 'Аватар',
      },
    },
    {
      name: 'banner',
      type: 'upload',
      relationTo: 'user-uploads',
      access: {
        read: () => true,
        update: adminsAndUserFieldAccess,
        create: adminsAndUserFieldAccess,
      },
      label: {
        en: 'Banner',
        uk: 'Банер',
      },
    },
    {
      name: 'isPublic',
      type: 'checkbox',
      defaultValue: true,
      label: {
        en: 'Is Public',
        uk: 'Публічний',
      },
    },
    {
      name: 'notifyOnBookComments',
      type: 'checkbox',
      defaultValue: true,
      label: {
        en: 'Notify about comments in my books',
        uk: 'Сповіщати про коментарі в моїх книгах',
      },
      admin: {
        description: {
          en: 'When enabled, you receive a notification whenever someone comments on a chapter of your books.',
          uk: 'Коли увімкнено, ви отримуєте сповіщення, щойно хтось коментує розділ вашої книги.',
        },
        condition: (_, siblingData) => {
          // Relevant to anyone who can own an original book: writers and admins.
          if (
            siblingData?.roles?.includes('writer') ||
            siblingData?.roles?.includes('admin')
          ) {
            return true
          }
          return false
        },
      },
    },
    slugField('nickname', { unique: true }),
  ],
  hooks: {
    beforeValidate: [enforceUserUploadOwnership],
    afterChange: [deleteOldUserUploads],
  },
  versions: false,
  authorship: false,
}
