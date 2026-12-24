'use client'
// Attendance & Payroll → Payroll: pay runs, adjustments, pay setup and commission rules, staff cost, pay rules.
// Every figure is worked out in the database from attendance and paid sales; this page only shows and asks.
import { Suspense, useEffect, useState } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { PageLoader } from '@/components/brand/BrandLoader'
import { ApShell } from '@/components/ap/ApShell'
import { PayRuns } from '@/components/ap/PayRuns'
import { PayAdjustments, type StaffLite } from '@/components/ap/PayAdjustments'
import { PaySetup } from '@/components/ap/PaySetup'
import { PayInsights, PayRules } from '@/components/ap/PayInsights'

function Sections({ tab, run, setRun }: { tab: string; run: string | null; setRun: (id: string | null) => void }) {
  const { ownerId } = useUserContext()
  const [branches, setBranches] = useState<{ id: string; name: string }[]>([])
  const [staff, setStaff] = useState<StaffLite[]>([])
  useEffect(() => {
    const sb = createClient()
    void sb.from('branches').select('id, name').eq('user_id', ownerId).order('name').then(({ data }) => setBranches(data ?? []))
    void sb.from('staff').select('id, name, is_active, branch_ids').eq('user_id', ownerId).order('is_active', { ascending: false }).order('name')
      .then(({ data }) => setStaff((data ?? []) as StaffLite[]))
  }, [ownerId])
  if (tab === 'adjustments') return <PayAdjustments staff={staff} />
  if (tab === 'setup') return <PaySetup staff={staff} />
  if (tab === 'insights') return <PayInsights />
  if (tab === 'rules') return <PayRules />
  return <PayRuns branches={branches} openRun={run} setOpenRun={setRun} />
}

function PayrollModule() {
  const router = useRouter(), pathname = usePathname(), params = useSearchParams()
  const tab = params.get('tab') ?? 'runs'
  const run = params.get('run')
  const set = (next: Record<string, string | null>) => {
    const q = new URLSearchParams(params.toString())
    for (const [k, v] of Object.entries(next)) { if (v === null) q.delete(k); else q.set(k, v) }
    router.replace(`${pathname}${q.toString() ? `?${q}` : ''}`, { scroll: false })
  }
  return (
    <ApShell half="payroll" tab={tab} onTab={(t) => set({ tab: t === 'runs' ? null : t, run: null })}
      tabs={[{ key: 'runs', label: 'Pay runs', perm: 'payroll' }, { key: 'adjustments', label: 'Adjustments', perm: 'payroll' },
             { key: 'setup', label: 'Pay setup', perm: 'payroll' }, { key: 'insights', label: 'Staff cost', perm: 'payroll_reports' },
             { key: 'rules', label: 'Pay rules', perm: 'payroll_comp' }]}>
      <Sections tab={tab} run={run} setRun={(id) => set({ run: id })} />
    </ApShell>
  )
}

export default function PayrollPage() {
  return <Suspense fallback={<PageLoader />}><PayrollModule /></Suspense>
}
