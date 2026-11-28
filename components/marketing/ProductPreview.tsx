import { cn } from '@/lib/utils'
import { Search, Star, Crown, Phone, Check, TrendingUp, TrendingDown } from 'lucide-react'

/**
 * Illustrative interface previews, drawn from the real SnipForce screens.
 * Sample names and amounts are placeholders.
 */
export type PreviewKind = 'calendar' | 'pos' | 'appointments' | 'clients' | 'staff' | 'reports' | 'locations' | 'memberships' | 'payments' | 'booking'

function Frame({ title, children, className }: { title: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn('overflow-hidden rounded-xl border border-sf-line bg-white shadow-[0_1px_2px_rgba(16,24,40,.05),0_24px_48px_-24px_rgba(16,24,40,.25)]', className)} role="img" aria-label={`${title} — SnipForce interface preview`}>
      <div className="flex items-center gap-3 border-b border-sf-line bg-sf-soft px-4 py-2.5">
        <div className="flex gap-1.5" aria-hidden><span className="h-2.5 w-2.5 rounded-full bg-slate-300" /><span className="h-2.5 w-2.5 rounded-full bg-slate-300" /><span className="h-2.5 w-2.5 rounded-full bg-slate-300" /></div>
        <span className="text-xs font-medium text-sf-muted">{title}</span>
      </div>
      <div aria-hidden>{children}</div>
    </div>
  )
}

const STAFF = ['Amira', 'Jordan', 'Sofia', 'Leo']
const BLOCKS: { col: number; start: number; len: number; client: string; service: string; tone: string }[] = [
  { col: 0, start: 0, len: 3, client: 'Hannah K.', service: 'Root colour', tone: 'bg-sf-blue-tint border-sf-blue/30 text-sf-blue-dark' },
  { col: 0, start: 4, len: 2, client: 'Maya R.', service: 'Cut & style', tone: 'bg-sf-blue-tint border-sf-blue/30 text-sf-blue-dark' },
  { col: 1, start: 1, len: 1, client: 'Omar S.', service: 'Skin fade', tone: 'bg-sf-green-tint border-sf-green/30 text-emerald-800' },
  { col: 1, start: 2, len: 1, client: 'Walk-in', service: 'Beard trim', tone: 'bg-amber-50 border-amber-300/60 text-amber-900' },
  { col: 1, start: 4, len: 2, client: 'Chris D.', service: 'Haircut & beard', tone: 'bg-sf-green-tint border-sf-green/30 text-emerald-800' },
  { col: 2, start: 0, len: 2, client: 'Priya N.', service: 'Gel manicure', tone: 'bg-violet-50 border-violet-300/60 text-violet-900' },
  { col: 2, start: 3, len: 3, client: 'Elena V.', service: 'Full highlights', tone: 'bg-sf-blue-tint border-sf-blue/30 text-sf-blue-dark' },
  { col: 3, start: 1, len: 2, client: 'Grace L.', service: 'Signature facial', tone: 'bg-rose-50 border-rose-300/60 text-rose-900' },
  { col: 3, start: 4, len: 1, client: 'Ben T.', service: 'Brow shape', tone: 'bg-rose-50 border-rose-300/60 text-rose-900' },
]

function CalendarPreview() {
  const hours = ['9:00', '10:00', '11:00', '12:00', '1:00', '2:00']
  return (
    <Frame title="Calendar · Staff view">
      <div className="flex items-center justify-between border-b border-sf-line px-4 py-2.5 text-xs">
        <div className="flex gap-1">{['Day', 'Week', 'Staff'].map((v) => <span key={v} className={cn('rounded-md px-2 py-1 font-medium', v === 'Staff' ? 'bg-sf-ink text-white' : 'text-sf-muted')}>{v}</span>)}</div>
        <span className="font-semibold text-sf-ink">Thursday, 12 March</span>
      </div>
      <div className="grid grid-cols-[44px_repeat(4,1fr)] text-[11px]">
        <div />
        {STAFF.map((s, i) => <div key={s} className="flex items-center justify-between border-b border-l border-sf-line px-2 py-1.5 font-semibold text-sf-ink">{s}<span className="rounded-full bg-sf-soft px-1.5 text-sf-muted">{BLOCKS.filter((b) => b.col === i).length}</span></div>)}
        <div className="relative">{hours.map((h) => <div key={h} className="h-11 pr-1.5 pt-0.5 text-right text-sf-muted">{h}</div>)}</div>
        {STAFF.map((s, i) => (
          <div key={s} className="relative border-l border-sf-line">
            {hours.map((h) => <div key={h} className="h-11 border-b border-dashed border-sf-line/70" />)}
            {BLOCKS.filter((b) => b.col === i).map((b, j) => (
              <div key={j} className={cn('absolute inset-x-1 rounded-md border px-1.5 py-1 leading-tight', b.tone)} style={{ top: b.start * 44 + 2, height: b.len * 44 - 4 }}>
                <p className="truncate font-semibold">{b.client}</p><p className="truncate opacity-80">{b.service}</p>
              </div>
            ))}
          </div>
        ))}
      </div>
    </Frame>
  )
}

function PosPreview() {
  const items = [['Cut & style', '$60'], ['Blow-dry', '$40'], ['Root colour', '$85'], ['Treatment', '$30'], ['Men’s cut', '$35'], ['Gloss', '$45']]
  return (
    <Frame title="Point of sale">
      <div className="grid grid-cols-[1.5fr_1fr] text-xs">
        <div className="space-y-3 p-4">
          <div className="flex items-center gap-2 rounded-lg border border-sf-line px-2.5 py-2 text-sf-muted"><Phone className="h-3.5 w-3.5" /> 555 0142 <span className="ml-auto rounded bg-sf-green-tint px-1.5 py-0.5 font-medium text-emerald-800">Maya R. · 14 visits</span></div>
          <div className="flex items-center gap-2 rounded-lg border border-sf-line px-2.5 py-2 text-sf-muted"><Search className="h-3.5 w-3.5" /> Search services</div>
          <div className="grid grid-cols-3 gap-2">
            {items.map(([n, p], i) => (
              <div key={n} className={cn('rounded-lg border p-2.5', i === 0 || i === 3 ? 'border-sf-blue bg-sf-blue-tint' : 'border-sf-line')}>
                <p className="font-semibold text-sf-ink">{n}</p><p className="text-sf-muted">{p}</p>
              </div>
            ))}
          </div>
        </div>
        <div className="flex flex-col border-l border-sf-line bg-sf-soft p-4">
          <p className="font-semibold text-sf-ink">Order · Amira</p>
          <div className="mt-3 space-y-2">
            <div className="flex justify-between"><span>Cut & style</span><span>$60.00</span></div>
            <div className="flex justify-between"><span>Treatment</span><span>$30.00</span></div>
            <div className="flex justify-between text-amber-700"><span className="inline-flex items-center gap-1"><Crown className="h-3 w-3" /> Membership</span><span>−$30.00</span></div>
            <div className="flex justify-between text-sf-muted"><span>Tax 8%</span><span>$4.80</span></div>
          </div>
          <div className="mt-auto pt-4">
            <div className="flex justify-between border-t border-sf-line pt-3 text-sm font-bold text-sf-ink"><span>Total</span><span>$64.80</span></div>
            <div className="mt-3 grid grid-cols-2 gap-1.5">{['Cash', 'Card'].map((m) => <span key={m} className={cn('rounded-md py-2 text-center font-semibold', m === 'Card' ? 'bg-sf-blue text-white' : 'border border-sf-line bg-white text-sf-ink')}>{m}</span>)}</div>
          </div>
        </div>
      </div>
    </Frame>
  )
}

function AppointmentsPreview() {
  return (
    <Frame title="New appointment">
      <div className="space-y-3 p-5 text-xs">
        <div><p className="mb-1 font-medium text-sf-ink-2">Client phone</p><div className="rounded-lg border border-sf-blue px-3 py-2 ring-2 ring-sf-blue/15">555 0187</div>
          <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg bg-sf-soft p-2.5"><span className="font-semibold text-sf-ink">Elena Vargas</span><span className="text-sf-muted">· 9 visits</span><span className="inline-flex items-center gap-1 text-amber-700"><Star className="h-3 w-3" />420 pts</span><span className="inline-flex items-center gap-1 rounded bg-violet-50 px-1.5 py-0.5 text-violet-800"><Crown className="h-3 w-3" />Colour Club</span><span className="ml-auto rounded-md bg-white px-2 py-1 font-semibold text-sf-blue">Use name</span></div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          {[['Service', 'Full highlights · 150 min'], ['Staff', 'Sofia'], ['Date', 'Thu 12 Mar'], ['Time', '11:30']].map(([l, v]) => <div key={l}><p className="mb-1 font-medium text-sf-ink-2">{l}</p><div className="rounded-lg border border-sf-line px-3 py-2 text-sf-ink">{v}</div></div>)}
        </div>
        <div className="flex justify-end gap-2 pt-1"><span className="rounded-lg px-3 py-2 text-sf-muted">Cancel</span><span className="rounded-lg bg-sf-blue px-3 py-2 font-semibold text-white">Book appointment</span></div>
      </div>
    </Frame>
  )
}

function ClientsPreview({ membership }: { membership?: boolean }) {
  return (
    <Frame title={membership ? 'Client · memberships' : 'Client profile'}>
      <div className="grid grid-cols-[1fr_1.3fr] text-xs">
        <div className="border-r border-sf-line p-4">
          <div className="flex h-10 w-10 items-center justify-center rounded-full bg-sf-blue-tint font-bold text-sf-blue">EV</div>
          <p className="mt-2 text-sm font-bold text-sf-ink">Elena Vargas</p><p className="text-sf-muted">555 0187</p>
          <dl className="mt-4 space-y-2">{[['Visits', '9'], ['Lifetime spend', '$1,240'], ['Loyalty', '420 pts'], ['Last visit', '3 weeks ago']].map(([k, v]) => <div key={k} className="flex justify-between"><dt className="text-sf-muted">{k}</dt><dd className="font-semibold text-sf-ink">{v}</dd></div>)}</dl>
        </div>
        <div className="space-y-3 p-4">
          {membership ? (
            <>
              <div className="rounded-lg border border-violet-200 bg-violet-50 p-3"><p className="inline-flex items-center gap-1 font-semibold text-violet-900"><Crown className="h-3.5 w-3.5" /> Colour Club · monthly</p><p className="mt-1 text-violet-800">Root colour 1 of 1 left · Blow-dry 1 of 2 left · 10% off other services</p></div>
              <div className="rounded-lg border border-sf-line p-3"><p className="font-semibold text-sf-ink">Blow-dry package · 5 sessions</p><div className="mt-2 h-1.5 rounded-full bg-sf-soft"><div className="h-1.5 w-2/5 rounded-full bg-sf-green" /></div><p className="mt-1 text-sf-muted">3 remaining · expires 30 Jun</p></div>
            </>
          ) : (
            <>
              <p className="font-semibold text-sf-ink">Visit history</p>
              {[['12 Feb', 'Full highlights', 'Sofia', '$160'], ['18 Jan', 'Cut & style', 'Amira', '$60'], ['2 Jan', 'Treatment', 'Amira', '$30']].map((r) => <div key={r[0]} className="grid grid-cols-[48px_1fr_auto] gap-2 border-b border-sf-line pb-2"><span className="text-sf-muted">{r[0]}</span><span className="text-sf-ink">{r[1]} · <span className="text-sf-muted">{r[2]}</span></span><span className="font-semibold">{r[3]}</span></div>)}
            </>
          )}
        </div>
      </div>
    </Frame>
  )
}

function ReportsPreview({ variant }: { variant: 'reports' | 'payments' | 'locations' }) {
  const bars = [38, 52, 44, 61, 58, 72, 66, 80, 74, 88, 82, 95]
  return (
    <Frame title={variant === 'locations' ? 'Dashboard · All locations' : variant === 'payments' ? 'Dashboard · Payments' : 'Dashboard · This month'}>
      <div className="space-y-3 p-4 text-xs">
        {variant === 'locations' && <div className="flex gap-1.5">{['All locations', 'Downtown', 'Riverside', 'Mall'].map((l, i) => <span key={l} className={cn('rounded-md px-2 py-1 font-medium', i === 0 ? 'bg-sf-ink text-white' : 'border border-sf-line text-sf-muted')}>{l}</span>)}</div>}
        <div className="grid grid-cols-3 gap-2">
          {[['Revenue', '$24,180', 12], ['Appointments', '312', 8], ['Walk-ins', '146', -3]].map(([l, v, d]) => (
            <div key={l as string} className="rounded-lg border border-sf-line p-2.5"><p className="text-sf-muted">{l}</p><p className="mt-0.5 text-base font-bold text-sf-ink">{v}</p>
              <p className={cn('inline-flex items-center gap-0.5 font-medium', (d as number) > 0 ? 'text-emerald-700' : 'text-red-600')}>{(d as number) > 0 ? <TrendingUp className="h-3 w-3" /> : <TrendingDown className="h-3 w-3" />}{Math.abs(d as number)}% vs last month</p></div>
          ))}
        </div>
        {variant === 'payments' ? (
          <div className="rounded-lg border border-sf-line p-3">
            <p className="font-semibold text-sf-ink">Revenue by payment method</p>
            {[['Card', 62, '$14,990'], ['Cash', 24, '$5,800'], ['Bank transfer', 9, '$2,180'], ['Wallet', 5, '$1,210']].map(([m, p, v]) => (
              <div key={m as string} className="mt-2"><div className="flex justify-between"><span>{m}</span><span className="font-semibold">{v}</span></div><div className="mt-1 h-1.5 rounded-full bg-sf-soft"><div className="h-1.5 rounded-full bg-sf-blue" style={{ width: `${p}%` }} /></div></div>
            ))}
          </div>
        ) : (
          <div className="rounded-lg border border-sf-line p-3">
            <p className="font-semibold text-sf-ink">Monthly sales</p>
            <div className="mt-3 flex h-24 items-end gap-1.5">{bars.map((h, i) => <div key={i} className={cn('flex-1 rounded-t', i === bars.length - 1 ? 'bg-sf-blue' : 'bg-sf-blue/25')} style={{ height: `${h}%` }} />)}</div>
          </div>
        )}
      </div>
    </Frame>
  )
}

function StaffPreview() {
  return (
    <Frame title="Team & payroll">
      <table className="w-full text-xs">
        <thead className="bg-sf-soft text-left text-sf-muted"><tr>{['Name', 'Role', 'Revenue', 'Commission', 'Attendance'].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}</tr></thead>
        <tbody>
          {[['Amira', 'Manager', '$6,420', '$963', '22/22'], ['Jordan', 'Barber', '$4,980', '$747', '21/22'], ['Sofia', 'Colourist', '$7,310', '$1,097', '22/22'], ['Leo', 'Therapist', '$3,240', '$486', '19/22']].map((r) => (
            <tr key={r[0]} className="border-t border-sf-line"><td className="px-3 py-2 font-semibold text-sf-ink">{r[0]}</td><td className="px-3 py-2 text-sf-muted">{r[1]}</td><td className="px-3 py-2">{r[2]}</td><td className="px-3 py-2">{r[3]}</td><td className="px-3 py-2"><span className="inline-flex items-center gap-1 text-emerald-700"><Check className="h-3 w-3" />{r[4]}</span></td></tr>
          ))}
        </tbody>
      </table>
    </Frame>
  )
}

function BookingPreview() {
  const days = [['Mon', 12], ['Tue', 13], ['Wed', 14], ['Thu', 15], ['Fri', 16]]
  const times = ['10:00', '10:30', '11:30', '12:00', '14:00', '14:30', '15:30', '16:00']
  return (
    <Frame title="snip-force.com/book/glow-studio">
      <div className="space-y-4 p-5 text-xs">
        <div className="flex items-center gap-2.5"><span className="flex h-8 w-8 items-center justify-center rounded-lg bg-sf-green font-bold text-white">GS</span><div><p className="text-sm font-bold text-sf-ink">Glow Studio</p><p className="text-sf-muted">Cut & style · 60 min · with Amira</p></div></div>
        <div className="flex gap-2">{days.map(([d, n], i) => <div key={d as string} className={cn('flex w-12 flex-col items-center rounded-lg border py-1.5', i === 1 ? 'border-sf-green bg-sf-green text-white' : 'border-sf-line')}><span className={i === 1 ? 'text-white/80' : 'text-sf-muted'}>{d}</span><span className="text-sm font-bold">{n}</span></div>)}</div>
        <div className="grid grid-cols-4 gap-2">{times.map((t, i) => <span key={t} className={cn('rounded-md border py-2 text-center font-medium', i === 2 ? 'border-sf-green bg-sf-green text-white' : 'border-sf-line text-sf-ink')}>{t}</span>)}</div>
        <div className="flex items-center justify-between rounded-lg bg-sf-soft p-3"><span className="text-sf-ink-2">Tue 13 May · 11:30</span><span className="rounded-md bg-sf-green px-3 py-1.5 font-semibold text-white">Confirm booking</span></div>
      </div>
    </Frame>
  )
}

export function ProductPreview({ kind, className }: { kind: PreviewKind; className?: string }) {
  return (
    <div className={className}>
      {kind === 'calendar' && <CalendarPreview />}
      {kind === 'pos' && <PosPreview />}
      {kind === 'appointments' && <AppointmentsPreview />}
      {kind === 'clients' && <ClientsPreview />}
      {kind === 'memberships' && <ClientsPreview membership />}
      {kind === 'staff' && <StaffPreview />}
      {kind === 'booking' && <BookingPreview />}
      {(kind === 'reports' || kind === 'payments' || kind === 'locations') && <ReportsPreview variant={kind} />}
    </div>
  )
}
