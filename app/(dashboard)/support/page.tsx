'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { LifeBuoy, Loader2, Mail, MessageSquarePlus } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { cn } from '@/lib/utils'

type Ticket = { id: string; number: number; subject: string; status: string; category: string; last_message_at: string; created_at: string }

const CATEGORIES: [string, string][] = [
  ['appointments', 'Appointments'], ['calendar', 'Calendar'], ['pos', 'Point of sale / walk-ins'], ['payments', 'Payments'],
  ['billing', 'My subscription'], ['staff', 'Staff & team'], ['reports', 'Reports'], ['account', 'Login & account'],
  ['bug', 'Something isn’t working'], ['feature', 'Feature request'], ['general', 'Something else'],
]
const STATUS_STYLE: Record<string, string> = {
  open: 'bg-blue-50 text-blue-700', pending: 'bg-amber-50 text-amber-800', resolved: 'bg-emerald-50 text-emerald-700', closed: 'bg-gray-100 text-gray-600',
}
const STATUS_TEXT: Record<string, string> = { open: 'Open', pending: 'Awaiting your reply', resolved: 'Resolved', closed: 'Closed' }

export default function SupportPage() {
  const [tickets, setTickets] = useState<Ticket[] | null>(null)
  const [form, setForm] = useState({ subject: '', category: 'general', priority: 'normal', message: '' })
  const [sending, setSending] = useState(false)
  const [showForm, setShowForm] = useState(false)

  const load = useCallback(async () => {
    const { data } = await createClient().from('support_tickets').select('id, number, subject, status, category, last_message_at, created_at').order('last_message_at', { ascending: false }).limit(100)
    setTickets((data ?? []) as Ticket[])
    if (!data?.length) setShowForm(true)
  }, [])
  useEffect(() => { load() }, [load])

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setSending(true)
    const res = await fetch('/api/support/tickets', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form) })
    const json = await res.json()
    setSending(false)
    if (!res.ok) return toast.error(json.error ?? 'Could not send')
    toast.success(`Request #${json.ticket.number} sent — we’ll reply by email`)
    setForm({ subject: '', category: 'general', priority: 'normal', message: '' })
    setShowForm(false)
    load()
  }

  const inp = 'w-full rounded-lg border border-gray-200 bg-white px-3 text-sm outline-none focus:border-primary focus:ring-3 focus:ring-primary/15'

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 lg:px-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-gray-900"><LifeBuoy className="h-6 w-6 text-primary" /> Help & support</h1>
          <p className="mt-1 text-sm text-gray-500">Tell us what’s going on and we’ll get back to you by email, usually within one business day.</p>
        </div>
        {!showForm && <button onClick={() => setShowForm(true)} className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-white hover:bg-primary/90"><MessageSquarePlus className="h-4 w-4" /> New request</button>}
      </div>

      {showForm && (
        <form onSubmit={submit} className="mt-6 space-y-4 rounded-xl border border-gray-200 bg-white p-5">
          <div className="grid gap-4 sm:grid-cols-[2fr_1fr_1fr]">
            <div><label htmlFor="s" className="mb-1.5 block text-sm font-medium text-gray-700">Subject</label><input id="s" required className={cn(inp, 'h-10')} value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} placeholder="e.g. Can’t move an appointment" /></div>
            <div><label htmlFor="c" className="mb-1.5 block text-sm font-medium text-gray-700">Topic</label><select id="c" className={cn(inp, 'h-10')} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>{CATEGORIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
            <div><label htmlFor="p" className="mb-1.5 block text-sm font-medium text-gray-700">How urgent?</label><select id="p" className={cn(inp, 'h-10')} value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })}><option value="normal">Normal</option><option value="high">It’s blocking my work</option><option value="urgent">Urgent — can’t take payments</option></select></div>
          </div>
          <div><label htmlFor="m" className="mb-1.5 block text-sm font-medium text-gray-700">Details</label><textarea id="m" required rows={6} className={cn(inp, 'py-2.5')} value={form.message} onChange={(e) => setForm({ ...form, message: e.target.value })} placeholder="What were you trying to do, and what happened instead?" /></div>
          <div className="flex items-center justify-between gap-3">
            <p className="flex items-center gap-1.5 text-xs text-gray-500"><Mail className="h-3.5 w-3.5" /> You can also email <a className="underline" href="mailto:hello@mettletechnologies.com">hello@mettletechnologies.com</a></p>
            <div className="flex gap-2">
              {tickets && tickets.length > 0 && <button type="button" onClick={() => setShowForm(false)} className="h-10 rounded-lg px-4 text-sm text-gray-600 hover:bg-gray-100">Cancel</button>}
              <button disabled={sending} className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-5 text-sm font-semibold text-white hover:bg-primary/90 disabled:opacity-60">{sending && <Loader2 className="h-4 w-4 animate-spin" />} Send request</button>
            </div>
          </div>
        </form>
      )}

      <h2 className="mt-10 text-sm font-semibold text-gray-900">Your requests</h2>
      {tickets === null ? <Loader2 className="mt-4 h-5 w-5 animate-spin text-gray-400" /> : tickets.length === 0 ? (
        <p className="mt-2 text-sm text-gray-500">No requests yet.</p>
      ) : (
        <ul className="mt-3 divide-y divide-gray-100 overflow-hidden rounded-xl border border-gray-200 bg-white">
          {tickets.map((t) => (
            <li key={t.id}>
              <Link href={`/support/${t.id}`} className="flex items-center gap-4 px-4 py-3 hover:bg-gray-50">
                <span className="w-16 shrink-0 text-xs font-mono text-gray-400">#{t.number}</span>
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-gray-900">{t.subject}</span>
                <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-xs font-medium', STATUS_STYLE[t.status])}>{STATUS_TEXT[t.status] ?? t.status}</span>
                <span className="hidden w-24 shrink-0 text-right text-xs text-gray-400 sm:block">{new Date(t.last_message_at).toLocaleDateString()}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
