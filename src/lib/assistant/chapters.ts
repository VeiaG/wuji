import { combineQueries, type Payload, type Where } from 'payload'
import { formatAdminURL } from 'payload/shared'
import { convertMarkdownToLexical } from '@payloadcms/richtext-lexical'
import type { User } from 'payload'
import { getEditorConfig } from '@/lib/editorConfig'
import type { BookChapter } from '@/payload-types'

// Справжні розділи для рев'ю й застосування чернеток асистентів

/** Живі `updatedAt` розділів (у межах `where`, напр. update-доступу користувача) */
export async function liveUpdatedAt(
  payload: Payload,
  where: Where | null,
  ids: string[],
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map()
  const res = await payload.find({
    overrideAccess: true,
    collection: 'bookChapters',
    where: where ? combineQueries({ id: { in: ids } }, where) : { id: { in: ids } },
    select: { updatedAt: true },
    limit: 0,
    pagination: false,
    depth: 0,
  })
  return new Map(res.docs.map((d) => [String(d.id), d.updatedAt]))
}

export const adminHref = (payload: Payload, collection: string, id: string) =>
  formatAdminURL({
    adminRoute: payload.config.routes.admin,
    path: `/collections/${collection}/${id}`,
  })

/**
 * Записує назву й markdown-текст у розділ від імені користувача (update сам ще раз перевіряє
 * access). Повертає новий `updatedAt` — він стає базою чернетки.
 */
export async function saveChapter(
  payload: Payload,
  user: User,
  id: string,
  title: string,
  markdown: string,
): Promise<string> {
  const updated = await payload.update({
    collection: 'bookChapters',
    id,
    data: {
      title,
      content: convertMarkdownToLexical({
        editorConfig: getEditorConfig(payload.config),
        markdown,
      }) as unknown as BookChapter['content'],
    },
    overrideAccess: false,
    user,
    depth: 0,
    context: { skipRecountingChapters: true },
  })
  return updated.updatedAt
}
