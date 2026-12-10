'use client'

import { useEffect, useMemo, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import {
  LayoutDashboard, Building2, CreditCard, Inbox, LifeBuoy, Tag, LogOut, Search, Loader2, AlertTriangle,
  CheckCircle2, XCircle, ArrowUpRight, StickyNote, Send, Clock, Menu, X,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { Logo } from '@/components/brand/Logo'
import { formatCents } from '@/lib/billing/plans'
import type { Plan } from '@/lib/billing/plans'
import AdminDashboard from './AdminDashboard'
import { updateLead } from './actions'
import {
  getTicketThread, replyTicket, addTicketNote, updateTicket, savePlan, savePlanPrice, extendTrial, assignManualPlan,
} from './control-actions'

/* eslint-disable @typescript-eslint/no-explicit-any */
export type AdminData = {
  adminEmail: string
  businesses: any[]
  subscriptions: any[]
  invoices: any[]
  leads: any[]
  tickets: any[]
  plans: Plan[]
  usage: { owner_id: string; branches: number; staff_active: number; logins: number; clients: number; appts_30d: number; walkins_30d: number; uses_memberships: boolean; uses_inventory: boolean; uses_expenses: boolean; uses_payroll: boolean }[]
  legacySalons: any[]
  config: { stripe: boolean; email: boolean; inbound: boolean }
}

const TABS = [
  { key: 'overview', label: 'Overview', icon: LayoutDashboard },
  { key: 'businesses', label: 'Businesses', icon: Building2 },
  { key: 'subscriptions', label: 'Revenue', icon: CreditCard },
  { key: 'leads', label: 'Leads & demos', icon: Inbox },
  { key: 'support', label: 'Support', icon: LifeBuoy },
  { key: 'plans', label: 'Plans & pricing', icon: Tag },
] as const
type TabKey = (typeof TABS)[number]['key']

const DAY = 86_400_000
const fmtDate = (d?: string | null) => (d ? new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—')
const ago = (d?: string | null) => {
  if (!d) return 'never'
  const s = (Date.now() - new Date(d).getTime()) / 1000
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m ago`
  if (s < 86400) return `${Math.round(s / 3600)}h ago`
  return `${Math.round(s / 86400)}d ago`
}

function Kpi({ label, value, hint, tone }: { label: string; value: string | number; hint?: string; tone?: 'good' | 'bad' | 'warn' }) {
  return (
    <div className="rounded-xl border border-sf-line bg-white p-4">
      <p className="text-xs font-medium text-sf-muted">{label}</p>
      <p className={cn('mt-1 font-display text-2xl font-bold tracking-tight', tone === 'bad' ? 'text-red-600' : tone === 'warn' ? 'text-amber-600' : 'text-sf-ink')}>{value}</p>
      {hint && <p className="mt-0.5 text-xs text-sf-muted">{hint}</p>}
    </div>
  )
}

function StatusPill({ status, mode }: { status: string; mode?: string }) {
  const map: Record<string, string> = {
    active: 'bg-emerald-50 text-emerald-700', trialing: 'bg-blue-50 text-blue-700', past_due: 'bg-red-50 text-red-700',
    canceled: 'bg-gray-100 text-gray-600', incomplete: 'bg-amber-50 text-amber-800', suspended: 'bg-red-50 text-red-700',
    open: 'bg-blue-50 text-blue-700', pending: 'bg-amber-50 text-amber-800', resolved: 'bg-emerald-50 text-emerald-700', closed: 'bg-gray-100 text-gray-600',
    new: 'bg-amber-50 text-amber-800', contacted: 'bg-blue-50 text-blue-700', converted: 'bg-emerald-50 text-emerald-700', lost: 'bg-gray-100 text-gray-500',
  }
  return <span className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium', map[status] ?? 'bg-gray-100 text-gray-600')}>{status.replace('_', ' ')}{mode === 'manual' ? ' · manual' : ''}</span>
}

export default function AdminShell({ data, initialTab, initialTicketId }: { data: AdminData; initialTab?: string; initialTicketId?: string }) {
  const router = useRouter()
  const [tab, setTab] = useState<TabKey>((TABS.find((t) => t.key === initialTab)?.key ?? 'overview') as TabKey)
  const [mobileNav, setMobileNav] = useState(false)

  const subsByOwner = useMemo(() => Object.fromEntries(data.subscriptions.map((s) => [s.owner_id, s])), [data.subscriptions])
  const usageByOwner = useMemo(() => Object.fromEntries(data.usage.map((u) => [u.owner_id, u])), [data.usage])
  const bizById = useMemo(() => Object.fromEntries(data.businesses.map((b) => [b.id, b])), [data.businesses])

  const [now] = useState(() => Date.now())
  const m = useMemo(() => {
    const b = data.businesses
    const live = data.subscriptions.filter((s) => ['active', 'past_due'].includes(s.status))
    const mrrByCur: Record<string, number> = {}
    for (const s of live) mrrByCur[s.currency ?? 'usd'] = (mrrByCur[s.currency ?? 'usd'] ?? 0) + (s.mrr_cents ?? 0)
    const canceled30 = data.subscriptions.filter((s) => s.status === 'canceled' && s.canceled_at && now - new Date(s.canceled_at).getTime() < 30 * DAY).length
    const paid = data.invoices.filter((i) => i.status === 'paid')
    const revenueByCur: Record<string, number> = {}
    const rev30ByCur: Record<string, number> = {}
    for (const i of paid) {
      revenueByCur[i.currency] = (revenueByCur[i.currency] ?? 0) + (i.amount_paid_cents ?? 0)
      if (now - new Date(i.created_at).getTime() < 30 * DAY) rev30ByCur[i.currency] = (rev30ByCur[i.currency] ?? 0) + (i.amount_paid_cents ?? 0)
    }
    const active = b.filter((x) => (x.billing_mode === 'manual' && x.subscription_status === 'active') || ['active', 'past_due'].includes(x.subscription_status))
    const trials = b.filter((x) => x.billing_mode === 'stripe' && x.subscription_status === 'trialing' && (!x.trial_ends_at || new Date(x.trial_ends_at).getTime() > now))
    const inactive = b.length - active.length - trials.length
    const u = data.usage
    const sum = (k: keyof AdminData['usage'][number]) => u.reduce((a, r) => a + Number(r[k] ?? 0), 0)
    const active7 = b.filter((x) => x.last_active_at && now - new Date(x.last_active_at).getTime() < 7 * DAY).length
    return {
      total: b.length, active: active.length, trials: trials.length, inactive,
      new30: b.filter((x) => now - new Date(x.created_at).getTime() < 30 * DAY).length,
      mrrByCur, canceled30,
      churnPct: live.length + canceled30 > 0 ? Math.round((canceled30 / (live.length + canceled30)) * 1000) / 10 : 0,
      revenueByCur, rev30ByCur,
      pastDue: data.subscriptions.filter((s) => s.status === 'past_due'),
      renewals: data.subscriptions.filter((s) => ['active', 'trialing'].includes(s.status) && s.current_period_end && new Date(s.current_period_end).getTime() - now < 14 * DAY && new Date(s.current_period_end).getTime() > now && !s.cancel_at_period_end),
      trialsEnding: trials.filter((x) => x.trial_ends_at && new Date(x.trial_ends_at).getTime() - now < 3 * DAY),
      branches: sum('branches'), staff: sum('staff_active'), logins: sum('logins'), clients: sum('clients'),
      appts30: sum('appts_30d'), walkins30: sum('walkins_30d'), active7,
      adoption: {
        memberships: u.filter((r) => r.uses_memberships).length, inventory: u.filter((r) => r.uses_inventory).length,
        expenses: u.filter((r) => r.uses_expenses).length, payroll: u.filter((r) => r.uses_payroll).length,
        pos: u.filter((r) => r.walkins_30d > 0).length, appointments: u.filter((r) => r.appts_30d > 0).length,
      },
      newLeads: data.leads.filter((l) => l.status === 'new').length,
      openTickets: data.tickets.filter((t) => t.status === 'open').length,
    }
  }, [data, now])

  const money = (byCur: Record<string, number>) => {
    const e = Object.entries(byCur).filter(([, v]) => v > 0)
    return e.length ? e.map(([c, v]) => formatCents(v, c)).join(' + ') : formatCents(0)
  }
  const mrrUsd = m.mrrByCur.usd ?? 0

  const nav = (
    <nav className="space-y-0.5 p-3">
      {TABS.map((t) => {
        const badge = t.key === 'leads' ? m.newLeads : t.key === 'support' ? m.openTickets : 0
        return (
          <button key={t.key} onClick={() => { setTab(t.key); setMobileNav(false) }} className={cn('flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium', tab === t.key ? 'bg-sf-blue-tint text-sf-blue' : 'text-sf-ink-2 hover:bg-sf-soft')}>
            <t.icon className="h-4 w-4" /><span className="flex-1 text-left">{t.label}</span>
            {badge > 0 && <span className="rounded-full bg-sf-blue px-1.5 text-xs font-semibold text-white">{badge}</span>}
          </button>
        )
      })}
    </nav>
  )

  return (
    <div className="min-h-screen bg-sf-soft">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r border-sf-line bg-white lg:flex">
        <div className="flex h-16 items-center gap-2 border-b border-sf-line px-4"><Logo href="/admin" /><span className="rounded bg-sf-navy px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">Admin</span></div>
        <div className="flex-1 overflow-y-auto">{nav}</div>
        <div className="border-t border-sf-line p-3 text-xs text-sf-muted">
          <p className="truncate">{data.adminEmail}</p>
          <form action="/auth/signout" method="post"><button className="mt-2 inline-flex items-center gap-1.5 text-sf-ink-2 hover:text-red-600"><LogOut className="h-3.5 w-3.5" /> Sign out</button></form>
        </div>
      </aside>
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-sf-line bg-white px-4 lg:hidden">
        <Logo href="/admin" />
        <button aria-label="Menu" onClick={() => setMobileNav(!mobileNav)}>{mobileNav ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}</button>
      </header>
      {mobileNav && <div className="border-b border-sf-line bg-white lg:hidden">{nav}</div>}

      <main className="lg:pl-60">
        <div className="mx-auto max-w-7xl px-4 py-6 lg:px-8">
          {(!data.config.stripe || !data.config.email || !data.config.inbound) && (
            <div className="mb-5 flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <p>Setup incomplete: {[!data.config.stripe && 'Stripe keys/webhook', !data.config.email && 'Resend email (RESEND_API_KEY)', !data.config.inbound && 'Inbound support email (RESEND_WEBHOOK_SECRET)'].filter(Boolean).join(', ')}. See SETUP.md.</p>
            </div>
          )}

          {tab === 'overview' && (
            <div className="space-y-6">
              <h1 className="font-display text-2xl font-bold text-sf-ink">Overview</h1>
              <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <Kpi label="MRR" value={money(m.mrrByCur)} hint={`ARR ${formatCents(mrrUsd * 12)}${Object.keys(m.mrrByCur).length > 1 ? ' (USD part)' : ''}`} />
                <Kpi label="Revenue, last 30 days" value={money(m.rev30ByCur)} hint={`All-time ${money(m.revenueByCur)}`} />
                <Kpi label="Paying + managed businesses" value={m.active} hint={`${m.trials} on trial · ${m.inactive} inactive`} />
                <Kpi label="Churn (30 days)" value={`${m.churnPct}%`} hint={`${m.canceled30} cancelled`} tone={m.churnPct > 5 ? 'bad' : undefined} />
              </section>
              <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <Kpi label="Registered businesses" value={m.total} hint={`${m.new30} new in 30 days`} />
                <Kpi label="Locations" value={m.branches} hint={`${m.staff} active staff`} />
                <Kpi label="Logins (owners + team)" value={m.logins} hint={`${m.active7} businesses active this week`} />
                <Kpi label="Clients on the platform" value={m.clients.toLocaleString()} hint={`${m.appts30.toLocaleString()} appts · ${m.walkins30.toLocaleString()} walk-ins (30d)`} />
              </section>

              <section className="grid gap-4 lg:grid-cols-3">
                <div className="rounded-xl border border-sf-line bg-white p-4">
                  <h2 className="text-sm font-semibold text-sf-ink">Needs attention</h2>
                  <ul className="mt-3 space-y-2 text-sm">
                    {m.pastDue.map((s) => <li key={s.owner_id} className="flex items-center gap-2"><XCircle className="h-4 w-4 text-red-500" /> Payment failed — {bizById[s.owner_id]?.salon_name ?? bizById[s.owner_id]?.email}</li>)}
                    {m.trialsEnding.map((b) => <li key={b.id} className="flex items-center gap-2"><Clock className="h-4 w-4 text-amber-500" /> Trial ends {fmtDate(b.trial_ends_at)} — {b.salon_name ?? b.email}</li>)}
                    {m.newLeads > 0 && <li><button onClick={() => setTab('leads')} className="flex items-center gap-2 text-sf-blue hover:underline"><Inbox className="h-4 w-4" /> {m.newLeads} new lead{m.newLeads > 1 ? 's' : ''}</button></li>}
                    {m.openTickets > 0 && <li><button onClick={() => setTab('support')} className="flex items-center gap-2 text-sf-blue hover:underline"><LifeBuoy className="h-4 w-4" /> {m.openTickets} open ticket{m.openTickets > 1 ? 's' : ''}</button></li>}
                    {!m.pastDue.length && !m.trialsEnding.length && !m.newLeads && !m.openTickets && <li className="flex items-center gap-2 text-sf-muted"><CheckCircle2 className="h-4 w-4 text-emerald-500" /> All clear</li>}
                  </ul>
                </div>
                <div className="rounded-xl border border-sf-line bg-white p-4">
                  <h2 className="text-sm font-semibold text-sf-ink">Upcoming renewals (14 days)</h2>
                  <ul className="mt-3 space-y-2 text-sm">
                    {m.renewals.length === 0 && <li className="text-sf-muted">None</li>}
                    {m.renewals.slice(0, 8).map((s) => <li key={s.owner_id} className="flex justify-between gap-2"><span className="truncate">{bizById[s.owner_id]?.salon_name ?? '—'}</span><span className="shrink-0 text-sf-muted">{fmtDate(s.current_period_end)}</span></li>)}
                  </ul>
                </div>
                <div className="rounded-xl border border-sf-line bg-white p-4">
                  <h2 className="text-sm font-semibold text-sf-ink">Feature adoption</h2>
                  <ul className="mt-3 space-y-2.5 text-sm">
                    {([['Appointments (30d)', m.adoption.appointments], ['POS / walk-ins (30d)', m.adoption.pos], ['Memberships', m.adoption.memberships], ['Inventory', m.adoption.inventory], ['Expenses', m.adoption.expenses], ['Payroll', m.adoption.payroll]] as [string, number][]).map(([l, n]) => {
                      const pct = m.total ? Math.round((n / m.total) * 100) : 0
                      return (
                        <li key={l}>
                          <div className="flex justify-between text-xs"><span className="text-sf-ink-2">{l}</span><span className="text-sf-muted">{n} · {pct}%</span></div>
                          <div className="mt-1 h-1.5 rounded-full bg-sf-soft"><div className="h-1.5 rounded-full bg-sf-blue" style={{ width: `${pct}%` }} /></div>
                        </li>
                      )
                    })}
                  </ul>
                </div>
              </section>

              <section className="rounded-xl border border-sf-line bg-white">
                <h2 className="border-b border-sf-line px-4 py-3 text-sm font-semibold text-sf-ink">Newest businesses</h2>
                <BusinessTable rows={data.businesses.slice(0, 10)} subs={subsByOwner} usage={usageByOwner} plans={data.plans} onChanged={() => router.refresh()} />
              </section>
            </div>
          )}

          {tab === 'businesses' && (
            <div className="space-y-6">
              <h1 className="font-display text-2xl font-bold text-sf-ink">Businesses</h1>
              <section className="rounded-xl border border-sf-line bg-white">
                <h2 className="border-b border-sf-line px-4 py-3 text-sm font-semibold text-sf-ink">Subscription & usage</h2>
                <BusinessTable rows={data.businesses} subs={subsByOwner} usage={usageByOwner} plans={data.plans} onChanged={() => router.refresh()} searchable />
              </section>
              <section>
                <h2 className="mb-3 text-sm font-semibold text-sf-ink">Accounts, limits & modules</h2>
                <AdminDashboard salons={data.legacySalons} embedded />
              </section>
            </div>
          )}

          {tab === 'subscriptions' && <RevenueTab data={data} bizById={bizById} />}
          {tab === 'leads' && <LeadsTab leads={data.leads} />}
          {tab === 'support' && <SupportTab tickets={data.tickets} bizById={bizById} initialTicketId={initialTicketId} onChanged={() => router.refresh()} />}
          {tab === 'plans' && <PlansTab plans={data.plans} onChanged={() => router.refresh()} />}
        </div>
      </main>
    </div>
  )
}

function BusinessTable({ rows, subs, usage, plans, onChanged, searchable }: { rows: any[]; subs: Record<string, any>; usage: Record<string, any>; plans: Plan[]; onChanged: () => void; searchable?: boolean }) {
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState('all')
  const [pending, start] = useTransition()
  const shown = rows.filter((b) => {
    if (q && !`${b.salon_name} ${b.email} ${b.full_name}`.toLowerCase().includes(q.toLowerCase())) return false
    if (filter === 'all') return true
    if (filter === 'manual') return b.billing_mode === 'manual'
    return b.subscription_status === filter
  })
  return (
    <div>
      {searchable && (
        <div className="flex flex-wrap gap-2 border-b border-sf-line p-3">
          <div className="relative min-w-60 flex-1"><Search className="absolute left-2.5 top-2.5 h-4 w-4 text-sf-muted" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search businesses" className="h-9 w-full rounded-lg border border-sf-line pl-8 pr-3 text-sm outline-none focus:border-sf-blue" /></div>
          <select value={filter} onChange={(e) => setFilter(e.target.value)} className="h-9 rounded-lg border border-sf-line px-2 text-sm">
            {['all', 'active', 'trialing', 'past_due', 'canceled', 'suspended', 'manual'].map((f) => <option key={f} value={f}>{f.replace('_', ' ')}</option>)}
          </select>
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-sf-soft text-left text-xs text-sf-muted">
            <tr>{['Business', 'Status', 'Plan', 'MRR', 'Locations', 'Staff', 'Activity (30d)', 'Last active', 'Signed up', ''].map((h) => <th key={h} className="whitespace-nowrap px-4 py-2 font-medium">{h}</th>)}</tr>
          </thead>
          <tbody>
            {shown.map((b) => {
              const s = subs[b.id]; const u = usage[b.id]
              return (
                <tr key={b.id} className="border-t border-sf-line align-top">
                  <td className="px-4 py-2.5"><p className="font-medium text-sf-ink">{b.salon_name || '—'}</p><p className="text-xs text-sf-muted">{b.email}{b.country ? ` · ${b.country}` : ''}</p></td>
                  <td className="px-4 py-2.5"><StatusPill status={b.subscription_status} mode={b.billing_mode} />{b.subscription_status === 'trialing' && b.trial_ends_at && <p className="mt-0.5 text-xs text-sf-muted">ends {fmtDate(b.trial_ends_at)}</p>}</td>
                  <td className="px-4 py-2.5 capitalize">{b.plan_id ?? '—'}{s?.interval_months ? <span className="text-xs text-sf-muted"> · {s.interval_months}mo</span> : null}</td>
                  <td className="px-4 py-2.5">{s?.mrr_cents ? formatCents(s.mrr_cents, s.currency ?? 'usd') : '—'}</td>
                  <td className="px-4 py-2.5">{u?.branches ?? 0}/{b.max_branches ?? '∞'}</td>
                  <td className="px-4 py-2.5">{u?.staff_active ?? 0}/{b.max_staff ?? '∞'}</td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-xs text-sf-muted">{u ? `${u.appts_30d} appts · ${u.walkins_30d} sales` : '—'}</td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-xs text-sf-muted">{ago(b.last_active_at)}</td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-xs text-sf-muted">{fmtDate(b.created_at)}{b.signup_source === 'self_serve' ? ' · self-serve' : ''}</td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-right">
                    <select aria-label="Account action" disabled={pending} defaultValue="" onChange={(e) => {
                      const v = e.target.value; e.target.value = ''
                      if (!v) return
                      start(async () => {
                        const r = v.startsWith('trial:') ? await extendTrial(b.id, Number(v.split(':')[1])) : await assignManualPlan(b.id, v.split(':')[1])
                        if ('error' in r && r.error) toast.error(r.error); else { toast.success('Updated'); onChanged() }
                      })
                    }} className="h-8 rounded-md border border-sf-line px-1.5 text-xs">
                      <option value="">Actions…</option>
                      <option value="trial:7">Extend trial 7 days</option>
                      <option value="trial:14">Extend trial 14 days</option>
                      {plans.map((p) => <option key={p.id} value={`plan:${p.id}`}>Set manual plan: {p.name}</option>)}
                    </select>
                  </td>
                </tr>
              )
            })}
            {shown.length === 0 && <tr><td colSpan={10} className="px-4 py-8 text-center text-sf-muted">No businesses</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function RevenueTab({ data, bizById }: { data: AdminData; bizById: Record<string, any> }) {
  return (
    <div className="space-y-6">
      <h1 className="font-display text-2xl font-bold text-sf-ink">Revenue & subscriptions</h1>
      <section className="rounded-xl border border-sf-line bg-white">
        <h2 className="border-b border-sf-line px-4 py-3 text-sm font-semibold text-sf-ink">Subscriptions ({data.subscriptions.length})</h2>
        <div className="overflow-x-auto"><table className="w-full text-sm">
          <thead className="bg-sf-soft text-left text-xs text-sf-muted"><tr>{['Business', 'Status', 'Plan', 'Billing', 'MRR', 'Extra locations', 'Renews / ends', 'Stripe'].map((h) => <th key={h} className="px-4 py-2 font-medium">{h}</th>)}</tr></thead>
          <tbody>{data.subscriptions.map((s) => (
            <tr key={s.owner_id} className="border-t border-sf-line">
              <td className="px-4 py-2.5">{bizById[s.owner_id]?.salon_name ?? bizById[s.owner_id]?.email ?? s.owner_id}</td>
              <td className="px-4 py-2.5"><StatusPill status={s.status} />{s.cancel_at_period_end && <span className="ml-1 text-xs text-sf-muted">cancels</span>}</td>
              <td className="px-4 py-2.5 capitalize">{s.plan_id ?? '—'}</td>
              <td className="px-4 py-2.5">{s.interval_months ? `${s.interval_months} mo` : '—'}</td>
              <td className="px-4 py-2.5">{formatCents(s.mrr_cents ?? 0, s.currency ?? 'usd')}</td>
              <td className="px-4 py-2.5">{s.extra_branches}</td>
              <td className="px-4 py-2.5">{fmtDate(s.current_period_end)}</td>
              <td className="px-4 py-2.5">{s.stripe_customer_id && <a className="inline-flex items-center gap-1 text-sf-blue hover:underline" target="_blank" rel="noreferrer" href={`https://dashboard.stripe.com/customers/${s.stripe_customer_id}`}>Open <ArrowUpRight className="h-3 w-3" /></a>}</td>
            </tr>))}
            {data.subscriptions.length === 0 && <tr><td colSpan={8} className="px-4 py-8 text-center text-sf-muted">No Stripe subscriptions yet</td></tr>}
          </tbody></table></div>
      </section>
      <section className="rounded-xl border border-sf-line bg-white">
        <h2 className="border-b border-sf-line px-4 py-3 text-sm font-semibold text-sf-ink">Payments</h2>
        <div className="overflow-x-auto"><table className="w-full text-sm">
          <thead className="bg-sf-soft text-left text-xs text-sf-muted"><tr>{['Date', 'Business', 'Invoice', 'Amount', 'Status', ''].map((h) => <th key={h} className="px-4 py-2 font-medium">{h}</th>)}</tr></thead>
          <tbody>{data.invoices.map((i) => (
            <tr key={i.id} className="border-t border-sf-line">
              <td className="px-4 py-2.5">{fmtDate(i.created_at)}</td>
              <td className="px-4 py-2.5">{bizById[i.owner_id]?.salon_name ?? '—'}</td>
              <td className="px-4 py-2.5 text-sf-muted">{i.number ?? i.id}</td>
              <td className="px-4 py-2.5">{formatCents((i.status === 'paid' ? i.amount_paid_cents : i.amount_due_cents) ?? 0, i.currency)}</td>
              <td className="px-4 py-2.5"><StatusPill status={i.status === 'paid' ? 'active' : i.status === 'open' ? 'past_due' : i.status} /></td>
              <td className="px-4 py-2.5">{i.hosted_invoice_url && <a className="text-sf-blue hover:underline" href={i.hosted_invoice_url} target="_blank" rel="noreferrer">View</a>}</td>
            </tr>))}
            {data.invoices.length === 0 && <tr><td colSpan={6} className="px-4 py-8 text-center text-sf-muted">No payments yet</td></tr>}
          </tbody></table></div>
      </section>
    </div>
  )
}

function LeadsTab({ leads: initial }: { leads: any[] }) {
  const [leads, setLeads] = useState(initial)
  const [filter, setFilter] = useState('all')
  const [notes, setNotes] = useState<Record<string, string>>({})
  const shown = leads.filter((l) => filter === 'all' || l.status === filter)
  async function setStatus(id: string, status: string) {
    const r = await updateLead(id, { status })
    if ('error' in r && r.error) return toast.error(r.error)
    setLeads((ls) => ls.map((l) => (l.id === id ? { ...l, status } : l)))
  }
  async function saveNote(id: string) {
    const r = await updateLead(id, { notes: notes[id] })
    if ('error' in r && r.error) return toast.error(r.error)
    setLeads((ls) => ls.map((l) => (l.id === id ? { ...l, notes: notes[id] } : l)))
    toast.success('Note saved')
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-bold text-sf-ink">Leads & demo requests</h1>
        <select value={filter} onChange={(e) => setFilter(e.target.value)} className="h-9 rounded-lg border border-sf-line bg-white px-2 text-sm">
          {['all', 'new', 'contacted', 'converted', 'lost'].map((f) => <option key={f}>{f}</option>)}
        </select>
      </div>
      <div className="space-y-3">
        {shown.map((l) => (
          <div key={l.id} className="rounded-xl border border-sf-line bg-white p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="font-semibold text-sf-ink">{l.salon_name} <span className="font-normal text-sf-muted">· {l.name}</span></p>
                <p className="text-sm text-sf-ink-2">{[l.email && <a key="e" href={`mailto:${l.email}`} className="text-sf-blue hover:underline">{l.email}</a>, l.phone].filter(Boolean).map((x, i) => <span key={i}>{i > 0 && ' · '}{x}</span>)}</p>
                <p className="mt-1 text-xs text-sf-muted">{[l.kind === 'contact' ? 'Contact form' : 'Demo request', l.business_type, l.branches && `${l.branches} location(s)`, l.staff_count && `${l.staff_count} staff`, l.country, l.city, l.preferred_time && `prefers ${l.preferred_time}`, fmtDate(l.created_at)].filter(Boolean).join(' · ')}</p>
              </div>
              <select aria-label="Lead status" value={l.status} onChange={(e) => setStatus(l.id, e.target.value)} className="h-8 rounded-md border border-sf-line px-2 text-sm">
                {['new', 'contacted', 'converted', 'lost'].map((s) => <option key={s}>{s}</option>)}
              </select>
            </div>
            {l.message && <p className="mt-3 whitespace-pre-wrap rounded-lg bg-sf-soft p-3 text-sm text-sf-ink-2">{l.message}</p>}
            <div className="mt-3 flex gap-2">
              <input aria-label="Notes" placeholder="Add a note" defaultValue={l.notes ?? ''} onChange={(e) => setNotes({ ...notes, [l.id]: e.target.value })} className="h-9 flex-1 rounded-lg border border-sf-line px-3 text-sm outline-none focus:border-sf-blue" />
              <button onClick={() => saveNote(l.id)} disabled={notes[l.id] === undefined} className="h-9 rounded-lg border border-sf-line px-3 text-sm font-medium disabled:opacity-40">Save</button>
            </div>
          </div>
        ))}
        {shown.length === 0 && <p className="rounded-xl border border-dashed border-sf-line bg-white p-8 text-center text-sm text-sf-muted">No leads here yet. Demo requests from the website appear automatically.</p>}
      </div>
    </div>
  )
}

function SupportTab({ tickets, bizById, initialTicketId, onChanged }: { tickets: any[]; bizById: Record<string, any>; initialTicketId?: string; onChanged: () => void }) {
  const [filter, setFilter] = useState('active')
  const [q, setQ] = useState('')
  const [selected, setSelected] = useState<string | null>(initialTicketId ?? null)
  const [thread, setThread] = useState<{ ticket: any; messages: any[] } | null>(null)
  const [reply, setReply] = useState('')
  const [mode, setMode] = useState<'reply' | 'note'>('reply')
  const [busy, setBusy] = useState(false)

  const shown = tickets.filter((t) => {
    if (filter === 'active' && !['open', 'pending'].includes(t.status)) return false
    if (!['active', 'all'].includes(filter) && t.status !== filter) return false
    return !q || `${t.number} ${t.subject} ${t.requester_email} ${t.requester_name}`.toLowerCase().includes(q.toLowerCase())
  })

  const resolved = tickets.filter((t) => t.first_response_at)
  const avgFirstResponseH = resolved.length ? Math.round(resolved.reduce((a, t) => a + (new Date(t.first_response_at).getTime() - new Date(t.created_at).getTime()), 0) / resolved.length / 3_600_000 * 10) / 10 : null
  const res2 = tickets.filter((t) => t.resolved_at)
  const avgResolutionH = res2.length ? Math.round(res2.reduce((a, t) => a + (new Date(t.resolved_at).getTime() - new Date(t.created_at).getTime()), 0) / res2.length / 3_600_000) : null

  useEffect(() => {
    if (!selected) { setThread(null); return }
    getTicketThread(selected).then((r) => { if ('error' in r) toast.error(r.error as string); else setThread(r as any) })
  }, [selected])

  async function send(status?: string) {
    if (!selected || !reply.trim()) return
    setBusy(true)
    const r = mode === 'note' ? await addTicketNote(selected, reply) : await replyTicket(selected, reply, status)
    setBusy(false)
    if ('error' in r && r.error) return toast.error(r.error)
    if ('emailed' in r && !r.emailed) toast.warning(`Saved, but the email failed: ${String((r as { emailError?: string }).emailError ?? '')}`)
    else toast.success(mode === 'note' ? 'Note added' : 'Reply sent')
    setReply('')
    const t = await getTicketThread(selected); if (!('error' in t)) setThread(t as any)
    onChanged()
  }
  async function patch(p: { status?: string; priority?: string }) {
    if (!selected) return
    const r = await updateTicket(selected, p)
    if ('error' in r && r.error) return toast.error(r.error)
    setThread((t) => (t ? { ...t, ticket: { ...t.ticket, ...p } } : t)); onChanged()
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-sf-ink">Support</h1>
          <p className="text-sm text-sf-muted">Avg first response {avgFirstResponseH ?? '—'}h · avg resolution {avgResolutionH ?? '—'}h · emails to the support inbox become tickets automatically</p>
        </div>
        <div className="flex gap-2">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search tickets" className="h-9 rounded-lg border border-sf-line bg-white px-3 text-sm" />
          <select value={filter} onChange={(e) => setFilter(e.target.value)} className="h-9 rounded-lg border border-sf-line bg-white px-2 text-sm">
            {['active', 'open', 'pending', 'resolved', 'closed', 'all'].map((f) => <option key={f}>{f}</option>)}
          </select>
        </div>
      </div>
      <div className="grid gap-4 lg:grid-cols-[380px_1fr]">
        <ul className="max-h-[75vh] divide-y divide-sf-line overflow-y-auto rounded-xl border border-sf-line bg-white">
          {shown.map((t) => (
            <li key={t.id}>
              <button onClick={() => setSelected(t.id)} className={cn('block w-full px-4 py-3 text-left hover:bg-sf-soft', selected === t.id && 'bg-sf-blue-tint')}>
                <div className="flex items-center justify-between gap-2 text-xs text-sf-muted"><span className="font-mono">#{t.number}</span><span>{ago(t.last_message_at)}</span></div>
                <p className="mt-0.5 truncate text-sm font-medium text-sf-ink">{t.subject}</p>
                <div className="mt-1 flex items-center gap-1.5 text-xs text-sf-muted">
                  <StatusPill status={t.status} />{['high', 'urgent'].includes(t.priority) && <span className="font-semibold text-red-600">{t.priority}</span>}
                  <span className="truncate">{bizById[t.owner_id]?.salon_name ?? t.requester_email}</span>
                </div>
              </button>
            </li>
          ))}
          {shown.length === 0 && <li className="p-8 text-center text-sm text-sf-muted">No tickets</li>}
        </ul>
        <div className="min-h-[50vh] rounded-xl border border-sf-line bg-white">
          {!selected ? <p className="p-10 text-center text-sm text-sf-muted">Select a ticket</p> : !thread ? <Loader2 className="m-8 h-5 w-5 animate-spin text-sf-muted" /> : (
            <div className="flex h-full flex-col">
              <div className="border-b border-sf-line p-4">
                <p className="text-xs text-sf-muted">#{thread.ticket.number} · {thread.ticket.channel} · {thread.ticket.category} · opened {fmtDate(thread.ticket.created_at)}</p>
                <h2 className="mt-1 text-lg font-semibold text-sf-ink">{thread.ticket.subject}</h2>
                <p className="text-sm text-sf-ink-2">{thread.ticket.requester_name ? `${thread.ticket.requester_name} · ` : ''}<a className="text-sf-blue" href={`mailto:${thread.ticket.requester_email}`}>{thread.ticket.requester_email}</a>{thread.ticket.profiles?.salon_name && <> · {thread.ticket.profiles.salon_name} ({thread.ticket.profiles.plan_id ?? 'no plan'}, {thread.ticket.profiles.subscription_status})</>}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <select aria-label="Status" value={thread.ticket.status} onChange={(e) => patch({ status: e.target.value })} className="h-8 rounded-md border border-sf-line px-2 text-sm">{['open', 'pending', 'resolved', 'closed'].map((s) => <option key={s}>{s}</option>)}</select>
                  <select aria-label="Priority" value={thread.ticket.priority} onChange={(e) => patch({ priority: e.target.value })} className="h-8 rounded-md border border-sf-line px-2 text-sm">{['low', 'normal', 'high', 'urgent'].map((s) => <option key={s}>{s}</option>)}</select>
                </div>
              </div>
              <ol className="flex-1 space-y-3 overflow-y-auto p-4">
                {thread.messages.map((msg) => (
                  <li key={msg.id} className={cn('rounded-lg border p-3', msg.kind === 'note' ? 'border-amber-200 bg-amber-50' : msg.kind === 'outbound' ? 'border-sf-blue/20 bg-sf-blue-tint' : 'border-sf-line')}>
                    <div className="flex justify-between text-xs text-sf-muted"><span className="font-semibold text-sf-ink-2">{msg.kind === 'note' ? 'Internal note' : msg.kind === 'outbound' ? 'You' : (msg.author_name || msg.author_email)}</span><span>{new Date(msg.created_at).toLocaleString()}</span></div>
                    <p className="mt-1.5 whitespace-pre-wrap text-sm text-sf-ink">{msg.body_text}</p>
                  </li>
                ))}
              </ol>
              <div className="border-t border-sf-line p-4">
                <div className="mb-2 flex gap-1 text-sm">
                  <button onClick={() => setMode('reply')} className={cn('rounded-md px-2.5 py-1', mode === 'reply' ? 'bg-sf-ink text-white' : 'text-sf-ink-2')}><Send className="mr-1 inline h-3.5 w-3.5" />Reply</button>
                  <button onClick={() => setMode('note')} className={cn('rounded-md px-2.5 py-1', mode === 'note' ? 'bg-amber-500 text-white' : 'text-sf-ink-2')}><StickyNote className="mr-1 inline h-3.5 w-3.5" />Internal note</button>
                </div>
                <textarea rows={4} value={reply} onChange={(e) => setReply(e.target.value)} placeholder={mode === 'note' ? 'Only your team sees this' : 'Your reply is emailed to the customer'} className={cn('w-full rounded-lg border px-3 py-2 text-sm outline-none', mode === 'note' ? 'border-amber-200 bg-amber-50/50' : 'border-sf-line focus:border-sf-blue')} />
                <div className="mt-2 flex justify-end gap-2">
                  {mode === 'reply' && <button disabled={busy || !reply.trim()} onClick={() => send('resolved')} className="h-9 rounded-lg border border-sf-line px-3 text-sm font-medium disabled:opacity-40">Send & resolve</button>}
                  <button disabled={busy || !reply.trim()} onClick={() => send()} className="inline-flex h-9 items-center gap-2 rounded-lg bg-sf-blue px-4 text-sm font-semibold text-white disabled:opacity-40">{busy && <Loader2 className="h-4 w-4 animate-spin" />}{mode === 'note' ? 'Add note' : 'Send reply'}</button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function PlansTab({ plans, onChanged }: { plans: Plan[]; onChanged: () => void }) {
  const [busy, setBusy] = useState<string | null>(null)
  async function saveP(p: Plan, patch: Partial<Plan>) {
    setBusy(p.id)
    const { plan_prices: _pp, ...rest } = { ...p, ...patch } as Plan & Record<string, unknown>
    void _pp
    const r = await savePlan(rest as never)
    setBusy(null)
    if ('error' in r && r.error) return toast.error(r.error)
    toast.success('Plan saved'); onChanged()
  }
  async function savePrice(planId: string, kind: 'base' | 'extra_branch' | 'extra_staff', months: 1 | 6 | 12, value: string) {
    const cents = Math.round(Number(value) * 100)
    if (!Number.isFinite(cents)) return toast.error('Enter a number')
    const r = await savePlanPrice({ plan_id: planId, kind, currency: 'usd', interval_months: months, amount_cents: cents, is_active: true })
    if ('error' in r && r.error) return toast.error(r.error)
    toast.success('Price saved — new checkouts use it; existing subscribers keep their price'); onChanged()
  }
  return (
    <div className="space-y-4">
      <h1 className="font-display text-2xl font-bold text-sf-ink">Plans & pricing</h1>
      <p className="text-sm text-sf-muted">Every plan includes every feature. Plans differ only by the locations and staff they include, extra locations and staff, and support (write that in the bullets below). Changes apply to the pricing page, Plan & billing and new checkouts immediately. Stripe prices are created automatically. Enter the total charged per billing period (USD). Existing subscribers keep the price they signed up with.</p>
      {plans.map((p) => (
        <div key={p.id} className="rounded-xl border border-sf-line bg-white p-5">
          <div className="grid gap-3 md:grid-cols-4">
            <label className="text-xs text-sf-muted">Name<input defaultValue={p.name} onBlur={(e) => e.target.value !== p.name && saveP(p, { name: e.target.value })} className="mt-1 h-9 w-full rounded-lg border border-sf-line px-2 text-sm text-sf-ink" /></label>
            <label className="text-xs text-sf-muted">Tagline<input defaultValue={p.tagline ?? ''} onBlur={(e) => e.target.value !== (p.tagline ?? '') && saveP(p, { tagline: e.target.value })} className="mt-1 h-9 w-full rounded-lg border border-sf-line px-2 text-sm text-sf-ink" /></label>
            <label className="text-xs text-sf-muted">Max locations (blank = unlimited)<input type="number" defaultValue={p.max_branches ?? ''} onBlur={(e) => saveP(p, { max_branches: e.target.value === '' ? null : Number(e.target.value) })} className="mt-1 h-9 w-full rounded-lg border border-sf-line px-2 text-sm text-sf-ink" /></label>
            <label className="text-xs text-sf-muted">Max staff (blank = unlimited)<input type="number" defaultValue={p.max_staff ?? ''} onBlur={(e) => saveP(p, { max_staff: e.target.value === '' ? null : Number(e.target.value) })} className="mt-1 h-9 w-full rounded-lg border border-sf-line px-2 text-sm text-sf-ink" /></label>
            <label className="text-xs text-sf-muted">Free trial (days)<input type="number" min={0} max={30} defaultValue={p.trial_days} onBlur={(e) => Number(e.target.value) !== p.trial_days && saveP(p, { trial_days: Number(e.target.value) })} className="mt-1 h-9 w-full rounded-lg border border-sf-line px-2 text-sm text-sf-ink" /></label>
            {p.contact_sales && <>
              <label className="text-xs text-sf-muted">Plan & billing: suggest from N locations<input type="number" defaultValue={p.recommend_min_branches ?? ''} onBlur={(e) => saveP(p, { recommend_min_branches: e.target.value === '' ? null : Number(e.target.value) })} className="mt-1 h-9 w-full rounded-lg border border-sf-line px-2 text-sm text-sf-ink" /></label>
              <label className="text-xs text-sf-muted">… or from N staff<input type="number" defaultValue={p.recommend_min_staff ?? ''} onBlur={(e) => saveP(p, { recommend_min_staff: e.target.value === '' ? null : Number(e.target.value) })} className="mt-1 h-9 w-full rounded-lg border border-sf-line px-2 text-sm text-sf-ink" /></label>
            </>}
          </div>
          {p.contact_sales && <p className="mt-3 text-xs text-sf-muted">“Talk to sales” plan: no price is shown and it can’t be bought online. Set a customer up on it with Assign plan (manual billing) in Accounts.</p>}
          <div className="mt-4 overflow-x-auto">
            <table className="text-sm">
              <thead className="text-left text-xs text-sf-muted"><tr><th className="pr-4 font-medium" />{([1, 6, 12] as const).map((mo) => <th key={mo} className="pr-4 font-medium">{mo === 1 ? 'Monthly' : `${mo} months`}</th>)}</tr></thead>
              <tbody>
                {(p.contact_sales ? [] : ['base', ...(p.extra_branch_allowed ? ['extra_branch'] : []), ...(p.extra_staff_allowed ? ['extra_staff'] : [])] as ('base' | 'extra_branch' | 'extra_staff')[]).map((kind) => (
                  <tr key={kind}>
                    <td className="py-1 pr-4 text-xs text-sf-muted">{kind === 'base' ? 'Plan price' : kind === 'extra_branch' ? 'Each extra location' : 'Each extra staff member'}</td>
                    {([1, 6, 12] as const).map((mo) => {
                      const pr = p.plan_prices.find((x) => x.kind === kind && x.interval_months === mo && x.currency === 'usd')
                      return (
                        <td key={mo} className="py-1 pr-4">
                          <div className="flex items-center gap-1"><span className="text-sf-muted">$</span><input type="number" step="0.01" defaultValue={pr ? pr.amount_cents / 100 : ''} onBlur={(e) => e.target.value && Number(e.target.value) * 100 !== pr?.amount_cents && savePrice(p.id, kind, mo, e.target.value)} className="h-9 w-24 rounded-lg border border-sf-line px-2" /></div>
                          {pr && mo > 1 && <p className="text-[11px] text-sf-muted">{formatCents(pr.amount_cents / mo)}/mo</p>}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <label className="mt-4 block text-xs text-sf-muted">Features shown on pricing page (one per line)
            <textarea defaultValue={p.features.join('\n')} rows={4} onBlur={(e) => { const f = e.target.value.split('\n').map((x) => x.trim()).filter(Boolean); if (f.join('|') !== p.features.join('|')) saveP(p, { features: f }) }} className="mt-1 w-full rounded-lg border border-sf-line px-2 py-1.5 text-sm text-sf-ink" />
          </label>
          <div className="mt-3 flex flex-wrap gap-4 text-sm">
            {([['highlight', 'Highlight as most popular'], ['contact_sales', 'Talk to sales (no online price)'], ['extra_branch_allowed', 'Allow extra locations'], ['extra_staff_allowed', 'Allow extra staff'], ['is_public', 'Show on pricing page'], ['is_active', 'Available for purchase']] as [keyof Plan, string][]).map(([k, l]) => (
              <label key={k} className="flex items-center gap-1.5"><input type="checkbox" defaultChecked={!!p[k]} onChange={(e) => saveP(p, { [k]: e.target.checked } as Partial<Plan>)} /> {l}</label>
            ))}
            {busy === p.id && <Loader2 className="h-4 w-4 animate-spin text-sf-muted" />}
          </div>
        </div>
      ))}
    </div>
  )
}
