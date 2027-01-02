import { emailLayout, escapeHtml } from '../email-layout'
import type { ClientLang } from '../client-i18n'
import { serverText } from '../client-words'

/** The email with a sign-in code, in the language the client is using. */
export function codeEmail(code: string, salon: string, logo: string | null, lang: ClientLang): { subject: string; html: string } {
  const { t, dir } = serverText(lang)
  const p = (s: string, style = '') => `<p dir="${dir}" style="text-align:${dir === 'rtl' ? 'right' : 'left'};${style}">${escapeHtml(s)}</p>`
  return {
    subject: t('{code} is your code for {salon}', { code, salon }),
    html: emailLayout(t('Your sign-in code'),
      `${p(t('Enter this code in the {salon} app. It works for 10 minutes.', { salon }))}
       <p dir="ltr" style="margin:20px 0;font-size:34px;font-weight:700;letter-spacing:8px;color:#1f1d4f">${code}</p>
       ${p(t('Didn’t ask for this? You can ignore this email. Never share the code with anyone, including the salon.'), 'font-size:13px;color:#6c6b86')}`,
      { name: salon, logo, text: { lang, dir, powered: t('Powered by SnipForce') } }),
  }
}
