import { clientText, isClientLang, langOf, type ClientLang, type Words } from '../client-i18n'
import { AR } from './ar'
import { DE } from './de'
import { ES } from './es'
import { FR } from './fr'
import { IT } from './it'
import { NL } from './nl'

/**
 * Every translation. Import this from server code only: pages send the visitor just their own language
 * (components/ClientWords.tsx), and tests/logic.test.ts fails when browser code imports this file.
 */
export const WORDS: Record<ClientLang, Words> = { en: {}, ar: AR, de: DE, es: ES, fr: FR, it: IT, nl: NL }

export const serverText = (lang: ClientLang) => clientText(lang, WORDS[lang])

/** The language for an email: what the client used when booking, else the salon's own language, else English. */
export function emailText(clientLang: unknown, salonLocale: string | null | undefined) {
  return serverText(isClientLang(clientLang) ? clientLang : langOf(salonLocale) ?? 'en')
}
