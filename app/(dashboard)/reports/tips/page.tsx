'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { Download } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { useFeatures } from '@/lib/features'
import { Button } from '@/components/ui/button'
import { PageLoader } from '@/components/brand/BrandLoader'
import { formatMoney } from '@/lib/region'
import { nowInZone } from '@/lib/calendar'
import { csvBlob, download } from '@/lib/xlsx'

type Tips = {
  total: number; count: number
  by_staff: { staff_id: string | null; name: string; amount: number; count: number }[]
  by_day: { date: string; amount: number }[]
  by_method: { method: string; type: string; amount: number }[]
}

function addDays(iso: string, d: number) { const t = new Date(iso + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + d); return t.toISOString().slice(0, 10) }

/** Tips report: tips are kept out of sales, so they're reported here — total, per stylist, per day and how they were paid. */
export default function TipsReportPage() {
  const { ownerId } = useUserContext()
  const { features } = useFeatures()
  const sb = useMemo(() => createClient(), [])
  const [currency, setCurrency] = useState('USD')
  const [today, setToday] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [branch, setBranch] = useState('')
  const [branches, setBranches] = useState<{ id: string; name: string }[]>([])
  const [methods, setMethods] = useState<Record<string, string>>({})
  const [data, setData] = useState<Tips | null>(null)
  const [error, setError] = useState<string | null>(null)
  const money = useCallback((n: number) => formatMoney(Number(n) || 0, currency), [currency])

  useEffect(() => {
    if (!ownerId) return
    void (async () => {
      const [p, br] = await Promise.all([
        sb.from('profiles').select('salon_timezone, salon_currency, payment_methods').eq('id', ownerId).single(),
        sb.from('branches').select('id, name').eq('user_id', ownerId).order('name'),
      ])
      const d = nowInZone(p.data?.salon_timezone ?? 'UTC').date
      setToday(d); setFrom(d.slice(0, 8) + '01'); setTo(d)
      setCurrency(p.data?.salon_currency ?? 'USD')
      const pm = (Array.isArray(p.data?.payment_methods) ? p.data?.payment_methods : []) as { value: string; label: string }[]
      setMethods(Object.fromEntries(pm.map((m) => [m.value, m.label])))
      setBranches((br.data ?? []) as { id: string; name: string }[])
    })()
  }, [ownerId, sb])

  useEffect(() => {
    if (!from || !to || from > to) return
    setData(null); setError(null)
    sb.rpc('tips_report', { p_from: from, p_to: to, p_branch: branch || null }).then(({ data: d, error: e }) => {
      if (e) setError(e.message.includes('tips_report') ? 'The tips report needs the 11 Dec database update (20261211_orders_receipts.sql).' : e.message.includes('NOT_ALLOWED') ? 'You don’t have access to this report.' : e.message)
      else setData(d as Tips)
    })
  }, [from, to, branch, sb])

  function exportCsv() {
    if (!data) return
    download(csvBlob([['Staff', 'Sales with a tip', 'Tips'], ...data.by_staff.map((s) => [s.name, s.count, Number(s.amount)]), ['Total', data.count, Number(data.total)]]), `tips-${from}-to-${to}.csv`)
  }

  const maxDay = Math.max(1, ...(data?.by_day ?? []).map((d) => Number(d.amount)))
  const sel = 'h-9 rounded-md border border-input bg-white px-2 text-sm'

  return (
    <div className="mx-auto max-w-5xl space-y-5 p-4 sm:p-6 lg:p-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Tips</h1>
          <p className="mt-1 text-sm text-gray-500">Tips clients added at checkout. They belong to your team, so they are never counted in sales.</p>
        </div>
        <Button variant="outline" size="sm" className="gap-1.5" disabled={!data?.by_staff.length} onClick={exportCsv}><Download className="size-4" /> CSV</Button>
      </div>
      {!features.tips && <p className="rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm text-gray-700">Tips are switched off in <Link href="/settings/features" className="underline">Settings → Features</Link>. Tips recorded before that are still shown.</p>}

      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-gray-200 bg-white p-3">
        {today && ([['This month', today.slice(0, 8) + '01', today], ['Last 7 days', addDays(today, -6), today], ['Today', today, today]] as const).map(([l, a, b]) => (
          <button key={l} type="button" onClick={() => { setFrom(a); setTo(b) }} aria-pressed={from === a && to === b}
            className={`h-8 rounded-md px-3 text-[13px] font-medium ${from === a && to === b ? 'bg-[#1b1a3f] text-white' : 'text-gray-600 hover:bg-gray-100'}`}>{l}</button>
        ))}
        <span className="mx-1 h-5 w-px bg-gray-200" />
        <input type="date" aria-label="From" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className={sel} />
        <span className="text-sm text-gray-400">to</span>
        <input type="date" aria-label="To" value={to} min={from} onChange={(e) => setTo(e.target.value)} className={sel} />
        {branches.length > 1 && (
          <select aria-label="Location" value={branch} onChange={(e) => setBranch(e.target.value)} className={sel}>
            <option value="">All locations</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        )}
      </div>

      {error && <p className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">{error}</p>}
      {!error && !data && <PageLoader className="min-h-[30vh]" />}
      {data && (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-lg border border-gray-200 bg-white p-4"><p className="text-sm text-gray-500">Tips collected</p><p className="mt-1 text-2xl font-semibold text-gray-900">{money(data.total)}</p></div>
            <div className="rounded-lg border border-gray-200 bg-white p-4"><p className="text-sm text-gray-500">Sales with a tip</p><p className="mt-1 text-2xl font-semibold text-gray-900">{data.count}</p></div>
            <div className="rounded-lg border border-gray-200 bg-white p-4"><p className="text-sm text-gray-500">Average tip</p><p className="mt-1 text-2xl font-semibold text-gray-900">{money(data.count ? Number(data.total) / data.count : 0)}</p></div>
          </div>

          {data.by_staff.length === 0 ? (
            <div className="rounded-lg border border-dashed border-gray-300 bg-white py-14 text-center text-sm text-gray-500">No tips in this period.</div>
          ) : (
            <div className="grid gap-5 lg:grid-cols-5">
              <section className="overflow-hidden rounded-lg border border-gray-200 bg-white lg:col-span-3">
                <h2 className="border-b border-gray-100 px-4 py-3 text-sm font-semibold text-gray-900">By staff member</h2>
                <table className="w-full text-sm">
                  <thead className="text-left"><tr><th className="px-4 py-2">Staff</th><th className="px-4 py-2 text-right">Sales with a tip</th><th className="px-4 py-2 text-right">Tips</th><th className="px-4 py-2 text-right">Share</th></tr></thead>
                  <tbody className="divide-y divide-gray-100">
                    {data.by_staff.map((s) => (
                      <tr key={s.staff_id ?? 'none'}>
                        <td className="px-4 py-2.5 font-medium text-gray-900">{s.name}</td>
                        <td className="px-4 py-2.5 text-right text-gray-700">{s.count}</td>
                        <td className="px-4 py-2.5 text-right font-medium text-gray-900">{money(s.amount)}</td>
                        <td className="px-4 py-2.5 text-right text-gray-600">{Number(data.total) ? Math.round((Number(s.amount) / Number(data.total)) * 100) : 0}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
              <section className="space-y-5 lg:col-span-2">
                <div className="rounded-lg border border-gray-200 bg-white p-4">
                  <h2 className="text-sm font-semibold text-gray-900">How tips were paid</h2>
                  <ul className="mt-2 space-y-1.5 text-sm">
                    {data.by_method.map((m) => <li key={m.method} className="flex justify-between"><span className="text-gray-600">{methods[m.method] ?? (m.method === 'gift_card' ? 'Gift card' : m.method)}</span><span className="font-medium text-gray-900">{money(m.amount)}</span></li>)}
                  </ul>
                  <p className="mt-3 text-xs text-gray-500">Cash tips stay in the cash drawer until they are paid out to staff.</p>
                </div>
                <div className="rounded-lg border border-gray-200 bg-white p-4">
                  <h2 className="text-sm font-semibold text-gray-900">By day</h2>
                  <ul className="mt-3 space-y-1.5">
                    {data.by_day.map((d) => (
                      <li key={d.date} className="grid grid-cols-[72px_1fr_auto] items-center gap-2 text-xs">
                        <span className="text-gray-600">{new Date(d.date + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })}</span>
                        <span className="h-2 rounded-sm bg-[#3c3591]" style={{ width: `${Math.max(4, (Number(d.amount) / maxDay) * 100)}%` }} />
                        <span className="font-medium text-gray-900">{money(d.amount)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </section>
            </div>
          )}
        </>
      )}
    </div>
  )
}
