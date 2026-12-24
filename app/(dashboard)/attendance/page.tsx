'use client'
// Attendance & Payroll → Attendance: today's time clock, timesheets, corrections and attendance rules.
import { Suspense, useEffect, useState } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { PageLoader } from '@/components/brand/BrandLoader'
import { ApShell, useAp } from '@/components/ap/ApShell'
import { AttendanceDay } from '@/components/ap/AttendanceDay'
import { AttendanceHistory } from '@/components/ap/AttendanceHistory'
import { AttendanceCorrections, AttendanceSettings } from '@/components/ap/AttendanceCorrections'

function Sections({ tab, setTab, date, setDate }: { tab: string; setTab: (t: string) => void; date: string | null; setDate: (d: string) => void }) {
  const { ctx } = useAp()
  const { ownerId } = useUserContext()
  const [branches, setBranches] = useState<{ id: string; name: string }[]>([])
  const [, setTick] = useState(0)
  useEffect(() => {
    void createClient().from('branches').select('id, name').eq('user_id', ownerId).order('name').then(({ data }) => setBranches(data ?? []))
  }, [ownerId])
  const day = date ?? ctx.today
  if (tab === 'history') return <AttendanceHistory branches={branches} onOpenDay={(d) => { setDate(d); setTab('day') }} />
  if (tab === 'corrections') return <AttendanceCorrections onChanged={() => setTick((t) => t + 1)} />
  if (tab === 'settings') return <AttendanceSettings />
  return <AttendanceDay date={day} setDate={setDate} branches={branches} />
}

function AttendanceModule() {
  const router = useRouter(), pathname = usePathname(), params = useSearchParams()
  const tab = params.get('tab') ?? 'day'
  const date = params.get('date')
  const set = (next: Record<string, string | null>) => {
    const q = new URLSearchParams(params.toString())
    for (const [k, v] of Object.entries(next)) { if (v === null) q.delete(k); else q.set(k, v) }
    router.replace(`${pathname}?${q.toString()}`, { scroll: false })
  }
  return (
    <ApShell half="attendance" tab={tab} onTab={(t) => set({ tab: t === 'day' ? null : t })}
      tabs={[{ key: 'day', label: 'Today', perm: 'attendance' }, { key: 'history', label: 'Timesheets', perm: 'attendance_reports' },
             { key: 'corrections', label: 'Corrections', perm: 'attendance' }, { key: 'settings', label: 'Rules', perm: 'attendance_settings' }]}>
      <Sections tab={tab} setTab={(t) => set({ tab: t === 'day' ? null : t })} date={date} setDate={(d) => set({ date: d })} />
    </ApShell>
  )
}

export default function AttendancePage() {
  return <Suspense fallback={<PageLoader />}><AttendanceModule /></Suspense>
}
