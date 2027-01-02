/** The words and looks of the emails clients get about a booking, in their own language. Pure, so it can be tested; sending is in lib/reminders.ts. */
import { detailsTable, emailLayout, escapeHtml } from '@/lib/email-layout'
import { siteUrl } from '@/lib/site'
import type { ClientText } from '@/lib/client-i18n'
import { emailText } from '@/lib/client-words'

export type AppointmentEmailData = {
  client_name: string
  client_email: string
  appointment_date: string // YYYY-MM-DD
  appointment_time: string // HH:MM[:SS]
  services: string | null
  staff_name: string | null
  branch_name: string | null
  branch_address: string | null
  salon_name: string | null
  salon_email: string | null
  salon_phone: string | null
  salon_address: string | null
  locale: string | null
  time_format: string | null
  booking_slug?: string | null
  /** salon logo for the email header (falls back to the salon name) */
  salon_logo_url?: string | null
  /** the appointment's private link: the client confirms, moves or cancels there */
  manage_token?: string | null
  /** forms still to be filled in before the visit (names only, never answers) */
  forms?: { name: string }[] | null
  /** the language the client booked in; without it the salon's own language is used */
  client_lang?: string | null
}

/** The email's own language and direction, for the layout. */
export const brandText = (L: ClientText) => ({ lang: L.lang, dir: L.dir, powered: L.t('Powered by SnipForce') })

/** A translated sentence as HTML, with some of its blanks in bold. Everything is escaped. */
export function boldLine(L: ClientText, en: string, bold: Record<string, string>, plain: Record<string, string> = {}) {
  return escapeHtml(L.t(en)).replace(/\{(\w+)\}/g, (m, k: string) => (k in bold ? `<strong>${escapeHtml(bold[k])}</strong>` : k in plain ? escapeHtml(plain[k]) : m))
}

/** A phone number inside right-to-left text: without the marks its groups of digits would be shown in reverse. */
export const phoneText = <T extends string | null | undefined>(L: ClientText, phone: T) => (phone && L.dir === 'rtl' ? `\u2066${phone}\u2069` : phone)

/** "Confirm, change or cancel" button for client emails. */
export function manageButton(token: string, L: ClientText) {
  const { t } = L
  return `<p style="margin:18px 0 0"><a href="${siteUrl()}/my-booking/${encodeURIComponent(token)}" style="display:inline-block;background:#1f1d4f;color:#fff;text-decoration:none;font-weight:600;font-size:14px;padding:10px 18px;border-radius:10px">${escapeHtml(t('Confirm, change or cancel'))}</a></p>`
}

/** "Please fill in …" for booking emails, with a button to the booking page where the forms are. */
export function formsBlock(forms: { name: string }[] | null | undefined, manageToken: string | null | undefined, L: ClientText) {
  if (!forms?.length || !manageToken) return ''
  const { t } = L
  return `<div style="margin:18px 0 0;padding:14px 16px;border:1px solid #e6e5ef;border-radius:12px;background:#faf9fd"><p style="margin:0">${escapeHtml(t('Please fill in before your visit: {names}', { names: forms.map((f) => f.name).join(', ') }))}</p>
    <p style="margin:10px 0 0"><a href="${siteUrl()}/my-booking/${encodeURIComponent(manageToken)}" style="color:#3c3591;font-weight:600">${escapeHtml(forms.length === 1 ? t('Fill in the form') : t('Fill in the forms'))}</a></p></div>`
}

/** "Need to change something? …" at the end of client emails. */
export function replyLine(L: ClientText, phone: string | null | undefined) {
  const { t } = L
  return `<p style="font-size:13px;color:#6c6b86;margin-top:16px">${escapeHtml(phone ? t('Need to change something? Reply to this email or call {phone}.', { phone: phoneText(L, phone)! }) : t('Need to change something? Reply to this email.'))}</p>`
}

const whenText = (d: AppointmentEmailData, L: ClientText) =>
  L.t('{date} at {time}', { date: L.date(d.appointment_date, d.locale ?? 'en-US'), time: L.time(d.appointment_time.slice(0, 5), (d.time_format as '12h' | '24h') ?? '12h') })

function body(d: AppointmentEmailData, L: ClientText, intro: string) {
  const { t } = L
  const salon = d.salon_name ?? 'your salon'
  const where = d.branch_address ?? d.salon_address
  return `<p>${escapeHtml(t('Hi {name},', { name: d.client_name.split(' ')[0] || d.client_name }))}</p>
    <p>${intro}</p>
    ${detailsTable([
      [t('When'), whenText(d, L)],
      [t('Services'), d.services],
      [t('With'), d.staff_name],
      [t('Where'), [d.branch_name, where].filter(Boolean).join(' · ') || null],
      [t('Phone'), phoneText(L, d.salon_phone)],
    ])}
    ${formsBlock(d.forms, d.manage_token, L)}
    ${d.manage_token ? manageButton(d.manage_token, L) : ''}
    ${replyLine(L, d.salon_phone)}
    ${d.booking_slug ? `<p style="font-size:13px;margin-top:6px"><a href="${siteUrl()}/book/${encodeURIComponent(d.booking_slug)}?lang=${L.lang}" style="color:#3c3591">${escapeHtml(t('Book your next visit with {salon}', { salon }))}</a></p>` : ''}`
}

/** Day-before style reminder. */
export function reminderEmail(d: AppointmentEmailData): { subject: string; html: string } {
  const L = emailText(d.client_lang, d.locale), { t } = L, salon = d.salon_name ?? 'your salon'
  return {
    subject: t('Reminder: your appointment at {salon}, {when}', { salon, when: whenText(d, L) }),
    html: emailLayout(t('Your appointment is coming up'), body(d, L, boldLine(L, 'This is a friendly reminder of your appointment at {salon}.', { salon })), { name: salon, logo: d.salon_logo_url, text: brandText(L) }),
  }
}

/** For when the salon confirms a pending (e.g. online) booking. */
export function confirmedEmail(d: AppointmentEmailData): { subject: string; html: string } {
  const L = emailText(d.client_lang, d.locale), { t } = L, salon = d.salon_name ?? 'your salon'
  return {
    subject: t('Confirmed: your appointment at {salon}, {when}', { salon, when: whenText(d, L) }),
    html: emailLayout(t('Your appointment is confirmed'), body(d, L, boldLine(L, 'Good news: {salon} has confirmed your appointment.', { salon })), { name: salon, logo: d.salon_logo_url, text: brandText(L) }),
  }
}
