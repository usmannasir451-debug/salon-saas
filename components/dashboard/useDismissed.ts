'use client'

import { useCallback, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'

/**
 * Dashboard notices this login has closed. Stored in the database (dismissed_notices) so a closed
 * notice stays closed on every device; before the 21 Dec update it falls back to this browser.
 * A key includes what the notice is about (month, which products), so it returns when that changes.
 */
export function useDismissed(ownerId: string | null | undefined) {
  const [keys, setKeys] = useState<Set<string>>(new Set())
  const [local, setLocal] = useState(false)
  const storeKey = `sf.dismissed.${ownerId ?? ''}`

  useEffect(() => {
    if (!ownerId) return
    let alive = true
    createClient().from('dismissed_notices').select('key').eq('owner_id', ownerId).then(({ data, error }) => {
      if (!alive) return
      if (error) {
        setLocal(true)
        try { setKeys(new Set(JSON.parse(localStorage.getItem(storeKey) ?? '[]') as string[])) } catch { /* ignore */ }
        return
      }
      setKeys(new Set(((data ?? []) as { key: string }[]).map((r) => r.key)))
    })
    return () => { alive = false }
  }, [ownerId, storeKey])

  const dismiss = useCallback(async (key: string) => {
    setKeys((k) => new Set(k).add(key))
    if (!ownerId) return
    if (local) {
      try {
        const cur = new Set(JSON.parse(localStorage.getItem(storeKey) ?? '[]') as string[]); cur.add(key)
        localStorage.setItem(storeKey, JSON.stringify([...cur].slice(-100)))
      } catch { /* private mode: closes until refresh */ }
      return
    }
    const sb = createClient()
    const { data } = await sb.auth.getUser()
    if (!data.user) return
    await sb.from('dismissed_notices').upsert({ user_id: data.user.id, owner_id: ownerId, key }, { onConflict: 'user_id,owner_id,key', ignoreDuplicates: true })
  }, [ownerId, local, storeKey])

  return { isDismissed: (key: string) => keys.has(key), dismiss }
}

/** Short stable fingerprint of a list (which items a notice is about). */
export function listKey(ids: string[]): string {
  let h = 2166136261
  for (const ch of [...ids].sort().join('|')) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) }
  return (h >>> 0).toString(36)
}
