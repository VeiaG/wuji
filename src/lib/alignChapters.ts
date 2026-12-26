/**
 * Зіставлення розділів двох перекладів однієї книги. Просто «за порядком» не можна: один
 * зайвий розділ (інтерлюдія, післямова) зсунув би всі наступні пари на одиницю.
 */

export type AlignItem = {
  id: string
  title: string
  /** розділ, з яким уже обміняно текст */
  peer?: string | null
}

export type Alignment = {
  /** індекси пар: [тут, у джерелі] */
  pairs: [number, number][]
  /** без пари — обмін їх не чіпає */
  targetOnly: number[]
  sourceOnly: number[]
  /** індекс розділу, біля якого пари неоднозначні */
  ambiguousAt: number | null
}

const numberOf = (title: string): string | null => title.match(/\d+/)?.[0] ?? null

export function alignChapters(target: AlignItem[], source: AlignItem[]): Alignment {
  const targetIds = new Set(target.map((c) => c.id))
  const sourceIds = new Set(source.map((c) => c.id))
  const tNumbers = target.map((c) => numberOf(c.title))
  const sNumbers = source.map((c) => numberOf(c.title))
  // Обміняні пари відомі точно, решту впізнаємо за номером у назві
  const tPeers = target.map((c) => (c.peer && sourceIds.has(c.peer) ? c.peer : null))
  const sPeers = source.map((c) => (c.peer && targetIds.has(c.peer) ? c.peer : null))
  const same = (t: number, s: number) =>
    tPeers[t] || sPeers[s]
      ? tPeers[t] === source[s].id || sPeers[s] === target[t].id
      : tNumbers[t] !== null && tNumbers[t] === sNumbers[s]

  // Найдовша спільна підпослідовність; однакові початок і кінець відкидаємо заздалегідь
  let start = 0
  while (start < target.length && start < source.length && same(start, start)) start++
  let tEnd = target.length
  let sEnd = source.length
  while (tEnd > start && sEnd > start && same(tEnd - 1, sEnd - 1)) {
    tEnd--
    sEnd--
  }
  const width = sEnd - start + 1
  const lengths = new Uint16Array((tEnd - start + 1) * width)
  for (let t = tEnd - 1; t >= start; t--) {
    for (let s = sEnd - 1; s >= start; s--) {
      const at = (t - start) * width + (s - start)
      lengths[at] = same(t, s)
        ? lengths[at + width + 1] + 1
        : Math.max(lengths[at + width], lengths[at + 1])
    }
  }

  const matched: [number, number][] = []
  for (let i = 0; i < start; i++) matched.push([i, i])
  for (let t = start, s = start; t < tEnd && s < sEnd; ) {
    const at = (t - start) * width + (s - start)
    if (same(t, s)) matched.push([t++, s++])
    else if (lengths[at + width] >= lengths[at + 1]) t++
    else s++
  }
  for (let i = 0; tEnd + i < target.length; i++) matched.push([tEnd + i, sEnd + i])

  // Проміжки між збігами: порівну з обох боків — пари за порядком (розділ без номера в
  // назві), лише з одного — розділи без пари, інакше вгадувати не беремося
  const result: Alignment = { pairs: [], targetOnly: [], sourceOnly: [], ambiguousAt: null }
  let t = 0
  let s = 0
  for (const [nextT, nextS] of [...matched, [target.length, source.length]]) {
    const tGap = nextT - t
    const sGap = nextS - s
    if (tGap === sGap) {
      for (let i = 0; i < tGap; i++) result.pairs.push([t + i, s + i])
    } else {
      if (tGap > 0 && sGap > 0) result.ambiguousAt ??= t
      for (let i = t; i < nextT; i++) result.targetOnly.push(i)
      for (let i = s; i < nextS; i++) result.sourceOnly.push(i)
    }
    if (nextT < target.length && nextS < source.length) result.pairs.push([nextT, nextS])
    t = nextT + 1
    s = nextS + 1
  }
  return result
}
