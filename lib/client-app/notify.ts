import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { ClientLang } from '@/lib/client-i18n'
import { serverText } from '@/lib/client-words'
import { SUPPORT_EMAIL } from '@/lib/email'
import { pushEndpointOk } from './core'
import { pushConfig, sendPush, type PushTarget } from './webpush'

type Device = PushTarget & { id: string; lang: ClientLang; slug: string; salon: string; date: string; time: string; locale: string; time_format: '12h' | '24h' }

/** Lock screens are read by others, so a notification says when, never what was booked. */
export function noticeFor(d: Pick<Device, 'lang' | 'salon' | 'date' | 'time' | 'locale' | 'time_format'>, kind: 'reminder' | 'confirmed') {
  const L = serverText(d.lang)
  const when = L.t('{date} at {time}', { date: L.date(d.date, d.locale), time: L.time(d.time, d.time_format) })
  return { title: d.salon, body: kind === 'reminder' ? L.t('Your appointment: {when}', { when }) : L.t('Your appointment is confirmed: {when}', { when }) }
}

async function deliver(admin: SupabaseClient, devices: Device[], kind: 'reminder' | 'confirmed') {
  let sent = 0
  for (let i = 0; i < devices.length; i += 20) {
    await Promise.all(devices.slice(i, i + 20).map(async (d) => {
      const r = pushEndpointOk(d.endpoint)
        ? await sendPush(d, { ...noticeFor(d, kind), url: `/my/${d.slug}`, icon: `/my/${d.slug}/icon/192`, tag: `${kind}-${d.date}-${d.time}` }, `mailto:${SUPPORT_EMAIL}`)
        : { ok: false, gone: true }
      if (r.ok) sent++
      await admin.rpc('client_app_push_result', { p_id: d.id, p_ok: r.ok, p_gone: r.gone })
    }))
  }
  return sent
}

/** Reminders on clients' phones, from the reminders job. */
export async function runPush(admin: SupabaseClient): Promise<{ claimed: number; sent: number; error?: string }> {
  if (!pushConfig()) return { claimed: 0, sent: 0 }
  const { data, error } = await admin.rpc('claim_due_push', { p_limit: 200 })
  if (error) return { claimed: 0, sent: 0, error: error.message }
  const devices = (data ?? []) as Device[]
  return { claimed: devices.length, sent: await deliver(admin, devices, 'reminder') }
}

/** "Your appointment is confirmed", right after the salon confirms it. Never fails the caller. */
export async function pushConfirmed(admin: SupabaseClient, appointmentId: string): Promise<void> {
  if (!pushConfig()) return
  try {
    const { data } = await admin.rpc('client_app_devices', { p_appointment: appointmentId })
    await deliver(admin, (data ?? []) as Device[], 'confirmed')
  } catch (e) { console.error('[client app] confirmed notification', e) }
}
