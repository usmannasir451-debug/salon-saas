'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Loader2, Plus, Trash2, Layers } from 'lucide-react'
import { useConfirm } from '@/components/ConfirmProvider'

type Level = { id: string; name: string; sort: number }
type Svc = { id: string; name: string; price: number }

/**
 * Optional "price by stylist level" setup: levels (Junior, Senior…), and a price per level
 * for each service. Blank = the service's normal price. Staff get a level on the Staff page.
 */
export function LevelPricingPanel({ ownerId, isOwner, services, money, currency }: {
  ownerId: string; isOwner: boolean; services: Svc[]; money: (n: number) => string; currency: string
}) {
  const askConfirm = useConfirm()
  const [ready, setReady] = useState<'loading' | 'missing' | 'ok'>('loading')
  const [enabled, setEnabled] = useState(false)
  const [levels, setLevels] = useState<Level[]>([])
  const [prices, setPrices] = useState<Record<string, string>>({})   // `${service}:${level}` → text
  const [saved, setSaved] = useState<Record<string, string>>({})
  const [newLevel, setNewLevel] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const sb = createClient()
    const [p, l, lp] = await Promise.all([
      sb.from('profiles').select('level_pricing_enabled').eq('id', ownerId).single(),
      sb.from('staff_levels').select('id, name, sort').eq('owner_id', ownerId).order('sort'),
      sb.from('service_level_prices').select('service_id, level_id, price').eq('owner_id', ownerId),
    ])
    if (p.error || l.error || lp.error) { setReady('missing'); return }
    setEnabled(!!p.data?.level_pricing_enabled)
    setLevels(l.data ?? [])
    const map: Record<string, string> = {}
    for (const r of (lp.data ?? []) as { service_id: string; level_id: string; price: number }[]) map[`${r.service_id}:${r.level_id}`] = String(Number(r.price))
    setPrices(map); setSaved(map); setReady('ok')
  }, [ownerId])

  useEffect(() => { void load() }, [load])

  async function toggle() {
    if (!isOwner) return
    const next = !enabled
    if (next && levels.length === 0) { toast.info('Add your levels first (e.g. Junior, Senior)'); }
    const { error } = await createClient().from('profiles').update({ level_pricing_enabled: next }).eq('id', ownerId)
    if (error) { toast.error(error.message); return }
    setEnabled(next)
    toast.success(next ? 'Level pricing is on' : 'Level pricing is off — everyone uses normal prices')
  }

  async function addLevel() {
    const name = newLevel.trim()
    if (!name) return
    const { data, error } = await createClient().from('staff_levels').insert({ owner_id: ownerId, name, sort: levels.length }).select('id, name, sort').single()
    if (error) { toast.error(/staff_levels_owner_name|duplicate/.test(error.message) ? 'You already have a level with that name' : error.message); return }
    setLevels((l) => [...l, data as Level]); setNewLevel('')
  }

  async function renameLevel(l: Level, name: string) {
    if (!name.trim() || name.trim() === l.name) return
    const { error } = await createClient().from('staff_levels').update({ name: name.trim() }).eq('id', l.id)
    if (error) { toast.error(error.message); return }
    setLevels((ls) => ls.map((x) => (x.id === l.id ? { ...x, name: name.trim() } : x)))
  }

  async function removeLevel(l: Level) {
    if (!(await askConfirm({ title: `Remove the “${l.name}” level?`, body: 'Its prices are deleted and staff on this level go back to normal prices.', confirmLabel: 'Remove', danger: true }))) return
    const { error } = await createClient().from('staff_levels').delete().eq('id', l.id)
    if (error) { toast.error(error.message); return }
    setLevels((ls) => ls.filter((x) => x.id !== l.id))
  }

  async function savePrices() {
    const upserts: { service_id: string; level_id: string; owner_id: string; price: number }[] = []
    const deletes: { service_id: string; level_id: string }[] = []
    for (const s of services) for (const l of levels) {
      const k = `${s.id}:${l.id}`, v = (prices[k] ?? '').trim()
      if (v === (saved[k] ?? '')) continue
      if (v === '') deletes.push({ service_id: s.id, level_id: l.id })
      else {
        const n = Number(v)
        if (!Number.isFinite(n) || n < 0) { toast.error(`Check the price for ${s.name} · ${l.name}`); return }
        upserts.push({ service_id: s.id, level_id: l.id, owner_id: ownerId, price: n })
      }
    }
    if (!upserts.length && !deletes.length) { toast.info('No changes'); return }
    setBusy(true)
    const sb = createClient()
    const results = await Promise.all([
      upserts.length ? sb.from('service_level_prices').upsert(upserts, { onConflict: 'service_id,level_id' }) : Promise.resolve({ error: null }),
      ...deletes.map((d) => sb.from('service_level_prices').delete().eq('service_id', d.service_id).eq('level_id', d.level_id)),
    ])
    setBusy(false)
    const err = results.find((r) => r.error)?.error
    if (err) { toast.error(err.message); return }
    setSaved({ ...prices })
    toast.success('Level prices saved')
  }

  if (ready === 'loading') return <div className="flex h-40 items-center justify-center"><Loader2 className="size-5 animate-spin text-primary" /></div>
  if (ready === 'missing') return <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">Run the 20261130 database update in Supabase to use stylist levels.</div>

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-gray-100 bg-card p-4">
        <div className="max-w-xl">
          <p className="flex items-center gap-2 font-semibold text-gray-900"><Layers className="size-4 text-primary" /> Price by stylist level</p>
          <p className="mt-1 text-sm text-gray-500">Optional. Charge more when a senior stylist does the service (e.g. Junior {money(100)}, Senior {money(200)}). Clients see each stylist’s price when they book, and checkout uses the right price automatically. Leave it off if everyone charges the same.</p>
        </div>
        <button type="button" onClick={toggle} disabled={!isOwner} title={isOwner ? undefined : 'Only the owner can turn this on or off'}
          className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${enabled ? 'bg-primary' : 'bg-gray-300'} disabled:opacity-60`} aria-pressed={enabled} aria-label="Price by stylist level">
          <span className={`absolute top-0.5 size-5 rounded-full bg-white shadow transition-all ${enabled ? 'left-[22px]' : 'left-0.5'}`} />
        </button>
      </div>

      <div className="rounded-2xl border border-gray-100 bg-card p-4">
        <p className="text-sm font-semibold text-gray-900">Levels</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {levels.map((l) => (
            <div key={l.id} className="flex items-center gap-1 rounded-lg border border-gray-200 pl-1">
              <input defaultValue={l.name} onBlur={(e) => renameLevel(l, e.target.value)} className="h-8 w-28 bg-transparent px-1 text-sm outline-none" maxLength={40} />
              <button type="button" onClick={() => removeLevel(l)} className="p-1.5 text-gray-400 hover:text-red-500" aria-label={`Remove ${l.name}`}><Trash2 className="size-3.5" /></button>
            </div>
          ))}
          <div className="flex items-center gap-1">
            <Input value={newLevel} onChange={(e) => setNewLevel(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void addLevel() } }}
              placeholder={levels.length ? 'Add level' : 'e.g. Junior'} className="h-8 w-32" maxLength={40} />
            <Button type="button" size="sm" variant="outline" onClick={addLevel} className="h-8 gap-1"><Plus className="size-3.5" /> Add</Button>
          </div>
        </div>
        <p className="mt-2 text-xs text-gray-500">Give each stylist their level on the <Link href="/staff" className="text-primary hover:underline">Staff</Link> page.</p>
      </div>

      {levels.length > 0 && services.length > 0 && (
        <div className="overflow-x-auto rounded-2xl border border-gray-100 bg-card">
          <table className="w-full min-w-[480px] text-sm">
            <thead>
              <tr className="border-b border-gray-100 text-left text-xs text-gray-500">
                <th className="px-4 py-2.5 font-medium">Service</th>
                <th className="px-2 py-2.5 font-medium">Normal price</th>
                {levels.map((l) => <th key={l.id} className="px-2 py-2.5 font-medium">{l.name}</th>)}
              </tr>
            </thead>
            <tbody>
              {services.map((s) => (
                <tr key={s.id} className="border-b border-gray-50 last:border-0">
                  <td className="px-4 py-2 font-medium text-gray-800">{s.name}</td>
                  <td className="px-2 py-2 text-gray-500 tabular-nums">{money(Number(s.price))}</td>
                  {levels.map((l) => {
                    const k = `${s.id}:${l.id}`
                    return (
                      <td key={l.id} className="px-2 py-1.5">
                        <div className="relative w-28">
                          <Input type="number" min="0" step="0.01" inputMode="decimal" value={prices[k] ?? ''} placeholder={String(Number(s.price))}
                            onChange={(e) => setPrices((p) => ({ ...p, [k]: e.target.value }))} className="h-8 pr-11 text-sm" />
                          <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-gray-400">{currency}</span>
                        </div>
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex items-center justify-between gap-2 border-t border-gray-100 px-4 py-3">
            <p className="text-xs text-gray-500">Blank = normal price for that level.</p>
            <Button size="sm" onClick={savePrices} disabled={busy}>{busy && <Loader2 className="mr-1 size-4 animate-spin" />}Save prices</Button>
          </div>
        </div>
      )}
    </div>
  )
}
