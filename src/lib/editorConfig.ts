import {
  editorConfigFactory,
  FixedToolbarFeature,
  LinkFeature,
  type lexicalEditor,
  type SanitizedServerEditorConfig,
} from '@payloadcms/richtext-lexical'
import type { SanitizedConfig } from 'payload'
import { linkableCollections } from '@/lib/docPath'

type Features = NonNullable<NonNullable<Parameters<typeof lexicalEditor>[0]>['features']>

/** Фічі кореневого редактора (payload.config) — ним редагуються розділи, пости тощо */
export const rootEditorFeatures: Features = ({ defaultFeatures }) => [
  ...defaultFeatures,
  FixedToolbarFeature(),
  // Внутрішні посилання — лише на публічні сторінки сайту (без users, media тощо).
  // Рендер будує URL за актуальним slug: src/components/RichText.tsx
  LinkFeature({
    enabledCollections: [...linkableCollections],
  }),
]

let cached: { config: SanitizedConfig; editorConfig: SanitizedServerEditorConfig } | null = null

/**
 * Конфіг кореневого редактора для серверних конвертерів (Lexical ↔ Markdown).
 *
 * Не `editorConfigFactory.default()` і не `editorConfig` з санітизованого поля: обидва
 * кешуються глобально, тож класи вузлів там створені тією копією пакета `lexical`, що
 * завантажилась першою. Next бандлить route handlers і server actions окремо, кожен зі своєю
 * копією, і `createHeadlessEditor` з іншої копії відкидає такі вузли («… is not a constructor
 * that subclasses LexicalNode»). Тому збираємо конфіг тут — у копії модуля, що його викликає —
 * і кешуємо лише в межах модуля.
 */
export function getEditorConfig(config: SanitizedConfig): SanitizedServerEditorConfig {
  if (cached?.config !== config) {
    cached = {
      config,
      editorConfig: editorConfigFactory.fromFeatures({
        config,
        features: rootEditorFeatures,
        isRoot: true,
      }),
    }
  }
  return cached.editorConfig
}
