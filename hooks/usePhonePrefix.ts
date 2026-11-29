'use client'

import { useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { regionFor } from '@/lib/region'

// Salon's country dialling code (e.g. "+92"), used to turn local numbers into WhatsApp links
const cache = new Map<string, Promise<string>>()

export function usePhonePrefix(): string {
  const { ownerId } = useUserContext()
  const [prefix, setPrefix] = useState('')
  useEffect(() => {
    if (!ownerId) return
    if (!cache.has(ownerId)) {
      cache.set(ownerId, Promise.resolve(createClient().from('profiles').select('country').eq('id', ownerId).single())
        .then(({ data }) => regionFor(data?.country as string | null).phonePrefix ?? '', () => ''))
    }
    let alive = true
    cache.get(ownerId)!.then((p) => { if (alive) setPrefix(p) })
    return () => { alive = false }
  }, [ownerId])
  return prefix
}
