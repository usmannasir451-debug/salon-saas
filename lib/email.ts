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
  /** campaign emails go out from CAMPAIGN_EMAIL_FROM when it's set, so they can't hurt delivery of booking emails */
  marketing?: boolean
}

function fromHeader(name?: string, marketing?: boolean): string {
  const base = (marketing && process.env.CAMPAIGN_EMAIL_FROM) || process.env.EMAIL_FROM || `SnipForce <${SUPPORT_EMAIL}>`
  if (!name) return base
  const address = base.match(/<([^>]+)>/)?.[1] ?? base
  const clean = name.replace(/["<>\r\n]/g, '').trim().slice(0, 60)
  return clean ? `"${clean}" <${address}>` : base
}

export function emailConfigured(): boolean {
  return !!process.env.RESEND_API_KEY
}

export const SUPPORT_EMAIL = process.env.SUPPORT_EMAIL || 'hello@snip-force.com'

const payload = (input: SendEmailInput) => ({
  from: fromHeader(input.fromName, input.marketing),
  to: Array.isArray(input.to) ? input.to : [input.to],
  subject: input.subject,
  html: input.html,
  text: input.text,
  reply_to: input.replyTo,
  headers: input.headers,
})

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
      body: JSON.stringify(payload(input)),
    })
    const json = (await res.json().catch(() => ({}))) as { id?: string; message?: string }
    if (!res.ok) return { error: json.message || `Resend error ${res.status}` }
    return { id: json.id }
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'Email failed' }
  }
}

export type BatchResult = { id?: string; error?: string; /** not this email's fault: try again later */ retry?: boolean }

/**
 * Up to 100 different emails in one call. `key` makes a repeated call within a day send nothing twice.
 * Results line up with the input. If the service refuses the whole call because of one bad address,
 * the emails are sent one by one so only that one fails.
 */
export async function sendEmailBatch(list: SendEmailInput[], key: string): Promise<BatchResult[]> {
  const apiKey = process.env.RESEND_API_KEY
  if (!apiKey) return list.map(() => ({ error: 'Email is not configured', retry: true }))
  try {
    const res = await fetch('https://api.resend.com/emails/batch', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify(list.map(payload)),
    })
    const json = (await res.json().catch(() => ({}))) as { data?: { id?: string }[]; message?: string }
    // accepted: never send again, even if the answer isn't the one we expect
    if (res.ok) return list.map((_, i) => ({ id: json.data?.[i]?.id }))
    if (res.status === 400 || res.status === 422) {
      const out: BatchResult[] = []
      for (let i = 0; i < list.length; i += 5) out.push(...(await Promise.all(list.slice(i, i + 5).map((m) => sendEmail(m)))))
      return out
    }
    return list.map(() => ({ error: json.message || `Resend error ${res.status}`, retry: true }))
  } catch {
    // no answer: it may have been sent, and a second marketing email is worse than none
    return list.map(() => ({ error: 'No answer from the email service' }))
  }
}

export { escapeHtml, emailLayout, detailsTable, type EmailBrand } from './email-layout'
