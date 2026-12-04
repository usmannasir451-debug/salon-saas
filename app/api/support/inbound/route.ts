import { NextResponse } from 'next/server'
import crypto from 'node:crypto'
import { ingestInboundEmail } from '@/lib/support'

export const runtime = 'nodejs'

/**
 * Resend inbound email webhook (event: email.received).
 * Resend sends metadata only; the body is fetched from the Received Emails API.
 * Signed with Svix — set RESEND_WEBHOOK_SECRET (starts with "whsec_").
 */
function verifySvix(payload: string, headers: Headers, secret: string): boolean {
  const id = headers.get('svix-id')
  const ts = headers.get('svix-timestamp')
  const sigHeader = headers.get('svix-signature')
  if (!id || !ts || !sigHeader) return false
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 5 * 60) return false
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64')
  const expected = crypto.createHmac('sha256', key).update(`${id}.${ts}.${payload}`).digest('base64')
  return sigHeader.split(' ').some((part) => {
    const sig = part.split(',')[1]
    if (!sig) return false
    const a = Buffer.from(sig)
    const b = Buffer.from(expected)
    return a.length === b.length && crypto.timingSafeEqual(a, b)
  })
}

function parseAddress(raw: string): { email: string; name: string | null } {
  const m = raw.match(/^\s*"?([^"<]*)"?\s*<([^>]+)>\s*$/)
  if (m) return { name: m[1].trim() || null, email: m[2].trim() }
  return { name: null, email: raw.trim() }
}

export async function POST(request: Request) {
  const secret = process.env.RESEND_WEBHOOK_SECRET
  const key = process.env.RESEND_API_KEY
  if (!secret || !key) return NextResponse.json({ error: 'Inbound email not configured' }, { status: 503 })

  const payload = await request.text()
  if (!verifySvix(payload, request.headers, secret)) return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })

  const event = JSON.parse(payload) as { type: string; data: { email_id: string; from: string; subject?: string; message_id?: string } }
  if (event.type !== 'email.received') return NextResponse.json({ ignored: true })

  let res: Response
  try {
    res = await fetch(`https://api.resend.com/emails/receiving/${encodeURIComponent(event.data.email_id)}`, {
      headers: { Authorization: `Bearer ${key}` },
    })
  } catch (e) {
    console.error('[support inbound] Resend unreachable', e)
    return NextResponse.json({ error: 'Fetch failed' }, { status: 502 }) // Resend retries
  }
  if (!res.ok) {
    console.error('[support inbound] could not fetch email', res.status)
    return NextResponse.json({ error: 'Fetch failed' }, { status: 502 }) // Resend retries
  }
  const email = (await res.json()) as { from: string; subject: string | null; text: string | null; html: string | null; message_id: string | null; headers?: Record<string, string> }

  const hdrs = Object.fromEntries(Object.entries(email.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]))
  if (/auto-(replied|generated)/i.test(hdrs['auto-submitted'] ?? '') || hdrs['x-autoreply'] || /bulk|list|junk/i.test(hdrs['precedence'] ?? '')) {
    return NextResponse.json({ skipped: 'auto' })
  }

  // Mail forwarded from the support mailbox normally keeps the original From.
  // If a provider rewrote it to our own address, fall back to X-Original-From / Reply-To.
  const support = (process.env.SUPPORT_EMAIL || 'hello@snip-force.com').toLowerCase()
  let parsed = parseAddress(email.from)
  if (parsed.email.toLowerCase() === support) {
    const alt = hdrs['x-original-from'] || hdrs['reply-to']
    if (alt) parsed = parseAddress(alt)
  }
  const { email: from, name } = parsed

  try {
    const result = await ingestInboundEmail({
      from,
      fromName: name,
      subject: email.subject ?? '(no subject)',
      text: email.text ?? '',
      html: email.html,
      messageId: email.message_id ?? event.data.message_id ?? null,
      headers: hdrs,
    })
    return NextResponse.json({ ok: true, result })
  } catch (e) {
    console.error('[support inbound] ingest failed', e)
    return NextResponse.json({ error: 'Ingest failed' }, { status: 500 })
  }
}
