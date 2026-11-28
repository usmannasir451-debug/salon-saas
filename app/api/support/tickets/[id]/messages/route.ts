import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { addCustomerMessage } from '@/lib/support'
import { sendEmail, emailLayout, escapeHtml, SUPPORT_EMAIL } from '@/lib/email'
import { siteUrl } from '@/lib/billing/stripe'

/** POST — customer adds a reply to one of their own tickets. */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user?.email) return NextResponse.json({ error: 'Please sign in' }, { status: 401 })

  // RLS only returns tickets belonging to this user's business
  const { data: ticket } = await supabase.from('support_tickets').select('id, number, subject, status').eq('id', id).maybeSingle()
  if (!ticket) return NextResponse.json({ error: 'Ticket not found' }, { status: 404 })

  const { message } = (await request.json().catch(() => ({}))) as { message?: string }
  const text = (message ?? '').trim().slice(0, 10000)
  if (!text) return NextResponse.json({ error: 'Message is empty' }, { status: 400 })

  await addCustomerMessage(ticket.id, { email: user.email, body: text })
  await sendEmail({
    to: process.env.SUPPORT_NOTIFY_EMAIL || SUPPORT_EMAIL,
    subject: `Customer reply [SF-${ticket.number}] ${ticket.subject}`,
    replyTo: user.email,
    html: emailLayout(`New reply on [SF-${ticket.number}]`, `<p>${escapeHtml(text).replace(/\n/g, '<br>')}</p><p><a href="${siteUrl()}/admin?tab=support&ticket=${ticket.id}">Open in admin →</a></p>`),
  })
  return NextResponse.json({ ok: true })
}
