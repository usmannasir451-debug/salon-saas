import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { formError, formErrorCode, MAX_SIGNATURE_CHARS } from '@/lib/forms'

/**
 * A client signs their form. The database checks every answer (form_submit); this route only limits
 * size and speed. It uses the visitor's own session, if any: a form signed on the salon's own signed-in
 * device is recorded as signed in the salon. Answers are never logged.
 */
export const runtime = 'nodejs'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const recent = new Map<string, number[]>()   // 20 tries an hour per link

export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  if (!UUID.test(token)) return NextResponse.json({ error: formError('FORM_NOT_FOUND') }, { status: 404 })
  const now = Date.now()
  const hits = (recent.get(token) ?? []).filter((t) => now - t < 3600_000)
  if (hits.length >= 20) return NextResponse.json({ error: 'Too many tries. Please ask the salon for help.' }, { status: 429 })
  if (recent.size > 5000) recent.clear()
  recent.set(token, [...hits, now])

  const raw = await request.text()
  if (raw.length > MAX_SIGNATURE_CHARS + 300_000) return NextResponse.json({ error: 'The form is too large.' }, { status: 413 })
  let b: { version?: unknown; answers?: unknown; name?: unknown; signature?: unknown }
  try { b = JSON.parse(raw) } catch { return NextResponse.json({ error: formError('INVALID_ANSWERS') }, { status: 400 }) }

  const { error } = await (await createClient()).rpc('form_submit', {
    p_token: token, p_version: Number(b.version) || 0, p_answers: b.answers ?? {}, p_signed_name: String(b.name ?? '').slice(0, 200),
    p_signature: typeof b.signature === 'string' ? b.signature : null,
  })
  if (error) {
    const code = formErrorCode(error.message)
    if (!code) console.error('[api/form]', error.code)
    return NextResponse.json({ code, error: formError(error.message) }, { status: code === 'FORM_NOT_FOUND' ? 404 : code ? 409 : 500 })
  }
  return NextResponse.json({ ok: true })
}
