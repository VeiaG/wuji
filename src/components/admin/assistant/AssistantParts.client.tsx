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
  FileSearch,
  Gavel,
  ListChecks,
  Loader2,
  PencilLine,
  Search,
  Undo2,
} from 'lucide-react'
import type { UIMessage } from 'ai'

// Частини відповіді асистента — спільні для асистента розділів і розбору скарг. Інструменти
// розпізнаються за назвою; вхід і вихід описано тут мінімально, лише для підписів.

export type Part = UIMessage['parts'][number]

type ToolInput = {
  query?: string
  chapter?: number | string
  chapterId?: string
  sql?: string
  edits?: { chapter: number | string; find: string }[]
  chapters?: unknown[]
  verdicts?: { complaintId: string; verdict: string }[]
}
type ToolPart = {
  type: string
  toolCallId: string
  state: string
  input?: ToolInput
  output?: unknown
  errorText?: string
}

type SearchOut = {
  totalMatches: number
  chapters: unknown[]
  forms: Record<string, number>
  hits: { chapter?: number | string; in: string; snippet: string }[]
}
type SqlOut = { error: string } | { rows: unknown[]; totalRows: number } | { updated: number }
type EditOut = { results: { chapter: number | string; find: string; error?: string }[] }
type ListOut = { openComplaints: number; chapters: unknown[] }
type OpenOut = { number: number | null; title: string; complaints: unknown[] }
type VerdictsOut = { results: { complaintId: string; error?: string }[] }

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

  if (!('toolCallId' in part)) return null
  const p = part as unknown as ToolPart

  if (p.type === 'tool-show_changes') {
    if (p.state !== 'output-available') return null
    return (
      <div className="ca-proposal">
        <div className="ca-proposal__text">
          <FileDiff className="ca-proposal__icon" aria-hidden />
          <Markdown text={(p.output as { summary: string }).summary} />
        </div>
        <Button margin={false} disabled={!canReview} onClick={onReview}>
          Переглянути зміни
        </Button>
      </div>
    )
  }

  return <ToolLine part={p} streaming={streaming} />
}

const describe = (p: ToolPart): { icon: React.ReactNode; title: string } | null => {
  const input = p.input ?? {}
  switch (p.type) {
    case 'tool-search_chapters':
      return { icon: <Search />, title: `Пошук «${input.query ?? '…'}»` }
    case 'tool-search_book':
      return { icon: <FileSearch />, title: `Пошук у книзі «${input.query ?? '…'}»` }
    case 'tool-read_chapter':
      return { icon: <BookOpenText />, title: `Прочитав розділ ${input.chapter ?? '…'}` }
    case 'tool-open_chapter':
      return { icon: <BookOpenText />, title: 'Відкрив розділ' }
    case 'tool-list_complaints':
      return { icon: <ListChecks />, title: 'Переглянув скарги' }
    case 'tool-sql':
      return {
        icon: <Database />,
        title: /^\s*update\b/i.test(input.sql ?? '')
          ? 'Змінив чернетку через SQL'
          : 'Запит до розділів',
      }
    case 'tool-edit_chapters':
      return { icon: <PencilLine />, title: `Правки в чернетці: ${input.edits?.length ?? '…'}` }
    case 'tool-revert_chapters':
      return {
        icon: <Undo2 />,
        title: input.chapters
          ? `Повернув розділи в чернетці: ${input.chapters.length}`
          : 'Повернув чернетку до початкового стану',
      }
    case 'tool-set_verdicts':
      return { icon: <Gavel />, title: `Рішення по скаргах: ${input.verdicts?.length ?? '…'}` }
    default:
      return null
  }
}

function SearchDetails({ out }: { out: SearchOut }) {
  const forms = Object.entries(out.forms)
  return (
    <>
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
    </>
  )
}

function ToolLine({ part: p, streaming }: { part: ToolPart; streaming: boolean }) {
  const d = describe(p)
  if (!d) return null
  const { icon, title } = d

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

  const line = (text: string, status?: Status) => (
    <div className={b}>
      <TraceLine icon={icon} status={status}>
        {text}
      </TraceLine>
    </div>
  )

  switch (p.type) {
    case 'tool-search_chapters':
    case 'tool-search_book': {
      const out = p.output as SearchOut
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
            <SearchDetails out={out} />
          </TraceDetails>
        </div>
      )
    }
    case 'tool-sql': {
      const out = p.output as SqlOut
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
            <pre className={`${b}__code`}>{p.input?.sql}</pre>
          </TraceDetails>
        </div>
      )
    }
    case 'tool-edit_chapters': {
      const failed = (p.output as EditOut).results.filter((r) => r.error)
      if (!failed.length) return line(title)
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
    case 'tool-list_complaints': {
      const out = p.output as ListOut
      return line(
        `${title}: відкритих ${out.openComplaints}, показано розділів ${out.chapters.length}`,
      )
    }
    case 'tool-open_chapter': {
      const out = p.output as OpenOut
      return line(
        `Відкрив розділ ${out.number ?? ''} «${out.title}»: скарг ${out.complaints.length}`,
      )
    }
    case 'tool-set_verdicts': {
      const failed = (p.output as VerdictsOut).results.filter((r) => r.error).length
      return line(failed ? `${title}, не вдалося: ${failed}` : title, failed ? 'error' : undefined)
    }
    default:
      return line(title)
  }
}
