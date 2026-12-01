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
  useConfig,
  useModal,
} from '@payloadcms/ui'
import { formatAdminURL } from 'payload/shared'
import { AlertTriangle } from 'lucide-react'
import {
  applyDraftChanges,
  discardDraftChanges,
  getDraftChanges,
  type DraftChange,
} from '@/actions/chapterAssistant'
import { PairsDiff } from '../shared/PairsDiff.client'

const b = 'draft-review'

type Filter = 'all' | 'picked' | 'conflicts'

type Props = {
  slug: string
  bookId: string
  chatId: string
  /** нотатка для асистента про застосоване/відкинуте */
  onDone: (note: string) => void
}

const listChapters = (xs: number[]) =>
  xs.length > 12 ? `${xs.slice(0, 12).join(', ')} і ще ${xs.length - 12}` : xs.join(', ')

/** Зміни чернетки на весь екран: вибрати розділи, застосувати їх або повернути */
export function DraftReview({ slug, bookId, chatId, onDone }: Props) {
  const { modalState, openModal } = useModal()
  const open = !!modalState[slug]?.isOpen
  const confirmSlug = `${slug}-confirm`

  const [changes, setChanges] = useState<DraftChange[] | null>(null)
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const [active, setActive] = useState<number | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [pending, start] = useTransition()
  const rootRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)

  const show = useCallback((res: Awaited<ReturnType<typeof getDraftChanges>>) => {
    if (!res.ok) {
      toast.error(res.error)
      return
    }
    setChanges(res.changes)
    // конфліктні розділи застосування однаково пропустить — не відмічаємо їх
    setPicked(new Set(res.changes.filter((c) => !c.conflict).map((c) => c.chapter)))
    setActive((a) =>
      a !== null && res.changes.some((c) => c.chapter === a)
        ? a
        : (res.changes[0]?.chapter ?? null),
    )
  }, [])

  useEffect(() => {
    if (!open) return
    rootRef.current?.focus()
    let cancelled = false
    getDraftChanges(bookId, chatId).then((res) => {
      if (!cancelled) show(res)
    })
    return () => {
      cancelled = true
    }
  }, [open, bookId, chatId, show])

  const all = useMemo(() => changes ?? [], [changes])
  const shown = useMemo(
    () =>
      all.filter((c) =>
        filter === 'picked' ? picked.has(c.chapter) : filter === 'conflicts' ? c.conflict : true,
      ),
    [all, filter, picked],
  )
  const current = all.find((c) => c.chapter === active) ?? shown[0]
  const totals = useMemo(
    () =>
      all.reduce((t, c) => ({ removed: t.removed + c.removed, added: t.added + c.added }), {
        removed: 0,
        added: 0,
      }),
    [all],
  )
  const conflicts = all.filter((c) => c.conflict).length
  const pickedList = [...picked].sort((x, y) => x - y)

  const select = (chapter: number) => {
    setActive(chapter)
    bodyRef.current?.scrollTo({ top: 0 })
  }
  const move = (step: 1 | -1) => {
    if (!shown.length) return
    const i = shown.findIndex((c) => c.chapter === current?.chapter)
    const next = shown[Math.min(shown.length - 1, Math.max(0, i + step))]
    select(next.chapter)
    listRef.current
      ?.querySelector(`[data-chapter="${next.chapter}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }
  const toggle = (chapter: number) =>
    setPicked((s) => {
      const next = new Set(s)
      if (next.has(chapter)) next.delete(chapter)
      else next.add(chapter)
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
      toggle(current.chapter)
    }
  }

  const apply = () =>
    start(async () => {
      const res = await applyDraftChanges(bookId, chatId, pickedList)
      if (!res.ok) {
        toast.error(res.error)
        return
      }
      const { applied, skipped } = res
      if (applied.length) {
        toast.success(
          `Збережено розділів: ${applied.length}${skipped.length ? `, не застосовано: ${skipped.length}` : ''}`,
        )
      } else toast.error('Жоден розділ не застосовано')
      onDone(
        `[Я застосував розділи: ${listChapters(applied) || 'жодного'}.${
          skipped.length
            ? ` Не застосовано: ${skipped.map((s) => `${s.chapter} (${s.reason})`).join(', ')}.`
            : ''
        }]`,
      )
      show(await getDraftChanges(bookId, chatId))
    })

  const discard = () =>
    start(async () => {
      const res = await discardDraftChanges(bookId, chatId, pickedList)
      if (!res.ok) {
        toast.error(res.error)
        return
      }
      toast.success(`Повернуто розділів: ${pickedList.length}`)
      onDone(`[Я відкинув зміни в розділах: ${listChapters(pickedList)}.]`)
      show(await getDraftChanges(bookId, chatId))
    })

  const title = !changes
    ? 'Зміни в чернетці'
    : all.length
      ? `Зміни в чернетці · розділів: ${all.length} · −${totals.removed} +${totals.added} слів${
          conflicts ? ` · конфліктів: ${conflicts}` : ''
        }`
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
                        picked.size === all.length ? new Set() : new Set(all.map((c) => c.chapter)),
                      )
                    }
                  />
                </span>
              )}
            </div>
            <div ref={listRef} className={`${b}__list`}>
              {!changes && <ShimmerEffect height={240} />}
              {shown.map((c) => (
                <div
                  key={c.chapter}
                  data-chapter={c.chapter}
                  className={`${b}__row${current?.chapter === c.chapter ? ` ${b}__row--active` : ''}`}
                  onClick={() => select(c.chapter)}
                >
                  <span onClick={(e) => e.stopPropagation()}>
                    <CheckboxInput
                      checked={picked.has(c.chapter)}
                      onToggle={() => toggle(c.chapter)}
                    />
                  </span>
                  <div className={`${b}__row-main`}>
                    <div className={`${b}__row-top`}>
                      <span className={`${b}__num`}>{c.chapter}</span>
                      {c.conflict && (
                        <AlertTriangle className={`${b}__warn`} aria-label="Конфлікт" />
                      )}
                      {!c.noPreview && <Stats removed={c.removed} added={c.added} />}
                    </div>
                    <span className={`${b}__row-title`}>{c.title}</span>
                  </div>
                </div>
              ))}
              {changes && !shown.length && <p className={`${b}__muted`}>Тут нічого немає.</p>}
            </div>
          </aside>

          <div ref={bodyRef} className={`${b}__body`}>
            {current ? (
              <ChapterDiff change={current} />
            ) : changes ? (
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
              label={`Вибрати розділ ${current.chapter}`}
              checked={picked.has(current.chapter)}
              onToggle={() => toggle(current.chapter)}
            />
          )}
          <span className={`${b}__hint`}>J/K або ↑/↓ — перехід, пробіл — вибрати</span>
          <div className={`${b}__actions`}>
            <Button
              buttonStyle="secondary"
              margin={false}
              disabled={pending || !picked.size}
              onClick={discard}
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
        body={`Буде змінено розділів: ${picked.size}. Відкату немає — зміни остаточні.`}
        confirmLabel="Застосувати"
        onConfirm={apply}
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

function ChapterDiff({ change }: { change: DraftChange }) {
  const { config } = useConfig()
  const href = formatAdminURL({
    adminRoute: config.routes.admin,
    path: `/collections/bookChapters/${change.id}`,
  })
  const places = change.hunks.length + change.moreHunks

  return (
    <div className={`${b}__chapter`}>
      <div className={`${b}__chapter-head`}>
        <div className={`${b}__chapter-heading`}>
          <p className={`${b}__muted`}>Розділ {change.chapter}</p>
          <h2 className={`${b}__chapter-title`}>{change.title}</h2>
          {!change.noPreview && (
            <p className={`${b}__muted`}>
              <Stats removed={change.removed} added={change.added} /> слів
              {places > 0 && ` · місць у тексті: ${places}`}
            </p>
          )}
        </div>
        <Button
          el="anchor"
          url={href}
          newTab
          buttonStyle="secondary"
          margin={false}
          icon={<NewTabIcon />}
        >
          Відкрити розділ
        </Button>
      </div>

      {change.conflict && (
        <Banner type="danger">
          Розділ змінили після створення чернетки. Його застосування буде пропущено, щоб не втратити
          ту зміну: відкиньте його тут і попросіть асистента повторити.
        </Banner>
      )}

      {change.noPreview ? (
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
