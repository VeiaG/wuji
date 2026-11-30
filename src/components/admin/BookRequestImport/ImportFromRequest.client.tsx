'use client'

import React, { useEffect, useRef, useState } from 'react'
import {
  Button,
  CheckboxInput,
  DialogBody,
  DialogCancel,
  DialogFooter,
  DialogHeader,
  DialogModal,
  SelectInput,
  toast,
  useAuth,
  useConfig,
  useForm,
  useModal,
} from '@payloadcms/ui'
import type { OptionObject } from 'payload'
import type { BookRequest, User } from '@/payload-types'
import './ImportFromRequest.css'

const baseClass = 'import-from-request'
const modalSlug = 'import-from-book-request'

type FieldKey = 'title' | 'alternativeNames' | 'genres' | 'description' | 'status' | 'author'

//поле книги ← значення з заявки (depth 0: зв'язки — це id)
const FIELDS: {
  key: FieldKey
  label: string
  get: (r: BookRequest) => unknown
  /** Lexical перемонтовує редактор лише при зміні initialValue */
  richText?: boolean
}[] = [
  { key: 'title', label: 'Назва', get: (r) => r.title || null },
  {
    key: 'alternativeNames',
    label: 'Альтернативні назви',
    get: (r) => (r.alternativeNames?.length ? r.alternativeNames : null),
  },
  { key: 'genres', label: 'Жанри', get: (r) => (r.genres?.length ? r.genres : null) },
  { key: 'description', label: 'Опис', get: (r) => r.description ?? null, richText: true },
  { key: 'status', label: 'Статус книги', get: (r) => r.bookStatus ?? null },
  { key: 'author', label: 'Автор', get: (r) => r.author ?? null },
]

const DEFAULT_CHECKED: Record<FieldKey, boolean> = {
  title: true,
  alternativeNames: true,
  genres: true,
  description: false,
  status: false,
  author: false,
}

/**
 * Кнопка в beforeDocumentControls книги: обрати заявку й скопіювати її поля у форму.
 * Лише оновлює form state — нічого не зберігає.
 */
export function ImportFromRequest() {
  const { user } = useAuth<User>()
  const { config } = useConfig()
  const { dispatchFields, setModified } = useForm()
  const { openModal, closeModal, isModalOpen } = useModal()

  const [options, setOptions] = useState<OptionObject[] | null>(null)
  const [requestId, setRequestId] = useState<string>('')
  const [request, setRequest] = useState<BookRequest | null>(null)
  const [checked, setChecked] = useState(DEFAULT_CHECKED)
  const latestId = useRef('')

  const api = `${config.serverURL}${config.routes.api}/bookRequests`
  const isOpen = isModalOpen(modalSlug)

  //список заявок — при першому відкритті
  useEffect(() => {
    if (!isOpen || options) return
    const params = new URLSearchParams({
      depth: '0',
      pagination: 'false',
      sort: '-createdAt',
      'select[title]': 'true',
      'where[requestStatus][equals]': 'new',
    })
    fetch(`${api}?${params}`, { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((json: { docs: Pick<BookRequest, 'id' | 'title'>[] }) =>
        setOptions(json.docs.map((d) => ({ label: d.title, value: String(d.id) }))),
      )
      .catch(() => {
        setOptions([])
        toast.error('Не вдалося завантажити заявки')
      })
  }, [api, isOpen, options])

  //повна заявка — при виборі; відповідь застарілого вибору ігноруємо
  const selectRequest = (id: string) => {
    latestId.current = id
    setRequestId(id)
    setRequest(null)
    if (!id) return
    fetch(`${api}/${id}?depth=0`, { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((doc: BookRequest) => latestId.current === id && setRequest(doc))
      .catch(() => latestId.current === id && toast.error('Не вдалося завантажити заявку'))
  }

  if (!user?.roles?.some((role) => role === 'admin' || role === 'editor')) return null

  const apply = () => {
    if (!request) return
    let count = 0
    for (const field of FIELDS) {
      const value = field.get(request)
      if (!checked[field.key] || value === null) continue
      dispatchFields({
        type: 'UPDATE',
        path: field.key,
        value,
        ...(field.richText ? { initialValue: value } : {}),
      })
      count++
    }
    if (count > 0) setModified(true)
    toast.success(`Скопійовано полів: ${count}`)
    closeModal(modalSlug)
  }

  const canApply = Boolean(request) && FIELDS.some((f) => checked[f.key] && request && f.get(request) !== null)

  return (
    <>
      <Button buttonStyle="secondary" margin={false} onClick={() => openModal(modalSlug)} size="medium">
        Із заявки
      </Button>
      <DialogModal size="medium" slug={modalSlug}>
        <DialogHeader title="Заповнити із заявки" />
        <DialogBody>
          <div className={`${baseClass}__body`}>
            <SelectInput
              isClearable
              label="Заявка"
              name="bookRequest"
              onChange={(option) => {
                const value = Array.isArray(option) ? option[0]?.value : option?.value
                selectRequest(value ? String(value) : '')
              }}
              options={options ?? []}
              path="__importFromRequest"
              placeholder={options ? 'Оберіть заявку' : 'Завантаження…'}
              readOnly={!options}
              value={requestId}
            />
            <div className={`${baseClass}__fields`}>
              {FIELDS.map((field) => {
                const empty = !request || field.get(request) === null
                return (
                  <CheckboxInput
                    checked={checked[field.key] && !empty}
                    id={`${baseClass}-${field.key}`}
                    key={field.key}
                    label={empty && request ? `${field.label} (порожньо)` : field.label}
                    name={field.key}
                    onToggle={(e) => setChecked((prev) => ({ ...prev, [field.key]: e.target.checked }))}
                    readOnly={empty}
                  />
                )
              })}
            </div>
          </div>
        </DialogBody>
        <DialogFooter>
          <DialogCancel label="Скасувати" />
          <Button disabled={!canApply} margin={false} onClick={apply} size="medium">
            Скопіювати
          </Button>
        </DialogFooter>
      </DialogModal>
    </>
  )
}
