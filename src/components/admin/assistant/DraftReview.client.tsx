'use client'

import React, { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react'
import {
  Banner,
  Button,
  CheckboxInput,
  ChevronIcon,
  ConfirmationModal,
  Drawer,
  NewTabIcon,
  ShimmerEffect,
  toast,
  useModal,
} from '@payloadcms/ui'
import { AlertTriangle } from 'lucide-react'
import type {
  ReviewComplaint,
  ReviewItem,
  ReviewLoad,
  ReviewResult,
  Verdict,
} from '@/lib/assistant/review'
import { PairsDiff } from '../shared/PairsDiff.client'

const b = 'draft-review'

type Filter = 'all' | 'picked' | 'conflicts'
type Verdicts = Record<string, Verdict | null>

export type ReviewActions = {
  load: () => Promise<ReviewLoad>
  /** `verdicts` — рішення по скаргах, змінені користувачем */
  apply: (keys: string[], verdicts: Verdicts) => Promise<ReviewResult>
  discard: (keys: string[]) => Promise<ReviewResult>
}

type Props = {
  slug: string
  actions: ReviewActions
  /** нотатка для асистента про застосоване/відкинуте */
  onDone: (note: string) => void
}

const VERDICTS: { value: Verdict | null; label: string }[] = [
  { value: 'resolved', label: 'Виправлено' },
  { value: 'rejected', label: 'Відхилено' },
  { value: null, label: 'Без рішення' },
]

/** Зміни чернетки на весь екран: вибрати розділи, застосувати їх або повернути */
export function DraftReview({ slug, actions, onDone }: Props) {
  const { modalState, openModal } = useModal()
  const open = !!modalState[slug]?.isOpen
  const confirmSlug = `${slug}-confirm`

  const [items, setItems] = useState<ReviewItem[] | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [verdicts, setVerdicts] = useState<Verdicts>({})
  const [active, setActive] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [pending, start] = useTransition()
  const rootRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  // дії — замикання на chatId, що створюються на кожен рендер батька: тримаємо останні в ref
  const actionsRef = useRef(actions)
  useEffect(() => {
    actionsRef.current = actions
  })

  const show = useCallback((res: ReviewLoad) => {
    if (!res.ok) {
      toast.error(res.error)
      return
    }
    setItems(res.items)
    setVerdicts({})
    // конфліктні розділи застосування однаково пропустить — не відмічаємо їх
    setPicked(new Set(res.items.filter((c) => !c.conflict).map((c) => c.key)))
    setActive((a) =>
      a !== null && res.items.some((c) => c.key === a) ? a : (res.items[0]?.key ?? null),
    )
  }, [])

  useEffect(() => {
    if (!open) return
    rootRef.current?.focus()
    let cancelled = false
    actionsRef.current.load().then((res) => {
      if (!cancelled) show(res)
    })
    return () => {
      cancelled = true
    }
  }, [open, show])

  const all = useMemo(() => items ?? [], [items])
  const shown = useMemo(
    () =>
      all.filter((c) =>
        filter === 'picked' ? picked.has(c.key) : filter === 'conflicts' ? c.conflict : true,
      ),
    [all, filter, picked],
  )
  const current = all.find((c) => c.key === active) ?? shown[0]
  const totals = useMemo(
    () =>
      all.reduce(
        (t, c) => ({
          removed: t.removed + (c.change?.removed ?? 0),
          added: t.added + (c.change?.added ?? 0),
        }),
        { removed: 0, added: 0 },
      ),
    [all],
  )
  const conflicts = all.filter((c) => c.conflict).length
  const complaintCount = all.reduce((n, c) => n + (c.complaints?.length ?? 0), 0)
  const pickedList = all.filter((c) => picked.has(c.key)).map((c) => c.key)
  const verdictOf = (c: ReviewComplaint) => (c.id in verdicts ? verdicts[c.id] : c.verdict)

  const select = (key: string) => {
    setActive(key)
    bodyRef.current?.scrollTo({ top: 0 })
  }
  const move = (step: 1 | -1) => {
    if (!shown.length) return
    const i = shown.findIndex((c) => c.key === current?.key)
    const next = shown[Math.min(shown.length - 1, Math.max(0, i + step))]
    select(next.key)
    listRef.current
      ?.querySelector(`[data-key="${CSS.escape(next.key)}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }
  const toggle = (key: string) =>
    setPicked((s) => {
      const next = new Set(s)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  const onKey = (e: React.KeyboardEvent) => {
    const target = e.target as HTMLElement
    if (target.closest('input, textarea, [contenteditable=true]')) return
    if (e.key === 'j' || e.key === 'ArrowDown') {
      e.preventDefault()
      move(1)
    } else if (e.key === 'k' || e.key === 'ArrowUp') {
      e.preventDefault()
      move(-1)
    } else if (e.key === ' ' && current && !target.closest('button, a')) {
      e.preventDefault()
      toggle(current.key)
    }
  }

  const run = (call: () => Promise<ReviewResult>, done: string) =>
    start(async () => {
      const res = await call()
      if (!res.ok) {
        toast.error(res.error)
        return
      }
      if (res.applied) {
        toast.success(`${done}: ${res.applied}${res.skipped ? `, пропущено: ${res.skipped}` : ''}`)
      } else toast.error('Нічого не застосовано')
      onDone(res.note)
      show(await actionsRef.current.load())
    })

  const title = !items
    ? 'Зміни в чернетці'
    : all.length
      ? [
          `Зміни в чернетці · розділів: ${all.length}`,
          totals.removed || totals.added ? `−${totals.removed} +${totals.added} слів` : '',
          complaintCount ? `скарг: ${complaintCount}` : '',
          conflicts ? `конфліктів: ${conflicts}` : '',
        ]
          .filter(Boolean)
          .join(' · ')
      : 'Зміни в чернетці · змін немає'

  return (
    <Drawer slug={slug} className={`${b}-drawer`} title={title}>
      <div ref={rootRef} className={b} tabIndex={-1} onKeyDown={onKey}>
        <div className={`${b}__panes`}>
          <aside className={`${b}__aside`}>
            <div className={`${b}__filters`}>
              {(
                [
                  ['all', `Усі ${all.length}`],
                  ['picked', `Вибрані ${picked.size}`],
                  ...(conflicts ? [['conflicts', `Конфлікти ${conflicts}`]] : []),
                ] as [Filter, string][]
              ).map(([f, label]) => (
                <Button
                  key={f}
                  buttonStyle={filter === f ? 'secondary' : 'ghost'}
                  margin={false}
                  onClick={() => setFilter(f)}
                >
                  {label}
                </Button>
              ))}
              {all.length > 0 && (
                <span className={`${b}__all`} title="Вибрати всі">
                  <CheckboxInput
                    checked={picked.size === all.length}
                    partialChecked={picked.size > 0 && picked.size < all.length}
                    onToggle={() =>
                      setPicked(
                        picked.size === all.length ? new Set() : new Set(all.map((c) => c.key)),
                      )
                    }
                  />
                </span>
              )}
            </div>
            <div ref={listRef} className={`${b}__list`}>
              {!items && <ShimmerEffect height={240} />}
              {shown.map((c) => (
                <div
                  key={c.key}
                  data-key={c.key}
                  className={`${b}__row${current?.key === c.key ? ` ${b}__row--active` : ''}`}
                  onClick={() => select(c.key)}
                >
                  <span onClick={(e) => e.stopPropagation()}>
                    <CheckboxInput checked={picked.has(c.key)} onToggle={() => toggle(c.key)} />
                  </span>
                  <div className={`${b}__row-main`}>
                    <div className={`${b}__row-top`}>
                      <span className={`${b}__num`}>{c.short}</span>
                      {c.conflict && (
                        <AlertTriangle className={`${b}__warn`} aria-label="Конфлікт" />
                      )}
                      {c.change && !c.change.noPreview ? (
                        <Stats removed={c.change.removed} added={c.change.added} />
                      ) : c.complaints?.length ? (
                        <span className={`${b}__stats`}>скарг: {c.complaints.length}</span>
                      ) : null}
                    </div>
                    <span className={`${b}__row-title`}>{c.title}</span>
                  </div>
                </div>
              ))}
              {items && !shown.length && <p className={`${b}__muted`}>Тут нічого немає.</p>}
            </div>
          </aside>

          <div ref={bodyRef} className={`${b}__body`}>
            {current ? (
              <ItemView
                item={current}
                verdictOf={verdictOf}
                onVerdict={(id, v) => setVerdicts((s) => ({ ...s, [id]: v }))}
              />
            ) : items ? (
              <p className={`${b}__placeholder`}>Немає змін для перегляду.</p>
            ) : (
              <ShimmerEffect height={320} />
            )}
          </div>
        </div>

        <footer className={`${b}__footer`}>
          <Button
            buttonStyle="secondary"
            round
            margin={false}
            icon={<ChevronIcon direction="up" />}
            aria-label="Попередній розділ"
            disabled={!shown.length}
            onClick={() => move(-1)}
          />
          <Button
            buttonStyle="secondary"
            round
            margin={false}
            icon={<ChevronIcon direction="down" />}
            aria-label="Наступний розділ"
            disabled={!shown.length}
            onClick={() => move(1)}
          />
          {current && (
            <CheckboxInput
              label={`Вибрати: ${current.short}`}
              checked={picked.has(current.key)}
              onToggle={() => toggle(current.key)}
            />
          )}
          <span className={`${b}__hint`}>J/K або ↑/↓ — перехід, пробіл — вибрати</span>
          <div className={`${b}__actions`}>
            <Button
              buttonStyle="secondary"
              margin={false}
              disabled={pending || !picked.size}
              onClick={() => run(() => actionsRef.current.discard(pickedList), 'Відкинуто')}
            >
              Відкинути: {picked.size}
            </Button>
            <Button
              margin={false}
              disabled={pending || !picked.size}
              onClick={() => openModal(confirmSlug)}
            >
              {pending ? 'Обробка…' : `Застосувати: ${picked.size}`}
            </Button>
          </div>
        </footer>
      </div>

      <ConfirmationModal
        modalSlug={confirmSlug}
        heading="Застосувати зміни?"
        body={`Буде застосовано розділів: ${picked.size}. Відкату немає — зміни остаточні.${
          complaintCount ? ' Автори скарг із рішенням «Виправлено» отримають сповіщення.' : ''
        }`}
        confirmLabel="Застосувати"
        onConfirm={() => run(() => actionsRef.current.apply(pickedList, verdicts), 'Застосовано')}
      />
    </Drawer>
  )
}

function Stats({ removed, added }: { removed: number; added: number }) {
  return (
    <span className={`${b}__stats`}>
      <span className={`${b}__removed`}>−{removed}</span>{' '}
      <span className={`${b}__added`}>+{added}</span>
    </span>
  )
}

function ItemView({
  item,
  verdictOf,
  onVerdict,
}: {
  item: ReviewItem
  verdictOf: (c: ReviewComplaint) => Verdict | null
  onVerdict: (id: string, v: Verdict | null) => void
}) {
  const change = item.change
  const places = change ? change.hunks.length + change.moreHunks : 0

  return (
    <div className={`${b}__chapter`}>
      <div className={`${b}__chapter-head`}>
        <div className={`${b}__chapter-heading`}>
          <p className={`${b}__muted`}>{item.heading}</p>
          <h2 className={`${b}__chapter-title`}>{item.title}</h2>
          {change && !change.noPreview && (
            <p className={`${b}__muted`}>
              <Stats removed={change.removed} added={change.added} /> слів
              {places > 0 && ` · місць у тексті: ${places}`}
            </p>
          )}
        </div>
        {item.href && (
          <Button
            el="anchor"
            url={item.href}
            newTab
            buttonStyle="secondary"
            margin={false}
            icon={<NewTabIcon />}
          >
            Відкрити розділ
          </Button>
        )}
      </div>

      {item.conflict && (
        <Banner type="danger">
          Розділ змінили після створення чернетки. Його застосування буде пропущено, щоб не втратити
          ту зміну: відкиньте його тут і попросіть асистента повторити.
        </Banner>
      )}

      {item.complaints && item.complaints.length > 0 && (
        <section className={`${b}__section`}>
          <h3 className={`${b}__section-title`}>Скарги</h3>
          {item.complaints.map((c) => {
            const verdict = verdictOf(c)
            return (
              <div key={c.id} className={`${b}__complaint`}>
                <blockquote className={`${b}__quote`}>{c.selectedText}</blockquote>
                {c.description && <p className={`${b}__complaint-text`}>{c.description}</p>}
                {c.note && <p className={`${b}__muted`}>Асистент: {c.note}</p>}
                <div className={`${b}__verdicts`}>
                  {VERDICTS.map((v) => (
                    <Button
                      key={String(v.value)}
                      buttonStyle={verdict === v.value ? 'secondary' : 'ghost'}
                      margin={false}
                      onClick={() => onVerdict(c.id, v.value)}
                    >
                      {v.label}
                    </Button>
                  ))}
                  <Button
                    el="anchor"
                    url={c.href}
                    newTab
                    buttonStyle="ghost"
                    margin={false}
                    icon={<NewTabIcon />}
                  >
                    Скарга
                  </Button>
                </div>
              </div>
            )
          })}
        </section>
      )}

      {!change ? (
        item.complaints?.length ? (
          <p className={`${b}__muted`}>Текст розділу не змінювався.</p>
        ) : null
      ) : change.noPreview ? (
        <Banner>
          Diff показується лише для перших 250 змінених розділів. Цей розділ можна застосувати без
          попереднього перегляду або перевірити після застосування.
        </Banner>
      ) : (
        <>
          {change.titleChange && (
            <section className={`${b}__section`}>
              <h3 className={`${b}__section-title`}>Назва</h3>
              <PairsDiff pairs={[change.titleChange]} applied={false} />
            </section>
          )}
          {change.hunks.length > 0 && (
            <section className={`${b}__section`}>
              <h3 className={`${b}__section-title`}>Текст</h3>
              {change.hunks.map((h, i) => (
                <div key={i} className={`${b}__hunk`}>
                  <div className={`${b}__hunk-head`}>¶ {h.paragraph}</div>
                  <div className={`${b}__hunk-body`}>
                    {h.contextBefore && <p className={`${b}__context`}>{h.contextBefore}</p>}
                    <PairsDiff pairs={[{ before: h.before, after: h.after }]} applied={false} />
                    {h.contextAfter && <p className={`${b}__context`}>{h.contextAfter}</p>}
                  </div>
                </div>
              ))}
              {change.moreHunks > 0 && (
                <p className={`${b}__muted`}>
                  І ще місць: {change.moreHunks}. Усі зміни видно в розділі після застосування.
                </p>
              )}
            </section>
          )}
        </>
      )}
    </div>
  )
}
