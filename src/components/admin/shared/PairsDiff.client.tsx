'use client'

import React, { useMemo } from 'react'
import {
  escapeDiffHTML,
  FieldDiffContainer,
  getHTMLDiffComponents,
  unescapeDiffHTML,
  useTranslation,
} from '@payloadcms/ui'
import './PairsDiff.css'

export type DiffPair = { before: string; after: string }

// кожна пара — окремий абзац; переноси рядків усередині пари — <br>
const pairHTML = (text: string) => `<p>${escapeDiffHTML(text).replace(/\r?\n/g, '<br>')}</p>`

/**
 * Пари фрагментів «було / стало» в тому самому diff, що й на сторінці версій документа
 * в адмінці (getHTMLDiffComponents + FieldDiffContainer). Спільний для «Пошуку і заміни»
 * та ШІ-асистента.
 */
export function PairsDiff({ pairs, applied }: { pairs: DiffPair[]; applied: boolean }) {
  const { i18n } = useTranslation()
  const { From, To } = useMemo(
    () =>
      getHTMLDiffComponents({
        fromHTML: pairs.map((p) => pairHTML(p.before)).join(''),
        toHTML: pairs.map((p) => pairHTML(p.after)).join(''),
        fromLabel: 'Було',
        toLabel: applied ? 'Стало' : 'Буде',
        deletedLabel: i18n.t('general:deleted'),
        tokenizeByCharacter: true,
        postProcess: unescapeDiffHTML,
      }),
    [pairs, applied, i18n],
  )

  return (
    <FieldDiffContainer
      className="pairs-diff"
      i18n={i18n}
      label={{ label: false }}
      From={From}
      To={To}
    />
  )
}
