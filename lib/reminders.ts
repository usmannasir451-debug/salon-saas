import 'server-only'
import { emailLayout, escapeHtml, detailsTable, sendEmail } from '@/lib/email'
import { formatDateLong, formatTime } from '@/lib/booking'
import { siteUrl } from '@/lib/site'
import { formsLine } from '@/lib/forms'
import type { SupabaseClient } from '@supabase/supabase-js'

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
}

function when(d: AppointmentEmailData) {
  return `${formatDateLong(d.appointment_date, d.locale ?? 'en-US')} at ${formatTime(d.appointment_time.slice(0, 5), (d.time_format as '12h' | '24h') ?? '12h')}`
}

/** "Confirm, change or cancel" button for client emails. */
export function manageButton(token: string) {
  return `<p style="margin:18px 0 0"><a href="${siteUrl()}/my-booking/${encodeURIComponent(token)}" style="display:inline-block;background:#1f1d4f;color:#fff;text-decoration:none;font-weight:600;font-size:14px;padding:10px 18px;border-radius:10px">Confirm, change or cancel</a></p>`
}

/** "Please fill in …" for booking emails, with a button to the booking page where the forms are. */
export function formsBlock(forms: { name: string }[] | null | undefined, manageToken: string | null | undefined) {
  if (!forms?.length || !manageToken) return ''
  return `<div style="margin:18px 0 0;padding:14px 16px;border:1px solid #e6e5ef;border-radius:12px;background:#faf9fd"><p style="margin:0">${escapeHtml(formsLine(forms))}</p>
    <p style="margin:10px 0 0"><a href="${siteUrl()}/my-booking/${encodeURIComponent(manageToken)}" style="color:#3c3591;font-weight:600">${forms.length === 1 ? 'Fill in the form' : 'Fill in the forms'}</a></p></div>`
}

/** The forms a booking still needs. Works with any client: the booking's private link is the key. Never fails an email. */
export async function waitingForms(sb: SupabaseClient, manageToken: string | null | undefined): Promise<{ name: string }[]> {
  if (!manageToken) return []
  try {
    const { data } = await sb.rpc('manage_booking_forms', { p_token: manageToken })
    return ((data ?? []) as { name: string; status: string }[]).filter((f) => f.status === 'pending').map((f) => ({ name: f.name }))
  } catch { return [] }
}

function body(d: AppointmentEmailData, intro: string) {
  const salon = d.salon_name ?? 'your salon'
  const where = d.branch_address ?? d.salon_address
  const firstName = escapeHtml(d.client_name.split(' ')[0] || d.client_name)
  return `<p>Hi ${firstName},</p>
    <p>${intro}</p>
    ${detailsTable([
      ['When', when(d)],
      ['Services', d.services],
      ['With', d.staff_name],
      ['Where', [d.branch_name, where].filter(Boolean).join(' · ') || null],
      ['Phone', d.salon_phone],
    ])}
    ${formsBlock(d.forms, d.manage_token)}
    ${d.manage_token ? manageButton(d.manage_token) : ''}
    <p style="font-size:13px;color:#6c6b86;margin-top:18px">${d.manage_token ? 'Or reply' : 'Need to change or cancel? Reply'} to this email${d.salon_phone ? ` or call ${escapeHtml(d.salon_phone)}` : ''}.</p>
    ${d.booking_slug ? `<p style="font-size:13px;margin-top:6px"><a href="${siteUrl()}/book/${encodeURIComponent(d.booking_slug)}" style="color:#3c3591">Book your next visit with ${escapeHtml(salon)} →</a></p>` : ''}`
}

/** Day-before style reminder. */
export function sendReminderEmail(d: AppointmentEmailData) {
  const salon = d.salon_name ?? 'your salon'
  return sendEmail({
    to: d.client_email,
    fromName: salon,
    replyTo: d.salon_email ?? undefined,
    subject: `Reminder: your appointment at ${salon}, ${when(d)}`,
    html: emailLayout('Your appointment is coming up', body(d, `This is a friendly reminder of your appointment at <strong>${escapeHtml(salon)}</strong>.`), { name: salon, logo: d.salon_logo_url }),
  })
}

/** Sent when the salon confirms a pending (e.g. online) booking. */
export function sendConfirmedEmail(d: AppointmentEmailData) {
  const salon = d.salon_name ?? 'your salon'
  return sendEmail({
    to: d.client_email,
    fromName: salon,
    replyTo: d.salon_email ?? undefined,
    subject: `Confirmed: your appointment at ${salon}, ${when(d)}`,
    html: emailLayout('Your appointment is confirmed', body(d, `Good news — <strong>${escapeHtml(salon)}</strong> has confirmed your appointment.`), { name: salon, logo: d.salon_logo_url }),
  })
}
