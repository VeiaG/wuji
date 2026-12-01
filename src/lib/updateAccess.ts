import { combineQueries, executeAccess, type PayloadRequest, type Where } from 'payload'

type Slug = 'books' | 'bookChapters'

/**
 * Where-умова з `access.update` колекції для користувача з `req`: `null` — доступу немає,
 * `{}` — без обмежень (адмін). Так ми спираємось на ті самі правила, що й Payload при
 * збереженні, замість дублювати перевірку ролей вручну.
 */
export async function getUpdateWhere(req: PayloadRequest, slug: Slug): Promise<Where | null> {
  if (!req.user) return null
  const access = req.payload.collections[slug].config.access.update
  const result = await executeAccess({ req, slug, disableErrors: true }, access)
  if (!result) return null
  return result === true ? {} : result
}

/** Звужує `where` до документів, які користувач може оновлювати */
export async function withUpdateAccess(
  req: PayloadRequest,
  slug: Slug,
  where: Where,
): Promise<Where | null> {
  const access = await getUpdateWhere(req, slug)
  if (!access) return null
  return Object.keys(access).length === 0 ? where : combineQueries(where, access)
}
