import 'server-only'
import { cookies, headers } from 'next/headers'
import { LANG_COOKIE, pickLang, type ClientLang } from './client-i18n'
import { serverText, WORDS } from './client-words'

/** The language for a client-facing page. `param` is ?lang= from the link. */
export async function clientLang(param?: string | string[]): Promise<ClientLang> {
  const [c, h] = await Promise.all([cookies(), headers()])
  return pickLang(c.get(LANG_COOKIE)?.value, Array.isArray(param) ? param[0] : param, h.get('accept-language'))
}

/** The same with its texts: `L` for the page itself, `words` for <ClientWords> around its client components. */
export async function clientPage(param?: string | string[]) {
  const lang = await clientLang(param)
  return { lang, words: WORDS[lang], L: serverText(lang) }
}
