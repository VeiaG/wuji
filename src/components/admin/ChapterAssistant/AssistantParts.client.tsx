'use client'

import React from 'react'
import { Streamdown } from 'streamdown'
import { Button } from '@payloadcms/ui'
import {
  BookOpenText,
  Brain,
  ChevronRight,
  Database,
  FileDiff,
  Loader2,
  PencilLine,
  Search,
  Undo2,
} from 'lucide-react'
import type { AssistantMessage } from '@/app/(payload)/api/chapter-assistant/route'

export type Part = AssistantMessage['parts'][number]
type ToolPart = Extract<Part, { toolCallId: string }>

const b = 'ca-trace'

/** Відповідь моделі — markdown, що дописується під час стрімінгу */
export function Markdown({ text, streaming }: { text: string; streaming?: boolean }) {
  return (
    <Streamdown
      className="ca-md"
      isAnimating={streaming}
      controls={false}
      // без rehype-raw: HTML у відповіді моделі не рендеримо
      rehypePlugins={[]}
    >
      {text}
    </Streamdown>
  )
}

type Status = 'running' | 'error' | undefined

function TraceLine({
  icon,
  status,
  children,
}: {
  icon: React.ReactNode
  status?: Status
  children: React.ReactNode
}) {
  return (
    <span className={`${b}__line`} data-status={status}>
      <span className={`${b}__icon`} aria-hidden>
        {status === 'running' ? <Loader2 className={`${b}__spin`} /> : icon}
      </span>
      <span className={`${b}__title`}>{children}</span>
    </span>
  )
}

/** Рядок кроку, що розгортається в подробиці */
function TraceDetails({
  icon,
  status,
  title,
  children,
}: {
  icon: React.ReactNode
  status?: Status
  title: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <details className={`${b}__details`}>
      <summary className={`${b}__summary`}>
        <TraceLine icon={icon} status={status}>
          {title}
        </TraceLine>
        <ChevronRight className={`${b}__chevron`} aria-hidden />
      </summary>
      <div className={`${b}__content`}>{children}</div>
    </details>
  )
}

export function AssistantPart({
  part,
  streaming,
  canReview,
  onReview,
}: {
  part: Part
  streaming: boolean
  canReview: boolean
  onReview: () => void
}) {
  if (part.type === 'text') {
    return part.text ? <Markdown text={part.text} streaming={streaming} /> : null
  }

  if (part.type === 'reasoning') {
    if (!part.text.trim()) return null
    const thinking = part.state === 'streaming'
    return (
      <div className={b}>
        <TraceDetails
          icon={<Brain />}
          status={thinking ? 'running' : undefined}
          title={thinking ? 'Думає' : 'Міркування'}
        >
          <p className={`${b}__reasoning`}>{part.text}</p>
        </TraceDetails>
      </div>
    )
  }

  if (part.type === 'tool-show_changes') {
    if (part.state !== 'output-available') return null
    return (
      <div className="ca-proposal">
        <div className="ca-proposal__text">
          <FileDiff className="ca-proposal__icon" aria-hidden />
          <Markdown text={part.output.summary} />
        </div>
        <Button margin={false} disabled={!canReview} onClick={onReview}>
          Переглянути зміни
        </Button>
      </div>
    )
  }

  if ('toolCallId' in part) return <ToolLine part={part} streaming={streaming} />
  return null
}

function ToolLine({ part: p, streaming }: { part: ToolPart; streaming: boolean }) {
  let icon: React.ReactNode
  let title: string
  switch (p.type) {
    case 'tool-search_chapters':
      icon = <Search />
      title = `Пошук «${p.input?.query ?? '…'}»`
      break
    case 'tool-read_chapter':
      icon = <BookOpenText />
      title = `Прочитав розділ ${p.input?.chapter ?? '…'}`
      break
    case 'tool-sql':
      icon = <Database />
      title = /^\s*update\b/i.test(p.input?.sql ?? '')
        ? 'Змінив чернетку через SQL'
        : 'Запит до розділів'
      break
    case 'tool-edit_chapters':
      icon = <PencilLine />
      title = `Правки в чернетці: ${p.input?.edits?.length ?? '…'}`
      break
    case 'tool-revert_chapters':
      icon = <Undo2 />
      title = p.input?.chapters
        ? `Повернув розділи в чернетці: ${p.input.chapters.length}`
        : 'Повернув чернетку до початкового стану'
      break
    default:
      return null
  }

  if (p.state === 'output-error') {
    return (
      <div className={b}>
        <TraceLine icon={icon} status="error">
          {title}: {p.errorText}
        </TraceLine>
      </div>
    )
  }
  if (p.state !== 'output-available') {
    return (
      <div className={b}>
        <TraceLine icon={icon} status={streaming ? 'running' : 'error'}>
          {streaming ? title : `${title}: зупинено`}
        </TraceLine>
      </div>
    )
  }

  switch (p.type) {
    case 'tool-sql': {
      const out = p.output
      const summary =
        'error' in out
          ? out.error
          : 'rows' in out
            ? `рядків: ${out.totalRows}`
            : `змінено розділів: ${out.updated}`
      return (
        <div className={b}>
          <TraceDetails
            icon={icon}
            status={'error' in out ? 'error' : undefined}
            title={`${title}: ${summary}`}
          >
            <pre className={`${b}__code`}>{p.input.sql}</pre>
          </TraceDetails>
        </div>
      )
    }
    case 'tool-edit_chapters': {
      const failed = p.output.results.filter((r) => r.error)
      if (!failed.length) {
        return (
          <div className={b}>
            <TraceLine icon={icon}>{title}</TraceLine>
          </div>
        )
      }
      return (
        <div className={b}>
          <TraceDetails icon={icon} status="error" title={`${title}, не вдалося: ${failed.length}`}>
            <ul className={`${b}__list`}>
              {failed.map((r, i) => (
                <li key={i}>
                  <span className={`${b}__num`}>{r.chapter}</span> «{r.find}»: {r.error}
                </li>
              ))}
            </ul>
          </TraceDetails>
        </div>
      )
    }
    case 'tool-search_chapters': {
      const out = p.output
      const forms = Object.entries(out.forms)
      return (
        <div className={b}>
          <TraceDetails
            icon={icon}
            title={`${title}: ${
              out.totalMatches
                ? `${out.totalMatches} збігів у ${out.chapters.length} розд.`
                : 'нічого'
            }`}
          >
            {forms.length > 0 && (
              <div className={`${b}__forms`}>
                {forms.map(([form, n]) => (
                  <span key={form} className={`${b}__form`}>
                    {form} <span className={`${b}__num`}>{n}</span>
                  </span>
                ))}
              </div>
            )}
            <ul className={`${b}__list`}>
              {out.hits.map((h, i) => (
                <li key={i}>
                  <span className={`${b}__num`}>{h.chapter}</span>
                  {h.in === 'title' && ' (назва)'}: {h.snippet}
                </li>
              ))}
            </ul>
          </TraceDetails>
        </div>
      )
    }
    default:
      return (
        <div className={b}>
          <TraceLine icon={icon}>{title}</TraceLine>
        </div>
      )
  }
}
