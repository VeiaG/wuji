import type { CollectionBeforeOperationHook, Config, Plugin } from 'payload'
import { checkRole } from '@/collections/access/checkRole'
import {
  CHAPTER_LIST_MAX_LIMIT,
  GENRES_MAX_LIMIT,
  PUBLIC_READ_MAX_DEPTH,
  PUBLIC_READ_MAX_LIMIT,
  USER_LIST_MAX_LIMIT,
} from '@/lib/readLimits'

type JoinArgs = { limit?: number }

type ReadArgs = {
  /** є лише в читань за id — у них немає `limit` */
  id?: number | string
  /** є лише в populate */
  currentDepth?: number
  depth?: number
  joins?: false | Record<string, false | JoinArgs>
  limit?: number
  pagination?: boolean
  select?: Record<string, unknown>
}

/** Обидва варіанти назв: `read`/`readDistinct` у Payload позначено застарілими */
const READ_OPERATIONS = new Set<string>([
  'read',
  'readDistinct',
  'find',
  'findByID',
  'findVersions',
  'findVersionByID',
  'findDistinct',
])

/** `select` перелічує потрібні поля, і тексту розділу серед них немає */
const isChapterListSelect = (select: ReadArgs['select']): boolean =>
  Boolean(select) &&
  !select?.content &&
  Object.values(select ?? {}).some((value) => value === true)

const maxLimitFor = (slug: string, args: ReadArgs): number => {
  switch (slug) {
    case 'bookChapters':
      return isChapterListSelect(args.select) ? CHAPTER_LIST_MAX_LIMIT : PUBLIC_READ_MAX_LIMIT
    case 'readProgress':
    case 'bookmarks':
      return USER_LIST_MAX_LIMIT
    case 'bookGenres':
      return GENRES_MAX_LIMIT
    default:
      return PUBLIC_READ_MAX_LIMIT
  }
}

/** 0, від'ємне, дробове менше 1 і не-число Mongo трактує як «без ліміту» або падає */
const isOutOfRange = (limit: number, max: number): boolean => !(limit >= 1 && limit <= max)

const clampHook: CollectionBeforeOperationHook = ({
  args,
  collection,
  operation,
  overrideAccess,
  req,
}) => {
  if (!READ_OPERATIONS.has(operation)) return args
  // Local API (рендер сторінок, хуки, міграції) і MCP не чіпаємо
  if (req.payloadAPI !== 'REST' || overrideAccess === true) return args
  // Ті, кого пускає адмінка: її списки й вибір зв'язків просять більше
  if (checkRole(['admin', 'editor', 'writer'], req.user)) return args

  const readArgs = args as ReadArgs
  // Populate збирає всі id в один `find` без ліміту: обрізати його — загубити зв'язки
  if (readArgs.currentDepth !== undefined) return args

  const clamped: Pick<ReadArgs, 'depth' | 'joins' | 'limit' | 'pagination'> = {}

  if (readArgs.id === undefined) {
    const max = maxLimitFor(collection.slug, readArgs)
    // без `limit` Payload бере 10, але з `pagination=false` — усю колекцію
    const exceeds =
      readArgs.limit === undefined
        ? readArgs.pagination === false
        : isOutOfRange(readArgs.limit, max)
    if (exceeds) {
      clamped.limit = max
      // щоб у відповіді були totalDocs/hasNextPage і решту можна було дочитати
      clamped.pagination = true
    }
  }

  if (readArgs.depth !== undefined && readArgs.depth > PUBLIC_READ_MAX_DEPTH) {
    clamped.depth = PUBLIC_READ_MAX_DEPTH
  }

  // `joins[chapters][limit]=0` на книзі віддав би всі її розділи з текстом.
  // Join без явного ліміту лишається зі своїм `defaultLimit`
  if (readArgs.joins) {
    const entries = Object.entries(readArgs.joins)
    const exceeds = (join: false | JoinArgs) =>
      join !== false &&
      join.limit !== undefined &&
      isOutOfRange(join.limit, PUBLIC_READ_MAX_LIMIT)
    if (entries.some(([, join]) => exceeds(join))) {
      clamped.joins = Object.fromEntries(
        entries.map(([path, join]) => [
          path,
          exceeds(join) ? { ...join, limit: PUBLIC_READ_MAX_LIMIT } : join,
        ]),
      )
    }
  }

  if (Object.keys(clamped).length === 0) return args

  req.payload.logger.warn({
    msg: '[read-clamp] обрізано публічний REST-запит',
    collection: collection.slug,
    operation,
    requested: {
      depth: readArgs.depth,
      joins: readArgs.joins,
      limit: readArgs.limit,
      pagination: readArgs.pagination,
    },
    applied: clamped,
  })

  Object.assign(args, clamped)
  return args
}

/**
 * Обмежує `limit`, `depth` і ліміти `joins` у REST-читаннях гостей і звичайних читачів.
 * Сам Payload верхньої межі для `limit` не має: `?limit=0` віддає всю колекцію.
 *
 * Обрізає, а не відповідає помилкою: забутий клієнт отримає меншу сторінку, а не 400,
 * і буде видно в логах.
 */
export const publicReadClamp: Plugin = (config: Config): Config => ({
  ...config,
  collections: config.collections?.map((collection) => ({
    ...collection,
    hooks: {
      ...collection.hooks,
      beforeOperation: [...(collection.hooks?.beforeOperation ?? []), clampHook],
    },
  })),
})
// після плагінів, що додають свої колекції
publicReadClamp.order = 60
