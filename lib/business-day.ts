'use client'

// The salon's business day ("today" for sales and reports). A salon open until 3 AM is still on
// the evening's business day at 1 AM; the database works this out (public.business_today).
import { useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'

const localToday = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const cache = new Map<string, { at: number; day: string }>()

/** Today's business date (YYYY-MM-DD) for the salon or one branch; the device's date until the database answers. */
export function useBusinessToday(branchId?: string | null): string {
  const key = branchId ?? 'salon'
  const [day, setDay] = useState(() => cache.get(key)?.day ?? localToday())
  useEffect(() => {
    const hit = cache.get(key)
    if (hit && Date.now() - hit.at < 5 * 60_000) { setDay(hit.day); return }
    let alive = true
    void createClient().rpc('business_today', { p_branch: branchId ?? null }).then(({ data, error }) => {
      if (!alive || error || typeof data !== 'string') return
      cache.set(key, { at: Date.now(), day: data })
      setDay(data)
    })
    return () => { alive = false }
  }, [key, branchId])
  return day
}

/** Choices for "Business day ends at": midnight, then every half hour until 6 AM. Values are 'HH:MM'. */
export const DAY_END_CHOICES: { value: string; label: string }[] = Array.from({ length: 13 }, (_, i) => {
  const h = Math.floor(i / 2), m = i % 2 ? 30 : 0
  const value = `${String(h).padStart(2, '0')}:${m ? '30' : '00'}`
  const label = i === 0 ? 'Midnight (12:00 AM)' : `${h === 0 ? 12 : h}:${m ? '30' : '00'} AM`
  return { value, label }
})

/** 'HH:MM[:SS]' → the label used in settings; unknown values are shown as they are. */
export function dayEndLabel(v: string | null | undefined): string {
  const hhmm = (v ?? '00:00').slice(0, 5)
  return DAY_END_CHOICES.find((c) => c.value === hhmm)?.label ?? hhmm
}
