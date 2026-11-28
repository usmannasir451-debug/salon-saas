import { NextResponse } from 'next/server'
import { createClient as createSbClient } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/supabase/admin'
import { regionFor } from '@/lib/region'
import { siteUrl } from '@/lib/billing/stripe'
import { sendEmail, emailLayout, detailsTable, SUPPORT_EMAIL } from '@/lib/email'

/**
 * Self-service signup. Creates the login (Supabase sends the confirmation
 * email), then pre-configures the new business with regional defaults.
 * The account starts on a 14-day trial — no card needed.
 */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as Record<string, string | number | undefined>
  const str = (k: string, max = 200) => String(body[k] ?? '').trim().slice(0, max)

  // honeypot: real users never fill this hidden field
  if (str('company_website')) return NextResponse.json({ ok: true })

  const fullName = str('fullName', 120)
  const email = str('email', 254).toLowerCase()
  const password = String(body.password ?? '')
  const businessName = str('businessName', 120)
  const businessType = str('businessType', 60) || 'salon'
  const country = str('country', 2).toUpperCase()
  const planId = str('planId', 40)
  const months = [1, 6, 12].includes(Number(body.months)) ? Number(body.months) : 1

  const errors: Record<string, string> = {}
  if (!fullName) errors.fullName = 'Enter your name'
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) errors.email = 'Enter a valid email address'
  if (password.length < 8) errors.password = 'Use at least 8 characters'
  if (!businessName) errors.businessName = 'Enter your business name'
  if (Object.keys(errors).length) return NextResponse.json({ errors }, { status: 400 })

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const anon = createSbClient(url, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } })

  const { data, error } = await anon.auth.signUp({
    email,
    password,
    options: {
      emailRedirectTo: `${siteUrl()}/auth/callback?next=/onboarding`,
      data: { full_name: fullName, salon_name: businessName, intended_plan: planId || null, intended_months: months },
    },
  })

  if (error) {
    const msg = error.message.toLowerCase()
    if (msg.includes('password')) return NextResponse.json({ errors: { password: error.message } }, { status: 400 })
    if (msg.includes('rate')) return NextResponse.json({ error: 'Too many attempts. Please wait a minute and try again.' }, { status: 429 })
    return NextResponse.json({ error: error.message }, { status: 400 })
  }

  // Supabase returns a user with no identities when the email already exists.
  // Respond the same way either way so the form can't be used to discover accounts.
  const newUser = data.user && (data.user.identities?.length ?? 0) > 0 ? data.user : null

  if (newUser && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    const region = regionFor(country)
    const admin = createAdminClient()
    await admin.from('profiles').update({
      full_name: fullName,
      salon_name: businessName,
      business_type: businessType,
      country: region.code === 'XX' ? null : region.code,
      salon_currency: region.currency,
      salon_timezone: region.timezone,
      locale: region.locale,
      date_format: region.dateFormat,
      time_format: region.timeFormat,
      week_starts_on: region.weekStartsOn,
      tax_label: region.taxLabel,
      billing_mode: 'stripe',
      subscription_status: 'trialing',
      trial_ends_at: new Date(Date.now() + 14 * 86_400_000).toISOString(),
      max_branches: 1,
      max_staff: 3,
      signup_source: 'self_serve',
    }).eq('id', newUser.id)

    // let the team know (best effort)
    sendEmail({
      to: process.env.SALES_NOTIFY_EMAIL || SUPPORT_EMAIL,
      subject: `New SnipForce signup: ${businessName}`,
      html: emailLayout('New trial signup', detailsTable([
        ['Business', businessName], ['Type', businessType], ['Name', fullName], ['Email', email],
        ['Country', region.name], ['Interested in', planId ? `${planId} (${months} mo)` : '—'],
      ])),
    }).catch(() => {})
  }

  return NextResponse.json({ ok: true, needsConfirmation: !data.session })
}
