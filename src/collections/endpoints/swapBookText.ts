import { randomUUID } from 'crypto'
import type { MongooseAdapter } from '@payloadcms/db-mongodb'
import type { Endpoint, PayloadRequest, Where } from 'payload'
import { checkRole } from '@/collections/access/checkRole'
import { alignChapters } from '@/lib/alignChapters'
import { swapPairs, type SwapDoc, type SwapMode, type SwapPair, type SwapStore } from '@/lib/chapterTextSwap'

const MAX_BATCH = 50

type Source = { type: 'books' | 'bookRequests'; id: string }
/** number — номер розділу на сайті */
type ChapterRow = { id: string; title: string; number: number }

export type SwapPreview = {
  targetCount: number
  sourceCount: number
  /** чому обмін неможливий */
  problem: string | null
  swapped: number
  pairs: { target: ChapterRow; source: ChapterRow; swapped: boolean }[]
  /** розділи без пари: обмін їх не чіпає */
  targetOnly: ChapterRow[]
  sourceOnly: ChapterRow[]
  /** що читачі залишили на книзі-джерелі */
  activity: { reviews: number; comments: number; bookmarks: number; readProgress: number } | null
}

export type SwapBatchResult = {
  total: number
  nextOffset: number
  swapped: number
  /** номери розділів, які не вдалося обміняти */
  failed: number[]
  closedComplaints: number
}

const fail = (error: string, status: number) => Response.json({ error }, { status })

const parseSource = (value: unknown): Source | null => {
  if (typeof value !== 'string') return null
  const [type, id] = value.split(':')
  return (type === 'books' || type === 'bookRequests') && id ? { type, id } : null
}

const chapterModel = (req: PayloadRequest) =>
  (req.payload.db as unknown as MongooseAdapter).collections.bookChapters

/** Той самий порядок, що в змісті й читалці */
const listChapters = async (req: PayloadRequest, where: Where): Promise<ChapterRow[]> => {
  const { docs } = await req.payload.find({
    collection: 'bookChapters',
    where,
    select: { title: true },
    sort: '_bookChapters_chapters_order',
    depth: 0,
    limit: 0,
    pagination: false,
    overrideAccess: true,
    req,
  })
  return docs.map((d, i) => ({ id: String(d.id), title: d.title, number: i + 1 }))
}

const loadPlan = async (req: PayloadRequest, bookId: string, source: Source) => {
  const [target, from] = await Promise.all([
    listChapters(req, { book: { equals: bookId } }),
    listChapters(
      req,
      source.type === 'books' ? { book: { equals: source.id } } : { bookRequest: { equals: source.id } },
    ),
  ])

  const states = (await chapterModel(req)
    .find({ _id: { $in: [...target, ...from].map((c) => c.id) } })
    .select({ 'textSwap.peer': 1 })
    .lean()) as unknown as SwapDoc[]
  const peers = new Map(states.map((s) => [String(s._id), s.textSwap?.peer ?? null]))

  const withPeer = (c: ChapterRow) => ({ ...c, peer: peers.get(c.id) })
  const aligned = alignChapters(target.map(withPeer), from.map(withPeer))
  const pairs = aligned.pairs.map(([t, s]) => ({
    target: target[t],
    source: from[s],
    swapped: peers.get(target[t].id) === from[s].id && peers.get(from[s].id) === target[t].id,
  }))

  const sourceIds = new Set(from.map((c) => c.id))
  const pairOf = new Map(pairs.map((p) => [p.target.id, p.source.id]))
  const shifted = target.find((c) => {
    const peer = peers.get(c.id)
    return Boolean(peer) && sourceIds.has(peer as string) && pairOf.get(c.id) !== peer
  })

  let problem: string | null = null
  if (target.length === 0 || from.length === 0) {
    problem = 'В одній із книг немає розділів.'
  } else if (shifted) {
    // після початку обміну розділ пересунули — пари вже не ті
    problem = `Порядок розділів змінився після початку обміну (розділ ${shifted.number}). Поверніть попередній порядок.`
  } else if (aligned.ambiguousAt !== null) {
    problem = `Незрозуміло, як зіставити розділи біля ${aligned.ambiguousAt + 1}-го: кількість різна, а номерів у назвах немає або вони не збігаються.`
  }

  return {
    target,
    from,
    pairs,
    targetOnly: aligned.targetOnly.map((i) => target[i]),
    sourceOnly: aligned.sourceOnly.map((i) => from[i]),
    problem,
  }
}

/** Спільні перевірки обох ендпоінтів */
const resolve = async (req: PayloadRequest, rawSource: unknown) => {
  if (!checkRole(['admin'], req.user)) return { error: fail('Недостатньо прав', 403) }

  const bookId = typeof req.routeParams?.id === 'string' ? req.routeParams.id : null
  const source = parseSource(rawSource)
  if (!bookId || !source) return { error: fail('Оберіть книгу або заявку з новим текстом', 400) }
  if (source.type === 'books' && source.id === bookId) {
    return { error: fail('Це та сама книга', 400) }
  }

  const exists = async (collection: Source['type'], id: string) =>
    Boolean(
      await req.payload.findByID({
        collection,
        id,
        depth: 0,
        select: { title: true },
        disableErrors: true,
        overrideAccess: true,
        req,
      }),
    )
  if (!(await exists('books', bookId))) return { error: fail('Книгу не знайдено', 404) }
  if (!(await exists(source.type, source.id))) return { error: fail('Джерело не знайдено', 404) }

  return { bookId, source }
}

/** GET /api/books/:id/text-swap?source=books:<id> — пари розділів і стан обміну */
export const previewBookTextSwapEndpoint: Endpoint = {
  path: '/:id/text-swap',
  method: 'get',
  handler: async (req) => {
    const resolved = await resolve(req, req.query?.source)
    if (resolved.error) return resolved.error
    const { bookId, source } = resolved

    const plan = await loadPlan(req, bookId, source)

    let activity: SwapPreview['activity'] = null
    if (source.type === 'books') {
      const count = async (
        collection: 'reviews' | 'bookmarks' | 'readProgress' | 'chapterComments',
        where: Where,
      ) => (await req.payload.count({ collection, where, overrideAccess: true, req })).totalDocs
      const byBook: Where = { book: { equals: source.id } }
      const [reviews, bookmarks, readProgress, comments] = await Promise.all([
        count('reviews', byBook),
        count('bookmarks', byBook),
        count('readProgress', byBook),
        count('chapterComments', { chapter: { in: plan.from.map((c) => c.id) } }),
      ])
      activity = { reviews, comments, bookmarks, readProgress }
    }

    const result: SwapPreview = {
      targetCount: plan.target.length,
      sourceCount: plan.from.length,
      problem: plan.problem,
      swapped: plan.pairs.filter((p) => p.swapped).length,
      pairs: plan.pairs,
      targetOnly: plan.targetOnly,
      sourceOnly: plan.sourceOnly,
      activity,
    }
    return Response.json(result)
  },
}

/** Скарги прив'язані до місця в старому тексті. Повз хуки: без сповіщень авторам */
const closeComplaints = async (req: PayloadRequest, chapterIds: string[]): Promise<number> => {
  if (chapterIds.length === 0) return 0
  const { docs } = await req.payload.find({
    collection: 'complaints',
    where: { chapter: { in: chapterIds }, status: { in: ['pending', 'reviewing'] } },
    select: { status: true },
    depth: 0,
    limit: 0,
    pagination: false,
    overrideAccess: true,
    req,
  })
  if (docs.length === 0) return 0
  await (req.payload.db as unknown as MongooseAdapter).collections.complaints.updateMany(
    { _id: { $in: docs.map((d) => d.id) } },
    { $set: { status: 'rejected', updatedAt: new Date() } },
  )
  return docs.length
}

/**
 * POST /api/books/:id/text-swap  { source, offset, limit, mode }
 * Одна пачка обміну (лише admin). Повтор безпечний: уже обміняні пари пропускаються.
 */
export const swapBookTextEndpoint: Endpoint = {
  path: '/:id/text-swap',
  method: 'post',
  handler: async (req) => {
    const body = (await req.json?.().catch(() => null)) as {
      source?: unknown
      offset?: unknown
      limit?: unknown
      mode?: unknown
    } | null
    const resolved = await resolve(req, body?.source)
    if (resolved.error) return resolved.error
    const { bookId, source } = resolved

    const { offset, limit, mode } = body ?? {}
    if (
      !Number.isInteger(offset) ||
      (offset as number) < 0 ||
      !Number.isInteger(limit) ||
      (limit as number) < 1 ||
      (mode !== 'apply' && mode !== 'revert')
    ) {
      return fail('Некоректні параметри пачки', 400)
    }
    const start = offset as number

    const plan = await loadPlan(req, bookId, source)
    if (plan.problem) return fail(plan.problem, 409)

    const pairs: SwapPair[] = plan.pairs
      .slice(start, start + Math.min(limit as number, MAX_BATCH))
      .map((p) => ({ target: p.target.id, source: p.source.id }))

    const Model = chapterModel(req)
    const store: SwapStore = {
      find: async (ids) =>
        (await Model.find({ _id: { $in: ids } })
          .select({ title: 1, content: 1, isSpoiler: 1, updatedAt: 1, textSwap: 1 })
          .lean()) as unknown as SwapDoc[],
      // нативна колекція: mongoose відкинув би textSwap, якого немає в схемі
      update: async (filter, update) =>
        (await Model.collection.updateOne(filter as never, update as never)).matchedCount === 1,
    }

    const outcomes = await swapPairs(store, pairs, mode as SwapMode, randomUUID)
    const swappedTargets = pairs.filter((_, i) => outcomes[i] === 'swapped').map((p) => p.target)

    const result: SwapBatchResult = {
      total: plan.pairs.length,
      nextOffset: start + pairs.length,
      swapped: swappedTargets.length,
      failed: outcomes.flatMap((o, i) => (o === 'failed' ? [plan.pairs[start + i].target.number] : [])),
      closedComplaints: await closeComplaints(req, swappedTargets),
    }
    return Response.json(result)
  },
}
