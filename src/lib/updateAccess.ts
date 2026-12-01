import {
  combineQueries,
  createPayloadRequest,
  executeAccess,
  type Payload,
  type User,
  type Where,
} from 'payload'

type Slug = 'books' | 'bookChapters'

/**
 * Where-умова з `access.update` колекції для `user`: `null` — доступу немає,
 * `{}` — без обмежень (адмін). Так ми спираємось на ті самі правила, що й Payload при
 * збереженні, замість дублювати перевірку ролей вручну.
 */
export async function getUpdateWhere(
  payload: Payload,
  user: User | null | undefined,
  slug: Slug,
): Promise<Where | null> {
  if (!user) return null
  const req = await createPayloadRequest({ payload, user })
  const access = payload.collections[slug].config.access.update
  const result = await executeAccess({ req, slug, disableErrors: true }, access)
  if (!result) return null
  return result === true ? {} : result
}

/** Звужує `where` до документів, які користувач може оновлювати */
export async function withUpdateAccess(
  payload: Payload,
  user: User | null | undefined,
  slug: Slug,
  where: Where,
): Promise<Where | null> {
  const access = await getUpdateWhere(payload, user, slug)
  if (!access) return null
  return Object.keys(access).length === 0 ? where : combineQueries(where, access)
}

/**
 * Книга, яку користувач може редагувати, разом з умовою на її розділи — або повідомлення,
 * чому ні. Спільна перевірка для «Пошуку і заміни» та ШІ-асистента.
 */
export async function resolveEditableBook(
  payload: Payload,
  user: User | null | undefined,
  bookId: string,
): Promise<
  | { ok: true; book: { id: string; title: string }; chaptersWhere: Where }
  | { ok: false; error: string }
> {
  if (!user) return { ok: false, error: 'Потрібно увійти' }
  if (!bookId) return { ok: false, error: 'Не вибрано книгу' }

  const bookWhere = await withUpdateAccess(payload, user, 'books', { id: { equals: bookId } })
  const book = bookWhere
    ? (
        await payload.find({
          overrideAccess: true,
          collection: 'books',
          where: bookWhere,
          limit: 1,
          depth: 0,
          select: { title: true },
          pagination: false,
        })
      ).docs[0]
    : undefined
  if (!book) return { ok: false, error: 'Книгу не знайдено або немає доступу до її редагування' }

  const chaptersWhere = await withUpdateAccess(payload, user, 'bookChapters', {
    book: { equals: book.id },
  })
  if (!chaptersWhere) return { ok: false, error: 'Немає доступу до редагування розділів' }

  return { ok: true, book: { id: String(book.id), title: book.title }, chaptersWhere }
}
