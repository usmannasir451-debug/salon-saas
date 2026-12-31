import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { siteUrl } from '@/lib/site'
import { internationalDigits, smsAllowed, smsBody, textStatus, whatsappVariables, type DueText, type TextChannel } from './core'

/** Which kinds of text this installation can send (the account keys are in the environment). */
export function textsConfigured(): Record<TextChannel, boolean> {
  const e = process.env
  const account = !!(e.TWILIO_ACCOUNT_SID && e.TWILIO_AUTH_TOKEN)
  return { sms: account && !!e.TWILIO_SMS_FROM, whatsapp: account && !!e.TWILIO_WHATSAPP_FROM && !!e.TWILIO_WHATSAPP_TEMPLATE }
}

export const webhookUrl = () => `${siteUrl()}/api/webhooks/twilio`

type Sent = { id?: string; error?: string; status?: string; retry?: boolean }

async function send(d: DueText, to: string): Promise<Sent> {
  const e = process.env
  const form = new URLSearchParams()
  if (webhookUrl().startsWith('https://')) form.set('StatusCallback', `${webhookUrl()}?m=${d.id}`)
  if (d.channel === 'whatsapp') {
    form.set('To', `whatsapp:+${to}`)
    form.set('From', `whatsapp:${e.TWILIO_WHATSAPP_FROM!.replace(/^whatsapp:/, '')}`)
    form.set('ContentSid', e.TWILIO_WHATSAPP_TEMPLATE!)
    form.set('ContentVariables', JSON.stringify(whatsappVariables(d)))
  } else {
    form.set('To', `+${to}`)
    // a number, a sender name, or a messaging service
    form.set(/^MG[0-9a-f]{32}$/i.test(e.TWILIO_SMS_FROM!) ? 'MessagingServiceSid' : 'From', e.TWILIO_SMS_FROM!)
    form.set('Body', smsBody(d, siteUrl()))
    form.set('ValidityPeriod', '3600') // an hour late is too late
  }
  try {
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(e.TWILIO_ACCOUNT_SID!)}/Messages.json`, {
      method: 'POST', body: form, signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Basic ${Buffer.from(`${e.TWILIO_ACCOUNT_SID}:${e.TWILIO_AUTH_TOKEN}`).toString('base64')}` },
    })
    const json = (await res.json().catch(() => ({}))) as { sid?: string; status?: string; code?: number; error_code?: number | null; message?: string }
    if (res.ok) return { id: json.sid, status: json.status, error: json.error_code ? String(json.error_code) : undefined }
    // too many at once, or our account keys or balance: not this client's fault
    if (res.status === 429 || res.status === 401 || res.status === 403 || res.status >= 500) {
      console.error('[texts] Twilio refused', res.status, json.code ?? '')
      return { error: String(json.code ?? res.status), retry: true }
    }
    return { error: String(json.code ?? res.status) }
  } catch {
    // no answer: it may have gone out, and two texts are worse than none
    return { error: 'NO_ANSWER' }
  }
}

/** Sends the reminders that are due by text. Called by the reminders job after the emails. */
export async function runTexts(admin: SupabaseClient): Promise<{ claimed: number; sent: number; failed: number; retry: number; error?: string }> {
  const out = { claimed: 0, sent: 0, failed: 0, retry: 0 }
  const on = textsConfigured()
  if (!on.sms && !on.whatsapp) return out
  const { data, error } = await admin.rpc('claim_due_texts', { p_limit: 100 })
  if (error) return { ...out, error: error.message }
  const rows = (data ?? []) as DueText[]
  out.claimed = rows.length
  if (!rows.length) return out

  const numbers = new Map(rows.map((r) => [r.id, internationalDigits(r.phone, r.country)]))
  const { data: stop, error: stopError } = await admin.from('text_optouts').select('phone').in('phone', [...new Set([...numbers.values()].filter((n): n is string => !!n))])
  if (stopError) {
    // can't tell who opted out: send nothing, try again next time
    await admin.from('text_messages').delete().in('id', rows.map((r) => r.id))
    return { ...out, retry: rows.length, error: stopError.message }
  }
  const stopped = new Set((stop ?? []).map((s) => s.phone as string))
  const result = (id: string, status: string, provider?: string, err?: string) =>
    admin.rpc('text_result', { p_id: id, p_status: status, p_provider_id: provider ?? null, p_error: err ?? null })

  const one = async (r: DueText) => {
    const to = numbers.get(r.id)
    const no = !on[r.channel] ? 'NOT_SET_UP' : !to ? 'BAD_NUMBER' : stopped.has(to) ? 'OPTED_OUT' : r.channel === 'sms' && !smsAllowed(to, r.country) ? 'ABROAD' : r.channel === 'whatsapp' && !r.token ? 'NO_LINK' : null
    if (no) { out.failed++; await result(r.id, 'skipped', undefined, no); return }
    const res = await send(r, to!)
    if (res.retry) { out.retry++; await admin.from('text_messages').delete().eq('id', r.id).eq('status', 'sending'); return }
    if (res.error === '21610') await admin.from('text_optouts').upsert({ phone: to! }, { onConflict: 'phone', ignoreDuplicates: true })
    if (res.error) { out.failed++; await result(r.id, 'failed', res.id, res.error); return }
    out.sent++
    await result(r.id, textStatus(res.status) ?? 'sent', res.id)
  }
  for (let i = 0; i < rows.length; i += 5) await Promise.all(rows.slice(i, i + 5).map(one))
  return out
}
