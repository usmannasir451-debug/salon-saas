'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Check, FlaskConical, Loader2, X } from 'lucide-react'
import { useConfirm } from '@/components/ConfirmProvider'

type Step = { key: string; label: string; hint: string; href: string; done: boolean }

/**
 * Owner's "get set up" list (until every step is done or it's dismissed), plus optional sample data
 * so a new salon can try the calendar, checkout and reports straight away.
 */
export function SetupChecklist({ ownerId, onDataChanged }: { ownerId: string; onDataChanged?: () => void }) {
  const askConfirm = useConfirm()
  const [steps, setSteps] = useState<Step[] | null>(null)
  const [demo, setDemo] = useState<boolean | null>(null)   // null = demo data not available (database not updated)
  const [busy, setBusy] = useState(false)
  const [hidden, setHidden] = useState(true)
  const key = `sf-setup-dismissed-${ownerId}`

  const load = useCallback(async () => {
    const sb = createClient()
    const count = (q: PromiseLike<{ count: number | null }>) => Promise.resolve(q).then((r) => r.count ?? 0)
    const [demoRows, svc, staff, hours, appts, prof] = await Promise.all([
      sb.from('demo_records').select('row_id, tbl').eq('owner_id', ownerId),
      sb.from('services').select('id').eq('user_id', ownerId),
      sb.from('staff').select('id').eq('user_id', ownerId).eq('is_active', true),
      count(sb.from('business_hours').select('weekday', { count: 'exact', head: true }).eq('owner_id', ownerId)),
      sb.from('appointments').select('id').eq('user_id', ownerId).limit(200),
      sb.from('profiles').select('salon_logo_url, booking_enabled').eq('id', ownerId).single(),
    ])
    const demoIds = new Set(((demoRows.error ? [] : demoRows.data) ?? []).map((r: { row_id: string }) => r.row_id))
    setDemo(demoRows.error ? null : demoIds.size > 0)
    const real = (rows: { id: string }[] | null) => (rows ?? []).filter((r) => !demoIds.has(r.id)).length
    setSteps([
      { key: 'services', label: 'Add your services', hint: 'Prices and how long each takes', href: '/services', done: real(svc.data) > 0 },
      { key: 'staff', label: 'Add your team', hint: 'Who takes appointments', href: '/staff', done: real(staff.data) > 0 },
      { key: 'hours', label: 'Set your opening hours', hint: 'Used for online booking', href: '/settings/booking', done: hours > 0 },
      { key: 'logo', label: 'Add your logo', hint: 'Shown on your booking page and client emails', href: '/settings', done: !!prof.data?.salon_logo_url },
      { key: 'booking', label: 'Turn on online booking', hint: 'Share your link on Instagram and WhatsApp', href: '/settings/booking', done: !!prof.data?.booking_enabled },
      { key: 'first', label: 'Book your first client', hint: 'From the calendar or the booking page', href: '/calendar', done: real(appts.data) > 0 },
    ])
  }, [ownerId])

  useEffect(() => {
    try { setHidden(localStorage.getItem(key) === '1') } catch { setHidden(false) }
    void load()
  }, [key, load])

  async function toggleDemo() {
    if (demo && !(await askConfirm({ title: 'Remove all sample data?', body: 'Your own services, team, clients and bookings are not touched.', confirmLabel: 'Remove sample data', danger: true }))) return
    setBusy(true)
    const { error } = await createClient().rpc(demo ? 'demo_data_clear' : 'demo_data_load')
    setBusy(false)
    if (error) { toast.error(error.message.includes('DEMO_ALREADY_LOADED') ? 'Sample data is already loaded' : error.message); return }
    toast.success(demo ? 'Sample data removed' : 'Sample data added — have a look at the calendar, checkout and reports')
    await load()
    onDataChanged?.()
  }

  if (!steps) return null
  const done = steps.filter((s) => s.done).length
  const allDone = done === steps.length

  // sample data stays visible as a banner even after the checklist is finished or dismissed
  if ((hidden || allDone) && !demo) return null
  if (hidden || allDone) {
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-violet-200 bg-violet-50 px-4 py-3 text-sm text-violet-900">
        <FlaskConical className="size-4 shrink-0" />
        <span className="flex-1">Sample data is on — entries marked “(demo)” are examples.</span>
        <Button size="sm" variant="outline" onClick={toggleDemo} disabled={busy} className="h-8">{busy && <Loader2 className="mr-1 size-3.5 animate-spin" />}Remove sample data</Button>
      </div>
    )
  }

  return (
    <section className="rounded-2xl bg-card p-5 shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-base font-semibold text-gray-900">Get your salon ready</p>
          <p className="text-sm text-gray-500">{done} of {steps.length} done</p>
        </div>
        <div className="flex items-center gap-2">
          {demo !== null && (
            <Button size="sm" variant="outline" onClick={toggleDemo} disabled={busy} className="h-8 gap-1.5">
              {busy ? <Loader2 className="size-3.5 animate-spin" /> : <FlaskConical className="size-3.5" />}{demo ? 'Remove sample data' : 'Try with sample data'}
            </Button>
          )}
          <button type="button" aria-label="Hide setup list" className="rounded-md p-1.5 text-gray-400 hover:bg-gray-100"
            onClick={() => { try { localStorage.setItem(key, '1') } catch { /* private mode */ } setHidden(true) }}><X className="size-4" /></button>
        </div>
      </div>
      <div className="mt-3 h-1.5 rounded-full bg-gray-100"><div className="h-full rounded-full bg-primary transition-all" style={{ width: `${(done / steps.length) * 100}%` }} /></div>
      <ul className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {steps.map((s) => (
          <li key={s.key}>
            <Link href={s.href} className={`flex items-start gap-3 rounded-xl border p-3 transition-colors ${s.done ? 'border-transparent bg-gray-50 dark:bg-white/5' : 'border-gray-200 hover:border-primary/40'}`}>
              <span className={`mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full ${s.done ? 'bg-emerald-500 text-white' : 'border-2 border-gray-300'}`}>{s.done && <Check className="size-3" />}</span>
              <span><span className={`block text-sm font-medium ${s.done ? 'text-gray-400 line-through' : 'text-gray-900'}`}>{s.label}</span><span className="block text-xs text-gray-500">{s.hint}</span></span>
            </Link>
          </li>
        ))}
      </ul>
      {demo && <p className="mt-3 text-xs text-gray-500">Sample data is on. Entries marked “(demo)” are examples; removing them never touches your own data.</p>}
    </section>
  )
}
