'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { ArrowDownToLine, ArrowUpFromLine, HandCoins, Lock } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { PageLoader } from '@/components/brand/BrandLoader'
import { nowInZone } from '@/lib/calendar'
import { differenceText, shiftMoney, shiftTime, type ShiftCurrent, type ShiftRow, type ShiftSummary } from '@/lib/shifts'
import { ShiftReportView } from '@/components/shifts/ShiftReportView'
import { CashMoveDialog, CloseShiftDialog, OpenShiftDialog } from '@/components/shifts/ShiftDialogs'

function addDays(iso: string, d: number) { const t = new Date(iso + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + d); return t.toISOString().slice(0, 10) }

/** Shifts: the cash drawer of each location, from opening float to closing count, and past shift reports. */
export default function ShiftsPage() {
  const { ownerId } = useUserContext()
  const sb = useMemo(() => createClient(), [])
  const [tz, setTz] = useState('UTC')
  const [currency, setCurrency] = useState('USD')
  const [today, setToday] = useState('')
  const [branches, setBranches] = useState<{ id: string; name: string }[] | null>(null)
  const [branch, setBranch] = useState<string | null>(null)
  const [staff, setStaff] = useState<{ id: string; name: string }[]>([])
  const [cur, setCur] = useState<ShiftCurrent | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [history, setHistory] = useState<ShiftRow[] | null>(null)
  const [openDlg, setOpenDlg] = useState(false)
  const [move, setMove] = useState<'cash_in' | 'cash_out' | 'tips_payout' | null>(null)
  const [closing, setClosing] = useState<ShiftSummary | null>(null)
  const [view, setView] = useState<ShiftSummary | null>(null)
  const money = useCallback((n: number | null | undefined) => shiftMoney(n, currency), [currency])

  useEffect(() => {
    if (!ownerId) return
    void (async () => {
      const [p, br, st] = await Promise.all([
        sb.from('profiles').select('salon_timezone, salon_currency').eq('id', ownerId).single(),
        sb.from('branches').select('id, name').eq('user_id', ownerId).order('name'),
        sb.from('staff').select('id, name').eq('user_id', ownerId).order('name'),
      ])
      const zone = p.data?.salon_timezone ?? 'UTC'
      setTz(zone); setCurrency(p.data?.salon_currency ?? 'USD'); setToday(nowInZone(zone).date)
      const list = (br.data ?? []) as { id: string; name: string }[]
      // start on the location last used at the till
      let last: string | null = null
      try { last = localStorage.getItem('sf.lastBranch') } catch { /* storage off */ }
      setBranches(list); setBranch(list.find((b) => b.id === last)?.id ?? list[0]?.id ?? null)
      setStaff((st.data ?? []) as { id: string; name: string }[])
    })()
  }, [ownerId, sb])

  const loadCurrent = useCallback(async () => {
    if (branches === null) return
    const { data, error: e } = await sb.rpc('shift_current', { p_branch: branch })
    if (e) { setError(e.message.includes('shift_current') ? 'Shifts need the 14 Dec database update (20261214_shifts.sql).' : e.message.includes('NOT_ALLOWED') ? 'You don’t have access to the cash drawer.' : e.message); return }
    setError(null); setCur(data as ShiftCurrent)
  }, [sb, branch, branches])

  const loadHistory = useCallback(async () => {
    if (!today) return
    const { data } = await sb.rpc('shift_list', { p_from: addDays(today, -30), p_to: today, p_branch: branch })
    setHistory((data ?? []) as ShiftRow[])
  }, [sb, today, branch])

  useEffect(() => { void loadCurrent() }, [loadCurrent])
  useEffect(() => { void loadHistory() }, [loadHistory])

  async function openReport(id: string) {
    const { data } = await sb.rpc('shift_report', { p_shift: id })
    if (data) setView(data as ShiftSummary)
  }

  const s = cur?.shift ?? null
  const branchName = branches?.find((b) => b.id === branch)?.name ?? null
  const openedBeforeToday = s && today && new Date(s.opened_at).toLocaleDateString('en-CA', { timeZone: tz }) < today

  return (
    <div className="mx-auto max-w-5xl space-y-5 p-4 sm:p-6 lg:p-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Shifts</h1>
          <p className="mt-1 text-sm text-gray-500">Open the cash drawer with a float, record cash in and out, then count it at closing.</p>
        </div>
        {branches && branches.length > 1 && (
          <select aria-label="Location" value={branch ?? ''} onChange={(e) => { setBranch(e.target.value || null); try { localStorage.setItem('sf.lastBranch', e.target.value) } catch { /* storage off */ } }} className="h-9 rounded-md border border-input bg-white px-2 text-sm">
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        )}
      </div>

      {cur && !cur.enabled && (
        <p className="rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm text-gray-700">
          Shifts are off, so payments don’t need an open shift. You can still use them; to make them required, turn on <Link href="/settings/features" className="underline">Settings → Features → Shifts and cash drawer</Link>.
        </p>
      )}
      {error && <p className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">{error}</p>}
      {!error && !cur && <PageLoader className="min-h-[30vh]" />}

      {cur && !s && (
        <section className="rounded-lg border border-dashed border-gray-300 bg-white px-6 py-10 text-center">
          <p className="text-base font-semibold text-gray-900">No shift open{branchName ? ` at ${branchName}` : ''}</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-gray-500">Count the cash in the drawer and open a shift before the first sale.</p>
          <Button className="mt-4" onClick={() => setOpenDlg(true)}>Open shift</Button>
        </section>
      )}

      {s && (
        <section className="rounded-lg border border-gray-200 bg-white">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-gray-100 px-5 py-4">
            <div>
              <p className="text-base font-semibold text-gray-900">Shift open{branchName ? ` · ${branchName}` : ''}</p>
              <p className="mt-0.5 text-sm text-gray-500">Since {shiftTime(s.opened_at, tz)}{s.opened_by_name ? `, opened by ${s.opened_by_name}` : ''}. Float {money(s.opening_float)}.</p>
              {openedBeforeToday && <p className="mt-1 text-sm text-amber-800">This shift was opened on an earlier day. Close it and open a new one for today.</p>}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setMove('cash_in')}><ArrowDownToLine className="size-4" /> Cash in</Button>
              <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setMove('cash_out')}><ArrowUpFromLine className="size-4" /> Cash out</Button>
              <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setMove('tips_payout')}><HandCoins className="size-4" /> Pay tips</Button>
              <Button size="sm" className="gap-1.5" onClick={() => setClosing(s)}><Lock className="size-4" /> Close shift</Button>
            </div>
          </div>
          <div className="grid gap-px bg-gray-100 sm:grid-cols-4">
            {[
              ['Sales', money(s.sales.total), `${s.sales.count} sale${s.sales.count === 1 ? '' : 's'}`],
              ['Cash payments', money(s.cash_payments), 'after refunds'],
              ['Cash in / out', `${money(s.cash_in)} / ${money(Number(s.cash_out) + Number(s.tips_paid))}`, Number(s.tips_paid) > 0 ? `incl. ${money(s.tips_paid)} tips paid` : 'paid in and taken out'],
              ['Expected in drawer', s.expected_cash != null ? money(s.expected_cash) : 'Shown after counting', cur?.can_see_expected ? 'float + cash in − cash out' : 'count the drawer at closing'],
            ].map(([l, v, h]) => (
              <div key={l} className="bg-white px-5 py-4">
                <p className="text-sm text-gray-500">{l}</p>
                <p className="mt-1 text-xl font-semibold text-gray-900">{v}</p>
                <p className="text-xs text-gray-500">{h}</p>
              </div>
            ))}
          </div>
          <div className="px-5 py-4"><ShiftReportView s={s} /></div>
        </section>
      )}

      <section className="rounded-lg border border-gray-200 bg-white">
        <h2 className="border-b border-gray-100 px-4 py-3 text-sm font-semibold text-gray-900">Last 30 days</h2>
        {history === null ? <p className="p-4 text-sm text-gray-500">Loading…</p> : history.length === 0 ? (
          <p className="p-6 text-center text-sm text-gray-500">No shifts yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="text-left"><tr>
                <th className="px-4 py-2">Opened</th><th className="px-4 py-2">Closed</th><th className="px-4 py-2 text-right">Sales</th>
                <th className="px-4 py-2 text-right">Expected</th><th className="px-4 py-2 text-right">Counted</th><th className="px-4 py-2">Result</th><th className="px-4 py-2" />
              </tr></thead>
              <tbody className="divide-y divide-gray-100">
                {history.map((h) => (
                  <tr key={h.id}>
                    <td className="px-4 py-2.5"><span className="block text-gray-900">{shiftTime(h.opened_at, tz)}</span><span className="text-xs text-gray-500">{[h.branch, h.opened_by_name].filter(Boolean).join(', ')}</span></td>
                    <td className="px-4 py-2.5">{h.status === 'open' ? <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-800">Open</span> : <><span className="block text-gray-900">{shiftTime(h.closed_at, tz)}</span><span className="text-xs text-gray-500">{h.closed_by_name}</span></>}</td>
                    <td className="px-4 py-2.5 text-right">{money(h.sales)}</td>
                    <td className="px-4 py-2.5 text-right">{h.expected_cash != null ? money(h.expected_cash) : '—'}</td>
                    <td className="px-4 py-2.5 text-right">{h.counted_cash != null ? money(h.counted_cash) : '—'}</td>
                    <td className={`px-4 py-2.5 ${h.status === 'closed' && Math.abs(Number(h.difference)) >= 0.005 ? (Number(h.difference) < 0 ? 'text-red-700' : 'text-amber-700') : 'text-gray-700'}`}>{h.status === 'closed' ? differenceText(h.difference, currency) : '—'}</td>
                    <td className="px-4 py-2.5 text-right"><Button size="sm" variant="ghost" onClick={() => openReport(h.id)}>Report</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <OpenShiftDialog open={openDlg} onOpenChange={setOpenDlg} branchId={branch} branchName={branchName} currency={currency} onOpened={(c) => { setCur(c); void loadHistory() }} />
      {s && move && <CashMoveDialog open={!!move} onOpenChange={(o) => { if (!o) setMove(null) }} kind={move} shift={s} staff={staff} currency={currency} onSaved={(c) => { setCur(c); void loadHistory() }} />}
      {closing && <CloseShiftDialog open onOpenChange={(o) => { if (!o) setClosing(null) }} shift={closing} currency={currency} onClosed={() => { void loadCurrent(); void loadHistory() }} />}
      <Dialog open={!!view} onOpenChange={(o) => { if (!o) setView(null) }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>Shift report</DialogTitle></DialogHeader>
          {view && (
            <>
              <div className="max-h-[60vh] overflow-y-auto"><ShiftReportView s={view} /></div>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" onClick={() => window.open(`/print/shift/${view.id}?paper=80&auto=1`, '_blank', 'noopener')}>Print receipt</Button>
                <Button size="sm" variant="outline" onClick={() => window.open(`/print/shift/${view.id}?paper=a4&auto=1`, '_blank', 'noopener')}>A4 / PDF</Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
