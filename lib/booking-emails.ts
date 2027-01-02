import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { formatDateLong, formatPrice, formatTime } from '@/lib/booking'
import { sendEmail, emailLayout, detailsTable, escapeHtml } from '@/lib/email'
import { siteUrl } from '@/lib/site'
import { emailText } from '@/lib/client-words'
import { boldLine, brandText, formsBlock, manageButton, phoneText, replyLine } from '@/lib/client-emails'
import { bookingLangs, waitingForms } from '@/lib/reminders'

export type OnlinePaid = { amount: number; currency: string; total: number; refundHours: number }
export type NewBooking = {
  owner_id: string; name: string; phone: string; email: string | null; notes: string | null
  status: string; services: string; staff_name: string | null; date: string; time: string; total: number | null
  customizations?: { question: string; answer: string }[] | null
  manageToken: string | null; forms: Awaited<ReturnType<typeof waitingForms>>; paid?: OnlinePaid | null
  /** the language the client booked in */
  lang?: string | null
}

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
  const confirmed = b.status === 'confirmed'

  const jobs: Promise<unknown>[] = []
  if (b.email) {
    const L = emailText(b.lang, locale), { t } = L
    const money = (n: number, currency: string) => formatPrice(n, currency, L.locale(locale))
    const when = t('{date} at {time}', { date: L.date(b.date, locale), time: L.time(b.time, (biz?.time_format as '12h' | '24h') ?? '12h') })
    jobs.push(sendEmail({
      to: b.email,
      fromName: name,
      subject: confirmed ? t('Booking confirmed — {salon}, {when}', { salon: name, when }) : t('Booking request received — {salon}', { salon: name }),
      replyTo: biz?.email ?? undefined,
      html: emailLayout(
        confirmed ? t('Your appointment is confirmed') : t('We’ve received your booking request'),
        `<p>${escapeHtml(t('Hi {name},', { name: b.name.split(' ')[0] }))}</p>
         <p>${confirmed ? boldLine(L, 'You’re booked at {salon}.', { salon: name }) : `${escapeHtml(t('{salon} will confirm your appointment shortly.', { salon: name }))}${b.paid ? ` ${escapeHtml(t('If they can’t, your payment is returned in full.'))}` : ''}`}</p>
         ${detailsTable([[t('When'), when], [t('Services'), b.services], [t('Options'), options], [t('With'), b.staff_name], [t('Price'), total ? money(Number(b.total), biz?.salon_currency ?? 'USD') : null],
           [t('Paid online'), b.paid ? money(b.paid.amount, b.paid.currency) : null], [t('Pay at the salon'), b.paid && b.paid.total > b.paid.amount ? money(b.paid.total - b.paid.amount, b.paid.currency) : null], [t('Where'), biz?.salon_address], [t('Phone'), phoneText(L, biz?.salon_phone)]])}
         ${b.paid ? `<p style="font-size:13px;color:#6c6b86">${escapeHtml(b.paid.refundHours > 0
           ? t('Cancel at least {hours} before your visit and you get this money back. After that the salon keeps it.', { hours: L.hours(b.paid.refundHours) })
           : t('Cancel before your visit starts and you get this money back.'))}</p>` : ''}
         ${formsBlock(b.forms, b.manageToken, L)}
         ${b.manageToken ? manageButton(b.manageToken, L) : ''}
         ${replyLine(L, biz?.salon_phone)}`,
        { name, logo: biz?.salon_logo_url ?? null, text: brandText(L) },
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
    lang: (await bookingLangs(admin, [appointmentId])).get(appointmentId) ?? null,
    status: v.status, services: v.services, staff_name: v.staff, date: v.date, time: v.time, total: v.total,
    customizations: ((group ?? []) as { customizations: { question: string; answer: string }[] | null }[]).flatMap((x) => x.customizations ?? []),
    manageToken: a.manage_token, forms: await waitingForms(admin, a.manage_token),
    paid: pay ? { amount: Number(pay.amount), currency: pay.currency, total: Number(pay.amount) + Number(pay.left), refundHours: pay.refund_hours } : null,
  })
}
