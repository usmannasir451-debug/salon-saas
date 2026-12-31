import 'server-only'
import crypto from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { emailConfigured, sendEmailBatch, type SendEmailInput } from '@/lib/email'
import { siteUrl } from '@/lib/site'
import { buildCampaignEmail, peopleFor, type CampaignPerson } from './core'

/**
 * One pass of the campaign job (every 15 minutes, after the business emails, and right after "Send now"):
 *   1. campaigns that are due → list their clients (the database checks consent and drops repeats)
 *   2. send what's waiting, up to 100 emails per call to the email service
 * Campaigns have their own queue and a daily ceiling (CAMPAIGN_DAILY_MAX), so booking emails always get through.
 */
type Due = Parameters<typeof peopleFor>[0] & { owner_id: string }
type Row = {
  id: string; email: string; name: string | null; token: string; subject: string; body: string; book_button: boolean
  salon_name: string; salon_logo: string | null; salon_email: string | null; salon_address: string | null; salon_phone: string | null; booking_slug: string | null
}

export const campaignUnsubscribeUrl = (token: string) => `${siteUrl()}/unsubscribe/offers/${token}`

function toMail(r: Row): SendEmailInput {
  const m = buildCampaignEmail({ ...r, unsubscribe_url: campaignUnsubscribeUrl(r.token), site: siteUrl() })
  return {
    to: r.email, fromName: r.salon_name, replyTo: r.salon_email ?? undefined, marketing: true, ...m,
    headers: { 'List-Unsubscribe': `<${siteUrl()}/api/campaigns/unsubscribe?t=${r.token}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
  }
}

export function dailyMax(): number {
  const n = Number(process.env.CAMPAIGN_DAILY_MAX)
  return Number.isFinite(n) && process.env.CAMPAIGN_DAILY_MAX?.trim() ? Math.max(0, Math.floor(n)) : 1000
}

export async function runCampaigns(admin: SupabaseClient, opts: { campaignId?: string; maxEmails?: number } = {}) {
  const out = { due: 0, queued: 0, sent: 0, failed: 0, errors: [] as string[] }
  const { data: due, error } = await admin.rpc('campaign_claim_due', { p_campaign: opts.campaignId ?? null })
  if (error) {
    // before the database update there is nothing to do
    if (!/schema cache|does not exist|Could not find/i.test(error.message)) out.errors.push(`due: ${error.message}`)
    return out
  }
  const lists = new Map<string, CampaignPerson[]>()
  for (const c of (due ?? []) as Due[]) {
    out.due++
    try {
      if (!lists.has(c.owner_id)) {
        const { data, error: e } = await admin.rpc('campaign_people_for', { p_owner: c.owner_id })
        if (e) throw new Error(e.message)
        lists.set(c.owner_id, (data ?? []) as CampaignPerson[])
      }
      const { data: n, error: e2 } = await admin.rpc('campaign_enqueue', { p_campaign: c.id, p_people: peopleFor(c, lists.get(c.owner_id)!) })
      if (e2) throw new Error(e2.message)
      out.queued += Number(n) || 0
    } catch (e) {
      out.errors.push(`list ${c.id}: ${e instanceof Error ? e.message : e}`)
      await admin.rpc('campaign_release', { p_campaign: c.id })
    }
  }

  if (!emailConfigured()) return out
  const { data: today } = await admin.rpc('campaign_sent_today')
  let left = Math.min(opts.maxEmails ?? 500, dailyMax() - (Number(today) || 0))
  while (left > 0) {
    const { data, error: e } = await admin.rpc('campaign_claim_sends', { p_limit: Math.min(100, left), p_campaign: opts.campaignId ?? null })
    if (e) { out.errors.push(`claim: ${e.message}`); break }
    const rows = (data ?? []) as Row[]
    if (rows.length === 0) break
    left -= rows.length
    const key = 'campaign-' + crypto.createHash('sha256').update(rows.map((r) => r.id).sort().join()).digest('hex').slice(0, 40)
    const res = await sendEmailBatch(rows.map(toMail), key)
    const { error: e3 } = await admin.rpc('campaign_finish_sends', { p: rows.map((r, i) => ({ id: r.id, ok: !res[i].error, provider_id: res[i].id ?? null, error: res[i].error ?? null, retry: !!res[i].retry })) })
    if (e3) { out.errors.push(`finish: ${e3.message}`); break }
    const bad = res.filter((x) => x.error)
    out.sent += rows.length - bad.length; out.failed += bad.length
    if (bad.some((x) => x.retry)) break   // over the email plan's limit or the service is down: wait for the next run
  }
  return out
}
