'use client'

import React, { useEffect, useState } from 'react'
import { Banner, Button, Gutter, PlusIcon, SelectInput, useStepNav } from '@payloadcms/ui'
import { applyDraftChanges, discardDraftChanges, getDraftChanges } from '@/actions/chapterAssistant'
import { Chat, type Usage } from '../assistant/Chat.client'
import { DraftReview } from '../assistant/DraftReview.client'

const baseClass = 'assistant'

type BookOption = { value: string; label: string }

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
        <Chat
          key={`${bookId}:${session}`}
          endpoint="chapter-assistant"
          body={{ bookId }}
          examples={EXAMPLES}
          emptyText="Опишіть, що змінити в розділах книги. Наприклад:"
          placeholder="Що змінити в розділах?"
          usage={usage}
          onUsage={setUsage}
          renderReview={({ slug, chatId, onDone }) => (
            <DraftReview
              slug={slug}
              onDone={onDone}
              actions={{
                load: () => getDraftChanges(bookId, chatId),
                apply: (keys) => applyDraftChanges(bookId, chatId, keys),
                discard: (keys) => discardDraftChanges(bookId, chatId, keys),
              }}
            />
          )}
        />
      ) : (
        <Banner>Виберіть книгу, щоб почати розмову.</Banner>
      )}
    </Gutter>
  )
}
