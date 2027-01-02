import { after, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { bookingLangs, sendConfirmedEmail, waitingForms } from '@/lib/reminders'
import { phoneKey } from '@/lib/phone'
import { createAdminClient } from '@/lib/supabase/admin'
import { pushConfirmed } from '@/lib/client-app/notify'

/**
 * POST { id } — called after a team member confirms a pending appointment.
 * Emails the client if we have their address. RLS guarantees the caller can
 * only reach appointments of their own business.
 */
export async function POST(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Please sign in' }, { status: 401 })

  const { id } = (await request.json().catch(() => ({}))) as { id?: string }
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'Invalid appointment' }, { status: 400 })

  const { data: a } = await supabase
    .from('appointments')
    .select('id, user_id, status, manage_token, client_name, client_email, client_phone, appointment_date, appointment_time, staff(name), branches(name, address), services(name), appointment_services(services(name))')
    .eq('id', id)
    .maybeSingle()
  if (!a) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (a.status !== 'confirmed') return NextResponse.json({ skipped: 'not confirmed' })

  // a notification on their phone, if they use the salon's app
  after(() => pushConfirmed(createAdminClient(), a.id))

  // client email: on the appointment, or on the client profile with the same phone
  let email = (a.client_email as string | null) ?? null
  if (!email && a.client_phone) {
    const key = phoneKey(a.client_phone)
    const { data: clients } = await supabase.from('clients').select('phone, email').eq('user_id', a.user_id).not('email', 'is', null)
    email = clients?.find((c) => key && phoneKey(c.phone) === key && c.email)?.email ?? null
  }
  if (!email) return NextResponse.json({ skipped: 'no email' })

  const { data: p } = await supabase
    .from('profiles')
    .select('salon_name, email, salon_phone, salon_address, locale, time_format, booking_slug, booking_enabled, salon_logo_url')
    .eq('id', a.user_id)
    .single()

  const one = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null)
  const svcList = ((a.appointment_services as unknown as { services: { name: string } | null }[] | null) ?? [])
    .map((x) => x.services?.name).filter(Boolean) as string[]
  const staff = one(a.staff as unknown as { name: string } | { name: string }[] | null)
  const branch = one(a.branches as unknown as { name: string; address: string | null } | { name: string; address: string | null }[] | null)
  const service = one(a.services as unknown as { name: string } | { name: string }[] | null)

  const res = await sendConfirmedEmail({
    client_lang: (await bookingLangs(supabase, [a.id])).get(a.id) ?? null,
    client_name: a.client_name,
    client_email: email,
    appointment_date: a.appointment_date,
    appointment_time: String(a.appointment_time),
    services: svcList.length ? svcList.join(', ') : service?.name ?? null,
    staff_name: staff?.name ?? null,
    branch_name: branch?.name ?? null,
    branch_address: branch?.address ?? null,
    salon_name: p?.salon_name ?? null,
    salon_email: p?.email ?? null,
    salon_phone: p?.salon_phone ?? null,
    salon_address: p?.salon_address ?? null,
    locale: p?.locale ?? null,
    time_format: p?.time_format ?? null,
    booking_slug: p?.booking_enabled ? p?.booking_slug : null,
    salon_logo_url: p?.salon_logo_url ?? null,
    manage_token: (a as { manage_token?: string | null }).manage_token ?? null,
    forms: await waitingForms(supabase, (a as { manage_token?: string | null }).manage_token),
  })
  return NextResponse.json(res.error ? { emailed: false, error: res.error } : { emailed: true })
}
