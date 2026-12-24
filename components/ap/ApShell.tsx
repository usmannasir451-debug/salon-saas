'use client'
// The Attendance & Payroll module frame: one heading, a switch between the two halves (each shown only to people
// who may use it), and the tabs of the current half. What each person may do comes from the database (ap_context),
// so a tab hidden here is also refused there.
import Link from 'next/link'
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { PageLoader } from '@/components/brand/BrandLoader'
import { formatMoney } from '@/lib/region'
import { apError, has, type ApContext, type ApPerm } from '@/lib/ap'

type Ctx = { ctx: ApContext; reload: () => void; money: (n: number | string | null | undefined) => string; can: (p: ApPerm) => boolean }
const ApCtx = createContext<Ctx | null>(null)
export function useAp(): Ctx {
  const v = useContext(ApCtx)
  if (!v) throw new Error('useAp outside ApShell')
  return v
}

export type ApTab = { key: string; label: string; perm?: ApPerm; badge?: number }

export function ApShell({ half, tabs, tab, onTab, children }: {
  half: 'attendance' | 'payroll'; tabs: ApTab[]; tab: string; onTab: (k: string) => void; children: ReactNode
}) {
  const { enabledModules } = useUserContext()
  const [ctx, setCtx] = useState<ApContext | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(async () => {
    const { data, error } = await createClient().rpc('ap_context')
    if (error) { setError(apError(error)); return }
    setCtx(data as ApContext)
  }, [])
  useEffect(() => { void load() }, [load])
  const money = useCallback((n: number | string | null | undefined) => formatMoney(Number(n) || 0, ctx?.currency ?? 'USD'), [ctx?.currency])

  if (error) return <div className="mx-auto max-w-3xl p-6"><p className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">{error}</p></div>
  if (!ctx) return <PageLoader />
  const can = (p: ApPerm) => has(ctx, p)
  const modOn = (m: string) => !enabledModules || enabledModules.includes(m)
  const showAtt = can('attendance') && modOn('attendance')
  const showPay = (can('payroll') || can('payroll_comp') || can('payroll_commission')) && modOn('payroll')
  const visible = tabs.filter((t) => !t.perm || can(t.perm))
  const half_link = (k: 'attendance' | 'payroll', label: string) => (
    <Link href={'/' + k} aria-current={half === k ? 'page' : undefined}
      className={`rounded-md px-3 py-1.5 text-sm font-medium ${half === k ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600 hover:text-gray-900'}`}>{label}</Link>
  )

  return (
    <ApCtx.Provider value={{ ctx, reload: load, money, can }}>
      <div className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6 lg:p-8">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold text-gray-900">Attendance &amp; Payroll</h1>
            <p className="mt-1 text-sm text-gray-500">
              {half === 'attendance' ? 'Who is in, hours worked, and corrections — the record pay is worked out from.' : 'Pay worked out from attendance and paid sales: review, approve, pay.'}
            </p>
          </div>
          {showAtt && showPay && <nav aria-label="Attendance or payroll" className="flex rounded-lg bg-gray-100 p-1">{half_link('attendance', 'Attendance')}{half_link('payroll', 'Payroll')}</nav>}
        </div>
        {visible.length > 1 && (
          <div role="tablist" aria-label="Sections" className="flex gap-1 overflow-x-auto border-b border-gray-200">
            {visible.map((t) => (
              <button key={t.key} role="tab" type="button" aria-selected={tab === t.key} onClick={() => onTab(t.key)}
                className={`-mb-px flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium ${tab === t.key ? 'border-[#1b1a3f] text-gray-900' : 'border-transparent text-gray-500 hover:text-gray-800'}`}>
                {t.label}
                {!!t.badge && <span className="rounded-full bg-amber-100 px-1.5 text-[11px] font-semibold text-amber-800">{t.badge}</span>}
              </button>
            ))}
          </div>
        )}
        {visible.some((t) => t.key === tab) ? children : <p className="text-sm text-gray-500">This section isn’t available with your role.</p>}
      </div>
    </ApCtx.Provider>
  )
}

/** a small labelled field for the dialogs in this module */
export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block space-y-1 text-sm">
      <span className="font-medium text-gray-800">{label}</span>
      {children}
      {hint && <span className="block text-xs text-gray-500">{hint}</span>}
    </label>
  )
}
export const inputCls = 'h-9 w-full rounded-md border border-input bg-white px-2.5 text-sm text-gray-900 disabled:bg-gray-50'
export const selCls = 'h-9 rounded-md border border-input bg-white px-2 text-sm text-gray-800'

export function Empty({ title, body }: { title: string; body?: string }) {
  return (
    <div className="rounded-lg border border-dashed border-gray-300 bg-white py-12 text-center">
      <p className="text-sm font-medium text-gray-900">{title}</p>
      {body && <p className="mx-auto mt-1 max-w-md text-sm text-gray-500">{body}</p>}
    </div>
  )
}
