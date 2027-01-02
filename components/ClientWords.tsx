'use client'

import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { clientText, type ClientLang, type Words } from '@/lib/client-i18n'

type Value = { lang: ClientLang; words: Words }
const Context = createContext<Value>({ lang: 'en', words: {} })

/** Wraps a client-facing page and hands it the visitor's language, and only that one. Without it everything is English. */
export function ClientWords({ lang, words, children }: Value & { children: ReactNode }) {
  const value = useMemo(() => ({ lang, words }), [lang, words])
  return <Context.Provider value={value}>{children}</Context.Provider>
}

export function useClientText() {
  const { lang, words } = useContext(Context)
  return useMemo(() => clientText(lang, words), [lang, words])
}
