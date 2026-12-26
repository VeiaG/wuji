/**
 * Обмін текстом між двома розділами: розділ книги (target) отримує текст із джерела (source),
 * а джерело — старий текст книги. Id розділів не змінюються, тож коментарі, прогрес,
 * закладки й посилання лишаються на місці.
 *
 * Транзакцій може не бути (Mongo без replica set), тому кожна пара міняється в три кроки,
 * і обрив після будь-якого з них нічого не губить:
 *   1. старий текст target кладемо в source.textSwap.pending (власний текст source ще цілий);
 *   2. target отримує текст source і мітку операції;
 *   3. source забирає текст із pending.
 * Наступний запуск бачить pending і завершує або скасовує незакінчену пару.
 *
 * `textSwap` — службове поле лише в Mongo: у конфігу Payload його немає, з API воно зрізається.
 */

type SwapText = { title?: unknown; content?: unknown; isSpoiler?: unknown }

export type SwapDoc = SwapText & {
  _id: unknown
  updatedAt?: Date | string | null
  textSwap?: {
    /** id розділу, з яким зараз обміняно текст */
    peer?: string | null
    /** остання операція, що змінила текст */
    op?: string
    pending?: { op: string; peer: string | null; text: SwapText } | null
  } | null
}

/** Мінімум від колекції Mongo — щоб логіку можна було перевірити без бази */
export type SwapStore = {
  find: (ids: string[]) => Promise<SwapDoc[]>
  /** true — документ знайдено й оновлено */
  update: (filter: Record<string, unknown>, update: Record<string, unknown>) => Promise<boolean>
}

export type SwapPair = { target: string; source: string }
export type SwapMode = 'apply' | 'revert'
export type SwapOutcome = 'swapped' | 'skipped' | 'failed'

const textOf = (doc: SwapDoc): SwapText => ({
  title: doc.title ?? null,
  content: doc.content ?? null,
  isSpoiler: doc.isSpoiler ?? false,
})

/** Завжди новіша за попередню: за `updatedAt` ШІ-чернетки впізнають змінений розділ */
const nextDate = (doc: SwapDoc): Date =>
  new Date(Math.max(Date.now(), new Date(doc.updatedAt ?? 0).getTime() + 1))

/** Збіг, лише якщо розділ не змінили, відколи ми його прочитали (null = поля немає) */
const unchanged = (doc: SwapDoc) => ({ _id: doc._id, updatedAt: doc.updatedAt ?? null })

const finishSource = (store: SwapStore, source: SwapDoc, op: string, peer: string | null, text: SwapText) =>
  store.update(
    { _id: source._id, 'textSwap.pending.op': op },
    { $set: { ...text, updatedAt: nextDate(source), textSwap: { peer, op } } },
  )

async function swapPair(
  store: SwapStore,
  pair: SwapPair,
  mode: SwapMode,
  createId: () => string,
): Promise<SwapOutcome> {
  const load = async () => {
    const docs = await store.find([pair.target, pair.source])
    return {
      target: docs.find((d) => String(d._id) === pair.target),
      source: docs.find((d) => String(d._id) === pair.source),
    }
  }

  let { target, source } = await load()
  if (!target || !source) return 'failed'

  // Незакінчена пара з попереднього запуску
  const pending = source.textSwap?.pending
  let recovered = false
  if (pending) {
    if (target.textSwap?.op === pending.op) {
      if (!(await finishSource(store, source, pending.op, pending.peer, pending.text))) return 'failed'
      recovered = true
    } else {
      await store.update(
        { _id: source._id, 'textSwap.pending.op': pending.op },
        { $unset: { 'textSwap.pending': '' } },
      )
    }
    ;({ target, source } = await load())
    if (!target || !source) return 'failed'
  }

  const isSwapped = target.textSwap?.peer === pair.source && source.textSwap?.peer === pair.target
  if (isSwapped === (mode === 'apply')) return recovered ? 'swapped' : 'skipped'

  const op = createId()
  const peers =
    mode === 'apply' ? { target: pair.source, source: pair.target } : { target: null, source: null }
  const targetText = textOf(target)
  const sourceText = textOf(source)

  const prepared = await store.update(unchanged(source), {
    $set: {
      updatedAt: nextDate(source),
      'textSwap.pending': { op, peer: peers.source, text: targetText },
    },
  })
  if (!prepared) return 'failed'

  const replaced = await store.update(unchanged(target), {
    $set: { ...sourceText, updatedAt: nextDate(target), textSwap: { peer: peers.target, op } },
  })
  if (!replaced) {
    await store.update(
      { _id: source._id, 'textSwap.pending.op': op },
      { $unset: { 'textSwap.pending': '' } },
    )
    return 'failed'
  }

  return (await finishSource(store, source, op, peers.source, targetText)) ? 'swapped' : 'failed'
}

export async function swapPairs(
  store: SwapStore,
  pairs: SwapPair[],
  mode: SwapMode,
  createId: () => string,
): Promise<SwapOutcome[]> {
  const outcomes: SwapOutcome[] = []
  for (const pair of pairs) outcomes.push(await swapPair(store, pair, mode, createId))
  return outcomes
}
