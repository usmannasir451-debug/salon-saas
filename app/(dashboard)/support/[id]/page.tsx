'use client'

import { use, useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { ArrowLeft, Loader2 } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { cn } from '@/lib/utils'

type Ticket = { id: string; number: number; subject: string; status: string; created_at: string }
type Msg = { id: string; kind: 'inbound' | 'outbound'; author_name: string | null; author_email: string | null; body_text: string | null; created_at: string }

export default function TicketPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params)
  const [ticket, setTicket] = useState<Ticket | null | undefined>(undefined)
  const [messages, setMessages] = useState<Msg[]>([])
  const [reply, setReply] = useState('')
  const [sending, setSending] = useState(false)

  const load = useCallback(async () => {
    const sb = createClient()
    const [t, m] = await Promise.all([
      sb.from('support_tickets').select('id, number, subject, status, created_at').eq('id', id).maybeSingle(),
      sb.from('support_messages').select('id, kind, author_name, author_email, body_text, created_at').eq('ticket_id', id).order('created_at'),
    ])
    setTicket((t.data as Ticket) ?? null)
    setMessages((m.data ?? []) as Msg[])
  }, [id])
  useEffect(() => { load() }, [load])

  async function send(e: React.FormEvent) {
    e.preventDefault()
    if (!reply.trim()) return
    setSending(true)
    const res = await fetch(`/api/support/tickets/${id}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: reply }) })
    setSending(false)
    if (!res.ok) return toast.error((await res.json()).error ?? 'Could not send')
    setReply('')
    load()
  }

  if (ticket === undefined) return <div className="p-8"><Loader2 className="h-5 w-5 animate-spin text-gray-400" /></div>
  if (ticket === null) return <div className="p-8 text-sm text-gray-500">Request not found. <Link href="/support" className="text-primary underline">Back to support</Link></div>

  return (
    <div className="mx-auto max-w-3xl px-4 py-8 lg:px-8">
      <Link href="/support" className="inline-flex items-center gap-1 text-sm text-gray-500 hover:text-gray-900"><ArrowLeft className="h-4 w-4" /> All requests</Link>
      <h1 className="mt-3 text-xl font-bold text-gray-900">{ticket.subject}</h1>
      <p className="text-sm text-gray-500">Request #{ticket.number} · opened {new Date(ticket.created_at).toLocaleString()} · <span className="capitalize">{ticket.status}</span></p>

      <ol className="mt-6 space-y-4">
        {messages.map((m) => (
          <li key={m.id} className={cn('rounded-xl border p-4', m.kind === 'outbound' ? 'border-primary/20 bg-primary/5' : 'border-gray-200 bg-white')}>
            <div className="flex items-center justify-between text-xs text-gray-500">
              <span className="font-semibold text-gray-800">{m.kind === 'outbound' ? 'SnipForce Support' : (m.author_name || m.author_email)}</span>
              <time>{new Date(m.created_at).toLocaleString()}</time>
            </div>
            <p className="mt-2 whitespace-pre-wrap text-sm text-gray-800">{m.body_text}</p>
          </li>
        ))}
      </ol>

      {ticket.status !== 'closed' && (
        <form onSubmit={send} className="mt-6 rounded-xl border border-gray-200 bg-white p-4">
          <label htmlFor="r" className="sr-only">Reply</label>
          <textarea id="r" rows={4} value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Add a reply…" className="w-full resize-y rounded-lg border border-gray-200 px-3 py-2.5 text-sm outline-none focus:border-primary focus:ring-3 focus:ring-primary/15" />
          <div className="mt-3 flex justify-end">
            <button disabled={sending || !reply.trim()} className="inline-flex h-9 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-white disabled:opacity-50">{sending && <Loader2 className="h-4 w-4 animate-spin" />} Send reply</button>
          </div>
        </form>
      )}
    </div>
  )
}
