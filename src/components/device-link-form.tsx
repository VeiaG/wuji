'use client'

import { useState } from 'react'
import { Check, TabletSmartphone, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

const formatCode = (value: string) => {
  const digits = value.replace(/\D/g, '').slice(0, 8)
  return digits.length > 4 ? `${digits.slice(0, 4)}-${digits.slice(4)}` : digits
}

type ApiResult = { ok: true; clientName: string } | { ok: false; error: string }

const post = async (path: string, body: object): Promise<ApiResult> => {
  try {
    const res = await fetch(`/api/users/device/${path}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = await res.json()
    if (res.ok) return { ok: true, clientName: data.client_name }
    return { ok: false, error: data.error || 'Щось пішло не так. Спробуйте ще раз.' }
  } catch {
    return { ok: false, error: "Немає зв'язку. Спробуйте ще раз." }
  }
}

/** Підтвердження входу на іншому пристрої: код → хто просить доступ → рішення */
export function DeviceLinkForm({
  account,
  initialCode,
  initialDevice,
  initialError,
}: {
  account: string
  initialCode: string
  /** назва пристрою, якщо код із QR уже знайдено */
  initialDevice: null | string
  initialError: null | string
}) {
  const [code, setCode] = useState(initialCode)
  const [device, setDevice] = useState(initialDevice)
  const [error, setError] = useState(initialError)
  const [result, setResult] = useState<'approved' | 'denied' | null>(null)
  const [busy, setBusy] = useState(false)

  const lookup = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const res = await post('lookup', { user_code: code })
    if (res.ok) setDevice(res.clientName)
    else setError(res.error)
    setBusy(false)
  }

  const resolve = async (approve: boolean) => {
    setBusy(true)
    setError(null)
    const res = await post('resolve', { user_code: code, approve })
    if (res.ok) setResult(approve ? 'approved' : 'denied')
    else {
      setDevice(null)
      setError(res.error)
    }
    setBusy(false)
  }

  if (result) {
    const approved = result === 'approved'
    const Icon = approved ? Check : X
    return (
      <div role="status" className="flex flex-col items-center gap-2 text-center">
        <div className="mb-2 grid size-14 place-items-center rounded-2xl bg-primary/15">
          <Icon className="size-7 text-primary" />
        </div>
        <h1 className="heading-display text-[clamp(22px,6.4vw,28px)]">
          {approved ? 'Готово!' : 'Вхід відхилено'}
        </h1>
        <p className="text-[15px] text-muted-foreground text-balance">
          {approved
            ? 'За кілька секунд пристрій увійде сам. Цю сторінку можна закрити.'
            : 'Пристрій не отримав доступу до вашого акаунта.'}
        </p>
      </div>
    )
  }

  const alert = error && (
    <div role="alert" className="rounded-2xl bg-destructive/10 px-4 py-3 text-sm text-destructive">
      {error}
    </div>
  )

  if (device) {
    return (
      <div className="flex flex-col gap-6">
        <div className="flex flex-col gap-2">
          <h1 className="heading-display text-[clamp(22px,6.4vw,28px)]">Увійти на пристрої?</h1>
          <p className="text-[15px] text-muted-foreground text-balance">
            Пристрій отримає доступ до акаунта <b className="text-foreground">{account}</b>
          </p>
        </div>
        <div className="flex items-center gap-3.5 rounded-2xl bg-chip p-4">
          <TabletSmartphone className="size-6 shrink-0 text-primary" />
          <div className="min-w-0">
            <p className="truncate text-[15px] font-bold">{device}</p>
            <p className="text-sm tabular-nums text-muted-foreground">Код {code}</p>
          </div>
        </div>
        <p className="text-sm text-soft">
          Підтверджуйте, лише якщо цей код зараз на екрані вашого пристрою. Якщо посилання вам хтось
          надіслав, відхиліть вхід.
        </p>
        {alert}
        <div className="grid gap-2.5">
          <Button
            className="h-12 w-full rounded-2xl text-[15px]"
            disabled={busy}
            onClick={() => resolve(true)}
          >
            Увійти
          </Button>
          <Button
            variant="secondary"
            className="h-12 w-full rounded-2xl text-[15px]"
            disabled={busy}
            onClick={() => resolve(false)}
          >
            Відхилити
          </Button>
        </div>
      </div>
    )
  }

  return (
    <form onSubmit={lookup} className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="heading-display text-[clamp(22px,6.4vw,28px)]">Вхід на пристрої</h1>
        <p className="text-[15px] text-muted-foreground text-balance">
          Введіть код, який показує ваш пристрій
        </p>
      </div>
      {alert}
      <div className="space-y-2">
        <Label htmlFor="device-code">Код</Label>
        <Input
          id="device-code"
          value={code}
          onChange={(e) => setCode(formatCode(e.target.value))}
          inputMode="numeric"
          autoComplete="off"
          placeholder="0000-0000"
          className="h-14 text-center text-2xl font-bold tabular-nums tracking-[0.12em] md:text-2xl"
        />
      </div>
      <Button
        type="submit"
        className="h-12 w-full rounded-2xl text-[15px]"
        disabled={busy || code.length < 9}
      >
        Далі
      </Button>
    </form>
  )
}
