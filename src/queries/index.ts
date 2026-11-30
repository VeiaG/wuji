import { getPayload } from 'payload'
import config from '@payload-config'
import { cache } from 'react'
import { Book, ReadProgress, User } from '@/payload-types'
// import { notFound } from 'next/navigation'

//used in novel Page
export const queryBookBySlug = cache(async ({ slug }: { slug: string }) => {
  const payload = await getPayload({ config: config })

  const result = await payload.find({
    collection: 'books',
    limit: 1,
    pagination: false,
    depth: 2,
    where: {
      slug: {
        equals: slug,
      },
    },
    select: {
      chapters: false, //we don't need chapters in the book query , we will fetch them separately on client side, for performance reasons
    },
    populate: {
      bookChapters: {
        title: true,
        addedAt: true,
        isSpoiler: true,
      },
      bookGenres: {
        title: true,
      },
      // ВАЖЛИВО: local API ігнорує access control (overrideAccess),
      // тому обмежуємо поля популяції owner — інакше повний user-документ
      // (email, authStrategies з токенами) серіалізується на клієнт
      users: {
        nickname: true,
        slug: true,
        avatar: true,
      },
    },
    overrideAccess: true,
  })

  return result.docs?.[0] || null
})

export const queryChapterByBookAndIndex = cache(
  async ({ bookSlug, index }: { bookSlug: string; index: number }) => {
    const payload = await getPayload({ config: config })

    const result = await payload.find({
      collection: 'bookChapters',
      limit: 1,
      page: index,
      pagination: true,
      //sort by internal join field order
      sort: '_bookChapters_chapters_order',
      where: {
        'book.slug': {
          equals: bookSlug,
        },
      },
      populate: {
        books: {
          title: true,
          slug: true,
          coverImage: true,
        },
      },
      overrideAccess: true,
    })
    // console.log('Found chapter:', result.docs?.[0])
    const chapter = result.docs?.[0] || null
    // limit: 1 + page: index → наступна "сторінка" пагінації = наступний розділ
    return { chapter, hasNextChapter: result.hasNextPage, totalChapters: result.totalDocs }
  },
)

export const queryAuthorBySlug = cache(async ({ slug }: { slug: string }) => {
  const payload = await getPayload({ config: config })

  const result = await payload.find({
    collection: 'authors',
    limit: 1,
    pagination: false,
    where: {
      slug: {
        equals: slug,
      },
    },
    populate: {
      books: {
        title: true,
        slug: true,
        coverImage: true,
        genres: true,
        meta: true,
      },
      bookGenres: {
        title: true,
      },
    },
    overrideAccess: true,
  })

  return result.docs?.[0] || null
})

export type UserWithReadProgress = User & {
  readProgresses?: ReadProgress[]
  writtenBooksDocs?: Book[]
  translatedBooksDocs?: Book[]
  translatedBooksTotal?: number
}

// Поля книги для обкладинок у профілі (без популяції owner/author)
const profileBookSelect = {
  title: true,
  slug: true,
  coverImage: true,
  genres: true,
  isAIAssisted: true,
} as const

/** Переклади користувача (поле translatedBy), з пагінацією */
export const queryTranslatedBooks = async ({
  userId,
  page = 1,
  limit = 24,
}: {
  userId: string
  page?: number
  limit?: number
}) => {
  const payload = await getPayload({ config: config })
  return payload.find({
    collection: 'books',
    where: {
      translatedBy: { equals: userId },
      origin: { not_equals: 'original' },
    },
    select: profileBookSelect,
    page,
    limit,
    sort: '-createdAt',
    overrideAccess: true,
  })
}

export const queryUserBySlug = cache(async ({ slug }: { slug: string }) => {
  const payload = await getPayload({ config: config })

  const result = await payload.find({
    collection: 'users',
    limit: 1,
    pagination: false,
    where: {
      slug: {
        equals: slug,
      },
    },
    overrideAccess: true,
  })

  const user = result.docs?.[0]
  if (!user) return null

  // If profile is public, fetch read progresses and written books
  if (user.isPublic) {
    // Авторські твори користувача
    const writtenBooksResult = await payload.find({
      collection: 'books',
      where: {
        owner: {
          equals: user.id,
        },
        origin: {
          equals: 'original',
        },
      },
      select: profileBookSelect,
      limit: 12,
      sort: '-createdAt',
      overrideAccess: true,
    })

    const translatedBooksResult = await queryTranslatedBooks({ userId: user.id, limit: 12 })

    const readProgressResult = await payload.find({
      collection: 'readProgress',
      where: {
        user: {
          equals: user.id,
        },
      },
      populate: {
        books: {
          title: true,
          slug: true,
          coverImage: true,
          chapterCount: true,
          genres: true,
        },
      },
      limit: 10,
      sort: '-updatedAt',
      overrideAccess: true,
    })

    return {
      ...user,
      readProgresses: readProgressResult.docs,
      writtenBooksDocs: writtenBooksResult.docs,
      translatedBooksDocs: translatedBooksResult.docs,
      translatedBooksTotal: translatedBooksResult.totalDocs,
    } as UserWithReadProgress
  }

  return user as UserWithReadProgress
})
