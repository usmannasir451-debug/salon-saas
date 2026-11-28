'use client'

import { useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'

// One fetch per owner per page load, shared by every component that formats money
const cache = new Map<string, Promise<string | null>>()

function loadCurrency(ownerId: string): Promise<string | null> {
  if (!cache.has(ownerId)) {
    cache.set(
      ownerId,
      Promise.resolve(
        createClient().from('profiles').select('salon_currency').eq('id', ownerId).single(),
      ).then(({ data }) => (data?.salon_currency as string | null) ?? null, () => null),
    )
  }
  return cache.get(ownerId)!
}

/**
 * Formats amounts in the salon's currency using the browser's locale rules
 * (correct symbol, grouping and decimals for any ISO currency).
 */
export function useCurrency() {
  const { ownerId } = useUserContext()
  const [currency, setCurrency] = useState('USD')

  useEffect(() => {
    let alive = true
    loadCurrency(ownerId).then((c) => { if (alive && c) setCurrency(c) })
    return () => { alive = false }
  }, [ownerId])

  function formatAmount(n: number): string {
    const value = Number.isFinite(n) ? n : 0
    try {
      return new Intl.NumberFormat(undefined, { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }).format(value)
    } catch {
      return `${currency} ${value.toLocaleString()}`
    }
  }

  return { currency, formatAmount }
}
