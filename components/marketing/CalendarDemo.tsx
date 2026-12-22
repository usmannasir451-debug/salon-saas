import { MousePointer2 } from 'lucide-react'
import { cn } from '@/lib/utils'

/**
 * Calendar with a booking being dragged to another team member and time —
 * how rescheduling works in SnipForce. Pure CSS motion; static when motion is reduced.
 * Sample names only.
 */
const STAFF = ['Amira', 'Jordan', 'Sofia', 'Leo']
const HOURS = ['9:00', '10:00', '11:00', '12:00', '1:00', '2:00']
const ROW = 46
const BLOCKS = [
  { col: 0, start: 0, len: 3, client: 'Hannah K.', service: 'Root colour', tone: 'bg-[#e0daf8] text-[#2c2771]' },
  { col: 1, start: 1, len: 1, client: 'Omar S.', service: 'Skin fade', tone: 'bg-[#c6ebe9] text-[#0f4f4c]' },
  { col: 1, start: 3, len: 2, client: 'Chris D.', service: 'Haircut & beard', tone: 'bg-[#c6ebe9] text-[#0f4f4c]' },
  { col: 2, start: 0, len: 2, client: 'Priya N.', service: 'Gel manicure', tone: 'bg-[#d3eedb] text-[#14532f]' },
  { col: 3, start: 1, len: 2, client: 'Grace L.', service: 'Signature facial', tone: 'bg-[#f5ebbd] text-[#5c4500]' },
  { col: 3, start: 4, len: 1, client: 'Ben T.', service: 'Brow shape', tone: 'bg-[#f7d6e4] text-[#5e1838]' },
]

export function CalendarDemo() {
  return (
    <div className="overflow-hidden rounded-2xl border border-white/70 bg-white shadow-[0_1px_2px_rgba(23,22,58,.05),0_30px_60px_-28px_rgba(31,29,79,.45)] ring-1 ring-sf-line/70" role="img" aria-label="Calendar — dragging a booking to another team member">
      <div className="flex items-center justify-between border-b border-sf-line px-4 py-2.5 text-xs">
        <div className="flex gap-1">{['Day', 'Week', 'Month'].map((v) => <span key={v} className={cn('rounded-md px-2 py-1 font-medium', v === 'Day' ? 'bg-sf-navy text-white' : 'text-sf-muted')}>{v}</span>)}</div>
        <span className="font-semibold text-sf-ink">Thursday 12 March</span>
      </div>
      <div aria-hidden className="grid grid-cols-[44px_1fr] text-[11px]">
        <div />
        <div className="grid grid-cols-4 border-b border-sf-line">{STAFF.map((s) => <div key={s} className="flex items-center gap-1.5 px-2 py-2 font-semibold text-sf-ink"><span className="flex h-5 w-5 items-center justify-center rounded-full bg-sf-blue-tint text-[9px] text-sf-blue">{s[0]}</span>{s}</div>)}</div>
        <div>{HOURS.map((h) => <div key={h} style={{ height: ROW }} className="pr-2 pt-1 text-right text-sf-muted">{h}</div>)}</div>
        <div className="relative" style={{ height: ROW * HOURS.length }}>
          {HOURS.map((h, i) => <div key={h} className="absolute inset-x-0 border-t border-sf-line/70" style={{ top: i * ROW }} />)}
          {[1, 2, 3].map((c) => <div key={c} className="absolute inset-y-0 border-l border-sf-line/70" style={{ left: `${c * 25}%` }} />)}
          {BLOCKS.map((b) => (
            <div key={b.client} className={cn('absolute rounded-lg px-2 py-1.5', b.tone)} style={{ left: `calc(${b.col * 25}% + 3px)`, width: 'calc(25% - 6px)', top: b.start * ROW + 3, height: b.len * ROW - 6 }}>
              <p className="truncate font-semibold">{b.client}</p><p className="truncate opacity-75">{b.service}</p>
            </div>
          ))}
          {/* the booking being moved: Amira 12:00 → Sofia 1:00 */}
          <div className="sf-drag absolute rounded-lg bg-[#f7d6e4] px-2 py-1.5 text-[#5e1838] shadow-[0_10px_24px_-8px_rgba(94,24,56,.45)] ring-2 ring-white"
            style={{ width: 'calc(25% - 6px)', height: 2 * ROW - 6 }}>
            <p className="truncate font-semibold">Maya R.</p><p className="truncate opacity-75">Cut & style</p>
            <MousePointer2 className="sf-drag-cursor absolute -right-2 -bottom-3 h-5 w-5 fill-sf-ink text-white" strokeWidth={1.5} />
          </div>
          <div className="sf-drag-toast absolute left-3 bottom-3 rounded-lg bg-sf-navy px-3 py-2 font-medium text-white shadow-lg">Moved to Sofia · 1:00 PM</div>
        </div>
      </div>
    </div>
  )
}
