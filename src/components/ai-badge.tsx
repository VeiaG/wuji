import { Sparkles } from 'lucide-react'

/** Бейдж «ШІ» поверх обкладинки (проп overlay у BookCard) */
export function AIBadge({ title }: { title?: string }) {
  return (
    <span
      title={title}
      className="absolute top-2 right-2 inline-flex items-center gap-1 rounded-lg bg-background/80 px-2 py-1 text-xs font-semibold backdrop-blur-sm"
    >
      <Sparkles className="size-3" />
      ШІ
    </span>
  )
}
