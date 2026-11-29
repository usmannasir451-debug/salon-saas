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

export type EmailBrand = { name: string; logo?: string | null }

/**
 * Minimal branded wrapper so every email looks consistent.
 * Pass `brand` for emails a salon's clients receive: the salon's logo (or name) leads,
 * with a small "Powered by SnipForce" line. Without it, SnipForce's own branding is used.
 */
export function emailLayout(title: string, bodyHtml: string, brand?: EmailBrand | null): string {
  const logo = brand?.logo && /^https:\/\/[^\s"'<>]+$/.test(brand.logo) ? brand.logo : null
  const header = brand
    ? (logo
        ? `<img src="${escapeHtml(logo)}" alt="${escapeHtml(brand.name)}" style="display:block;border:0;max-height:56px;max-width:200px;height:auto;width:auto" />`
        : `<p style="margin:0;font-size:18px;font-weight:700;color:#17163a">${escapeHtml(brand.name)}</p>`)
    : `<img src="https://snip-force.com/brand/snipforce-logo.png" width="118" height="24" alt="snipforce." style="display:block;border:0;height:24px;width:118px;font-weight:700;font-size:15px;color:#1f1d4f" />`
  const footer = brand
    ? `${escapeHtml(brand.name)} · <a href="https://snip-force.com" style="color:#6c6b86;text-decoration:none">Powered by SnipForce</a>`
    : 'SnipForce — a product by Mettle Technologies'
  return `<!doctype html><html><body style="margin:0;background:#f4f3f9;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#17163a">
  <table width="100%" cellpadding="0" cellspacing="0" style="padding:32px 12px"><tr><td align="center">
  <table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#fff;border:1px solid #e6e5ef;border-radius:16px;overflow:hidden">
  <tr><td style="height:6px;background:#3c3591;background-image:linear-gradient(90deg,#e9a5c6,#b9a8ee,#9fb6f0)"></td></tr>
  <tr><td style="padding:22px 28px 0">${header}</td></tr>
  <tr><td style="padding:16px 28px 28px"><h1 style="margin:0 0 16px;font-size:20px;line-height:1.3;color:#17163a">${escapeHtml(title)}</h1>${bodyHtml}</td></tr>
  <tr><td style="padding:16px 28px;border-top:1px solid #efeef5;font-size:12px;color:#6c6b86;background:#faf9fd">${footer}</td></tr>
  </table></td></tr></table></body></html>`
}

/** Render key/value rows (e.g. a lead) as an HTML table. */
export function detailsTable(rows: [string, string | null | undefined][]): string {
  return `<table cellpadding="6" style="border-collapse:collapse;font-size:14px">${rows
    .filter(([, v]) => v)
    .map(([k, v]) => `<tr><td style="color:#64748b;padding-right:16px">${escapeHtml(k)}</td><td>${escapeHtml(String(v))}</td></tr>`)
    .join('')}</table>`
}
