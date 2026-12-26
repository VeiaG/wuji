'use client'

import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  Banner,
  Button,
  DialogBody,
  DialogCancel,
  DialogFooter,
  DialogHeader,
  DialogModal,
  SelectInput,
  toast,
  useAuth,
  useConfig,
  useDocumentInfo,
  useModal,
} from '@payloadcms/ui'
import { RichText, type JSXConvertersFunction } from '@payloadcms/richtext-lexical/react'
import type { OptionObject } from 'payload'
import type { BookChapter, User } from '@/payload-types'
import type { SwapBatchResult, SwapPreview } from '@/collections/endpoints/swapBookText'
import type { SwapMode } from '@/lib/chapterTextSwap'
import './BookTextSwap.css'

const baseClass = 'book-text-swap'
const modalSlug = 'book-text-swap'
const BATCH = 50

type ChapterText = Pick<BookChapter, 'id' | 'title' | 'content'>

// Для звірки досить тексту: внутрішні посилання показуємо без адреси
const converters: JSXConvertersFunction = ({ defaultConverters }) => ({
  ...defaultConverters,
  link: ({ node, nodesToJSX }) => <u>{nodesToJSX({ nodes: node.children })}</u>,
})

const getJSON = async <T,>(url: string, init?: RequestInit): Promise<T> => {
  const res = await fetch(url, { credentials: 'include', ...init })
  const json = (await res.json().catch(() => ({}))) as T & { error?: string }
  if (!res.ok) throw new Error(json.error ?? `Помилка ${res.status}`)
  return json
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : 'Невідома помилка')

const ChapterPane = ({ label, chapter }: { label: string; chapter: ChapterText | null }) => (
  <article className={`${baseClass}__pane`}>
    <span className={`${baseClass}__hint`}>{label}</span>
    {chapter ? (
      <>
        <h3 className={`${baseClass}__pane-title`}>{chapter.title}</h3>
        <RichText converters={converters} data={chapter.content as never} />
      </>
    ) : (
      <span className={`${baseClass}__hint`}>Завантаження…</span>
    )}
  </article>
)

/**
 * Кнопка в beforeDocumentControls книги (лише admin): замінити текст розділів новим
 * перекладом з іншої книги або заявки. Тексти міняються місцями, тож обмін можна повернути.
 */
export function BookTextSwap() {
  const { user } = useAuth<User>()
  const { id } = useDocumentInfo()
  const { config } = useConfig()
  const { openModal, isModalOpen } = useModal()

  const [options, setOptions] = useState<OptionObject[] | null>(null)
  const [source, setSource] = useState('')
  const [preview, setPreview] = useState<SwapPreview | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [number, setNumber] = useState(1)
  const [texts, setTexts] = useState<{ key: string; target: ChapterText; source: ChapterText } | null>(null)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const latestSource = useRef('')

  const api = `${config.serverURL}${config.routes.api}`
  const isAdmin = Boolean(user?.roles?.includes('admin'))
  const isOpen = isModalOpen(modalSlug)

  // книги й заявки — при першому відкритті
  useEffect(() => {
    if (!isOpen || options) return
    const query = 'depth=0&pagination=false&limit=0&sort=-createdAt&select[title]=true'
    type List = { docs: { id: string; title: string }[] }
    Promise.all([
      getJSON<List>(`${api}/books?${query}`),
      getJSON<List>(`${api}/bookRequests?${query}&where[requestStatus][equals]=new`),
    ])
      .then(([books, requests]) =>
        setOptions([
          ...requests.docs.map((d) => ({ label: `Заявка: ${d.title}`, value: `bookRequests:${d.id}` })),
          ...books.docs
            .filter((d) => String(d.id) !== String(id))
            .map((d) => ({ label: `Книга: ${d.title}`, value: `books:${d.id}` })),
        ]),
      )
      .catch((error) => {
        setOptions([])
        toast.error(messageOf(error))
      })
  }, [api, id, isOpen, options])

  const loadPreview = useCallback(
    async (value: string) => {
      try {
        const next = await getJSON<SwapPreview>(
          `${api}/books/${id}/text-swap?source=${encodeURIComponent(value)}`,
        )
        if (latestSource.current === value) setPreview(next)
      } catch (error) {
        if (latestSource.current === value) setPreviewError(messageOf(error))
      }
    },
    [api, id],
  )

  const selectSource = (value: string) => {
    latestSource.current = value
    setSource(value)
    setPreview(null)
    setPreviewError(null)
    setNumber(1)
    if (value) void loadPreview(value)
  }

  const pair = preview?.pairs[number - 1]
  // стан обміну в ключі: після обміну тексти треба перечитати
  const pairKey = pair ? `${pair.target.id}:${pair.source.id}:${pair.swapped}` : null
  const targetId = pair?.target.id
  const sourceId = pair?.source.id

  useEffect(() => {
    if (!isOpen || !pairKey || !targetId || !sourceId) return
    let stale = false
    const load = (chapterId: string) =>
      getJSON<ChapterText>(
        `${api}/bookChapters/${chapterId}?depth=1&select[title]=true&select[content]=true`,
      )
    Promise.all([load(targetId), load(sourceId)])
      .then(([target, from]) => {
        if (!stale) setTexts({ key: pairKey, target, source: from })
      })
      .catch((error) => {
        if (!stale) toast.error(messageOf(error))
      })
    return () => {
      stale = true
    }
  }, [api, isOpen, pairKey, sourceId, targetId])

  if (!isAdmin || !id) return null

  const total = preview?.pairs.length ?? 0
  const shown = texts && texts.key === pairKey ? texts : null
  const running = progress !== null
  const ready = Boolean(preview && !preview.problem && !running)
  const goTo = (value: number) => {
    if (Number.isInteger(value)) setNumber(Math.min(Math.max(value, 1), total))
  }

  const run = async (mode: SwapMode) => {
    if (!preview) return
    let offset = 0
    let swapped = 0
    let closedComplaints = 0
    const failed: number[] = []
    setProgress({ done: 0, total })
    try {
      while (offset < total) {
        const result = await getJSON<SwapBatchResult>(`${api}/books/${id}/text-swap`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ source, offset, limit: BATCH, mode }),
        })
        if (result.nextOffset <= offset) break
        offset = result.nextOffset
        swapped += result.swapped
        closedComplaints += result.closedComplaints
        failed.push(...result.failed)
        setProgress({ done: offset, total: result.total })
      }
      if (failed.length > 0) {
        toast.error(
          `Не вдалося обміняти розділи: ${failed.slice(0, 10).join(', ')}${failed.length > 10 ? '…' : ''}. Запустіть ще раз — решту буде пропущено.`,
        )
      } else {
        toast.success(
          `${mode === 'apply' ? 'Обміняно' : 'Повернуто'} розділів: ${swapped}${closedComplaints ? `, закрито скарг: ${closedComplaints}` : ''}`,
        )
      }
    } catch (error) {
      toast.error(`Зупинилося на парі ${offset + 1}: ${messageOf(error)}. Можна запустити ще раз.`)
    } finally {
      await loadPreview(source)
      setProgress(null)
    }
  }

  const activity = preview?.activity
  const hasActivity = activity && Object.values(activity).some((count) => count > 0)

  return (
    <>
      <Button buttonStyle="secondary" margin={false} onClick={() => openModal(modalSlug)} size="medium">
        Замінити текст
      </Button>
      <DialogModal className={`${baseClass}__dialog`} size="large" slug={modalSlug}>
        <DialogHeader title="Замінити текст розділів" />
        <DialogBody>
          <div className={`${baseClass}__body`}>
            <SelectInput
              isClearable
              label="Звідки взяти новий текст"
              name="textSwapSource"
              onChange={(option) => {
                const value = Array.isArray(option) ? option[0]?.value : option?.value
                selectSource(value ? String(value) : '')
              }}
              options={options ?? []}
              path="__textSwapSource"
              placeholder={options ? 'Оберіть книгу або заявку' : 'Завантаження…'}
              readOnly={!options || running}
              value={source}
            />

            {previewError && <Banner type="danger">{previewError}</Banner>}
            {source && !preview && !previewError && (
              <span className={`${baseClass}__hint`}>Звіряємо розділи…</span>
            )}

            {preview && (
              <>
                {preview.problem ? (
                  <Banner type="danger">{preview.problem}</Banner>
                ) : (
                  <p className={`${baseClass}__text`}>
                    Пар розділів: {total}, уже обміняно: {preview.swapped}. Назви й тексти поміняються
                    місцями, а коментарі, відгуки, прогрес і закладки лишаться на місці. Відкриті скарги
                    на замінені розділи закриються без сповіщень.
                  </p>
                )}
                {preview.targetOnly.length + preview.sourceOnly.length > 0 && (
                  <Banner type="warning">
                    <div>
                      Розділи без пари обмін не чіпає. Перевірте, чи так і має бути:
                      <ul className={`${baseClass}__unpaired`}>
                        {preview.targetOnly.map((c) => (
                          <li key={c.id}>
                            лише тут, №{c.number}: {c.title}
                          </li>
                        ))}
                        {preview.sourceOnly.map((c) => (
                          <li key={c.id}>
                            лише в джерелі, №{c.number}: {c.title}
                          </li>
                        ))}
                      </ul>
                    </div>
                  </Banner>
                )}
                {hasActivity && (
                  <Banner type="warning">
                    На книзі-джерелі вже є: відгуків {activity.reviews}, коментарів {activity.comments},
                    закладок {activity.bookmarks}, прогресу {activity.readProgress}. Обмін їх не
                    переносить, а разом із книгою вони видаляться.
                  </Banner>
                )}

                {pair && (
                  <>
                    <div className={`${baseClass}__nav`}>
                      <Button
                        buttonStyle="secondary"
                        disabled={number <= 1}
                        margin={false}
                        onClick={() => goTo(number - 1)}
                        size="medium"
                      >
                        Попередній
                      </Button>
                      <label className={`${baseClass}__number`}>
                        Пара
                        <input
                          max={total}
                          min={1}
                          onChange={(e) => goTo(e.target.valueAsNumber)}
                          type="number"
                          value={number}
                        />
                        з {total}
                      </label>
                      <Button
                        buttonStyle="secondary"
                        disabled={number >= total}
                        margin={false}
                        onClick={() => goTo(number + 1)}
                        size="medium"
                      >
                        Наступний
                      </Button>
                      <Button
                        buttonStyle="secondary"
                        margin={false}
                        onClick={() => goTo(1 + Math.floor(Math.random() * total))}
                        size="medium"
                      >
                        Випадковий
                      </Button>
                      {pair.swapped && <span className={`${baseClass}__hint`}>уже обміняно</span>}
                    </div>
                    {/* одна прокрутка на обидві колонки */}
                    <div className={`${baseClass}__compare`} key={pairKey}>
                      <ChapterPane chapter={shown?.target ?? null} label={`Зараз у цій книзі, розділ №${pair.target.number}`} />
                      <ChapterPane chapter={shown?.source ?? null} label={`Зараз у джерелі, розділ №${pair.source.number}`} />
                    </div>
                  </>
                )}

                <details>
                  <summary>Усі пари назв</summary>
                  <ol className={`${baseClass}__pairs`}>
                    {preview.pairs.map((p, i) => (
                      <li key={p.target.id}>
                        <button onClick={() => goTo(i + 1)} type="button">
                          <span>{i + 1}</span>
                          <span>
                            {p.target.number}. {p.target.title}
                          </span>
                          <span>
                            {p.source.number}. {p.source.title}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ol>
                </details>
              </>
            )}

            {progress && (
              <label className={`${baseClass}__progress`}>
                {progress.done} з {progress.total}. Не закривайте сторінку.
                <progress max={progress.total} value={progress.done} />
              </label>
            )}
          </div>
        </DialogBody>
        <DialogFooter>
          <DialogCancel label="Закрити" />
          {preview && preview.swapped > 0 && (
            <Button
              buttonStyle="secondary"
              disabled={!ready}
              margin={false}
              onClick={() => void run('revert')}
              size="medium"
            >
              Повернути старий текст
            </Button>
          )}
          <Button
            disabled={!ready || preview?.swapped === total}
            margin={false}
            onClick={() => void run('apply')}
            size="medium"
          >
            {preview && preview.swapped > 0 && preview.swapped < total ? 'Продовжити обмін' : 'Обміняти текст'}
          </Button>
        </DialogFooter>
      </DialogModal>
    </>
  )
}
