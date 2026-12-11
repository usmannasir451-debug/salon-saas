import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { sendEmail, emailConfigured } from '@/lib/email'
import { accessState } from '@/lib/billing/access'
import { siteUrl } from '@/lib/billing/stripe'
import { buildReportEmail, type ReportData, type ReportKind } from './report'
import { buildAlertEmail, type EventTopic, type NotificationEvent } from './alerts'

/**
 * One pass of the notification job (called every 15 minutes):
 *   1. expiring stock → events (once per batch and stage)
 *   2. pending events → one email per salon, topic and recipient
 *   3. due daily / weekly / monthly reports → one email per recipient
 *   4. send what's in the outbox (retries with back-off are handled by the database)
 * Every email has a unique key in email_outbox, so a rerun or overlap never sends twice.
 */

type Salon = {
  id: string; salon_name: string | null; salon_logo_url: string | null; salon_currency: string | null; locale: string | null
  subscription_status: string; billing_mode: string | null; trial_ends_at: string | null
}
type Settings = {
  owner_id: string; daily_report: boolean; weekly_report: boolean; monthly_report: boolean
  inventory_alerts: boolean; sales_updates: boolean; business_alerts: boolean; report_sections: string[]
}
type Recipient = { email: string; unsubscribe_token: string | null }
type OutboxRow = { id: string; recipient: string; subject: string; html: string; text_body: string | null; headers: Record<string, string> | null; owner_id: string | null }

const DEFAULTS: Omit<Settings, 'owner_id'> = {
  daily_report: true, weekly_report: true, monthly_report: true, inventory_alerts: true, sales_updates: false, business_alerts: true,
  report_sections: ['sales', 'appointments', 'services', 'staff', 'products', 'expenses', 'clients', 'inventory', 'recommendations'],
}
const TOPIC_ON: Record<EventTopic, keyof Settings> = { inventory: 'inventory_alerts', sales: 'sales_updates', alerts: 'business_alerts' }
const REPORT_ON: Record<ReportKind, keyof Settings> = { daily: 'daily_report', weekly: 'weekly_report', monthly: 'monthly_report' }

export function unsubscribeUrl(token: string | null) {
  return token ? `${siteUrl()}/unsubscribe/${token}` : null
}
function headersFor(token: string | null): Record<string, string> | null {
  const u = token ? `${siteUrl()}/api/notifications/unsubscribe?t=${token}` : null
  return u ? { 'List-Unsubscribe': `<${u}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : null
}

async function loadSalons(admin: SupabaseClient, ids: string[]) {
  const [p, s] = await Promise.all([
    admin.from('profiles').select('id, salon_name, salon_logo_url, salon_currency, locale, subscription_status, billing_mode, trial_ends_at').in('id', ids),
    admin.from('notification_settings').select('*').in('owner_id', ids),
  ])
  const salons = new Map(((p.data ?? []) as Salon[]).map((x) => [x.id, x]))
  const settings = new Map(((s.data ?? []) as Settings[]).map((x) => [x.owner_id, x]))
  const get = (id: string): Settings => ({ owner_id: id, ...DEFAULTS, ...(settings.get(id) ?? {}) })
  return { salons, settings: get }
}

const blocked = (s: Salon | undefined) => !s || accessState({ subscription_status: s.subscription_status, billing_mode: (s.billing_mode === 'manual' ? 'manual' : 'stripe'), trial_ends_at: s.trial_ends_at, has_subscription: true }).kind === 'blocked'
const ctxFor = (s: Salon) => ({ salonName: s.salon_name || 'Your salon', logo: s.salon_logo_url, currency: s.salon_currency || 'USD', locale: s.locale || 'en-US', appUrl: siteUrl() })

async function recipients(admin: SupabaseClient, owner: string, topic: string): Promise<Recipient[]> {
  const { data } = await admin.rpc('salon_recipients', { p_owner: owner, p_topic: topic })
  const seen = new Set<string>()
  return ((data ?? []) as Recipient[]).filter((r) => r.email && !seen.has(r.email.toLowerCase()) && seen.add(r.email.toLowerCase()))
}

async function enqueue(admin: SupabaseClient, rows: Record<string, unknown>[]) {
  if (!rows.length) return 0
  const { data, error } = await admin.from('email_outbox').upsert(rows, { onConflict: 'dedupe_key', ignoreDuplicates: true }).select('id')
  if (error) throw new Error(error.message)
  return (data ?? []).length
}

export async function runNotifications(admin: SupabaseClient, opts: { reportLimit?: number; sendLimit?: number } = {}) {
  const out = { expiry_events: 0, events: 0, reports: 0, queued: 0, sent: 0, failed: 0, errors: [] as string[] }

  // 1. expiring stock
  const soon = new Date(Date.now() + 181 * 86400000).toISOString().slice(0, 10)
  const { data: batchOwners } = await admin.from('stock_batches').select('owner_id').gt('quantity_left', 0).not('expiry_date', 'is', null).lte('expiry_date', soon).limit(2000)
  for (const owner of Array.from(new Set(((batchOwners ?? []) as { owner_id: string }[]).map((b) => b.owner_id)))) {
    const { data, error } = await admin.rpc('queue_expiry_events', { p_owner: owner })
    if (error) out.errors.push(`expiry ${owner}: ${error.message}`); else out.expiry_events += Number(data) || 0
  }

  // 2. events → alert emails
  const { data: evData } = await admin.from('notification_events').select('id, owner_id, topic, kind, payload, created_at').is('processed_at', null).order('id').limit(500)
  const events = (evData ?? []) as (NotificationEvent & { owner_id: string })[]
  if (events.length) {
    const { salons, settings } = await loadSalons(admin, Array.from(new Set(events.map((e) => e.owner_id))))
    const groups = new Map<string, (NotificationEvent & { owner_id: string })[]>()
    for (const e of events) groups.set(`${e.owner_id}|${e.topic}`, [...(groups.get(`${e.owner_id}|${e.topic}`) ?? []), e])
    for (const [key, list] of groups) {
      const [owner, topic] = key.split('|') as [string, EventTopic]
      const salon = salons.get(owner)
      try {
        if (salon && !blocked(salon) && settings(owner)[TOPIC_ON[topic]]) {
          const ids = list.map((e) => e.id)
          const rows: Record<string, unknown>[] = []
          for (const r of await recipients(admin, owner, topic)) {
            const mail = buildAlertEmail(topic, list, { ...ctxFor(salon), unsubscribeUrl: unsubscribeUrl(r.unsubscribe_token) })
            if (!mail) continue
            rows.push({ owner_id: owner, recipient: r.email, topic, subject: mail.subject, html: mail.html, text_body: mail.text,
              headers: headersFor(r.unsubscribe_token), dedupe_key: `ev:${owner}:${topic}:${Math.min(...ids)}-${Math.max(...ids)}:${r.email.toLowerCase()}` })
          }
          out.queued += await enqueue(admin, rows)
        }
        await admin.from('notification_events').update({ processed_at: new Date().toISOString() }).in('id', list.map((e) => e.id))
        out.events += list.length
      } catch (e) {
        out.errors.push(`events ${key}: ${e instanceof Error ? e.message : e}`)   // left pending: retried next run
      }
    }
  }

  // 3. scheduled reports
  const { data: due, error: dueErr } = await admin.rpc('claim_due_reports', { p_limit: opts.reportLimit ?? 20 })
  if (dueErr) out.errors.push(`reports: ${dueErr.message}`)
  const runs = (due ?? []) as { owner_id: string; kind: ReportKind; period_start: string; period_end: string }[]
  if (runs.length) {
    const { salons, settings } = await loadSalons(admin, Array.from(new Set(runs.map((r) => r.owner_id))))
    for (const run of runs) {
      const runKey = { owner_id: run.owner_id, kind: run.kind, period_start: run.period_start }
      const salon = salons.get(run.owner_id)
      try {
        const set = settings(run.owner_id)
        const to = salon && !blocked(salon) && set[REPORT_ON[run.kind]] ? await recipients(admin, run.owner_id, run.kind) : []
        if (!salon || !to.length) { await admin.from('report_runs').update({ status: 'skipped' }).match(runKey); continue }
        const { data, error } = await admin.rpc('report_data', { p_owner: run.owner_id, p_from: run.period_start, p_to: run.period_end })
        if (error || !data) throw new Error(error?.message ?? 'no report data')
        const rows = to.map((r) => {
          const mail = buildReportEmail(run.kind, data as ReportData, { ...ctxFor(salon), sections: set.report_sections, unsubscribeUrl: unsubscribeUrl(r.unsubscribe_token) })
          return { owner_id: run.owner_id, recipient: r.email, topic: run.kind, subject: mail.subject, html: mail.html, text_body: mail.text,
            headers: headersFor(r.unsubscribe_token), dedupe_key: `report:${run.owner_id}:${run.kind}:${run.period_start}:${r.email.toLowerCase()}` }
        })
        out.queued += await enqueue(admin, rows)
        await admin.from('report_runs').update({ status: 'queued' }).match(runKey)
        out.reports++
      } catch (e) {
        // give the claim back so the next run tries again (still inside the sending window)
        await admin.from('report_runs').delete().match({ ...runKey, status: 'claimed' })
        out.errors.push(`report ${run.kind} ${run.owner_id}: ${e instanceof Error ? e.message : e}`)
      }
    }
  }

  // 4. send
  if (emailConfigured()) {
    const { data: claimed, error } = await admin.rpc('claim_outbox', { p_limit: opts.sendLimit ?? 80 })
    if (error) out.errors.push(`outbox: ${error.message}`)
    const rows = (claimed ?? []) as OutboxRow[]
    const names = rows.length ? (await loadSalons(admin, Array.from(new Set(rows.map((r) => r.owner_id).filter(Boolean) as string[])))).salons : new Map<string, Salon>()
    for (let i = 0; i < rows.length; i += 5) {
      const batch = rows.slice(i, i + 5)
      const results = await Promise.all(batch.map((r) => sendEmail({
        to: r.recipient, subject: r.subject, html: r.html, text: r.text_body ?? undefined, headers: r.headers ?? undefined,
        fromName: (r.owner_id && names.get(r.owner_id)?.salon_name) ? `${names.get(r.owner_id)!.salon_name} via SnipForce` : 'SnipForce',
      })))
      await Promise.all(results.map((res, j) => admin.rpc('finish_outbox', { p_id: batch[j].id, p_ok: !res.error, p_provider_id: res.id ?? null, p_error: res.error ?? null })))
      results.forEach((res) => (res.error ? out.failed++ : out.sent++))
    }
  }

  // 5. housekeeping, once a day
  const now = new Date()
  if (now.getUTCHours() === 3 && now.getUTCMinutes() < 15) await admin.rpc('notification_cleanup')
  return out
}
