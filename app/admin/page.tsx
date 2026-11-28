import { redirect } from 'next/navigation'
import { createAdminClient } from '@/lib/supabase/admin'
import { getAdminUser } from '@/lib/auth/admin'
import AdminShell, { type AdminData } from './AdminShell'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Admin', robots: { index: false, follow: false } }

export default async function AdminPage({ searchParams }: { searchParams: Promise<{ tab?: string; ticket?: string }> }) {
  const user = await getAdminUser()
  if (!user) redirect('/dashboard')
  const { tab, ticket } = await searchParams

  const admin = createAdminClient()

  const { data: membersRaw } = await admin.from('salon_members').select('member_user_id').not('member_user_id', 'is', null)
  const subUserIds = new Set((membersRaw ?? []).map((m) => m.member_user_id as string))

  const [profilesRes, subsRes, invoicesRes, leadsRes, ticketsRes, plansRes, usageRes, salonMembersRes] = await Promise.all([
    admin.from('profiles').select('id, email, full_name, salon_name, subscription_status, billing_mode, plan_id, trial_ends_at, created_at, last_active_at, onboarding_completed_at, country, business_type, signup_source, max_branches, max_staff, enabled_modules').order('created_at', { ascending: false }),
    admin.from('subscriptions').select('*'),
    admin.from('billing_invoices').select('id, owner_id, number, status, currency, amount_paid_cents, amount_due_cents, hosted_invoice_url, created_at').order('created_at', { ascending: false }).limit(500),
    admin.from('leads').select('*').order('created_at', { ascending: false }).limit(500),
    admin.from('support_tickets').select('id, number, owner_id, requester_email, requester_name, subject, category, priority, status, channel, assigned_to, first_response_at, resolved_at, last_message_at, created_at').order('last_message_at', { ascending: false }).limit(500),
    admin.from('plans').select('*, plan_prices(*)').order('sort_order'),
    admin.rpc('admin_business_usage'),
    admin.from('salon_members').select('owner_id'),
  ])

  const businesses = (profilesRes.data ?? []).filter((p) => !subUserIds.has(p.id))
  const memberCount: Record<string, number> = {}
  for (const m of salonMembersRes.data ?? []) memberCount[m.owner_id] = (memberCount[m.owner_id] ?? 0) + 1

  const data: AdminData = {
    adminEmail: user.email!,
    businesses,
    subscriptions: subsRes.data ?? [],
    invoices: invoicesRes.data ?? [],
    leads: leadsRes.data ?? [],
    tickets: ticketsRes.data ?? [],
    plans: plansRes.data ?? [],
    usage: (usageRes.data ?? []) as AdminData['usage'],
    legacySalons: businesses.map((b) => ({
      id: b.id, email: b.email, salon_name: b.salon_name, subscription_status: b.subscription_status, created_at: b.created_at,
      max_branches: b.max_branches, max_staff: b.max_staff, enabled_modules: (b.enabled_modules as string[] | null) ?? null, member_count: memberCount[b.id] ?? 0,
    })),
    config: {
      stripe: !!process.env.STRIPE_SECRET_KEY && !!process.env.STRIPE_WEBHOOK_SECRET,
      email: !!process.env.RESEND_API_KEY,
      inbound: !!process.env.RESEND_WEBHOOK_SECRET,
    },
  }

  return <AdminShell data={data} initialTab={tab} initialTicketId={ticket} />
}
