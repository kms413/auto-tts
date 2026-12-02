/** Provides locale state, the tiny translator and document-level metadata. */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'

import { LocaleContext, useLocale } from './locale-context'
import { detectLocale, persistLocale, type Locale } from './locale'
import { catalogs } from './messages'
import { useT, type MessageValues, type Translate } from './t'

const PLACEHOLDER = /\{(\w+)\}/g

function formatMessage(template: string, values?: MessageValues): string {
  if (!values) return template
  return template.replace(PLACEHOLDER, (match, key: string) => {
    const value = values[key]
    return value === undefined ? match : String(value)
  })
}

/** Keeps <html lang> and the document title in sync with the active locale. */
function DocumentMeta() {
  const { locale } = useLocale()
  const t = useT()

  useEffect(() => {
    document.documentElement.lang = locale
    document.title = t('app.title')
  }, [locale, t])

  return null
}

export function LocaleProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(detectLocale)

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next)
    persistLocale(next)
  }, [])

  const translate = useCallback<Translate>(
    (id, values) => formatMessage(catalogs[locale][id] ?? id, values),
    [locale],
  )

  const value = useMemo(
    () => ({ locale, setLocale, t: translate }),
    [locale, setLocale, translate],
  )

  return (
    <LocaleContext.Provider value={value}>
      <DocumentMeta />
      {children}
    </LocaleContext.Provider>
  )
}
