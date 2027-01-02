import { formatDateLong, formatDuration, formatTime } from './booking'

/**
 * Languages for what a salon's clients see: booking, managing a booking, forms, the client app and their emails.
 * The English text is the key, so English can never go missing, and tests/logic.test.ts checks that every
 * t('…') in CLIENT_FILES is in every language (lib/client-words). Text the salon wrote (services, notes,
 * policies, forms) is shown as written.
 */
export const LANG_NAMES = { en: 'English', ar: 'العربية', de: 'Deutsch', es: 'Español', fr: 'Français', it: 'Italiano', nl: 'Nederlands' }
export type ClientLang = keyof typeof LANG_NAMES
export type Words = Record<string, string>
export const LANG_COOKIE = 'sf_lang'
export const CLIENT_FILES = [
  'app/book/[slug]/BookingFlow.tsx', 'app/book/[slug]/BookingSite.tsx', 'app/book/[slug]/WaitlistJoin.tsx', 'app/book/[slug]/page.tsx',
  'app/my-booking/[token]/ManageBooking.tsx', 'app/my-booking/[token]/page.tsx',
  'app/form/[token]/FormPageView.tsx', 'app/form/[token]/page.tsx', 'components/forms/FormFill.tsx', 'components/forms/SignaturePad.tsx',
  'app/my/[slug]/page.tsx', 'app/my/[slug]/SignIn.tsx', 'app/my/[slug]/ClientApp.tsx', 'app/my/[slug]/Device.tsx', 'app/my/[slug]/shared.tsx', 'app/my/[slug]/connect/[token]/Connect.tsx',
  'lib/client-app/email.ts', 'lib/client-app/notify.ts', 'lib/booking-emails.ts', 'lib/client-emails.ts', 'lib/stripe/payments.ts',
  'app/api/my-booking/[token]/route.ts', 'app/api/forms/send/route.ts', 'components/LanguageSwitch.tsx',
]

export const isClientLang = (v: unknown): v is ClientLang => typeof v === 'string' && Object.hasOwn(LANG_NAMES, v)
/** "de-AT" → "de"; null for a language we don't have */
export const langOf = (tag: string | null | undefined): ClientLang | null => { const l = (tag ?? '').trim().slice(0, 2).toLowerCase(); return isClientLang(l) && !/^[a-z]{3}/i.test((tag ?? '').trim()) ? l : null }

/** The salon's locale in another language, same country: nl-BE → fr-BE */
export const withLang = (locale: string | null | undefined, country: string | null | undefined, lang: ClientLang) =>
  `${lang}-${(/^[A-Z]{2}$/.test(country ?? '') && country !== 'XX' ? country : /-([A-Z]{2})\b/.exec(locale ?? '')?.[1]) || (lang === 'en' ? 'US' : lang.toUpperCase())}`

/** What the client picked, else what the link asks for, else the first of the browser's languages we have. */
export function pickLang(cookie: string | null | undefined, param: string | null | undefined, acceptLanguage: string | null | undefined): ClientLang {
  for (const v of [cookie, param]) if (isClientLang(v)) return v
  return (acceptLanguage ?? '').slice(0, 500).split(',')
    .map((x, i) => { const [tag, q] = x.split(';q='); return { tag, i, q: q === undefined ? 1 : Number(q) || 0 } })
    .filter((x) => x.q > 0).sort((a, b) => b.q - a.q || a.i - b.i)
    .map((x) => langOf(x.tag)).find(Boolean) ?? 'en'
}

type Vars = Record<string, string | number>
const fill = (s: string, vars?: Vars) => (vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s)

type Units = { min: (n: number) => string; hour: (n: number) => string; service: (n: number) => string; length: (h: number, m: number) => string }

/** Arabic counts: one, two, 3–10 and 11+ are all said differently. */
const arCount = (n: number, one: string, two: string, few: string, many: string) =>
  n === 1 ? one : n === 2 ? two : `${n} ${n % 100 >= 3 && n % 100 <= 10 ? few : many}`
const arMin = (n: number) => arCount(n, 'دقيقة واحدة', 'دقيقتان', 'دقائق', 'دقيقة')
const arHour = (n: number) => arCount(n, 'ساعة واحدة', 'ساعتان', 'ساعات', 'ساعة')
const count = (one: string, many: string) => (n: number) => `${n} ${n === 1 ? one : many}`
const short = (h: string, m: string) => (hours: number, min: number) => [hours ? `${hours} ${h}` : '', min || !hours ? `${min} ${m}` : ''].filter(Boolean).join(' ')

const UNITS: Record<ClientLang, Units> = {
  en: { min: (n) => `${n} min`, hour: count('hour', 'hours'), service: count('service', 'services'), length: (h, m) => formatDuration(h * 60 + m) },
  ar: { min: arMin, hour: arHour, service: (n) => arCount(n, 'خدمة واحدة', 'خدمتان', 'خدمات', 'خدمة'), length: (h, m) => [h ? arHour(h) : '', m || !h ? arMin(m) : ''].filter(Boolean).join(' و') },
  de: { min: (n) => `${n} Min.`, hour: count('Stunde', 'Stunden'), service: count('Leistung', 'Leistungen'), length: short('Std.', 'Min.') },
  es: { min: (n) => `${n} min`, hour: count('hora', 'horas'), service: count('servicio', 'servicios'), length: short('h', 'min') },
  fr: { min: (n) => `${n} min`, hour: count('heure', 'heures'), service: count('prestation', 'prestations'), length: short('h', 'min') },
  it: { min: (n) => `${n} min`, hour: count('ora', 'ore'), service: count('servizio', 'servizi'), length: short('h', 'min') },
  nl: { min: (n) => `${n} min`, hour: count('uur', 'uur'), service: count('behandeling', 'behandelingen'), length: short('u', 'min') },
}
// used when the salon's own locale is in another language. Arabic: the usual calendar and digits ("ar-SA" alone would switch to the Hijri calendar)
const LOCALES: Record<ClientLang, string> = { en: 'en-GB', ar: 'ar-u-ca-gregory-nu-latn', de: 'de-DE', es: 'es-ES', fr: 'fr-FR', it: 'it-IT', nl: 'nl-NL' }

export type ClientText = ReturnType<typeof clientText>
/** Browser code uses useClientText() (components/ClientWords.tsx) and server code serverText() (lib/client-words). */
export function clientText(lang: ClientLang, words: Words = {}) {
  const u = UNITS[lang]
  // a salon in Austria keeps "Jänner" for German speakers; for everyone else the dates follow the client's language
  const locale = (salon: string) => (lang !== 'ar' && langOf(salon) === lang ? salon : LOCALES[lang])
  return {
    lang,
    dir: (lang === 'ar' ? 'rtl' : 'ltr') as 'rtl' | 'ltr',
    t: (en: string, vars?: Vars) => fill(words[en] ?? en, vars),
    locale,
    date: (iso: string, salon: string) => lang === 'fr' ? formatDateLong(iso, locale(salon)).replace(/\b1 /, '1er ') : formatDateLong(iso, locale(salon)),
    // AM and PM only mean something in English and Arabic
    time: (hhmm: string, fmt: '12h' | '24h') => (lang === 'en' ? formatTime(hhmm, fmt) : lang === 'ar' ? formatTime(hhmm, fmt).replace('AM', 'ص').replace('PM', 'م') : formatTime(hhmm, '24h')),
    duration: (min: number) => u.length(Math.floor(min / 60), min % 60),
    minutes: u.min, hours: u.hour, services: u.service,
    days: (n: number) => new Intl.NumberFormat(LOCALES[lang], { style: 'unit', unit: 'day', unitDisplay: 'long' }).format(n),
  }
}
