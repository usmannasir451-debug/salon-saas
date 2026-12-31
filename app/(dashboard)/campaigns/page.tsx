'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { Plus } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { useConfirm } from '@/components/ConfirmProvider'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { PageLoader } from '@/components/brand/BrandLoader'
import { CampaignDialog } from '@/components/campaigns/CampaignDialog'
import { audienceLabel, campaignError, mayEmail, STARTER, STATUS_LABEL, type AudienceRule, type Campaign, type CampaignPerson, type CampaignsOverview, type Draft } from '@/lib/campaigns/core'

const STATUS_CLS: Record<string, string> = { draft: 'text-gray-600', scheduled: 'text-[#3c3591]', sending: 'text-amber-700', sent: 'text-emerald-700', cancelled: 'text-gray-500' }

function Results({ c }: { c: Campaign }) {
  const r = c.results
  if (!r.sent && !r.waiting && !r.failed) return null
  return (
    <p className="mt-1 text-[13px] text-gray-600">
      {r.sent.toLocaleString()} sent{r.waiting > 0 && `, ${r.waiting.toLocaleString()} waiting`}{r.failed > 0 && `, ${r.failed} not delivered`}{r.sent > 0 && ` · ${r.returned} booked or came in within 30 days`}{r.unsubscribed > 0 && ` · ${r.unsubscribed} unsubscribed`}
    </p>
  )
}

/** Email campaigns: birthday and win-back emails that send themselves, and one-off emails to a group of clients. */
export default function CampaignsPage() {
  const { ownerId } = useUserContext()
  const askConfirm = useConfirm()
  const [o, setO] = useState<CampaignsOverview | null>(null)
  const [people, setPeople] = useState<CampaignPerson[] | null>(null)
  const [services, setServices] = useState<{ id: string; name: string }[]>([])
  const [error, setError] = useState<string | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)

  const load = useCallback(async () => {
    const { data, error: e } = await createClient().rpc('campaigns_overview')
    if (e) { setError(campaignError(e.message)); return }
    setError(null); setO(data as CampaignsOverview)
  }, [])
  useEffect(() => {
    if (!ownerId) return
    const sb = createClient()
    void load()
    void Promise.resolve(sb.rpc('campaign_people')).then(({ data }) => setPeople((data ?? []) as CampaignPerson[]))
    void Promise.resolve(sb.from('services').select('id, name').eq('user_id', ownerId).order('name')).then(({ data }) => setServices((data ?? []) as { id: string; name: string }[]))
  }, [ownerId, load])
  // while something is being sent, keep the numbers fresh
  const sending = !!o?.campaigns.some((c) => c.status === 'sending')
  useEffect(() => { if (!sending) return; const t = setInterval(() => void load(), 15_000); return () => clearInterval(t) }, [sending, load])

  const reach = useMemo(() => {
    const list = people ?? []
    return { withEmail: list.filter((p) => p.emailable).length, yes: list.filter((p) => p.emailable && p.consent === 'yes').length, may: list.filter((p) => o && mayEmail(p, o.settings.audience_rule)).length, birthdays: list.filter((p) => o && mayEmail(p, o.settings.audience_rule) && p.birthday).length }
  }, [people, o])

  async function call(fn: string, args: Record<string, unknown>, done: string) {
    const { error: e } = await createClient().rpc(fn, args)
    if (e) { toast.error(campaignError(e.message)); return false }
    toast.success(done); await load(); return true
  }
  async function toggle(kind: 'birthday' | 'win_back', c: Campaign | undefined, on: boolean) {
    let id = c?.id
    if (!id) {
      const { data, error: e } = await createClient().rpc('campaign_save', { p: STARTER[kind] })
      if (e) { toast.error(campaignError(e.message)); return }
      id = data as string
    }
    if (!(await call('campaign_set_active', { p_id: id, p_on: on }, on ? 'Turned on' : 'Turned off'))) await load()
  }
  async function setRule(rule: AudienceRule) {
    if (rule === 'not_opted_out' && !(await askConfirm({ title: 'Email clients you never asked?', body: 'In many countries you need a client’s permission before sending marketing emails, or may only email existing customers about similar services. Turn this on only if the law where you trade allows it. Clients who said no are never emailed.', confirmLabel: 'It’s allowed, turn it on' }))) return
    await call('campaign_settings_save', { p_rule: rule, p_ask: o!.settings.ask_on_booking }, 'Saved')
  }
  async function stop(c: Campaign) {
    if (c.status === 'sending' && !(await askConfirm({ title: 'Stop sending?', body: 'Clients who already got the email keep it. Everyone still waiting won’t get it.', confirmLabel: 'Stop', danger: true }))) return
    await call('campaign_cancel', { p_id: c.id }, c.status === 'sending' ? 'Stopped' : 'Back to a draft')
  }
  async function remove(c: Campaign) {
    if (await askConfirm({ title: 'Delete this draft?', confirmLabel: 'Delete', danger: true })) await call('campaign_delete', { p_id: c.id }, 'Draft deleted')
  }

  if (error) return <div className="mx-auto max-w-4xl p-4 sm:p-8"><h1 className="text-2xl font-semibold text-gray-900">Campaigns</h1><p className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">{error}</p></div>
  if (!o || !people) return <PageLoader className="min-h-[60vh]" />
  const when = (iso: string) => new Intl.DateTimeFormat(o.salon.locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: o.salon.timezone }).format(new Date(iso))
  const auto = (k: 'birthday' | 'win_back') => o.campaigns.find((c) => c.kind === k)
  const oneOff = o.campaigns.filter((c) => c.kind === 'broadcast')
  const edit = (c: Campaign) => setDraft({ id: c.id, kind: c.kind, subject: c.subject, body: c.body, book_button: c.book_button, audience: c.audience, days_before: c.days_before, inactive_days: c.inactive_days })

  return (
    <div className="mx-auto max-w-4xl space-y-8 p-4 sm:p-6 lg:p-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h1 className="text-2xl font-semibold text-gray-900">Campaigns</h1><p className="mt-1 text-sm text-gray-500">Emails that bring clients back.</p></div>
        <Button className="gap-1.5" onClick={() => setDraft(STARTER.broadcast)}><Plus className="size-4" /> New email</Button>
      </div>

      {!o.salon.has_address && <p className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">Marketing emails must show your salon’s address. <Link href="/settings" className="font-medium underline">Add it in Settings</Link> before you send.</p>}

      <section>
        <h2 className="text-[15px] font-semibold text-gray-900">Send themselves</h2>
        <ul className="mt-3 divide-y divide-gray-100 rounded-lg border border-gray-200 bg-white">
          {([['birthday', 'Birthday email', (c?: Campaign) => { const x = c?.days_before ?? STARTER.birthday.days_before; return `${x === 0 ? 'On the birthday' : `${x} ${x === 1 ? 'day' : 'days'} before the birthday`}. You have ${reach.birthdays} birthdays saved for clients you may email.` }],
            ['win_back', 'Win-back email', (c?: Campaign) => `${c?.inactive_days ?? 60} days after the last visit, if nothing is booked.`]] as const).map(([k, title, text]) => {
            const c = auto(k)
            return (
              <li key={k} className="flex items-start gap-4 px-4 py-4">
                <div className="min-w-0 flex-1"><p className="font-medium text-gray-900">{title}</p><p className="mt-0.5 text-sm text-gray-500">{text(c)}</p>{c && <Results c={c} />}</div>
                <Button size="sm" variant="outline" onClick={() => (c ? edit(c) : setDraft(STARTER[k]))}>Edit</Button>
                <Switch checked={c?.status === 'active'} onCheckedChange={(v) => void toggle(k, c, v)} aria-label={title} className="mt-1" />
              </li>
            )
          })}
        </ul>
      </section>

      <section>
        <h2 className="text-[15px] font-semibold text-gray-900">One-off emails</h2>
        {oneOff.length === 0 ? (
          <div className="mt-3 rounded-lg border border-dashed border-gray-300 bg-white py-10 text-center"><p className="text-sm font-medium text-gray-900">Nothing sent yet</p><p className="mt-1 text-sm text-gray-500">Write to a group: clients who haven’t been in for a while, regulars, or everyone.</p></div>
        ) : (
          <ul className="mt-3 divide-y divide-gray-100 rounded-lg border border-gray-200 bg-white">
            {oneOff.map((c) => (
              <li key={c.id} className="flex flex-wrap items-start gap-3 px-4 py-3.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium text-gray-900">{c.subject}</p>
                  <p className="mt-0.5 text-[13px] text-gray-500"><span className={`font-medium ${STATUS_CLS[c.status] ?? ''}`}>{STATUS_LABEL[c.status]}</span>{c.status === 'scheduled' && c.scheduled_at ? ` for ${when(c.scheduled_at)}` : c.finished_at ? ` ${when(c.finished_at)}` : ''} · {audienceLabel(c.audience)}</p>
                  <Results c={c} />
                  {c.left_out > 0 && <p className="mt-1 text-[13px] text-amber-800">{c.left_out} clients didn’t get it: you reached {o.limit.toLocaleString()} campaign emails in 30 days.</p>}
                </div>
                {c.status === 'draft' && <><Button size="sm" variant="outline" onClick={() => edit(c)}>Edit</Button><Button size="sm" variant="ghost" className="text-red-600 hover:bg-red-50 hover:text-red-700" onClick={() => void remove(c)}>Delete</Button></>}
                {(c.status === 'scheduled' || c.status === 'sending') && <Button size="sm" variant="outline" onClick={() => void stop(c)}>{c.status === 'sending' ? 'Stop' : 'Take back'}</Button>}
                {(c.status === 'sent' || c.status === 'cancelled') && <Button size="sm" variant="outline" onClick={() => setDraft({ ...STARTER.broadcast, subject: c.subject, body: c.body, book_button: c.book_button, audience: c.audience })}>Use again</Button>}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2 className="text-[15px] font-semibold text-gray-900">Who may be emailed</h2>
        <div className="mt-3 space-y-4 rounded-lg border border-gray-200 bg-white p-4 text-sm text-gray-700">
          <p><strong className="text-gray-900">{reach.yes.toLocaleString()}</strong> of {reach.withEmail.toLocaleString()} clients with an email have agreed to marketing emails. Record a client’s answer on their profile.</p>
          <fieldset disabled={!o.can_set_rule} className="space-y-2">
            <legend className="sr-only">Who may be emailed</legend>
            {([['opted_in', 'Only clients who agreed (safest)'], ['not_opted_out', 'Also clients who were never asked']] as const).map(([k, l]) => (
              <label key={k} className="flex items-center gap-2 text-gray-900"><input type="radio" name="rule" className="size-4 accent-[#3c3591]" checked={o.settings.audience_rule === k} onChange={() => void setRule(k)} />{l}</label>
            ))}
            {!o.can_set_rule && <p className="text-xs text-gray-500">Only the owner can change this.</p>}
          </fieldset>
          <label className="flex items-center gap-3 border-t border-gray-100 pt-4 text-gray-900"><Switch checked={o.settings.ask_on_booking} onCheckedChange={(v) => void call('campaign_settings_save', { p_rule: o.settings.audience_rule, p_ask: v }, 'Saved')} aria-label="Ask on the booking page" /> Ask clients on your booking page, with a box they can tick</label>
          <p className="text-xs text-gray-500">{o.used.toLocaleString()} of {o.limit.toLocaleString()} campaign emails used in the last 30 days. Large campaigns go out in batches and can take a few hours.</p>
        </div>
      </section>

      {draft && <CampaignDialog key={draft.id ?? draft.kind} draft={draft} people={people} services={services} overview={o} onClose={() => setDraft(null)} onDone={() => { setDraft(null); void load() }} />}
    </div>
  )
}
