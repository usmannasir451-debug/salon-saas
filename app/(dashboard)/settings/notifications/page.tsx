'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { formatDistanceToNow } from 'date-fns'
import { ArrowLeft, Loader2, Mail, Plus, Send, Trash2 } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { PageLoader } from '@/components/brand/BrandLoader'

type Topic = 'daily' | 'weekly' | 'monthly' | 'inventory' | 'sales' | 'alerts'
type Settings = {
  daily_report: boolean; weekly_report: boolean; monthly_report: boolean; inventory_alerts: boolean; sales_updates: boolean; business_alerts: boolean
  report_hour: number; report_sections: string[]; expiry_warn_days: number; discount_alert_pct: number
}
type Recipient = { id?: string; email: string; name: string; topics: Topic[]; is_active: boolean }
type LogRow = { id: string; recipient: string; subject: string; status: string; created_at: string; sent_at: string | null; last_error: string | null; topic: string }

const DEFAULTS: Settings = {
  daily_report: true, weekly_report: true, monthly_report: true, inventory_alerts: true, sales_updates: false, business_alerts: true,
  report_hour: 8, report_sections: ['sales', 'appointments', 'services', 'staff', 'products', 'expenses', 'clients', 'inventory', 'recommendations'],
  expiry_warn_days: 30, discount_alert_pct: 25,
}
const ALL_TOPICS: Topic[] = ['daily', 'weekly', 'monthly', 'inventory', 'sales', 'alerts']
const TOPIC_LABEL: Record<Topic, string> = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', inventory: 'Inventory', sales: 'Shift summaries', alerts: 'Alerts' }
const EMAILS: { key: keyof Settings; topic: Topic; title: string; hint: string }[] = [
  { key: 'daily_report', topic: 'daily', title: 'Daily report', hint: 'Every morning: yesterday’s sales, appointments, top services and team, expenses and today’s bookings.' },
  { key: 'weekly_report', topic: 'weekly', title: 'Weekly report', hint: 'Mondays: last week compared with the week before, profit, clients, stock and what to look at.' },
  { key: 'monthly_report', topic: 'monthly', title: 'Monthly report', hint: 'On the 1st: the month’s revenue, expenses and profit, best services and staff, client growth and stock.' },
  { key: 'inventory_alerts', topic: 'inventory', title: 'Inventory alerts', hint: 'When a product runs low or out at a location, and before stock expires.' },
  { key: 'sales_updates', topic: 'sales', title: 'Shift summaries', hint: 'When a shift is closed: takings and whether the cash drawer balanced.' },
  { key: 'business_alerts', topic: 'alerts', title: 'Important alerts', hint: 'Refunds, large discounts and cash drawer differences, as they happen.' },
]
const SECTIONS: [string, string][] = [
  ['sales', 'Sales and payments'], ['appointments', 'Appointments'], ['services', 'Top services'], ['staff', 'Team performance'],
  ['products', 'Product sales'], ['expenses', 'Expenses and profit'], ['clients', 'Clients and retention'], ['inventory', 'Inventory'], ['recommendations', 'Recommendations'],
]
const validEmail = (e: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e.trim())
const hourLabel = (h: number) => new Date(Date.UTC(2000, 0, 1, h)).toLocaleTimeString('en-US', { hour: 'numeric', timeZone: 'UTC' })

/** Settings → Notifications: which business emails go out, when, with what, and to whom. */
export default function NotificationSettingsPage() {
  const { role, ownerId } = useUserContext()
  const router = useRouter()
  const sb = useMemo(() => createClient(), [])
  const [state, setState] = useState<'loading' | 'ready' | 'missing'>('loading')
  const [s, setS] = useState<Settings>(DEFAULTS)
  const [list, setList] = useState<Recipient[]>([])
  const [removed, setRemoved] = useState<string[]>([])
  const [log, setLog] = useState<LogRow[]>([])
  const [tz, setTz] = useState('UTC')
  const [newEmail, setNewEmail] = useState('')
  const [newName, setNewName] = useState('')
  const [busy, setBusy] = useState(false)
  const [testing, setTesting] = useState(false)

  const load = useCallback(async () => {
    const [st, rc, pr, lg] = await Promise.all([
      sb.from('notification_settings').select('*').eq('owner_id', ownerId).maybeSingle(),
      sb.from('notification_recipients').select('id, email, name, topics, is_active').eq('owner_id', ownerId).order('created_at'),
      sb.from('profiles').select('email, salon_timezone').eq('id', ownerId).single(),
      sb.from('email_outbox').select('id, recipient, subject, status, created_at, sent_at, last_error, topic').eq('owner_id', ownerId).order('created_at', { ascending: false }).limit(15),
    ])
    if (st.error || rc.error) { setState('missing'); return }
    if (st.data) setS({ ...DEFAULTS, ...(st.data as Partial<Settings>) })
    const p = pr.data as { email?: string | null; salon_timezone?: string | null } | null
    setTz(p?.salon_timezone || 'UTC')
    const rows = ((rc.data ?? []) as Recipient[]).map((r) => ({ ...r, name: r.name ?? '' }))
    // a new salon: its signup email gets everything until a list is saved
    setList(rows.length ? rows : p?.email ? [{ email: p.email, name: 'Owner', topics: [...ALL_TOPICS], is_active: true }] : [])
    setLog((lg.data ?? []) as LogRow[])
    setState('ready')
  }, [sb, ownerId])

  useEffect(() => {
    if (role !== 'owner') { router.replace('/dashboard'); return }
    if (ownerId) void load()
  }, [role, ownerId, router, load])

  const toggleTopic = (i: number, t: Topic) => setList((l) => l.map((r, j) => j !== i ? r : { ...r, topics: r.topics.includes(t) ? r.topics.filter((x) => x !== t) : [...r.topics, t] }))

  function addRecipient() {
    const email = newEmail.trim().toLowerCase()
    if (!validEmail(email)) { toast.error('That email address doesn’t look right'); return }
    if (list.some((r) => r.email.toLowerCase() === email)) { toast.error('That address is already on the list'); return }
    if (list.length >= 10) { toast.error('Up to 10 addresses'); return }
    setList((l) => [...l, { email, name: newName.trim(), topics: [...ALL_TOPICS], is_active: true }])
    setNewEmail(''); setNewName('')
  }

  async function save() {
    if (!list.length) { toast.error('Keep at least one address. To stop emails, switch them off above.'); return }
    if (list.some((r) => !validEmail(r.email))) { toast.error('Check the email addresses'); return }
    setBusy(true)
    const clampN = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(Number(v) || lo)))
    const { error: e1 } = await sb.from('notification_settings').upsert({
      owner_id: ownerId, ...s, report_hour: clampN(s.report_hour, 0, 23), expiry_warn_days: clampN(s.expiry_warn_days, 1, 180),
      discount_alert_pct: clampN(s.discount_alert_pct, 1, 100), updated_at: new Date().toISOString(),
    })
    if (e1) { setBusy(false); toast.error(e1.message); return }
    if (removed.length) {
      const { error } = await sb.from('notification_recipients').delete().in('id', removed)
      if (error) { setBusy(false); toast.error(error.message); return }
    }
    for (const r of list) {
      const row = { email: r.email.trim().toLowerCase(), name: r.name.trim() || null, topics: r.topics, is_active: r.is_active }
      const { error } = r.id
        ? await sb.from('notification_recipients').update(row).eq('id', r.id)
        : await sb.from('notification_recipients').insert({ ...row, owner_id: ownerId })
      if (error) { setBusy(false); toast.error(error.code === '23505' ? `${r.email} is on the list twice` : error.message); return }
    }
    setRemoved([])
    setBusy(false)
    toast.success('Notification settings saved')
    void load()
  }

  async function sendTest() {
    const to = list.find((r) => r.is_active)?.email
    if (!to) { toast.error('Add an address first'); return }
    setTesting(true)
    const res = await fetch('/api/notifications/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ to }) })
    const j = await res.json().catch(() => ({})) as { error?: string }
    setTesting(false)
    if (!res.ok) { toast.error(j.error ?? 'The test email couldn’t be sent'); return }
    toast.success(`Sample daily report sent to ${to}`)
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-4 sm:p-6 lg:p-8">
      <div>
        <Link href="/settings" className="inline-flex items-center gap-1 text-sm text-gray-500 hover:text-gray-800"><ArrowLeft className="size-4" /> Settings</Link>
        <h1 className="mt-2 text-2xl font-semibold text-gray-900">Notifications</h1>
        <p className="mt-1 text-sm text-gray-500">Reports and alerts by email, so you know how the business is doing without logging in. Choose what’s sent, when, and who gets each one.</p>
      </div>
      {state === 'loading' && <PageLoader className="min-h-[30vh]" />}
      {state === 'missing' && <p className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">Notifications need the 20 Dec database update (<code>20261220_notifications.sql</code>).</p>}
      {state === 'ready' && (
        <>
          <section aria-labelledby="n-what" className="rounded-lg border border-gray-200 bg-white p-5">
            <h2 id="n-what" className="font-semibold text-gray-900">What we email</h2>
            <div className="mt-3 divide-y divide-gray-100">
              {EMAILS.map((e) => (
                <label key={e.key} className="flex cursor-pointer items-start gap-3 py-3">
                  <input type="checkbox" className="mt-1 size-4 accent-primary" checked={!!s[e.key]} onChange={(ev) => setS({ ...s, [e.key]: ev.target.checked })} />
                  <span className="flex-1">
                    <span className="block text-sm font-medium text-gray-900">{e.title}</span>
                    <span className="block text-xs text-gray-500">{e.hint}</span>
                    {e.key === 'business_alerts' && s.business_alerts && (
                      <span className="mt-2 flex items-center gap-2 text-xs text-gray-600" onClick={(ev) => ev.preventDefault()}>
                        Alert for discounts of
                        <Input type="number" min={1} max={100} value={s.discount_alert_pct} onChange={(ev) => setS({ ...s, discount_alert_pct: Number(ev.target.value) })} className="h-8 w-20" aria-label="Discount alert level (%)" />
                        % or more (not yours)
                      </span>
                    )}
                    {e.key === 'inventory_alerts' && s.inventory_alerts && (
                      <span className="mt-2 flex items-center gap-2 text-xs text-gray-600" onClick={(ev) => ev.preventDefault()}>
                        Warn
                        <Input type="number" min={1} max={180} value={s.expiry_warn_days} onChange={(ev) => setS({ ...s, expiry_warn_days: Number(ev.target.value) })} className="h-8 w-20" aria-label="Days before expiry to warn" />
                        days before stock expires (and again a week before)
                      </span>
                    )}
                  </span>
                </label>
              ))}
            </div>
          </section>

          <section aria-labelledby="n-when" className="space-y-4 rounded-lg border border-gray-200 bg-white p-5">
            <h2 id="n-when" className="font-semibold text-gray-900">Reports</h2>
            <div className="max-w-xs space-y-1.5">
              <Label htmlFor="n-hour">Send reports at</Label>
              <select id="n-hour" value={s.report_hour} onChange={(e) => setS({ ...s, report_hour: Number(e.target.value) })} className="h-9 w-full rounded-md border border-input bg-white px-2 text-sm">
                {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
              </select>
              <p className="text-xs text-gray-500">Salon time ({tz}). Daily reports cover the day before; weekly on Mondays; monthly on the 1st.</p>
            </div>
            <fieldset>
              <legend className="text-sm font-medium text-gray-900">What reports include</legend>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                {SECTIONS.map(([k, l]) => (
                  <label key={k} className="flex cursor-pointer items-center gap-2 text-sm text-gray-700">
                    <input type="checkbox" className="size-4 accent-primary" checked={s.report_sections.includes(k)}
                      onChange={(e) => setS({ ...s, report_sections: e.target.checked ? [...s.report_sections, k] : s.report_sections.filter((x) => x !== k) })} />
                    {l}
                  </label>
                ))}
              </div>
            </fieldset>
          </section>

          <section aria-labelledby="n-who" className="space-y-4 rounded-lg border border-gray-200 bg-white p-5">
            <div>
              <h2 id="n-who" className="font-semibold text-gray-900">Who gets them</h2>
              <p className="mt-0.5 text-xs text-gray-500">Each address gets only what’s ticked for it — for example reports to you, inventory alerts to your manager. Nobody gets the same email twice.</p>
            </div>
            <ul className="space-y-3">
              {list.map((r, i) => (
                <li key={r.id ?? r.email} className={`rounded-xl border p-3 ${r.is_active ? 'border-gray-200' : 'border-dashed border-gray-200 bg-gray-50'}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <Mail className="size-4 text-gray-400" />
                    <span className="min-w-0 flex-1 truncate text-sm font-medium text-gray-900">{r.email}{r.name ? <span className="font-normal text-gray-500"> · {r.name}</span> : null}</span>
                    <label className="flex items-center gap-1.5 text-xs text-gray-600"><input type="checkbox" className="size-4 accent-primary" checked={r.is_active} onChange={(e) => setList((l) => l.map((x, j) => (j === i ? { ...x, is_active: e.target.checked } : x)))} /> On</label>
                    <Button size="icon-sm" variant="ghost" className="text-red-600 hover:bg-red-50" aria-label={`Remove ${r.email}`} disabled={list.length === 1}
                      onClick={() => { if (r.id) setRemoved((x) => [...x, r.id!]); setList((l) => l.filter((_, j) => j !== i)) }}><Trash2 className="size-3.5" /></Button>
                  </div>
                  <div role="group" aria-label={`Emails for ${r.email}`} className="mt-2 flex flex-wrap gap-1.5">
                    {ALL_TOPICS.map((t) => (
                      <button key={t} type="button" aria-pressed={r.topics.includes(t)} onClick={() => toggleTopic(i, t)}
                        className={`rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors ${r.topics.includes(t) ? 'border-primary bg-primary/10 text-primary' : 'border-gray-200 text-gray-500 hover:border-gray-300'}`}>
                        {TOPIC_LABEL[t]}
                      </button>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
            {list.length < 10 && (
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-[220px] flex-1 space-y-1.5"><Label htmlFor="n-email">Add an address</Label><Input id="n-email" type="email" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} placeholder="manager@yoursalon.com" onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addRecipient() } }} /></div>
                <div className="w-40 space-y-1.5"><Label htmlFor="n-name">Name <span className="text-gray-400">(optional)</span></Label><Input id="n-name" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Manager" /></div>
                <Button variant="outline" onClick={addRecipient} className="gap-1.5"><Plus className="size-4" /> Add</Button>
              </div>
            )}
          </section>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <Button variant="outline" onClick={sendTest} disabled={testing} className="gap-1.5">{testing ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />} Send me a sample report</Button>
            <Button onClick={save} disabled={busy} className="gap-1.5">{busy && <Loader2 className="size-4 animate-spin" />} Save notification settings</Button>
          </div>

          <section aria-labelledby="n-log" className="rounded-lg border border-gray-200 bg-white p-5">
            <h2 id="n-log" className="font-semibold text-gray-900">Recent emails</h2>
            {log.length === 0 ? <p className="mt-2 text-sm text-gray-500">Nothing sent yet. Your first daily report goes out tomorrow at {hourLabel(s.report_hour)}.</p> : (
              <ul className="mt-2 divide-y divide-gray-100">
                {log.map((l) => (
                  <li key={l.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 py-2 text-sm">
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${l.status === 'sent' ? 'bg-emerald-50 text-emerald-700' : l.status === 'failed' ? 'bg-red-50 text-red-700' : 'bg-gray-100 text-gray-600'}`}>{l.status === 'sent' ? 'Sent' : l.status === 'failed' ? 'Failed' : 'Sending'}</span>
                    <span className="min-w-0 flex-1 truncate text-gray-900">{l.subject}</span>
                    <span className="text-xs text-gray-500">{l.recipient} · {formatDistanceToNow(new Date(l.sent_at ?? l.created_at), { addSuffix: true })}</span>
                    {l.status === 'failed' && l.last_error && <span className="w-full text-xs text-red-600">{l.last_error}</span>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  )
}
