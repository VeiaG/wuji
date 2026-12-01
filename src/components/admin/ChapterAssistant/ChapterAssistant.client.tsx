'use client'

import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useChat } from '@ai-sdk/react'
import { DefaultChatTransport } from 'ai'
import {
  ArrowIcon,
  Banner,
  Button,
  Gutter,
  PlusIcon,
  SelectInput,
  useConfig,
  useModal,
  useStepNav,
} from '@payloadcms/ui'
import { Loader2 } from 'lucide-react'
import type { AssistantMessage } from '@/app/(payload)/api/chapter-assistant/route'
import { getAssistantUsage } from '@/actions/chapterAssistant'
import { AssistantPart } from './AssistantParts.client'
import { DraftReview } from './DraftReview.client'
import './ChapterAssistant.css'

const baseClass = 'chapter-assistant'

type BookOption = { value: string; label: string }
type Usage = { used: number; limit: number | null }

type Props = {
  books: BookOption[]
  initialBookId: string | null
  initialUsage: Usage
}

const EXAMPLES = [
  'Заміни «Тяньланьська магічна старша школа» на «Старша магічна школа Тяньлань» в усіх відмінках',
  'Знайди розділи з англійськими назвами й переклади їх',
  'Прибери з тексту перший рядок, якщо він повторює назву розділу',
]

export function ChapterAssistantClient({ books, initialBookId, initialUsage }: Props) {
  const { setStepNav } = useStepNav()
  const [bookId, setBookId] = useState<string | null>(initialBookId)
  const [session, setSession] = useState(0)
  const [usage, setUsage] = useState<Usage>(initialUsage)

  useEffect(() => setStepNav([{ label: 'ШІ-асистент' }]), [setStepNav])

  const selectBook = (value: string | null) => {
    setBookId(value)
    const url = new URL(window.location.href)
    if (value) url.searchParams.set('book', value)
    else url.searchParams.delete('book')
    window.history.replaceState(null, '', url)
  }

  return (
    <Gutter className={baseClass}>
      <header className={`${baseClass}__header`}>
        <div className={`${baseClass}__heading`}>
          <h1 className={`${baseClass}__title`}>ШІ-асистент</h1>
          <p className={`${baseClass}__lead`}>
            Асистент шукає й змінює розділи в чернетці. Справжні розділи змінюються лише тоді, коли
            ви переглянете й застосуєте зміни.
          </p>
        </div>
        <div className={`${baseClass}__controls`}>
          <div className={`${baseClass}__book`}>
            <SelectInput
              name="chapter-assistant-book"
              path="chapter-assistant-book"
              label="Книга"
              placeholder="Виберіть книгу"
              options={books}
              value={bookId ?? undefined}
              isClearable={false}
              onChange={(option) => {
                const value = option && !Array.isArray(option) ? String(option.value) : null
                selectBook(value)
              }}
            />
          </div>
          {bookId && (
            <Button
              buttonStyle="secondary"
              margin={false}
              icon={<PlusIcon />}
              iconPosition="left"
              onClick={() => setSession((s) => s + 1)}
            >
              Нова розмова
            </Button>
          )}
        </div>
      </header>

      {bookId ? (
        // нова книга чи «Нова розмова» — нова розмова й нова чернетка
        <Chat key={`${bookId}:${session}`} bookId={bookId} usage={usage} onUsage={setUsage} />
      ) : (
        <Banner>Виберіть книгу, щоб почати розмову.</Banner>
      )}
    </Gutter>
  )
}

function Chat({
  bookId,
  usage,
  onUsage,
}: {
  bookId: string
  usage: Usage
  onUsage: (u: Usage) => void
}) {
  const { config } = useConfig()
  const { openModal } = useModal()
  const [text, setText] = useState('')
  // що користувач зробив із чернеткою після свого останнього повідомлення — асистент дізнається
  // про це з наступним
  const [notes, setNotes] = useState<string[]>([])
  const [transport] = useState(
    () =>
      new DefaultChatTransport<AssistantMessage>({
        api: `${config.serverURL}${config.routes.api}/chapter-assistant`,
        body: { bookId },
        credentials: 'include',
      }),
  )
  const {
    id: chatId,
    messages,
    sendMessage,
    status,
    stop,
    error,
  } = useChat<AssistantMessage>({ transport })
  const busy = status === 'submitted' || status === 'streaming'
  const reviewSlug = `draft-review-${chatId}`
  const inputRef = useRef<HTMLTextAreaElement>(null)

  // автоскрол: тримаємось низу, поки користувач сам не прокрутив угору
  const endRef = useRef<HTMLDivElement>(null)
  const [atBottom, setAtBottom] = useState(true)
  const atBottomRef = useRef(true)
  useEffect(() => {
    const el = endRef.current
    if (!el) return
    const io = new IntersectionObserver(
      ([entry]) => {
        atBottomRef.current = entry.isIntersecting
        setAtBottom(entry.isIntersecting)
      },
      { rootMargin: '0px 0px 120px 0px' },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [])
  const scrollToEnd = useCallback((smooth = false) => {
    endRef.current?.scrollIntoView({ block: 'end', behavior: smooth ? 'smooth' : 'auto' })
  }, [])
  useEffect(() => {
    if (atBottomRef.current) scrollToEnd()
  }, [messages, status, scrollToEnd])

  // після кожного ходу оновлюємо залишок ліміту
  useEffect(() => {
    if (status === 'ready' || status === 'error') {
      void getAssistantUsage().then(onUsage)
    }
  }, [status, onUsage])

  const limitReached = usage.limit !== null && usage.used >= usage.limit

  const send = () => {
    const message = text.trim()
    if (!message || busy || limitReached) return
    void sendMessage({ text: notes.length ? `${notes.join('\n')}\n\n${message}` : message })
    setNotes([])
    setText('')
    atBottomRef.current = true
    requestAnimationFrame(() => scrollToEnd(true))
  }

  const last = messages.at(-1)

  return (
    <div className={`${baseClass}__chat`}>
      <div className={`${baseClass}__messages`}>
        {messages.length === 0 && (
          <div className={`${baseClass}__empty`}>
            <p>Опишіть, що змінити в розділах книги. Наприклад:</p>
            <div className={`${baseClass}__examples`}>
              {EXAMPLES.map((ex) => (
                <button
                  key={ex}
                  type="button"
                  className={`${baseClass}__example`}
                  onClick={() => {
                    setText(ex)
                    inputRef.current?.focus()
                  }}
                >
                  {ex}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((m) =>
          m.role === 'user' ? (
            <div key={m.id} className={`${baseClass}__bubble`}>
              {m.parts.map((p) => (p.type === 'text' ? p.text : '')).join('')}
            </div>
          ) : (
            <div key={m.id} className={`${baseClass}__reply`}>
              {m.parts.map((p, i) => (
                <AssistantPart
                  key={i}
                  part={p}
                  streaming={busy && m === last}
                  canReview={!busy}
                  onReview={() => openModal(reviewSlug)}
                />
              ))}
            </div>
          ),
        )}

        {status === 'submitted' && (
          <span className={`${baseClass}__thinking`}>
            <Loader2 className="ca-trace__spin" aria-hidden />
            Думає…
          </span>
        )}
        {error && <Banner type="danger">{error.message}</Banner>}
      </div>

      <DraftReview
        slug={reviewSlug}
        bookId={bookId}
        chatId={chatId}
        onDone={(note) => setNotes((n) => [...n, note])}
      />

      <form
        className={`${baseClass}__composer`}
        onSubmit={(e) => {
          e.preventDefault()
          send()
        }}
      >
        {!atBottom && messages.length > 0 && (
          <Button
            className={`${baseClass}__to-end`}
            buttonStyle="secondary"
            size="large"
            round
            margin={false}
            icon={<ArrowIcon direction="down" />}
            aria-label="Прокрутити донизу"
            onClick={() => {
              atBottomRef.current = true
              scrollToEnd(true)
            }}
          />
        )}
        {notes.length > 0 && (
          <p className={`${baseClass}__notes`}>
            {notes.join(' ')} Асистент дізнається про це з наступним повідомленням.
          </p>
        )}
        <div className={`${baseClass}__box`}>
          <textarea
            ref={inputRef}
            className={`${baseClass}__input`}
            rows={2}
            value={text}
            disabled={limitReached}
            placeholder={limitReached ? 'Денний ліміт вичерпано' : 'Що змінити в розділах?'}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                send()
              }
            }}
          />
          <div className={`${baseClass}__bar`}>
            <span className={`${baseClass}__hint`}>
              Enter — надіслати, Shift+Enter — новий рядок
              {usage.limit !== null &&
                ` · сьогодні ${formatTokens(usage.used)} з ${formatTokens(usage.limit)} токенів`}
            </span>
            {messages.length > 0 && (
              <Button
                buttonStyle="ghost"
                size="large"
                margin={false}
                disabled={busy}
                onClick={() => openModal(reviewSlug)}
              >
                Переглянути чернетку
              </Button>
            )}
            {busy ? (
              <Button buttonStyle="secondary" size="large" margin={false} onClick={() => stop()}>
                Зупинити
              </Button>
            ) : (
              <Button
                type="submit"
                size="large"
                round
                margin={false}
                icon={<ArrowIcon />}
                aria-label="Надіслати"
                disabled={!text.trim() || limitReached}
              />
            )}
          </div>
        </div>
      </form>
      {/* маркер низу — під полем вводу, щоб прокрутка не ховала останнє повідомлення за ним */}
      <div ref={endRef} className={`${baseClass}__end`} />
    </div>
  )
}

const formatTokens = (n: number) => n.toLocaleString('uk-UA')
