import 'server-only'
import { sendEmail } from '@/lib/email'
import { confirmedEmail, reminderEmail, type AppointmentEmailData } from '@/lib/client-emails'
import type { SupabaseClient } from '@supabase/supabase-js'

/** The forms a booking still needs. Works with any client: the booking's private link is the key. Never fails an email. */
export async function waitingForms(sb: SupabaseClient, manageToken: string | null | undefined): Promise<{ name: string }[]> {
  if (!manageToken) return []
  try {
    const { data } = await sb.rpc('manage_booking_forms', { p_token: manageToken })
    return ((data ?? []) as { name: string; status: string }[]).filter((f) => f.status === 'pending').map((f) => ({ name: f.name }))
  } catch { return [] }
}

const send = (d: AppointmentEmailData, m: { subject: string; html: string }) => sendEmail({ to: d.client_email, fromName: d.salon_name ?? 'your salon', replyTo: d.salon_email ?? undefined, ...m })
export const sendReminderEmail = (d: AppointmentEmailData) => send(d, reminderEmail(d))
export const sendConfirmedEmail = (d: AppointmentEmailData) => send(d, confirmedEmail(d))

/** The language each booking was made in. Before the 31 Dec database update: none. */
export async function bookingLangs(sb: SupabaseClient, ids: string[]): Promise<Map<string, string | null>> {
  if (!ids.length) return new Map()
  const { data } = await sb.from('appointments').select('id, client_lang').in('id', ids)
  return new Map(((data ?? []) as { id: string; client_lang: string | null }[]).map((r) => [r.id, r.client_lang]))
}
