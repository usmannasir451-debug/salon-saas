import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { sendEmail, emailLayout, detailsTable, SUPPORT_EMAIL } from '@/lib/email'

/**
 * Demo requests and contact-form messages from the website.
 * Saved as leads (visible in /admin → Leads) and emailed to the sales inbox.
 */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const s = (k: string, max = 300) => String(body[k] ?? '').trim().slice(0, max)

  if (s('company_website')) return NextResponse.json({ success: true }) // honeypot

  const kind = s('kind') === 'contact' ? 'contact' : 'demo'
  const name = s('name', 120)
  const email = s('email', 254).toLowerCase()
  const phone = s('phone', 40)
  const businessName = s('business_name', 160) || s('salon_name', 160)
  const errors: Record<string, string> = {}
  if (!name) errors.name = 'Please enter your name'
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) errors.email = 'Please enter a valid email'
  if (kind === 'demo' && !businessName) errors.business_name = 'Please enter your business name'
  if (kind === 'contact' && !s('message')) errors.message = 'Please write a message'
  if (Object.keys(errors).length) return NextResponse.json({ errors }, { status: 400 })

  const lead = {
    kind,
    name,
    email,
    phone: phone || '',
    salon_name: businessName || '—',
    branches: s('branches', 20) || null,
    staff_count: s('staff_count', 20) || null,
    business_type: s('business_type', 60) || null,
    country: s('country', 60) || null,
    city: s('city', 80) || null,
    preferred_time: s('preferred_time', 120) || null,
    source: s('source', 60) || 'website',
    message: s('message', 4000) || null,
    status: 'new',
  }

  const admin = createAdminClient()
  const { error } = await admin.from('leads').insert(lead)
  if (error) {
    console.error('[POST /api/leads]', error)
    return NextResponse.json({ error: 'We couldn’t save your request. Please email us at ' + SUPPORT_EMAIL }, { status: 500 })
  }

  const title = kind === 'demo' ? `Demo request: ${businessName}` : `Website enquiry from ${name}`
  await Promise.allSettled([
    sendEmail({
      to: process.env.SALES_NOTIFY_EMAIL || SUPPORT_EMAIL,
      subject: title,
      replyTo: email,
      html: emailLayout(title, detailsTable([
        ['Name', name], ['Email', email], ['Phone', phone], ['Business', businessName], ['Type', lead.business_type],
        ['Locations', lead.branches], ['Staff', lead.staff_count], ['Country', lead.country], ['City', lead.city],
        ['Preferred time', lead.preferred_time], ['Message', lead.message], ['Source', lead.source],
      ])),
    }),
    sendEmail({
      to: email,
      subject: kind === 'demo' ? 'Your SnipForce demo request' : 'We received your message',
      replyTo: SUPPORT_EMAIL,
      html: emailLayout(
        kind === 'demo' ? 'Thanks — we’ll be in touch to schedule your demo' : 'Thanks for reaching out',
        `<p>Hi ${name.split(' ')[0].replace(/[<>&]/g, '')},</p><p>${kind === 'demo'
          ? 'We’ve received your demo request. Someone from our team will email you within one business day to find a time that suits you. A demo takes about 30 minutes and is tailored to how your business runs.'
          : 'We’ve received your message and will reply within one business day.'}</p><p>— The SnipForce team</p>`,
      ),
    }),
  ])

  return NextResponse.json({ success: true })
}
