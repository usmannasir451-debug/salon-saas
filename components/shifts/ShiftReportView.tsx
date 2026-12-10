import type { ReactNode } from 'react'
import { differenceText, MOVE_LABEL, shiftMoney, shiftTime, type ShiftSummary } from '@/lib/shifts'

/**
 * The shift report. 'screen' for the app, '80'/'58' for receipt printers, 'a4' for paper or "Save as PDF".
 * The expected cash and difference only appear when the database sent them.
 */
export function ShiftReportView({ s, paper = 'screen' }: { s: ShiftSummary; paper?: 'screen' | '80' | '58' | 'a4' }) {
  const m = (n: number | null | undefined) => shiftMoney(n, s.currency)
  const thermal = paper === '80' || paper === '58'
  const hasExpected = s.expected_cash != null
  const tips = s.tips.reduce((a, t) => a + Number(t.earned), 0)
  const wrap = thermal
    ? `sf-shift mx-auto bg-white font-mono text-black ${paper === '80' ? 'w-[72mm] text-[11.5px]' : 'w-[48mm] text-[10px]'} leading-snug`
    : `sf-shift bg-white text-gray-900 ${paper === 'a4' ? 'mx-auto max-w-[180mm] text-[13px]' : 'text-sm'}`
  const H = ({ children }: { children: ReactNode }) => (
    <p className={thermal ? 'mt-2 border-t border-dashed border-black pt-1.5 font-bold' : 'mt-5 mb-1.5 border-b border-gray-200 pb-1 text-[13px] font-semibold text-gray-900'}>{children}</p>
  )
  const Row = ({ l, v, strong }: { l: ReactNode; v: ReactNode; strong?: boolean }) => (
    <div className={`flex justify-between gap-3 ${strong ? 'font-bold' : ''} ${thermal ? '' : 'py-0.5'}`}><span>{l}</span><span className="tabular-nums whitespace-nowrap">{v}</span></div>
  )
  return (
    <div className={wrap}>
      {paper !== 'screen' && (
        <div className={thermal ? 'text-center' : 'mb-2'}>
          <p className={thermal ? 'text-[13px] font-bold' : 'text-lg font-semibold'}>{s.salon.name}</p>
          <p>Shift report{s.branch ? ` · ${s.branch}` : ''}</p>
        </div>
      )}
      <H>Shift</H>
      <Row l="Opened" v={`${shiftTime(s.opened_at, s.timezone)}${s.opened_by_name ? `, ${s.opened_by_name}` : ''}`} />
      <Row l="Closed" v={s.status === 'closed' ? `${shiftTime(s.closed_at, s.timezone)}${s.closed_by_name ? `, ${s.closed_by_name}` : ''}` : 'Still open'} />
      <Row l="Transactions" v={s.transactions} />

      <H>Takings</H>
      <Row l={`Sales (${s.sales.count})`} v={m(s.sales.total)} />
      {tips > 0 && <Row l="Tips (paid on top of sales)" v={m(tips)} />}
      {s.refunds.count > 0 && <Row l={`Refunds (${s.refunds.count})`} v={`−${m(s.refunds.total)}`} />}
      {Number(s.gift_cards_sold) > 0 && <Row l="Gift cards sold" v={m(s.gift_cards_sold)} />}
      {Number(s.wallet_topups) > 0 && <Row l="Wallet top-ups" v={m(s.wallet_topups)} />}

      <H>Money in by payment method</H>
      {s.by_method.length === 0 ? <p className={thermal ? '' : 'text-gray-500'}>No payments yet</p> : s.by_method.map((x) => <Row key={x.method} l={x.label} v={m(x.amount)} />)}

      <H>Cash drawer</H>
      <Row l="Opening float" v={m(s.opening_float)} />
      <Row l="Cash payments (after refunds)" v={m(s.cash_payments)} />
      {Number(s.cash_in) > 0 && <Row l="Cash in" v={m(s.cash_in)} />}
      {Number(s.cash_out) > 0 && <Row l="Cash out" v={`−${m(s.cash_out)}`} />}
      {Number(s.tips_paid) > 0 && <Row l="Tips paid to staff" v={`−${m(s.tips_paid)}`} />}
      {hasExpected && <Row l="Expected in drawer" v={m(s.expected_cash)} strong />}
      {s.status === 'closed' && <Row l="Counted" v={m(s.counted_cash)} strong />}
      {s.status === 'closed' && hasExpected && (
        <Row l="Difference" v={<span className={!thermal && Math.abs(Number(s.difference)) >= 0.005 ? (Number(s.difference) < 0 ? 'text-red-700' : 'text-amber-700') : ''}>{differenceText(s.difference, s.currency)}</span>} strong />
      )}
      {s.closing_note && <p className={thermal ? 'mt-1' : 'mt-1 text-gray-600'}>Note: {s.closing_note}</p>}

      {s.moves.length > 0 && (
        <>
          <H>Cash in and out</H>
          {s.moves.map((x) => (
            <Row key={x.id} l={<span>{shiftTime(x.at, s.timezone)} {MOVE_LABEL[x.kind]}{x.staff_name ? `: ${x.staff_name}` : ''}{x.reason ? `: ${x.reason}` : ''}</span>}
              v={`${x.kind === 'cash_in' ? '' : '−'}${m(x.amount)}`} />
          ))}
        </>
      )}

      {s.tips.length > 0 && (
        <>
          <H>Tips by staff</H>
          {s.tips.map((t) => <Row key={t.staff_id || t.name} l={t.name} v={`${m(t.earned)} · paid ${m(t.paid)}`} />)}
        </>
      )}
      {thermal && <p className="mt-3 text-center">Printed {shiftTime(new Date().toISOString(), s.timezone)}</p>}
    </div>
  )
}
