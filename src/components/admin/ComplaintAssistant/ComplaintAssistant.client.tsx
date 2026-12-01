'use client'

import React, { useEffect, useState } from 'react'
import { Button, Gutter, PlusIcon, useStepNav } from '@payloadcms/ui'
import {
  applyComplaintReview,
  discardComplaintReview,
  getComplaintReview,
} from '@/actions/complaintAssistant'
import { Chat, type Usage } from '../assistant/Chat.client'
import { DraftReview } from '../assistant/DraftReview.client'

const baseClass = 'assistant'

const EXAMPLES = [
  'Давай розбирати скарги',
  'Розбери скарги на найстаріші розділи — по три розділи за раз',
  'Покажи, скільки відкритих скарг і на які книги',
]

export function ComplaintAssistantClient({ initialText }: { initialText?: string }) {
  const { setStepNav } = useStepNav()
  const [session, setSession] = useState(0)
  const [usage, setUsage] = useState<Usage>({ used: 0, limit: null })

  useEffect(() => setStepNav([{ label: 'ШІ-розбір скарг' }]), [setStepNav])

  return (
    <Gutter className={baseClass}>
      <header className={`${baseClass}__header`}>
        <div className={`${baseClass}__heading`}>
          <h1 className={`${baseClass}__title`}>ШІ-розбір скарг</h1>
          <p className={`${baseClass}__lead`}>
            Асистент іде по скаргах читачів розділ за розділом: виправляє текст у чернетці й
            пропонує рішення. Розділи й статуси скарг змінюються лише після вашого перегляду.
          </p>
        </div>
        <div className={`${baseClass}__controls`}>
          <Button
            buttonStyle="secondary"
            margin={false}
            icon={<PlusIcon />}
            iconPosition="left"
            onClick={() => setSession((s) => s + 1)}
          >
            Нова розмова
          </Button>
        </div>
      </header>

      <Chat
        key={session}
        endpoint="complaint-assistant"
        examples={EXAMPLES}
        emptyText="Почніть розбір або попросіть щось конкретне. Наприклад:"
        placeholder="Що розібрати?"
        initialText={session === 0 ? initialText : undefined}
        usage={usage}
        onUsage={setUsage}
        renderReview={({ slug, chatId, onDone }) => (
          <DraftReview
            slug={slug}
            onDone={onDone}
            actions={{
              load: () => getComplaintReview(chatId),
              apply: (keys, verdicts) => applyComplaintReview(chatId, keys, verdicts),
              discard: (keys) => discardComplaintReview(chatId, keys),
            }}
          />
        )}
      />
    </Gutter>
  )
}
