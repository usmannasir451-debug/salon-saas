import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { formatDateLong, formatPrice, formatTime } from '@/lib/booking'
import { sendEmail, emailLayout, detailsTable, escapeHtml } from '@/lib/email'
import { siteUrl } from '@/lib/site'
import { formsBlock, manageButton, waitingForms } from '@/lib/reminders'

export type OnlinePaid = { amount: number; currency: string; total: number; refundHours: number }
export type NewBooking = {
  owner_id: string; name: string; phone: string; email: string | null; notes: string | null
  status: string; services: string; staff_name: string | null; date: string; time: string; total: number | null
  customizations?: { question: string; answer: string }[] | null
  manageToken: string | null; forms: Awaited<ReturnType<typeof waitingForms>>; paid?: OnlinePaid | null
}

const hoursText = (h: number) => (h === 0 ? 'your appointment starts' : h % 24 === 0 && h >= 48 ? `${h / 24} days before` : `${h} hour${h === 1 ? '' : 's'} before`)

/** Tells the client and the salon about a new online booking. Best effort: the booking is already saved. */
export async function sendBookingEmails(admin: SupabaseClient, b: NewBooking): Promise<void> {
  const { data: biz } = await admin
    .from('profiles')
    .select('email, salon_name, salon_phone, salon_address, locale, time_format, salon_currency, salon_logo_url')
    .eq('id', b.owner_id)
    .single()
  const locale = biz?.locale ?? 'en-US'
  const when = `${formatDateLong(b.date, locale)} at ${formatTime(b.time, (biz?.time_format as '12h' | '24h') ?? '12h')}`
  const name = biz?.salon_name ?? 'the salon'
  const total = b.total != null && Number(b.total) > 0 ? formatPrice(Number(b.total), biz?.salon_currency ?? 'USD', locale) : null
  const options = (b.customizations ?? []).map((c) => `${c.question}: ${c.answer}`).join('; ') || null
  const paid = b.paid ? formatPrice(b.paid.amount, b.paid.currency, locale) : null
  const rest = b.paid && b.paid.total > b.paid.amount ? formatPrice(b.paid.total - b.paid.amount, b.paid.currency, locale) : null
  const confirmed = b.status === 'confirmed'

  const jobs: Promise<unknown>[] = []
  if (b.email) {
    jobs.push(sendEmail({
      to: b.email,
      fromName: name,
      subject: confirmed ? `Booking confirmed — ${name}, ${when}` : `Booking request received — ${name}`,
      replyTo: biz?.email ?? undefined,
      html: emailLayout(
        confirmed ? 'Your appointment is confirmed' : 'We’ve received your booking request',
        `<p>Hi ${escapeHtml(b.name.split(' ')[0])},</p>
         <p>${confirmed ? `You’re booked at <strong>${escapeHtml(name)}</strong>.` : `${escapeHtml(name)} will confirm your appointment shortly.${paid ? ' If they can’t, your payment is returned in full.' : ''}`}</p>
         ${detailsTable([['When', when], ['Services', b.services], ['Options', options], ['With', b.staff_name], ['Price', total], ['Paid online', paid], ['To pay at the salon', rest], ['Where', biz?.salon_address], ['Phone', biz?.salon_phone]])}
         ${b.paid ? `<p style="font-size:13px;color:#6c6b86">If you cancel ${b.paid.refundHours === 0 ? 'before' : 'at least'} ${escapeHtml(hoursText(b.paid.refundHours))}, your online payment is returned to your card. After that the salon keeps it.</p>` : ''}
         ${formsBlock(b.forms, b.manageToken)}
         ${b.manageToken ? manageButton(b.manageToken) : ''}
         <p style="font-size:13px;color:#6c6b86;margin-top:16px">${b.manageToken ? 'Or reply' : 'Need to change or cancel? Reply'} to this email or call ${escapeHtml(biz?.salon_phone ?? 'the salon')}.</p>`,
        { name, logo: biz?.salon_logo_url ?? null },
      ),
    }))
  }
  if (biz?.email) {
    jobs.push(sendEmail({
      to: biz.email,
      subject: `${confirmed ? 'New online booking' : 'Booking request to confirm'}: ${b.name}, ${when}`,
      replyTo: b.email || undefined,
      html: emailLayout(confirmed ? 'New online booking' : 'Online booking waiting for your confirmation',
        `${detailsTable([['Client', b.name], ['Phone', b.phone], ['Email', b.email], ['When', when], ['Services', b.services], ['Options', options], ['With', b.staff_name], ['Price', total], ['Paid online', paid], ['Notes', b.notes]])}
         <p style="margin-top:16px"><a href="${siteUrl()}/appointments" style="color:#3c3591">Open appointments →</a></p>`),
    }))
  }
  await Promise.allSettled(jobs)
}

/** The same emails for a booking that was just paid online, read back from the database. */
export async function sendPaidBookingEmails(admin: SupabaseClient, appointmentId: string): Promise<void> {
  const { data: a } = await admin.from('appointments').select('user_id, group_id, client_name, client_phone, client_email, notes, customizations, manage_token').eq('id', appointmentId).single()
  if (!a?.manage_token) return
  const [{ data: m }, { data: p }, { data: group }] = await Promise.all([
    admin.rpc('manage_booking', { p_token: a.manage_token }), admin.rpc('booking_payment', { p_token: a.manage_token }),
    a.group_id ? admin.from('appointments').select('customizations').eq('user_id', a.user_id).eq('group_id', a.group_id) : Promise.resolve({ data: [{ customizations: a.customizations }] }),
  ])
  const v = (m as { appointment?: { date: string; time: string; status: string; staff: string | null; services: string; total: number | null } } | null)?.appointment
  if (!v) return
  const pay = p as { amount: number; currency: string; left: number; refund_hours: number } | null
  await sendBookingEmails(admin, {
    owner_id: a.user_id, name: a.client_name, phone: a.client_phone, email: a.client_email, notes: a.notes,
    status: v.status, services: v.services, staff_name: v.staff, date: v.date, time: v.time, total: v.total,
    customizations: ((group ?? []) as { customizations: { question: string; answer: string }[] | null }[]).flatMap((x) => x.customizations ?? []),
    manageToken: a.manage_token, forms: await waitingForms(admin, a.manage_token),
    paid: pay ? { amount: Number(pay.amount), currency: pay.currency, total: Number(pay.amount) + Number(pay.left), refundHours: pay.refund_hours } : null,
  })
}
