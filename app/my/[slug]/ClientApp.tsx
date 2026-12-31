'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { CalendarDays, CalendarPlus, ChevronDown, FileText, Gem, Home, Loader2, MapPin, Phone, ReceiptText, RotateCcw, Star, User, Wallet } from 'lucide-react'
import { LanguageSwitch } from '@/components/LanguageSwitch'
import { buildIcs, formatPrice } from '@/lib/booking'
import { againUrl, type AppData, type AppUpcoming, type AppVisit, type Named } from '@/lib/client-app/core'
import { clientText, type ClientLang } from '@/lib/client-i18n'
import { formPath } from '@/lib/forms'
import { InstallCard, NotificationsRow } from './Device'
import { ask, field, primary, SalonMark, secondary } from './shared'

type Tab = 'home' | 'visits' | 'balance' | 'me'
type Ctx = { slug: string; data: AppData; L: ReturnType<typeof clientText>; money: (n: number) => string; run: (body: Record<string, unknown>) => Promise<string | null>; busy: boolean }

const card = 'rounded-xl bg-white ring-1 ring-[#e4e4ea]'

export default function ClientApp({ slug, data, lang, pushKey }: { slug: string; data: AppData; lang: ClientLang; pushKey: string | null }) {
  const L = clientText(lang)
  const { t } = L
  const router = useRouter()
  const [tab, setTab] = useState<Tab>('home')
  const [refreshing, start] = useTransition()
  const { business: b, me } = data
  const hasBalance = !!(data.loyalty || data.wallet || data.memberships.length || data.packages.length)
  const x: Ctx = {
    slug, data, L, busy: refreshing,
    money: (n) => formatPrice(n, b.currency, L.locale(b.locale)),
    run: async (body) => { const err = await ask(slug, body); if (!err) start(() => router.refresh()); return err },
  }
  const tabs: [Tab, string, typeof Home][] = [['home', t('Home'), Home], ['visits', t('Visits'), CalendarDays], ...(hasBalance ? [['balance', t('Balance'), Wallet] as [Tab, string, typeof Home]] : []), ['me', t('My details'), User]]
  const go = (k: Tab) => { setTab(k); window.scrollTo({ top: 0 }) }

  return (
    <div dir={L.dir} lang={lang} className="min-h-dvh bg-[#f4f4f6] pb-[calc(5.5rem+env(safe-area-inset-bottom))] text-[#16152b]">
      <header className="mx-auto flex max-w-xl items-center gap-3 px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-4">
        <SalonMark name={b.name} logo={b.logo} />
        <p className="min-w-0 flex-1 truncate font-semibold"><bdi>{b.name}</bdi></p>
        <LanguageSwitch lang={lang} />
      </header>
      <main className="mx-auto max-w-xl space-y-4 px-4">
        {me.limited && (
          <div className="rounded-xl bg-amber-50 p-4 text-sm text-amber-950 ring-1 ring-amber-200">
            <p className="font-semibold">{t('Showing only the bookings you made with this email')}</p>
            <p className="mt-1">{t('To see all your visits and balances, ask the team at your next visit to confirm your email. It protects your history from others.')}</p>
          </div>
        )}
        {tab === 'home' && <HomeTab x={x} go={go} />}
        {tab === 'visits' && <VisitsTab x={x} />}
        {tab === 'balance' && <BalanceTab x={x} />}
        {tab === 'me' && <MeTab x={x} lang={lang} pushKey={pushKey} />}
      </main>
      <nav aria-label={t('Menu')} className="fixed inset-x-0 bottom-0 z-10 border-t border-[#e4e4ea] bg-white pb-[env(safe-area-inset-bottom)]">
        <ul className="mx-auto flex max-w-xl">
          {tabs.map(([k, label, Icon]) => (
            <li key={k} className="flex-1">
              <button type="button" onClick={() => go(k)} aria-current={tab === k ? 'page' : undefined}
                className={`flex h-16 w-full flex-col items-center justify-center gap-1 text-xs font-medium ${tab === k ? 'text-[#3c3591]' : 'text-[#6c6b80]'}`}>
                <Icon className="size-5" strokeWidth={tab === k ? 2.4 : 1.9} aria-hidden />{label}
              </button>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  )
}

function HomeTab({ x, go }: { x: Ctx; go: (t: Tab) => void }) {
  const { data, L, slug, money } = x, { t } = L, { business: b, me } = data
  const [next, ...later] = data.upcoming
  const last = data.visits.find((v) => v.again.length > 0 && !v.refunded)
  const sessions = [...data.memberships.filter((m) => m.status === 'active'), ...data.packages].flatMap((m) => m.left).reduce((a, s) => a + s.n, 0)
  const tiles = [
    data.wallet && data.wallet.balance > 0 ? { label: t('Wallet'), value: money(data.wallet.balance) } : null,
    data.loyalty ? { label: t('Rewards'), value: money(data.loyalty.balance) } : null,
    sessions > 0 ? { label: t('Prepaid services left'), value: String(sessions) } : null,
  ].filter((v): v is { label: string; value: string } => !!v)
  return (
    <>
      <h1 className="pt-1 text-2xl font-semibold tracking-tight">{t('Hi {name}', { name: me.name.split(' ')[0] })}</h1>
      {next ? <NextVisit x={x} a={next} /> : (
        <section className={`${card} p-5`}>
          <p className="font-semibold">{t('Nothing booked yet')}</p>
          <p className="mt-1 text-sm text-[#5c5b73]">{last ? t('Your last visit was on {date}.', { date: L.date(last.date, b.locale) }) : t('Your next appointment will show here.')}</p>
          {b.booking ? <a href={`/book/${slug}`} className={`mt-4 ${primary}`}><CalendarPlus className="size-4" />{t('Book an appointment')}</a>
            : b.phone && <a href={`tel:${b.phone}`} className={`mt-4 ${primary}`}><Phone className="size-4" />{t('Call to book')}</a>}
        </section>
      )}
      {later.length > 0 && (
        <section className={`${card} divide-y divide-[#efeff3]`}>
          {later.map((a) => (
            <a key={a.token} href={`/my-booking/${a.token}`} className="flex items-center gap-3 px-5 py-3.5">
              <span className="min-w-0 flex-1"><span className="block text-sm font-semibold">{t('{date} at {time}', { date: L.date(a.date, b.locale), time: L.time(a.time, b.time_format) })}</span><span className="block truncate text-[13px] text-[#5c5b73]"><bdi>{a.services}</bdi></span></span>
              <span className="text-sm font-medium text-[#3c3591]">{t('View')}</span>
            </a>
          ))}
        </section>
      )}
      {last && b.booking && (
        <section className={`${card} flex items-center gap-4 p-5`}>
          <div className="min-w-0 flex-1">
            <p className="text-[13px] text-[#5c5b73]">{t('Same as last time?')}</p>
            <p className="mt-0.5 font-semibold"><bdi>{last.services.join(', ')}</bdi></p>
            {last.staff && <p className="text-[13px] text-[#5c5b73]">{t('with {name}', { name: last.staff })}</p>}
          </div>
          <a href={againUrl(slug, last)} className={`shrink-0 ${secondary}`}><RotateCcw className="size-4" />{t('Book again')}</a>
        </section>
      )}
      {tiles.length > 0 && (
        <button type="button" onClick={() => go('balance')} className={`${card} grid w-full auto-cols-fr grid-flow-col divide-x divide-[#efeff3] text-start`}>
          {tiles.map((k) => <span key={k.label} className="block px-4 py-4"><span className="block text-[13px] text-[#5c5b73]">{k.label}</span><span className="mt-0.5 block text-lg font-semibold tabular-nums">{k.value}</span></span>)}
        </button>
      )}
      <InstallCard L={L} />
      {(b.phone || b.address) && (
        <section className={`${card} divide-y divide-[#efeff3] text-sm`}>
          {b.phone && <a href={`tel:${b.phone}`} className="flex items-center gap-3 px-5 py-3.5"><Phone className="size-4 text-[#8a89a0]" aria-hidden /><bdi dir="ltr" className="font-medium">{b.phone}</bdi></a>}
          {b.address && <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${b.name} ${b.address}`)}`} target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 px-5 py-3.5"><MapPin className="size-4 text-[#8a89a0]" aria-hidden /><bdi>{b.address}</bdi></a>}
        </section>
      )}
    </>
  )
}

function NextVisit({ x, a }: { x: Ctx; a: AppUpcoming }) {
  const { L, data, money } = x, { t } = L, { business: b } = data
  const place = [a.branch, a.address].filter(Boolean).join(' · ')
  const wait = Math.round((Date.parse(a.date) - Date.parse(b.today)) / 86400000)
  const status = a.status === 'pending' ? t('Waiting for the salon to confirm') : a.status === 'arrived' || a.status === 'in_service' ? t('You’re checked in') : wait <= 0 ? t('Today') : wait === 1 ? t('Tomorrow') : t('Next visit')
  function calendar() {
    const url = URL.createObjectURL(new Blob([buildIcs({ title: `${a.services} – ${b.name}`, date: a.date, time: a.time, durationMin: a.duration, location: place || null })], { type: 'text/calendar' }))
    const el = document.createElement('a'); el.href = url; el.download = 'appointment.ics'; el.click()
    setTimeout(() => URL.revokeObjectURL(url), 5000)
  }
  return (
    <section className="rounded-xl bg-[#1f1d4f] p-5 text-white">
      <p className="text-sm text-white/75">{status}</p>
      <p className="mt-1 text-xl font-semibold tracking-tight">{L.date(a.date, b.locale)}</p>
      <p className="text-3xl font-semibold tracking-tight tabular-nums">{L.time(a.time, b.time_format)}</p>
      <p className="mt-3 font-medium"><bdi>{a.services}</bdi></p>
      <p className="mt-0.5 text-sm text-white/75">{[a.staff ? t('with {name}', { name: a.staff }) : null, a.duration ? L.duration(a.duration) : null, a.total ? money(Number(a.total)) : null].filter(Boolean).join(' · ')}</p>
      {place && <p className="mt-2 flex items-start gap-1.5 text-sm text-white/75"><MapPin className="mt-0.5 size-4 shrink-0" aria-hidden /><bdi>{place}</bdi></p>}
      {a.forms.length > 0 && (
        <div className="mt-4 rounded-lg bg-white p-3.5 text-[#16152b]">
          <p className="text-sm font-semibold">{t('Please fill in before your visit')}</p>
          {a.forms.map((f) => <a key={f.token} href={formPath(f.token)} className="mt-2 flex items-center gap-2 text-sm font-medium text-[#3c3591]"><FileText className="size-4 shrink-0" aria-hidden /><bdi>{f.name}</bdi></a>)}
        </div>
      )}
      <div className="mt-4 grid grid-cols-2 gap-2">
        <a href={`/my-booking/${a.token}`} className="inline-flex h-11 items-center justify-center rounded-lg bg-white px-3 text-sm font-semibold text-[#1f1d4f]">{a.can_change ? t('Change or cancel') : t('View')}</a>
        <button type="button" onClick={calendar} className="inline-flex h-11 items-center justify-center gap-2 rounded-lg px-3 text-sm font-semibold text-white ring-1 ring-white/30 hover:bg-white/10"><CalendarPlus className="size-4" aria-hidden />{t('Add to calendar')}</button>
      </div>
    </section>
  )
}

function VisitsTab({ x }: { x: Ctx }) {
  const { data, L } = x, { t } = L
  const [all, setAll] = useState(false)
  const list = all ? data.visits : data.visits.slice(0, 10)
  return (
    <>
      <h1 className="pt-1 text-2xl font-semibold tracking-tight">{t('Your visits')}</h1>
      {data.visits.length === 0 && <p className={`${card} p-5 text-sm text-[#5c5b73]`}>{t('Your visits will show here after you’ve been in.')}</p>}
      <ul className="space-y-3">{list.map((v) => <Visit key={v.kind + v.id} x={x} v={v} />)}</ul>
      {!all && data.visits.length > list.length && <button type="button" onClick={() => setAll(true)} className={`w-full ${secondary}`}>{t('Show older visits')}</button>}
    </>
  )
}

function Visit({ x, v }: { x: Ctx; v: AppVisit }) {
  const { data, L, slug, money } = x, { t } = L, { business: b } = data
  const what = [...v.services, ...v.products].join(', ')
  return (
    <li className={`${card} p-5`}>
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-[13px] text-[#5c5b73]">{L.date(v.date, b.locale)} <span className="tabular-nums">{v.date.slice(0, 4)}</span></p>
        {v.amount !== null && <p className={`font-semibold tabular-nums ${v.refunded ? 'text-[#8a89a0] line-through' : ''}`}>{money(Number(v.amount))}</p>}
      </div>
      <p className="mt-1 font-semibold"><bdi>{what || t('Visit')}</bdi></p>
      <p className="text-[13px] text-[#5c5b73]">{[v.staff ? t('with {name}', { name: v.staff }) : null, v.branch, v.refunded ? t('Refunded') : null].filter(Boolean).join(' · ')}</p>
      {(v.rating || (v.can_rate && b.reviews)) && <Rate x={x} v={v} />}
      {(v.receipt || (v.again.length > 0 && b.booking)) && (
        <div className="mt-4 flex flex-wrap gap-2">
          {v.again.length > 0 && b.booking && <a href={againUrl(slug, v)} className={secondary}><RotateCcw className="size-4" aria-hidden />{t('Book again')}</a>}
          {v.receipt && <a href={`/r/${v.receipt}`} className={secondary}><ReceiptText className="size-4" aria-hidden />{t('Receipt')}</a>}
        </div>
      )}
    </li>
  )
}

function Rate({ x, v }: { x: Ctx; v: AppVisit }) {
  const { t } = x.L
  const [n, setN] = useState(0)
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const shown = v.rating ?? n
  async function send() {
    setBusy(true); setError(null)
    setError(await x.run({ action: 'rate', kind: v.kind, id: v.id, rating: n, comment })); setBusy(false)
  }
  return (
    <div className="mt-3">
      {!v.rating && n === 0 && <p className="text-[13px] font-medium">{t('How was it?')}</p>}
      <div className="-ms-2 flex" role={v.rating ? 'img' : 'group'} aria-label={v.rating ? t('You gave {n} of 5 stars', { n: v.rating }) : t('How was it?')}>
        {[1, 2, 3, 4, 5].map((i) => (
          <button key={i} type="button" disabled={!!v.rating} onClick={() => setN(i)} aria-label={t('{n} of 5 stars', { n: i })} aria-pressed={v.rating ? undefined : n === i} className="flex size-11 items-center justify-center disabled:size-7 disabled:ps-2">
            <Star className={`${v.rating ? 'size-4' : 'size-6'} ${i <= shown ? 'fill-amber-400 text-amber-400' : 'text-[#cfcfda]'}`} aria-hidden />
          </button>
        ))}
      </div>
      {!v.rating && n > 0 && (
        <div className="mt-2 space-y-2">
          <textarea dir="auto" rows={2} maxLength={500} value={comment} onChange={(e) => setComment(e.target.value)} aria-label={t('Anything to add? (optional)')} placeholder={t('Anything to add? (optional)')} className="w-full rounded-lg border border-[#e4e4ea] px-3 py-2.5 text-base outline-none focus:border-[#3c3591]" />
          <p className="text-[13px] text-[#5c5b73]">{t('Only the salon sees this.')}</p>
          {error && <p role="alert" className="text-sm text-red-700">{t(error)}</p>}
          <button type="button" disabled={busy || x.busy} onClick={() => void send()} className={primary}>{(busy || x.busy) && <Loader2 className="size-4 animate-spin" />}{t('Send')}</button>
        </div>
      )}
    </div>
  )
}

const WALLET: Record<string, string> = { topup: 'Added to wallet', spend: 'Paid at the salon', refund: 'Refund to wallet', change: 'Change kept', adjust: 'Adjusted by the salon', migrated: 'Moved from your membership' }

function BalanceTab({ x }: { x: Ctx }) {
  const { data, L, money } = x, { t } = L, { business: b } = data
  const day = (iso: string) => new Intl.DateTimeFormat(L.locale(b.locale), { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso.length === 10 ? iso + 'T12:00:00' : iso))
  return (
    <>
      <h1 className="pt-1 text-2xl font-semibold tracking-tight">{t('Your balance')}</h1>
      {data.wallet && (
        <section className={`${card} p-5`}>
          <p className="flex items-center gap-2 text-sm text-[#5c5b73]"><Wallet className="size-4" aria-hidden />{t('Wallet')}</p>
          <p className="mt-1 text-3xl font-semibold tracking-tight tabular-nums">{money(data.wallet.balance)}</p>
          <p className="mt-1 text-[13px] text-[#5c5b73]">{t('Pay with it at the salon. Top up at the front desk.')}</p>
          {data.wallet.entries.length > 0 && (
            <ul className="mt-4 divide-y divide-[#efeff3] border-t border-[#efeff3] text-sm">
              {data.wallet.entries.map((e, i) => (
                <li key={i} className="flex items-baseline justify-between gap-3 py-2.5"><span>{t(WALLET[e.kind] ?? 'Adjusted by the salon')}<span className="ms-2 text-[13px] text-[#5c5b73]">{day(e.at)}</span></span><span dir="ltr" className="font-medium tabular-nums">{e.amount > 0 ? '+' : '−'}{money(Math.abs(e.amount))}</span></li>
              ))}
            </ul>
          )}
        </section>
      )}
      {data.loyalty && (
        <section className={`${card} p-5`}>
          <p className="flex items-center gap-2 text-sm text-[#5c5b73]"><Star className="size-4" aria-hidden />{t('Rewards')}</p>
          <p className="mt-1 text-3xl font-semibold tracking-tight tabular-nums">{money(data.loyalty.balance)}</p>
          <p className="mt-1 text-[13px] text-[#5c5b73]">{data.loyalty.earn_pct ? t('You earn {pct}% back on each visit. Ask to use it when you pay.', { pct: Number(data.loyalty.earn_pct) }) : t('Ask to use it when you pay.')}</p>
        </section>
      )}
      {data.memberships.map((m, i) => (
        <Plan key={`m${i}`} x={x} name={m.name} left={m.left} note={[m.status === 'paused' ? t('Paused') : m.renews ? t('Renews on {date}', { date: day(m.renews) }) : null, Number(m.discount) > 0 ? t('{pct}% off other services', { pct: Number(m.discount) }) : null].filter(Boolean).join(' · ')} />
      ))}
      {data.packages.map((p, i) => <Plan key={`p${i}`} x={x} name={p.name} left={p.left} note={p.expires ? t('Use by {date}', { date: day(p.expires) }) : ''} />)}
    </>
  )
}

function Plan({ x, name, left, note }: { x: Ctx; name: string; left: Named[]; note: string }) {
  const { t } = x.L
  return (
    <section className={`${card} p-5`}>
      <p className="flex items-center gap-2 font-semibold"><Gem className="size-4 text-[#3c3591]" aria-hidden /><bdi>{name}</bdi></p>
      {note && <p className="mt-0.5 text-[13px] text-[#5c5b73]">{note}</p>}
      {left.length > 0 && <ul className="mt-3 space-y-2 text-sm">{left.map((s) => <li key={s.name} className="flex justify-between gap-3"><bdi>{s.name}</bdi><span className={`font-semibold tabular-nums ${s.n > 0 ? '' : 'text-[#8a89a0]'}`}>{s.n > 0 ? t('{n} left', { n: s.n }) : t('All used')}</span></li>)}</ul>}
    </section>
  )
}

function MeTab({ x, lang, pushKey }: { x: Ctx; lang: ClientLang; pushKey: string | null }) {
  const { data, L, slug } = x, { t } = L, { me } = data
  const [error, setError] = useState<string | null>(null)
  const [birthday, setBirthday] = useState(me.birthday ?? '')
  const [leaving, setLeaving] = useState(false)
  const act = async (body: Record<string, unknown>) => setError(await x.run(body))
  return (
    <>
      <h1 className="pt-1 text-2xl font-semibold tracking-tight">{t('My details')}</h1>
      {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-800">{t(error)}</p>}
      <section className={`${card} divide-y divide-[#efeff3]`}>
        <div className="px-5 py-3.5"><p className="text-[13px] text-[#5c5b73]">{t('Name')}</p><p className="font-medium"><bdi>{me.name}</bdi></p></div>
        <div className="px-5 py-3.5"><p className="text-[13px] text-[#5c5b73]">{t('Phone')}</p><p className="font-medium"><bdi dir="ltr">{me.phone}</bdi></p></div>
        <EmailRow x={x} lang={lang} />
        {!me.limited && (
          <div className="px-5 py-3.5">
            <label htmlFor="my-bday" className="text-[13px] text-[#5c5b73]">{t('Birthday')}</label>
            <div className="mt-1 flex gap-2">
              <input id="my-bday" type="date" max={data.business.today} value={birthday} onChange={(e) => setBirthday(e.target.value)} className={field} />
              {birthday !== (me.birthday ?? '') && <button type="button" disabled={x.busy} onClick={() => void act({ action: 'birthday', birthday })} className={`shrink-0 ${secondary} !h-12`}>{t('Save')}</button>}
            </div>
          </div>
        )}
        <p className="px-5 py-3.5 text-[13px] text-[#5c5b73]">{t('To change your name or phone number, ask the salon.')}</p>
      </section>
      <section className={`${card} divide-y divide-[#efeff3]`}>
        {pushKey && <NotificationsRow slug={slug} pushKey={pushKey} L={L} />}
        {me.marketing && (
          <label className="flex items-center gap-4 px-5 py-4">
            <span className="min-w-0 flex-1"><span className="block font-medium">{t('Offers and news by email')}</span><span className="block text-[13px] text-[#5c5b73]">{t('Booking emails still arrive when this is off.')}</span></span>
            <input type="checkbox" className="size-5 accent-[#3c3591]" checked={me.marketing === 'yes'} disabled={x.busy} onChange={(e) => void act({ action: 'marketing', on: e.target.checked })} />
          </label>
        )}
      </section>
      {me.others.length > 0 && (
        <section className={`${card} p-5`}>
          <p className="font-medium">{t('Others with your email')}</p>
          <div className="mt-3 flex flex-wrap gap-2">{me.others.map((o) => <button key={o.id} type="button" disabled={x.busy} onClick={() => void act({ action: 'switch', client: o.id })} className={secondary}>{t('Switch to {name}', { name: o.name })}</button>)}</div>
        </section>
      )}
      <InstallCard L={L} always />
      <button type="button" disabled={leaving} onClick={async () => { setLeaving(true); await ask(slug, { action: 'signout' }); window.location.href = `/my/${slug}` }} className={`w-full ${secondary}`}>{t('Sign out')}</button>
    </>
  )
}

/** Adding or changing the email needs a code sent to it, so nobody can put in an address that isn't theirs. */
function EmailRow({ x, lang }: { x: Ctx; lang: ClientLang }) {
  const { t } = x.L, { me } = x.data
  const [step, setStep] = useState<'show' | 'email' | 'code'>('show')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function go(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError(null)
    if (step === 'email') { const err = await ask(x.slug, { action: 'email_code', email, lang }); if (err) setError(err); else setStep('code') }
    else { const err = await x.run({ action: 'email_set', email, code }); if (err) setError(err); else { setStep('show'); setEmail(''); setCode('') } }
    setBusy(false)
  }
  if (step === 'show') return (
    <div className="flex items-center gap-3 px-5 py-3.5">
      <div className="min-w-0 flex-1"><p className="text-[13px] text-[#5c5b73]">{t('Email')}</p><p className="truncate font-medium">{me.email ? <bdi dir="ltr">{me.email}</bdi> : t('Not added')}</p></div>
      {!me.limited && <button type="button" onClick={() => setStep('email')} className="inline-flex h-10 items-center gap-1 text-sm font-semibold text-[#3c3591]">{me.email ? t('Change') : t('Add')}<ChevronDown className="size-4" aria-hidden /></button>}
    </div>
  )
  return (
    <form onSubmit={go} className="space-y-3 px-5 py-4" noValidate>
      {step === 'email'
        ? <div><label htmlFor="new-email" className="mb-1.5 block text-sm font-medium">{t('New email')}</label><input id="new-email" type="email" dir="ltr" autoComplete="email" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} className={field} /></div>
        : <div><label htmlFor="new-code" className="mb-1.5 block text-sm font-medium">{t('Code from the email')}</label><input id="new-code" dir="ltr" inputMode="numeric" autoComplete="one-time-code" autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} className={field} /></div>}
      {error && <p role="alert" className="text-sm text-red-700">{t(error)}</p>}
      <div className="flex gap-2">
        <button disabled={busy || (step === 'email' ? !email.trim() : code.length !== 6)} className={primary}>{busy && <Loader2 className="size-4 animate-spin" />}{step === 'email' ? t('Email me a code') : t('Save')}</button>
        <button type="button" onClick={() => { setStep('show'); setError(null); setCode('') }} className={`${secondary} !h-12`}>{t('Cancel')}</button>
      </div>
    </form>
  )
}
