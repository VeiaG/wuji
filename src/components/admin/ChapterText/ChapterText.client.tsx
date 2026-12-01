'use client'

import React, { useEffect, useMemo, useState, useTransition } from 'react'
import {
  Banner,
  Button,
  ConfirmationModal,
  escapeDiffHTML,
  FieldDiffContainer,
  getHTMLDiffComponents,
  Gutter,
  Pill,
  SelectInput,
  Switch,
  TextInput,
  unescapeDiffHTML,
  useConfig,
  useModal,
  useStepNav,
  useTranslation,
} from '@payloadcms/ui'
import { formatAdminURL } from 'payload/shared'
import {
  chapterText,
  type ChapterTextResponse,
  type ChapterTextResult,
} from '@/actions/chapterText'
import type { Snippet } from '@/lib/textReplace'
import './ChapterText.css'

const baseClass = 'chapter-text'
const confirmSlug = 'chapter-text-confirm'

type BookOption = { value: string; label: string }
type Result = Extract<ChapterTextResponse, { ok: true }>

type Props = {
  books: BookOption[]
  initialBookId: string | null
}

export function ChapterTextClient({ books, initialBookId }: Props) {
  const { setStepNav } = useStepNav()
  const { openModal } = useModal()

  const [bookId, setBookId] = useState<string | null>(initialBookId)
  const [find, setFind] = useState('')
  const [replace, setReplace] = useState('')
  const [useRegex, setUseRegex] = useState(false)
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [preserveCase, setPreserveCase] = useState(false)

  const [result, setResult] = useState<Result | null>(null)
  // параметри, з якими отримано result — щоб не застосувати заміну, яку ніхто не бачив
  const [resultKey, setResultKey] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()

  useEffect(() => setStepNav([{ label: 'Пошук і заміна' }]), [setStepNav])

  const input = useMemo(
    () => ({ bookId: bookId ?? '', find, replace, useRegex, caseSensitive, preserveCase }),
    [bookId, find, replace, useRegex, caseSensitive, preserveCase],
  )
  const inputKey = JSON.stringify(input)
  const applied = result !== null && !result.dryRun
  const isStale = resultKey !== inputKey

  const run = (dryRun: boolean) => {
    setError(null)
    startTransition(async () => {
      const res = await chapterText({ ...input, dryRun })
      if (!res.ok) {
        setError(res.error)
        setResult(null)
        setResultKey(null)
        return
      }
      setResult(res)
      setResultKey(inputKey)
    })
  }

  const selectBook = (value: string | null) => {
    setBookId(value)
    setResult(null)
    setError(null)
    // ?book= — щоб посилання на view відкривало одразу потрібну книгу
    const url = new URL(window.location.href)
    if (value) url.searchParams.set('book', value)
    else url.searchParams.delete('book')
    window.history.replaceState(null, '', url)
  }

  const canPreview = Boolean(bookId && find) && !isPending
  const canApply =
    !isPending && !isStale && result !== null && result.dryRun && result.totalMatches > 0

  const shown = result?.chapters.filter((c) => c.previews.length > 0) ?? []
  const hiddenChapters = (result?.chapters.length ?? 0) - shown.length

  return (
    <Gutter className={baseClass}>
      <header className={`${baseClass}__header`}>
        <h1 className={`${baseClass}__title`}>Пошук і заміна в розділах</h1>
        <p className={`${baseClass}__lead`}>
          Заміна йде по тексту всіх розділів книги, переведеному в Markdown, і конвертується назад у
          редактор. Спершу перегляньте зміни, а вже потім застосовуйте.
        </p>
      </header>

      <form
        className={`${baseClass}__panel`}
        onSubmit={(e) => {
          e.preventDefault()
          if (canPreview) run(true)
        }}
      >
        <SelectInput
          name="chapter-text-book"
          path="chapter-text-book"
          label="Книга"
          placeholder="Виберіть книгу"
          options={books}
          value={bookId ?? undefined}
          isClearable={false}
          required
          onChange={(option) => {
            const value = option && !Array.isArray(option) ? String(option.value) : null
            selectBook(value)
          }}
        />

        <div className={`${baseClass}__pair`}>
          <TextInput
            label="Знайти"
            path="chapter-text-find"
            value={find}
            placeholder={useRegex ? 'регулярний вираз' : 'текст для пошуку'}
            required
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => setFind(e.target.value)}
          />
          <TextInput
            label="Замінити на"
            path="chapter-text-replace"
            value={replace}
            placeholder="порожньо — видалити знайдене"
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => setReplace(e.target.value)}
          />
        </div>

        <div className={`${baseClass}__footer`}>
          <div className={`${baseClass}__switches`}>
            <Switch label="Регулярний вираз" checked={useRegex} onChange={setUseRegex} />
            <Switch
              label="Враховувати регістр"
              checked={caseSensitive}
              onChange={(checked) => {
                setCaseSensitive(checked)
                // Підлаштовувати регістр немає під що, коли збіг завжди точний
                if (checked) setPreserveCase(false)
              }}
            />
            <Switch
              label="Зберігати регістр"
              checked={preserveCase}
              disabled={caseSensitive}
              onChange={setPreserveCase}
            />
          </div>
          <div className={`${baseClass}__actions`}>
            <Button type="submit" buttonStyle="secondary" margin={false} disabled={!canPreview}>
              {isPending ? 'Обробка…' : 'Переглянути зміни'}
            </Button>
            <Button
              type="button"
              buttonStyle="primary"
              margin={false}
              disabled={!canApply}
              onClick={() => openModal(confirmSlug)}
            >
              Застосувати
            </Button>
          </div>
        </div>

        <p className={`${baseClass}__hint`}>
          {useRegex ? 'У заміні працюють $1, $<name>, $& тощо. ' : ''}
          {caseSensitive
            ? '«Зберігати регістр» доступне, лише коли регістр не враховується.'
            : '«Зберігати регістр»: «слово» → «заміна», «Слово» → «Заміна», «СЛОВО» → «ЗАМІНА».'}
        </p>
      </form>

      {error && <Banner type="danger">{error}</Banner>}
      {result && <Summary result={result} stale={isStale && !applied} />}

      {shown.length > 0 && (
        <div className={`${baseClass}__results`}>
          {shown.map((chapter) => (
            <ChapterRow key={chapter.id} chapter={chapter} applied={applied} />
          ))}
        </div>
      )}
      {hiddenChapters > 0 && (
        <Banner>
          Розділів зі збігами: {result?.chapters.length}, diff показано для перших {shown.length}.
          Решту {applied ? 'теж змінено' : 'теж буде змінено'}, просто без попереднього перегляду.
        </Banner>
      )}

      <ConfirmationModal
        modalSlug={confirmSlug}
        heading="Застосувати заміну?"
        body={
          result
            ? `Буде змінено ${result.changedChapters} ${pluralChapters(result.changedChapters)} ` +
              `(${result.totalMatches} ${pluralMatches(result.totalMatches)}). ` +
              'Автоматично скасувати це не вийде — лише через версії розділів.'
            : ''
        }
        confirmLabel="Застосувати"
        onConfirm={() => run(false)}
      />
    </Gutter>
  )
}

function Summary({ result, stale }: { result: Result; stale: boolean }) {
  const matches = `${result.totalMatches} ${pluralMatches(result.totalMatches)}`
  const chapters = `${result.changedChapters} ${pluralChapters(result.changedChapters)}`

  if (result.totalMatches === 0) return <Banner>Збігів не знайдено.</Banner>
  if (!result.dryRun) {
    return (
      <Banner type="success">
        Готово. Замінено {matches} у {chapters}.
      </Banner>
    )
  }
  return (
    <Banner type={stale ? 'warning' : 'default'}>
      Знайдено {matches} у {chapters}.
      {stale
        ? ' Параметри змінено після перегляду — оновіть його перед застосуванням.'
        : ' Перевірте зміни нижче та натисніть «Застосувати».'}
    </Banner>
  )
}

function ChapterRow({ chapter, applied }: { chapter: ChapterTextResult; applied: boolean }) {
  const { config } = useConfig()
  const href = formatAdminURL({
    adminRoute: config.routes.admin,
    path: `/collections/bookChapters/${chapter.id}`,
  })
  const hidden = chapter.count - chapter.previews.length

  return (
    <section className={`${baseClass}__chapter`}>
      <div className={`${baseClass}__chapter-header`}>
        <a className={`${baseClass}__chapter-title`} href={href} target="_blank" rel="noreferrer">
          {chapter.title}
        </a>
        <Pill size="small" pillStyle="light">
          {chapter.count} {pluralMatches(chapter.count)}
        </Pill>
      </div>

      <ReplaceDiff chapter={chapter} applied={applied} />

      {hidden > 0 && (
        <p className={`${baseClass}__more`}>
          …і ще {hidden} {pluralMatches(hidden)} у цьому розділі
        </p>
      )}
    </section>
  )
}

const snippetHTML = (s: Snippet) => `<p>${escapeDiffHTML(s.head + s.match + s.tail)}</p>`

// Той самий diff, що й на сторінці версій документа в адмінці
function ReplaceDiff({ chapter, applied }: { chapter: ChapterTextResult; applied: boolean }) {
  const { i18n } = useTranslation()
  const { From, To } = useMemo(
    () =>
      getHTMLDiffComponents({
        fromHTML: chapter.previews.map((p) => snippetHTML(p.before)).join(''),
        toHTML: chapter.previews.map((p) => snippetHTML(p.after)).join(''),
        fromLabel: 'Було',
        toLabel: applied ? 'Стало' : 'Буде',
        deletedLabel: i18n.t('general:deleted'),
        tokenizeByCharacter: true,
        postProcess: unescapeDiffHTML,
      }),
    [chapter.previews, applied, i18n],
  )

  return (
    <FieldDiffContainer
      className={`${baseClass}__diff`}
      i18n={i18n}
      label={{ label: false }}
      From={From}
      To={To}
    />
  )
}

function pluralMatches(n: number): string {
  const mod10 = n % 10
  const mod100 = n % 100
  if (mod10 === 1 && mod100 !== 11) return 'збіг'
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return 'збіги'
  return 'збігів'
}

function pluralChapters(n: number): string {
  const mod10 = n % 10
  const mod100 = n % 100
  return mod10 === 1 && mod100 !== 11 ? 'розділі' : 'розділах'
}
