import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { emailConfigured, sendEmail, emailLayout, escapeHtml } from '@/lib/email'
import { siteUrl } from '@/lib/billing/stripe'
import { docMoney, docText, type PurchaseDoc } from '@/lib/purchase-orders'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const recent = new Map<string, number[]>()   // light per-instance limit: 30 emails an hour per user

/**
 * Inventory → email a purchase order or goods received note to the supplier.
 * The document is read with the signed-in user's own access (location limits apply); sending needs
 * the "manage stock" permission. Sending a draft order marks it as sent.
 */
export async function POST(req: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Please sign in again.' }, { status: 401 })
  if (!emailConfigured()) return NextResponse.json({ error: 'Email isn’t set up on this server yet (RESEND_API_KEY). Use WhatsApp or print instead.' }, { status: 503 })

  const body = (await req.json().catch(() => ({}))) as { kind?: string; id?: string; to?: string; cc_me?: boolean }
  const kind = body.kind === 'grn' ? 'grn' : body.kind === 'po' ? 'po' : null
  const id = String(body.id ?? '')
  const to = String(body.to ?? '').trim().toLowerCase()
  if (!kind || !/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'Something went wrong. Refresh and try again.' }, { status: 400 })
  if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]{2,}$/.test(to) || to.length > 254) return NextResponse.json({ error: 'Enter the supplier’s email address.' }, { status: 400 })

  const { data: owner } = await supabase.rpc('get_effective_owner_id')
  const { data: allowed } = owner ? await supabase.rpc('has_perm', { p_owner: owner, p_perm: 'inventory_manage' }) : { data: false }
  if (!allowed) return NextResponse.json({ error: 'You don’t have permission to send stock orders.' }, { status: 403 })

  const now = Date.now()
  const hits = (recent.get(user.id) ?? []).filter((t) => now - t < 3600_000)
  if (hits.length >= 30) return NextResponse.json({ error: 'That’s a lot of emails this hour — try again later.' }, { status: 429 })

  // a draft order becomes "sent" when it's emailed
  if (kind === 'po') {
    const { error } = await supabase.rpc('po_set_status', { p_po: id, p_action: 'send' })
    if (error && !/PO_CLOSED/.test(error.message)) return NextResponse.json({ error: 'This order couldn’t be sent. Refresh and try again.' }, { status: 400 })
  }
  const { data, error } = await supabase.rpc(kind === 'po' ? 'po_document' : 'grn_document', kind === 'po' ? { p_po: id } : { p_purchase: id })
  if (error || !data) return NextResponse.json({ error: 'This document wasn’t found.' }, { status: 404 })
  const doc = data as PurchaseDoc
  if (!doc.share_token) return NextResponse.json({ error: 'This document can’t be shared yet.' }, { status: 400 })

  const money = docMoney(doc)
  const link = `${siteUrl()}/${kind}/${doc.share_token}`
  const title = kind === 'po' ? `Purchase order ${doc.number}` : `Goods received note ${doc.number}`
  const rows = doc.kind === 'po'
    ? doc.lines.map((l) => [l.name, `${Number(l.quantity)}${l.unit ? ` ${l.unit}` : ''}`, money(l.unit_cost), money(l.total)])
    : doc.lines.map((l) => [l.name, `${Number(l.quantity)}${l.unit ? ` ${l.unit}` : ''}${l.ordered != null ? ` of ${Number(l.ordered)}` : ''}`, money(l.unit_cost), money(l.total)])
  const table = `<table cellpadding="6" style="border-collapse:collapse;font-size:14px;width:100%">
    <tr style="text-align:left;color:#6c6b86;border-bottom:1px solid #e6e5ef"><th>Product</th><th style="text-align:right">${kind === 'po' ? 'Qty' : 'Received'}</th><th style="text-align:right">Price</th><th style="text-align:right">Amount</th></tr>
    ${rows.map((r) => `<tr style="border-bottom:1px solid #f0eff6"><td>${escapeHtml(r[0])}</td><td style="text-align:right">${escapeHtml(r[1])}</td><td style="text-align:right">${escapeHtml(r[2])}</td><td style="text-align:right">${escapeHtml(r[3])}</td></tr>`).join('')}
    <tr><td colspan="3" style="text-align:right;font-weight:600">${kind === 'po' ? 'Order total' : 'Total received'}</td><td style="text-align:right;font-weight:700">${escapeHtml(money(doc.total))}</td></tr></table>`
  const intro = doc.kind === 'po'
    ? `<p>Hello${doc.supplier.contact ? ` ${escapeHtml(doc.supplier.contact)}` : ''},</p><p>Please supply the following for <strong>${escapeHtml(doc.salon.name)}</strong>${doc.expected_on ? ` by <strong>${escapeHtml(doc.expected_on)}</strong>` : ''}.${doc.salon.location || doc.salon.address ? ` Deliver to: ${escapeHtml([doc.salon.location, doc.salon.address].filter(Boolean).join(', '))}.` : ''}</p>`
    : `<p>Hello${doc.supplier.contact ? ` ${escapeHtml(doc.supplier.contact)}` : ''},</p><p>This confirms what <strong>${escapeHtml(doc.salon.name)}</strong> received on ${escapeHtml(doc.date)}${doc.po_number ? ` against order ${escapeHtml(doc.po_number)}` : ''}.</p>`
  const html = emailLayout(title, `${intro}${table}${doc.notes ? `<p style="margin-top:14px"><strong>Note:</strong> ${escapeHtml(doc.notes)}</p>` : ''}
    <p style="margin-top:18px"><a href="${link}" style="display:inline-block;background:#3c3591;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600">View or print ${kind === 'po' ? 'the order' : 'the note'}</a></p>
    <p style="font-size:13px;color:#6c6b86">Questions? Reply to this email${doc.salon.phone ? ` or call ${escapeHtml(doc.salon.phone)}` : ''}.</p>`,
    { name: doc.salon.name, logo: doc.salon.logo })

  const res = await sendEmail({
    to, subject: `${title} — ${doc.salon.name}`, html, text: docText(doc, money, link),
    fromName: doc.salon.name, replyTo: doc.salon.email ?? undefined,
  })
  if (res.error) return NextResponse.json({ error: `The email service said: ${res.error}` }, { status: 502 })
  recent.set(user.id, [...hits, now])
  return NextResponse.json({ ok: true })
}
