import { createAdminClient } from '@/lib/supabase/admin'
import { optKeyword, textStatus, twilioSignatureOk } from '@/lib/texts/core'
import { webhookUrl } from '@/lib/texts/run'

export const runtime = 'nodejs'

/**
 * Twilio calls this in two cases: a text's status changed (?m=<our id>), or somebody replied.
 * Set the same address as the incoming-message webhook of the SMS number and the WhatsApp sender (SETUP.md §39).
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const done = () => new Response('<Response></Response>', { status: 200, headers: { 'Content-Type': 'text/xml' } })

export async function POST(request: Request) {
  const token = process.env.TWILIO_AUTH_TOKEN
  if (!token) return new Response('Not set up', { status: 503 })
  const params = Object.fromEntries(new URLSearchParams(await request.text()))
  // the address Twilio was given, not the one this server sees behind the host's proxy
  const url = webhookUrl() + new URL(request.url).search
  if (!twilioSignatureOk(token, url, params, request.headers.get('x-twilio-signature'))) return new Response('Bad signature', { status: 403 })

  const admin = createAdminClient()
  const id = new URL(request.url).searchParams.get('m')
  if (id) {
    const status = textStatus(params.MessageStatus)
    if (!UUID.test(id) || !status) return done()
    const { error } = await admin.rpc('text_result', { p_id: id, p_status: status, p_provider_id: params.MessageSid ?? null, p_error: params.ErrorCode || null })
    if (error) { console.error('[twilio] status', error.message); return new Response('Try again', { status: 500 }) }
    return done()
  }

  const word = params.OptOutType === 'STOP' ? 'stop' : params.OptOutType === 'START' ? 'start' : optKeyword(params.Body)
  const phone = (params.From ?? '').replace(/\D/g, '')
  if (word && /^\d{7,15}$/.test(phone)) {
    const { error } = word === 'stop'
      ? await admin.from('text_optouts').upsert({ phone }, { onConflict: 'phone', ignoreDuplicates: true })
      : await admin.from('text_optouts').delete().eq('phone', phone)
    if (error) { console.error('[twilio] opt-out', error.message); return new Response('Try again', { status: 500 }) }
  }
  return done()
}
