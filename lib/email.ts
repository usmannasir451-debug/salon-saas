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

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
}

/** Minimal branded wrapper so every email looks consistent. */
export function emailLayout(title: string, bodyHtml: string): string {
  return `<!doctype html><html><body style="margin:0;background:#f6f7f9;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#0f172a">
  <table width="100%" cellpadding="0" cellspacing="0" style="padding:32px 12px"><tr><td align="center">
  <table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border:1px solid #e5e7eb;border-radius:8px">
  <tr><td style="padding:24px 28px;border-bottom:1px solid #eef0f3;font-weight:700;font-size:16px;color:#0b3d91">SnipForce</td></tr>
  <tr><td style="padding:28px"><h1 style="margin:0 0 16px;font-size:18px">${escapeHtml(title)}</h1>${bodyHtml}</td></tr>
  <tr><td style="padding:18px 28px;border-top:1px solid #eef0f3;font-size:12px;color:#64748b">SnipForce — a product by Mettle Technologies</td></tr>
  </table></td></tr></table></body></html>`
}

/** Render key/value rows (e.g. a lead) as an HTML table. */
export function detailsTable(rows: [string, string | null | undefined][]): string {
  return `<table cellpadding="6" style="border-collapse:collapse;font-size:14px">${rows
    .filter(([, v]) => v)
    .map(([k, v]) => `<tr><td style="color:#64748b;padding-right:16px">${escapeHtml(k)}</td><td>${escapeHtml(String(v))}</td></tr>`)
    .join('')}</table>`
}
