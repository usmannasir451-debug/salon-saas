import 'server-only'

/**
 * Transactional email via Resend's REST API (no SDK needed).
 * Requires RESEND_API_KEY and a verified sending domain.
 * EMAIL_FROM defaults to "SnipForce <hello@snip-force.com>".
 */
export type SendEmailInput = {
  to: string | string[]
  subject: string
  html: string
  text?: string
  replyTo?: string
  headers?: Record<string, string>
  /** Display name to send as (e.g. the salon's name). The address stays EMAIL_FROM's. */
  fromName?: string
}

function fromHeader(name?: string): string {
  const base = process.env.EMAIL_FROM || `SnipForce <${SUPPORT_EMAIL}>`
  if (!name) return base
  const address = base.match(/<([^>]+)>/)?.[1] ?? base
  const clean = name.replace(/["<>\r\n]/g, '').trim().slice(0, 60)
  return clean ? `"${clean}" <${address}>` : base
}

export function emailConfigured(): boolean {
  return !!process.env.RESEND_API_KEY
}

export const SUPPORT_EMAIL = process.env.SUPPORT_EMAIL || 'hello@snip-force.com'

export async function sendEmail(input: SendEmailInput): Promise<{ id?: string; error?: string }> {
  const key = process.env.RESEND_API_KEY
  if (!key) {
    console.warn('[email] RESEND_API_KEY not set — email not sent:', input.subject)
    return { error: 'Email is not configured' }
  }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: fromHeader(input.fromName),
        to: Array.isArray(input.to) ? input.to : [input.to],
        subject: input.subject,
        html: input.html,
        text: input.text,
        reply_to: input.replyTo,
        headers: input.headers,
      }),
    })
    const json = (await res.json().catch(() => ({}))) as { id?: string; message?: string }
    if (!res.ok) return { error: json.message || `Resend error ${res.status}` }
    return { id: json.id }
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'Email failed' }
  }
}

export { escapeHtml, emailLayout, detailsTable, type EmailBrand } from './email-layout'
