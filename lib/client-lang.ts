import 'server-only'
import { cookies, headers } from 'next/headers'
import { LANG_COOKIE, pickLang, type ClientLang } from './client-i18n'

/** The language for a client-facing page. `param` is ?lang= from the link. */
export async function clientLang(param?: string | string[]): Promise<ClientLang> {
  const [c, h] = await Promise.all([cookies(), headers()])
  return pickLang(c.get(LANG_COOKIE)?.value, Array.isArray(param) ? param[0] : param, h.get('accept-language'))
}
