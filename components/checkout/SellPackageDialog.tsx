'use client'

import { useEffect, useRef, useState } from 'react'
import { Loader2, Package, Crown } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { taxOn } from '@/lib/checkout/tax'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'

/** A package or membership in the checkout cart. Tax is charged once, here, at the service tax rate. */
export type CartPackage = { key: string; kind: 'package' | 'membership'; id: string; name: string; price: number; tax: number; detail: string }

type Svc = { id: string; name: string }
type Pkg = { id: string; name: string; price: number; validity_days: number | null; services_included: { service_id: string; quantity: number }[] | null }
type Plan = { id: string; name: string; price: number; type: string; billing_period: string; discount_percentage: number | null; services_included: { service_id: string; quantity_per_period: number }[] | null }

const PERIOD: Record<string, string> = { monthly: 'month', quarterly: 'quarter', yearly: 'year' }

export function SellPackageDialog({ open, onOpenChange, ownerId, serviceRate, taxInclusive = false, money, onAdd }: {
  open: boolean; onOpenChange: (o: boolean) => void; ownerId: string; serviceRate: number; taxInclusive?: boolean; money: (n: number) => string
  onAdd: (item: CartPackage) => void
}) {
  const [loading, setLoading] = useState(false)
  const [pkgs, setPkgs] = useState<Pkg[]>([])
  const [plans, setPlans] = useState<Plan[]>([])
  const [svcNames, setSvcNames] = useState<Map<string, string>>(new Map())
  const seq = useRef(0)

  useEffect(() => {
    if (!open || !ownerId) return
    let off = false
    setLoading(true)
    const sb = createClient()
    void Promise.all([
      sb.from('packages').select('id, name, price, validity_days, services_included').eq('owner_id', ownerId).eq('is_active', true).order('name'),
      sb.from('membership_plans').select('id, name, price, type, billing_period, discount_percentage, services_included').eq('owner_id', ownerId).eq('is_active', true).neq('type', 'balance_based').order('name'),
      sb.from('services').select('id, name').eq('user_id', ownerId),
    ]).then(([p, m, s]) => {
      if (off) return
      setPkgs((p.data ?? []) as Pkg[]); setPlans((m.data ?? []) as Plan[])
      setSvcNames(new Map(((s.data ?? []) as Svc[]).map((x) => [x.id, x.name])))
      setLoading(false)
    })
    return () => { off = true }
  }, [open, ownerId])

  const incl = (list: { service_id: string; quantity?: number; quantity_per_period?: number }[] | null) =>
    (list ?? []).map((x) => `${x.quantity ?? x.quantity_per_period ?? 1}× ${svcNames.get(x.service_id) ?? 'service'}`).join(', ')

  function add(item: Omit<CartPackage, 'key' | 'tax'>) {
    onAdd({ ...item, key: `${item.kind}:${item.id}:${++seq.current}`, tax: taxOn(item.price, serviceRate, taxInclusive) })
    onOpenChange(false)
  }

  const tile = 'w-full rounded-xl border border-gray-200 p-3 text-left transition-colors hover:border-primary/40 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-primary/15'

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader><DialogTitle>Sell a package or membership</DialogTitle></DialogHeader>
        <p className="text-sm text-gray-500">
          It starts for this order’s client once paid.{serviceRate > 0 ? ` ${taxInclusive ? `The price includes tax (${serviceRate}%)` : `Service tax (${serviceRate}%) is added now`}; services used from it later aren’t taxed again.` : ''}
        </p>
        {loading ? <div className="flex justify-center py-10"><Loader2 className="size-5 animate-spin text-primary" /></div> : (
          <div className="space-y-4">
            {pkgs.length > 0 && (
              <section>
                <h3 className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-gray-900"><Package className="size-4 text-primary" /> Packages</h3>
                <div className="space-y-2">
                  {pkgs.map((p) => (
                    <button key={p.id} type="button" className={tile}
                      onClick={() => add({ kind: 'package', id: p.id, name: p.name, price: Number(p.price), detail: [incl(p.services_included), p.validity_days ? `valid ${p.validity_days} days` : ''].filter(Boolean).join(' · ') })}>
                      <span className="flex items-baseline justify-between gap-3">
                        <span className="font-medium text-gray-900">{p.name}</span>
                        <span className="shrink-0 font-semibold text-gray-900">{money(Number(p.price))}</span>
                      </span>
                      <span className="mt-0.5 block text-xs text-gray-500">{incl(p.services_included) || 'No services listed'}{p.validity_days ? ` · valid ${p.validity_days} days` : ''}</span>
                    </button>
                  ))}
                </div>
              </section>
            )}
            {plans.length > 0 && (
              <section>
                <h3 className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-gray-900"><Crown className="size-4 text-primary" /> Memberships</h3>
                <div className="space-y-2">
                  {plans.map((p) => {
                    const what = p.type === 'service_based' ? incl(p.services_included) : `${Number(p.discount_percentage ?? 0)}% off services`
                    return (
                      <button key={p.id} type="button" className={tile}
                        onClick={() => add({ kind: 'membership', id: p.id, name: p.name, price: Number(p.price), detail: `${what} · per ${PERIOD[p.billing_period] ?? 'month'}` })}>
                        <span className="flex items-baseline justify-between gap-3">
                          <span className="font-medium text-gray-900">{p.name}</span>
                          <span className="shrink-0 font-semibold text-gray-900">{money(Number(p.price))}<span className="text-xs font-normal text-gray-500">/{PERIOD[p.billing_period] ?? 'month'}</span></span>
                        </span>
                        <span className="mt-0.5 block text-xs text-gray-500">{what} · first {PERIOD[p.billing_period] ?? 'month'} paid now</span>
                      </button>
                    )
                  })}
                </div>
              </section>
            )}
            {pkgs.length === 0 && plans.length === 0 && (
              <p className="rounded-xl bg-gray-50 p-6 text-center text-sm text-gray-500">No packages or memberships yet. Create them in Memberships.</p>
            )}
            <p className="text-xs text-gray-400">Prepaid-credit memberships are sold from Memberships, like a wallet top-up.</p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
