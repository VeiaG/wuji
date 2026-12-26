import type { CollectionAfterDeleteHook, CollectionSlug, PayloadRequest, Where } from 'payload'
import type { Book, BookChapter } from '@/payload-types'
import { relationId } from '@/lib/relationId'

// Напряму через db, повз хуки колекцій: вони перераховували б рейтинг і розділи
// книги, якої вже немає. `req` тримає все в одній транзакції з видаленням
const deleteWhere = (req: PayloadRequest, collection: CollectionSlug, where: Where) =>
  req.payload.db.deleteMany({ collection, where, req })

/** Видалений розділ забирає свої коментарі та скарги */
export const deleteChapterRelated: CollectionAfterDeleteHook<BookChapter> = async ({ id, req }) => {
  await deleteWhere(req, 'chapterComments', { chapter: { equals: id } })
  await deleteWhere(req, 'complaints', { chapter: { equals: id } })
}

/**
 * Видалена книга забирає розділи, коментарі, скарги, відгуки, прогрес, закладки
 * й доступи редакторів. Витрати ШІ (`aiUsage`) лишаються — це статистика.
 */
export const deleteBookRelated: CollectionAfterDeleteHook<Book> = async ({ id, req }) => {
  const { payload } = req
  const byBook: Where = { book: { equals: id } }

  const { docs: chapters } = await payload.find({
    collection: 'bookChapters',
    where: byBook,
    select: { title: true },
    depth: 0,
    limit: 0,
    pagination: false,
    overrideAccess: true,
    req,
  })
  if (chapters.length > 0) {
    await deleteWhere(req, 'chapterComments', { chapter: { in: chapters.map((c) => c.id) } })
  }
  await deleteWhere(req, 'complaints', byBook)
  await deleteWhere(req, 'reviews', byBook)
  await deleteWhere(req, 'readProgress', byBook)
  await deleteWhere(req, 'bookmarks', byBook)
  await deleteWhere(req, 'bookChapters', byBook)

  const { docs: editors } = await payload.find({
    collection: 'users',
    where: { bookAccess: { in: [id] } },
    select: { bookAccess: true },
    depth: 0,
    limit: 0,
    pagination: false,
    overrideAccess: true,
    req,
  })
  for (const editor of editors) {
    await payload.update({
      collection: 'users',
      id: editor.id,
      data: {
        bookAccess: (editor.bookAccess ?? [])
          .map((b) => relationId(b))
          .filter((b): b is string => b !== null && b !== String(id)),
      },
      overrideAccess: true,
      req,
    })
  }
}
