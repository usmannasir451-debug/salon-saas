import 'server-only'
import { createAdminClient } from '@/lib/supabase/admin'
import { sendEmail, emailLayout, escapeHtml, SUPPORT_EMAIL } from '@/lib/email'
import { siteUrl } from '@/lib/billing/stripe'
import { spamReason } from '@/lib/support-spam'

export const TICKET_CATEGORIES = ['general', 'appointments', 'calendar', 'pos', 'payments', 'billing', 'staff', 'reports', 'account', 'bug', 'feature'] as const
export const TICKET_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const
export const TICKET_STATUSES = ['open', 'pending', 'resolved', 'closed'] as const

export const ticketTag = (n: number | string) => `[SF-${n}]`
const TAG_RE = /\[SF-(\d{3,})\]/i

/** Find which business (owner) an email belongs to — owner login or team member. */
export async function ownerForEmail(email: string): Promise<{ ownerId: string | null; name: string | null }> {
  const admin = createAdminClient()
  const e = email.trim().toLowerCase()
  const { data: owner } = await admin.from('profiles').select('id, salon_name, full_name').ilike('email', e).limit(1).maybeSingle()
  if (owner) {
    const { data: asMember } = await admin.from('salon_members').select('owner_id, display_name').eq('member_user_id', owner.id).eq('status', 'active').maybeSingle()
    if (asMember) return { ownerId: asMember.owner_id, name: asMember.display_name }
    return { ownerId: owner.id, name: owner.full_name ?? null }
  }
  const { data: member } = await admin.from('salon_members').select('owner_id, display_name').ilike('email', e).eq('status', 'active').limit(1).maybeSingle()
  return { ownerId: member?.owner_id ?? null, name: member?.display_name ?? null }
}

function textToHtml(text: string) {
  return escapeHtml(text).replace(/\n/g, '<br>')
}

export async function createTicket(input: {
  ownerId: string | null
  email: string
  name?: string | null
  subject: string
  body: string
  bodyHtml?: string | null
  channel: 'email' | 'in_app' | 'web' | 'admin'
  category?: string
  priority?: string
  emailMessageId?: string | null
  notify?: boolean
  /** set for emails caught by the spam check: saved closed, nobody is emailed */
  spam?: string | null
}) {
  const admin = createAdminClient()
  const category = TICKET_CATEGORIES.includes(input.category as never) ? input.category : 'general'
  const priority = TICKET_PRIORITIES.includes(input.priority as never) ? input.priority : 'normal'

  const { data: ticket, error } = await admin
    .from('support_tickets')
    .insert({
      owner_id: input.ownerId,
      requester_email: input.email.toLowerCase(),
      requester_name: input.name ?? null,
      subject: (input.spam ? '[Spam] ' : '') + (input.subject.slice(0, 240) || '(no subject)'),
      category: input.spam ? 'spam' : category,
      priority: input.spam ? 'low' : priority,
      ...(input.spam ? { status: 'closed' } : {}),
      channel: input.channel,
    })
    .select('id, number, subject')
    .single()
  if (error || !ticket) throw new Error(error?.message ?? 'Could not create ticket')

  await admin.from('support_messages').insert({
    ticket_id: ticket.id,
    kind: 'inbound',
    author_email: input.email.toLowerCase(),
    author_name: input.name ?? null,
    body_text: input.body,
    body_html: input.bodyHtml ?? null,
    email_message_id: input.emailMessageId ?? null,
  })

  if (input.notify !== false && !input.spam) {
    const tag = ticketTag(ticket.number)
    // Acknowledgement — only to known SnipForce users (or in-app requests), and it never repeats
    // the message: a sender address can be faked, so echoing content would let spammers send
    // their links to strangers from our domain.
    if (input.channel !== 'email' || input.ownerId) {
      await sendEmail({
        to: input.email,
        subject: `${tag} ${ticket.subject}`,
        replyTo: SUPPORT_EMAIL,
        html: emailLayout(`We’ve received your request ${tag}`, `<p>Thanks for getting in touch. Our team will reply as soon as possible — usually within one business day.</p>
          <p>Reply to this email to add more details.</p>`),
      })
    }
    // internal alert. For email-originated tickets it's only sent when a separate
    // SUPPORT_NOTIFY_EMAIL is set (e.g. when the support address has no mailbox of its own).
    const notifyTo = process.env.SUPPORT_NOTIFY_EMAIL
    const alertForEmail = !!notifyTo && notifyTo.toLowerCase() !== SUPPORT_EMAIL.toLowerCase()
    if (input.channel !== 'email' || alertForEmail) {
      await sendEmail({
        to: notifyTo || SUPPORT_EMAIL,
        subject: `New support ticket ${tag}: ${ticket.subject}`,
        replyTo: input.email,
        html: emailLayout(`New ticket ${tag}`, `<p><strong>${escapeHtml(input.name ?? input.email)}</strong> (${escapeHtml(input.email)}) · ${escapeHtml(category!)} · ${escapeHtml(priority!)}</p>
          <p>${textToHtml(input.body.slice(0, 4000))}</p><p><a href="${siteUrl()}/admin?tab=support&ticket=${ticket.id}">Open in admin →</a></p>`),
      })
    }
  }
  return ticket
}

export async function addCustomerMessage(ticketId: string, input: { email: string; name?: string | null; body: string; bodyHtml?: string | null; emailMessageId?: string | null }) {
  const admin = createAdminClient()
  const { error } = await admin.from('support_messages').insert({
    ticket_id: ticketId,
    kind: 'inbound',
    author_email: input.email.toLowerCase(),
    author_name: input.name ?? null,
    body_text: input.body,
    body_html: input.bodyHtml ?? null,
    email_message_id: input.emailMessageId ?? null,
  })
  if (error && !error.message.includes('duplicate')) throw new Error(error.message)
  // a customer reply re-opens the ticket
  await admin.from('support_tickets').update({ status: 'open', last_message_at: new Date().toISOString(), updated_at: new Date().toISOString(), resolved_at: null }).eq('id', ticketId)
}

export async function replyToTicket(ticketId: string, body: string, agentEmail: string, opts: { status?: string } = {}) {
  const admin = createAdminClient()
  const { data: t } = await admin.from('support_tickets').select('id, number, subject, requester_email, first_response_at').eq('id', ticketId).single()
  if (!t) throw new Error('Ticket not found')
  const tag = ticketTag(t.number)

  const sent = await sendEmail({
    to: t.requester_email,
    subject: `Re: ${tag} ${t.subject}`,
    replyTo: SUPPORT_EMAIL,
    html: emailLayout(`Update on your request ${tag}`, `<div>${textToHtml(body)}</div>
      <p style="margin-top:20px;font-size:13px;color:#64748b">Reply to this email or view the conversation in SnipForce → Help & support.<br><a href="${siteUrl()}/support/${t.id}">${siteUrl()}/support/${t.id}</a></p>`),
  })

  await admin.from('support_messages').insert({ ticket_id: ticketId, kind: 'outbound', author_email: agentEmail, author_name: 'SnipForce Support', body_text: body })
  const now = new Date().toISOString()
  const status = opts.status && TICKET_STATUSES.includes(opts.status as never) ? opts.status : 'pending'
  await admin.from('support_tickets').update({
    status,
    first_response_at: t.first_response_at ?? now,
    resolved_at: status === 'resolved' || status === 'closed' ? now : null,
    last_message_at: now,
    updated_at: now,
  }).eq('id', ticketId)
  return { emailed: !sent.error, emailError: sent.error }
}

/** Route an inbound email to an existing ticket (by [SF-n] tag) or open a new one. */
export async function ingestInboundEmail(msg: { from: string; fromName?: string | null; subject: string; text: string; html?: string | null; messageId?: string | null; headers?: Record<string, string> }) {
  const admin = createAdminClient()
  const fromLc = msg.from.toLowerCase()

  // loop protection: ignore mail we sent ourselves
  // (alert addresses like SUPPORT_NOTIFY_EMAIL are deliberately not here: alerts never go to the
  // support inbox, so they can't loop, and the owner must be able to email support from them)
  const ours = [SUPPORT_EMAIL, process.env.EMAIL_FROM ?? '']
    .map((s) => (s.match(/<([^>]+)>/)?.[1] ?? s).trim().toLowerCase()).filter(Boolean)
  if (ours.includes(fromLc) || /mailer-daemon|postmaster|no-?reply/i.test(fromLc)) return { skipped: 'own-or-system' as const }

  if (msg.messageId) {
    const { data: dup } = await admin.from('support_messages').select('id').eq('email_message_id', msg.messageId).maybeSingle()
    if (dup) return { skipped: 'duplicate' as const }
  }

  const body = stripQuotedReply(msg.text || htmlToText(msg.html ?? ''))
  const m = msg.subject.match(TAG_RE)
  if (m) {
    const { data: t } = await admin.from('support_tickets').select('id, requester_email').eq('number', Number(m[1])).maybeSingle()
    if (t) {
      await addCustomerMessage(t.id, { email: msg.from, name: msg.fromName, body, bodyHtml: msg.html, emailMessageId: msg.messageId })
      return { ticketId: t.id, appended: true }
    }
  }

  const { ownerId, name } = await ownerForEmail(msg.from)
  const spam = spamReason({ subject: msg.subject, text: body, html: msg.html, headers: msg.headers, knownSender: !!ownerId })
  const ticket = await createTicket({
    spam,
    ownerId,
    email: msg.from,
    name: msg.fromName || name,
    subject: msg.subject.replace(/^(re|fwd?):\s*/i, '').trim() || '(no subject)',
    body,
    bodyHtml: msg.html,
    channel: 'email',
    emailMessageId: msg.messageId,
  })
  return { ticketId: ticket.id, created: true }
}

export function htmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Drop the quoted history most mail clients append to replies. */
export function stripQuotedReply(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const cut = lines.findIndex((l) =>
    /^On .{4,200}wrote:\s*$/.test(l.trim()) ||
    /^-{2,}\s*Original Message\s*-{2,}/i.test(l.trim()) ||
    /^From:\s.+/.test(l.trim()) && lines.some((x) => /^Sent:\s/.test(x.trim())) ||
    /^_{10,}$/.test(l.trim()),
  )
  const kept = (cut > 0 ? lines.slice(0, cut) : lines).filter((l, i, arr) => !(l.startsWith('>') && arr.slice(i).every((x) => x.startsWith('>') || !x.trim())))
  return kept.join('\n').trim() || text.trim()
}
