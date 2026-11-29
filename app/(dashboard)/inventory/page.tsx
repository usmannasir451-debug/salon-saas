'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { formatDistanceToNow } from 'date-fns'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { useCurrency } from '@/hooks/useCurrency'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  AlertTriangle, ArrowDownToLine, Boxes, ClipboardCheck, History, Link2, Loader2, Minus, Package, PackageX, Pencil,
  Plus, Scissors, Search, Trash2, Wallet, X, Zap, Trash,
} from 'lucide-react'

type Item = {
  id: string; name: string; category: string; quantity: number; unit: string
  reorder_level: number; cost_price: number; supplier: string | null
  selling_price: number | null; sell_in_pos: boolean
}
type Movement = {
  id: string; item_id: string; adjustment: number; reason: string; adjusted_by: string | null
  kind: string | null; quantity_after: number | null; created_at: string
}
type Usage = { service_id: string; item_id: string; quantity: number }
type Svc = { id: string; name: string }
type MoveKind = 'received' | 'used' | 'damaged' | 'count'

const PRESET_CATEGORIES = [
  { value: 'hair_products', label: 'Hair products' },
  { value: 'skin_products', label: 'Skin products' },
  { value: 'tools', label: 'Tools' },
  { value: 'equipment', label: 'Equipment' },
  { value: 'consumables', label: 'Consumables' },
]
const UNITS = ['pcs', 'bottle', 'tube', 'ml', 'g', 'kg', 'L', 'box', 'pack', 'pair', 'set']

const KIND_META: Record<string, { label: string; icon: React.ElementType; tint: string }> = {
  received: { label: 'Received', icon: ArrowDownToLine, tint: 'bg-[#d3eedb] text-[#14532f]' },
  used: { label: 'Used', icon: Minus, tint: 'bg-[#e0daf8] text-[#3c3591]' },
  service: { label: 'Used in service', icon: Zap, tint: 'bg-[#e0daf8] text-[#3c3591]' },
  sold: { label: 'Sold', icon: Wallet, tint: 'bg-[#d6e5f9] text-[#1f3d6b]' },
  damaged: { label: 'Damaged / expired', icon: Trash, tint: 'bg-[#fde2e2] text-[#b42318]' },
  count: { label: 'Stock count', icon: ClipboardCheck, tint: 'bg-[#f5ebbd] text-[#5c4500]' },
}

const selectCls = 'h-9 w-full rounded-[10px] border border-input bg-card px-2.5 text-sm shadow-[0_1px_2px_rgb(23_22_58/0.04)] outline-none focus-visible:ring-4 focus-visible:ring-[#6a5fc9]/15'

function qtyText(n: number) {
  return Number.isInteger(Number(n)) ? String(Number(n)) : Number(n).toFixed(2).replace(/0+$/, '').replace(/\.$/, '')
}

export default function InventoryPage() {
  const { ownerId, role, isOwner } = useUserContext()
  const { formatAmount } = useCurrency()
  const canManage = isOwner || role === 'manager' || role === 'regional_manager'

  const [items, setItems] = useState<Item[]>([])
  const [moves, setMoves] = useState<Movement[]>([])
  const [usage, setUsage] = useState<Usage[]>([])
  const [services, setServices] = useState<Svc[]>([])
  const [customCats, setCustomCats] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [tab, setTab] = useState<'products' | 'history'>('products')
  const [q, setQ] = useState('')
  const [cat, setCat] = useState('')
  const [lowOnly, setLowOnly] = useState(false)
  const [historyItem, setHistoryItem] = useState('')

  const [editing, setEditing] = useState<Item | 'new' | null>(null)
  const [moving, setMoving] = useState<{ item: Item; kind: MoveKind } | null>(null)

  const load = useCallback(async () => {
    const supabase = createClient()
    const [i, m, u, s, c] = await Promise.all([
      supabase.from('inventory_items').select('id, name, category, quantity, unit, reorder_level, cost_price, supplier, selling_price, sell_in_pos').eq('user_id', ownerId).order('name'),
      supabase.from('stock_adjustments').select('id, item_id, adjustment, reason, adjusted_by, kind, quantity_after, created_at').eq('user_id', ownerId).order('created_at', { ascending: false }).limit(300),
      supabase.from('service_products').select('service_id, item_id, quantity').eq('owner_id', ownerId),
      supabase.from('services').select('id, name').eq('user_id', ownerId).order('name'),
      supabase.from('custom_inventory_categories').select('name').eq('user_id', ownerId).order('name'),
    ])
    setItems(((i.data ?? []) as Item[]).map((x) => ({ ...x, quantity: Number(x.quantity ?? 0), reorder_level: Number(x.reorder_level ?? 0), cost_price: Number(x.cost_price ?? 0) })))
    setMoves((m.data ?? []) as Movement[])
    setUsage(((u.data ?? []) as Usage[]).map((x) => ({ ...x, quantity: Number(x.quantity) })))
    setServices((s.data ?? []) as Svc[])
    setCustomCats(((c.data ?? []) as { name: string }[]).map((x) => x.name))
    setLoading(false)
  }, [ownerId])

  useEffect(() => { void load() }, [load])

  const catLabel = useMemo(() => {
    const m: Record<string, string> = Object.fromEntries(PRESET_CATEGORIES.map((c) => [c.value, c.label]))
    customCats.forEach((c) => { m[c] = c })
    return m
  }, [customCats])
  const svcName = useMemo(() => Object.fromEntries(services.map((s) => [s.id, s.name])), [services])
  const itemName = useMemo(() => Object.fromEntries(items.map((s) => [s.id, s.name])), [items])

  const status = (it: Item): 'out' | 'low' | 'ok' => it.quantity <= 0 ? 'out' : it.quantity <= it.reorder_level ? 'low' : 'ok'
  const stats = useMemo(() => ({
    total: items.length,
    low: items.filter((i) => status(i) === 'low').length,
    out: items.filter((i) => status(i) === 'out').length,
    value: items.reduce((t, i) => t + Math.max(0, i.quantity) * i.cost_price, 0),
    linked: new Set(usage.map((u) => u.item_id)).size,
  }), [items, usage])

  const visible = useMemo(() => {
    const term = q.trim().toLowerCase()
    return items.filter((i) =>
      (!term || i.name.toLowerCase().includes(term) || (i.supplier ?? '').toLowerCase().includes(term)) &&
      (!cat || i.category === cat) &&
      (!lowOnly || status(i) !== 'ok'))
  }, [items, q, cat, lowOnly])

  const needRestock = items.filter((i) => status(i) !== 'ok')

  async function remove(it: Item) {
    if (!window.confirm(`Delete ${it.name}? Its stock history is kept, but it will no longer be deducted by services.`)) return
    const { error } = await createClient().from('inventory_items').delete().eq('id', it.id)
    if (error) { toast.error(error.message); return }
    toast.success('Product deleted')
    void load()
  }

  return (
    <div className="mx-auto max-w-7xl space-y-6 p-4 sm:p-6 lg:p-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-gray-900"><Package className="h-6 w-6 text-primary" /> Inventory</h1>
          <p className="mt-0.5 max-w-2xl text-sm text-gray-500">One stock list for everything you use and sell. Stock goes down automatically when a linked service or a product is checked out; deliveries are recorded in Expenses and count as cost in Profit &amp; loss only when used or sold.</p>
        </div>
        {canManage && <Button onClick={() => setEditing('new')} className="gap-1.5"><Plus className="size-4" /> Add product</Button>}
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          { label: 'Products', value: String(stats.total), icon: Boxes, hint: `${stats.linked} linked to services` },
          { label: 'Running low', value: String(stats.low), icon: AlertTriangle, hint: 'At or below reorder level', warn: stats.low > 0 },
          { label: 'Out of stock', value: String(stats.out), icon: PackageX, hint: 'Reorder now', danger: stats.out > 0 },
          { label: 'Stock value', value: formatAmount(stats.value), icon: Wallet, hint: 'At cost price' },
        ].map((k) => (
          <div key={k.label} className="rounded-2xl bg-card p-4 shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
            <div className="flex items-center justify-between">
              <p className="text-[12px] font-medium tracking-wide text-gray-500 uppercase">{k.label}</p>
              <span className={`flex size-8 items-center justify-center rounded-xl ${k.danger ? 'bg-[#fde2e2] text-[#b42318]' : k.warn ? 'bg-[#fce1cf] text-[#9a4a12]' : 'bg-gradient-to-br from-[#efeefb] to-[#fbe9f2] text-[#3c3591] dark:from-white/5 dark:to-white/5 dark:text-[#cfcbf2]'}`}><k.icon className="size-4" /></span>
            </div>
            <p className="mt-1.5 text-2xl font-bold tracking-tight text-gray-900 tabular-nums">{loading ? '—' : k.value}</p>
            <p className="mt-0.5 text-[12px] text-gray-500">{k.hint}</p>
          </div>
        ))}
      </div>

      {/* Restock list */}
      {!loading && needRestock.length > 0 && (
        <div className="rounded-2xl border border-[#f6d7c2] bg-[#fff7f1] p-4 dark:border-white/10 dark:bg-white/5">
          <p className="flex items-center gap-2 text-sm font-semibold text-[#9a4a12]"><AlertTriangle className="size-4" /> {needRestock.length} {needRestock.length === 1 ? 'product needs' : 'products need'} restocking</p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {needRestock.slice(0, 8).map((i) => (
              <span key={i.id} className="inline-flex items-center gap-2 rounded-full bg-white py-1 pr-1 pl-3 text-[13px] ring-1 ring-[#f6d7c2] dark:bg-white/5 dark:ring-white/10">
                <span className="font-medium text-gray-900">{i.name}</span>
                <span className={status(i) === 'out' ? 'text-[#b42318]' : 'text-[#9a4a12]'}>{qtyText(i.quantity)} {i.unit}</span>
                {canManage && <button onClick={() => setMoving({ item: i, kind: 'received' })} className="rounded-full bg-[#1f1d4f] px-2.5 py-0.5 text-[12px] font-medium text-white hover:bg-[#2b2867]">Receive</button>}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Tabs */}
      <div className="flex items-center gap-1 rounded-[11px] bg-[#ecebf3] p-[3px] text-sm sm:w-fit dark:bg-muted">
        {([['products', 'Products', Boxes], ['history', 'Stock history', History]] as const).map(([k, l, I]) => (
          <button key={k} onClick={() => setTab(k)} className={`flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-[8px] px-3.5 py-1.5 font-medium transition ${tab === k ? 'bg-card text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-900'}`}><I className="size-4" /> {l}</button>
        ))}
      </div>

      {tab === 'products' ? (
        <div className="overflow-hidden rounded-2xl bg-card shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
          <div className="flex flex-wrap items-center gap-2 border-b border-[#efeef5] p-3 dark:border-white/8">
            <div className="relative min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-gray-400" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search products or suppliers…" className="pl-9" />
            </div>
            <select value={cat} onChange={(e) => setCat(e.target.value)} className={`${selectCls.replace('w-full ', '')} w-auto min-w-[160px]`} aria-label="Category">
              <option value="">All categories</option>
              {Object.entries(catLabel).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <label className="flex h-9 cursor-pointer items-center gap-2 rounded-[10px] border border-input bg-card px-3 text-sm">
              <input type="checkbox" checked={lowOnly} onChange={(e) => setLowOnly(e.target.checked)} className="size-4" /> Needs restock
            </label>
          </div>

          {loading ? (
            <div className="space-y-2 p-4">{Array.from({ length: 5 }).map((_, i) => <div key={i} className="sf-skeleton h-12" />)}</div>
          ) : visible.length === 0 ? (
            <div className="flex flex-col items-center px-6 py-16 text-center">
              <span className="flex size-12 items-center justify-center rounded-2xl bg-gradient-to-br from-[#efeefb] to-[#fbe9f2] text-[#3c3591]"><Package className="size-5" /></span>
              <p className="mt-3 font-semibold text-gray-900">{items.length ? 'No products match' : 'No products yet'}</p>
              <p className="mt-1 max-w-sm text-sm text-gray-500">{items.length ? 'Try another search or category.' : 'Add the products you use or sell — colour, developer, shampoo, gel polish — and set a reorder level for each.'}</p>
              {!items.length && canManage && <Button className="mt-4 gap-1.5" onClick={() => setEditing('new')}><Plus className="size-4" /> Add your first product</Button>}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[860px] text-sm">
                <thead className="border-b border-[#efeef5] bg-[#faf9fd] dark:border-white/8 dark:bg-white/3">
                  <tr className="text-left">
                    <th className="px-4 py-2.5">Product</th>
                    <th className="px-3 py-2.5">In stock</th>
                    <th className="px-3 py-2.5 text-right">Reorder at</th>
                    <th className="px-3 py-2.5 text-right">Cost / unit</th>
                    <th className="px-3 py-2.5 text-right">Sells for</th>
                    <th className="px-3 py-2.5 text-right">Value</th>
                    <th className="px-3 py-2.5">Used in</th>
                    <th className="px-3 py-2.5" />
                  </tr>
                </thead>
                <tbody>
                  {visible.map((it) => {
                    const st = status(it)
                    const used = usage.filter((u) => u.item_id === it.id)
                    return (
                      <tr key={it.id} className="border-b border-[#f2f1f7] last:border-0 hover:bg-[#f8f7fc] dark:border-white/5 dark:hover:bg-white/3">
                        <td className="px-4 py-3">
                          <p className="font-semibold text-gray-900">{it.name}</p>
                          <p className="text-[12.5px] text-gray-500">{catLabel[it.category] ?? it.category}{it.supplier ? ` · ${it.supplier}` : ''}</p>
                        </td>
                        <td className="px-3 py-3">
                          <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[12.5px] font-semibold ${st === 'out' ? 'bg-[#fde2e2] text-[#b42318]' : st === 'low' ? 'bg-[#fce1cf] text-[#9a4a12]' : 'bg-[#d3eedb] text-[#14532f]'}`}>
                            <span className={`size-1.5 rounded-full ${st === 'out' ? 'bg-[#b42318]' : st === 'low' ? 'bg-[#e07b2c]' : 'bg-[#1f9a70]'}`} />
                            {qtyText(it.quantity)} {it.unit}
                          </span>
                        </td>
                        <td className="px-3 py-3 text-right tabular-nums text-gray-600">{qtyText(it.reorder_level)}</td>
                        <td className="px-3 py-3 text-right tabular-nums text-gray-600">{formatAmount(it.cost_price)}</td>
                        <td className="px-3 py-3 text-right tabular-nums">{it.sell_in_pos && it.selling_price != null ? <span className="font-medium text-[#0f4f4c] dark:text-[#a9e2e0]">{formatAmount(it.selling_price)}</span> : <span className="text-[12.5px] text-gray-400">Salon use</span>}</td>
                        <td className="px-3 py-3 text-right font-medium tabular-nums text-gray-900">{formatAmount(Math.max(0, it.quantity) * it.cost_price)}</td>
                        <td className="max-w-[220px] px-3 py-3">
                          {used.length ? (
                            <span className="inline-flex items-center gap-1 text-[12.5px] text-[#3c3591] dark:text-[#cfcbf2]" title={used.map((u) => `${svcName[u.service_id]}: ${qtyText(u.quantity)} ${it.unit}`).join('\n')}>
                              <Link2 className="size-3.5" /> {used.length} {used.length === 1 ? 'service' : 'services'}
                            </span>
                          ) : <span className="text-[12.5px] text-gray-400">—</span>}
                        </td>
                        <td className="px-3 py-3">
                          {canManage && (
                            <div className="flex justify-end gap-1">
                              <Button size="sm" variant="outline" onClick={() => setMoving({ item: it, kind: 'received' })} className="gap-1"><ArrowDownToLine className="size-3.5" /> Receive</Button>
                              <Button size="sm" variant="outline" onClick={() => setMoving({ item: it, kind: 'used' })} title="Use, damage or count"><Minus className="size-3.5" /> Adjust</Button>
                              <Button size="icon-sm" variant="ghost" onClick={() => setEditing(it)} title="Edit"><Pencil className="size-3.5" /></Button>
                              {isOwner && <Button size="icon-sm" variant="ghost" onClick={() => remove(it)} title="Delete" className="text-red-600 hover:bg-red-50"><Trash2 className="size-3.5" /></Button>}
                            </div>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl bg-card shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
          <div className="flex items-center gap-2 border-b border-[#efeef5] p-3 dark:border-white/8">
            <select value={historyItem} onChange={(e) => setHistoryItem(e.target.value)} className={`${selectCls.replace('w-full ', '')} w-auto min-w-[200px]`} aria-label="Product">
              <option value="">All products</option>
              {items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
            </select>
            <span className="text-[12.5px] text-gray-500">Latest 300 movements</span>
          </div>
          {moves.filter((m) => !historyItem || m.item_id === historyItem).length === 0 ? (
            <p className="px-6 py-14 text-center text-sm text-gray-500">No stock movements yet.</p>
          ) : (
            <ul className="divide-y divide-[#f2f1f7] dark:divide-white/5">
              {moves.filter((m) => !historyItem || m.item_id === historyItem).map((m) => {
                const k = KIND_META[m.kind ?? (m.adjustment >= 0 ? 'received' : 'used')] ?? KIND_META.used
                const unit = items.find((i) => i.id === m.item_id)?.unit ?? ''
                return (
                  <li key={m.id} className="flex items-center gap-3 px-4 py-2.5">
                    <span className={`flex size-8 shrink-0 items-center justify-center rounded-lg ${k.tint}`}><k.icon className="size-3.5" /></span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-gray-900">{itemName[m.item_id] ?? 'Deleted product'} <span className="font-normal text-gray-500">· {m.reason}</span></p>
                      <p className="text-[12px] text-gray-500">{k.label} · {m.adjusted_by ?? '—'} · {formatDistanceToNow(new Date(m.created_at), { addSuffix: true })}</p>
                    </div>
                    <div className="text-right">
                      <p className={`font-semibold tabular-nums ${Number(m.adjustment) >= 0 ? 'text-[#157f5d]' : 'text-gray-900'}`}>{Number(m.adjustment) >= 0 ? '+' : ''}{qtyText(Number(m.adjustment))} {unit}</p>
                      {m.quantity_after !== null && <p className="text-[12px] text-gray-500">{qtyText(Number(m.quantity_after))} left</p>}
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}

      {editing && (
        <ProductDialog
          item={editing === 'new' ? null : editing}
          ownerId={ownerId}
          isOwner={isOwner}
          catLabel={catLabel}
          services={services}
          usage={editing === 'new' ? [] : usage.filter((u) => u.item_id === editing.id)}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); void load() }}
        />
      )}
      {moving && (
        <MoveDialog
          isOwnerUser={isOwner}
          item={moving.item}
          initialKind={moving.kind}
          ownerId={ownerId}
          formatAmount={formatAmount}
          onClose={() => setMoving(null)}
          onSaved={() => { setMoving(null); void load() }}
        />
      )}
    </div>
  )
}

// ─── Add / edit product (with service usage) ─────────────────────────────────

function ProductDialog({ item, ownerId, isOwner, catLabel, services, usage, onClose, onSaved }: {
  item: Item | null; ownerId: string; isOwner: boolean; catLabel: Record<string, string>; services: Svc[]; usage: Usage[]
  onClose: () => void; onSaved: () => void
}) {
  const [f, setF] = useState({
    name: item?.name ?? '', category: item?.category ?? 'hair_products', unit: item?.unit ?? 'pcs',
    quantity: item ? '' : '0', reorder_level: String(item?.reorder_level ?? 2), cost_price: String(item?.cost_price ?? ''), supplier: item?.supplier ?? '',
    selling_price: item?.selling_price != null ? String(item.selling_price) : '', sell_in_pos: item?.sell_in_pos ?? false,
  })
  const [asExpense, setAsExpense] = useState(true)
  const [links, setLinks] = useState<{ service_id: string; quantity: string }[]>(usage.map((u) => ({ service_id: u.service_id, quantity: String(u.quantity) })))
  const [newCat, setNewCat] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  async function save() {
    if (!f.name.trim()) { toast.error('Give the product a name'); return }
    const cost = Number(f.cost_price || 0)
    if (cost < 0) { toast.error('Cost can’t be negative'); return }
    const cleanLinks = links.filter((l) => l.service_id && Number(l.quantity) > 0)
    if (new Set(cleanLinks.map((l) => l.service_id)).size !== cleanLinks.length) { toast.error('Each service can only be listed once'); return }
    setSaving(true)
    const supabase = createClient()
    let category = f.category
    if (newCat !== null && newCat.trim()) {
      category = newCat.trim()
      await supabase.from('custom_inventory_categories').insert({ user_id: ownerId, name: category })
    }
    const sellPrice = f.selling_price === '' ? null : Number(f.selling_price)
    if (f.sell_in_pos && !(sellPrice !== null && sellPrice >= 0)) { setSaving(false); toast.error('Enter a selling price to sell it at checkout'); return }
    const payload = {
      name: f.name.trim(), category, unit: f.unit,
      reorder_level: Math.max(0, Number(f.reorder_level || 0)), cost_price: cost, supplier: f.supplier.trim() || null,
      selling_price: sellPrice, sell_in_pos: f.sell_in_pos,
    }
    let id = item?.id
    if (item) {
      const { error } = await supabase.from('inventory_items').update(payload).eq('id', item.id)
      if (error) { setSaving(false); toast.error(error.message); return }
    } else {
      // Opening stock is recorded as a delivery, so it shows in stock history and (optionally) in Expenses
      const opening = Math.max(0, Number(f.quantity || 0))
      const { data, error } = await supabase.from('inventory_items').insert({ ...payload, user_id: ownerId, quantity: 0 }).select('id').single()
      if (error || !data) { setSaving(false); toast.error(error?.message ?? 'Could not save'); return }
      id = data.id
      if (opening > 0) {
        const { error: e1 } = await supabase.rpc('adjust_stock', { p_item: data.id, p_kind: 'received', p_delta: opening, p_set_to: null, p_note: f.supplier.trim() ? `Opening stock · ${f.supplier.trim()}` : 'Opening stock', p_unit_cost: cost })
        if (e1) toast.error(`Product saved, but opening stock failed: ${e1.message}`)
        else if (asExpense && cost > 0) {
          const { error: e2 } = await supabase.from('expenses').insert({
            user_id: ownerId, category: 'inventory', description: `Stock: ${payload.name} × ${opening} ${payload.unit}`,
            amount: Math.round(opening * cost * 100) / 100, expense_date: new Date().toLocaleDateString('en-CA'), notes: payload.supplier,
          })
          if (e2) toast.error(`Stock added, but the expense wasn’t recorded: ${e2.message}`)
        }
      }
    }
    if (isOwner && id) {
      await supabase.from('service_products').delete().eq('item_id', id)
      if (cleanLinks.length) {
        const { error } = await supabase.from('service_products').insert(cleanLinks.map((l) => ({ owner_id: ownerId, service_id: l.service_id, item_id: id, quantity: Number(l.quantity) })))
        if (error) { setSaving(false); toast.error(`Product saved, but service usage failed: ${error.message}`); return }
      }
    }
    setSaving(false)
    toast.success(item ? 'Product updated' : 'Product added')
    onSaved()
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>{item ? 'Edit product' : 'Add product'}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5"><Label htmlFor="p-n">Name</Label><Input id="p-n" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Developer 20 vol" /></div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="p-c">Category</Label>
              {newCat === null ? (
                <select id="p-c" className={selectCls} value={f.category} onChange={(e) => { if (e.target.value === '__new') setNewCat(''); else setF({ ...f, category: e.target.value }) }}>
                  {Object.entries(catLabel).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  <option value="__new">+ New category…</option>
                </select>
              ) : (
                <div className="flex gap-1"><Input autoFocus value={newCat} onChange={(e) => setNewCat(e.target.value)} placeholder="Category name" /><Button size="icon-sm" variant="ghost" onClick={() => setNewCat(null)}><X className="size-4" /></Button></div>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="p-u">Counted in</Label>
              <select id="p-u" className={selectCls} value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })}>{UNITS.map((u) => <option key={u}>{u}</option>)}</select>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-3">
            {!item && <div className="space-y-1.5"><Label htmlFor="p-q">Opening stock</Label><Input id="p-q" type="number" min={0} step="any" value={f.quantity} onChange={(e) => setF({ ...f, quantity: e.target.value })} /></div>}
            <div className="space-y-1.5"><Label htmlFor="p-r">Reorder at</Label><Input id="p-r" type="number" min={0} step="any" value={f.reorder_level} onChange={(e) => setF({ ...f, reorder_level: e.target.value })} /></div>
            <div className="space-y-1.5"><Label htmlFor="p-cost">Cost per {f.unit}</Label><Input id="p-cost" type="number" min={0} step="any" value={f.cost_price} onChange={(e) => setF({ ...f, cost_price: e.target.value })} /></div>
            {item && <div className="space-y-1.5"><Label htmlFor="p-s">Supplier</Label><Input id="p-s" value={f.supplier} onChange={(e) => setF({ ...f, supplier: e.target.value })} /></div>}
          </div>
          {!item && <div className="space-y-1.5"><Label htmlFor="p-s2">Supplier <span className="text-gray-400">(optional)</span></Label><Input id="p-s2" value={f.supplier} onChange={(e) => setF({ ...f, supplier: e.target.value })} /></div>}
          {!item && Number(f.quantity) > 0 && Number(f.cost_price) > 0 && (
            <label className="flex items-center gap-2 rounded-xl bg-[#f6f5fb] p-3 text-sm dark:bg-white/5">
              <input type="checkbox" className="size-4" checked={asExpense} onChange={(e) => setAsExpense(e.target.checked)} />
              Record this purchase ({(Number(f.quantity) * Number(f.cost_price)).toLocaleString()} total) in Expenses
            </label>
          )}

          {/* retail */}
          <div className="rounded-xl border border-[#e6e5ef] p-3 dark:border-white/10">
            <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold text-gray-900">
              <input type="checkbox" className="size-4" checked={f.sell_in_pos} onChange={(e) => setF({ ...f, sell_in_pos: e.target.checked })} />
              Sell to clients at checkout
            </label>
            <p className="mt-0.5 text-[12.5px] text-gray-500">Shows under Products at checkout. Sales and service use both come out of the same stock.</p>
            {f.sell_in_pos && (
              <div className="mt-2.5 grid grid-cols-2 gap-3">
                <div className="space-y-1.5"><Label htmlFor="p-sp">Selling price per {f.unit}</Label><Input id="p-sp" type="number" min={0} step="any" value={f.selling_price} onChange={(e) => setF({ ...f, selling_price: e.target.value })} /></div>
                <div className="space-y-1.5"><Label>Margin</Label>
                  <p className="flex h-9 items-center rounded-[10px] bg-[#f6f5fb] px-3 text-sm font-semibold text-gray-900 dark:bg-white/5">
                    {Number(f.selling_price) > 0 ? `${Math.round(((Number(f.selling_price) - Number(f.cost_price || 0)) / Number(f.selling_price)) * 100)}%` : '—'}
                  </p>
                </div>
              </div>
            )}
          </div>
          {item && <p className="text-[12px] text-gray-500">To change the quantity, use Receive or Adjust so the change is recorded in stock history.</p>}

          {/* service usage */}
          <div className="rounded-xl border border-[#e6e5ef] p-3 dark:border-white/10">
            <p className="flex items-center gap-1.5 text-sm font-semibold text-gray-900"><Scissors className="size-4 text-[#8a80d9]" /> Used in services <span className="font-normal text-gray-400">(optional)</span></p>
            <p className="mt-0.5 text-[12.5px] text-gray-500">How much one service uses. It’s deducted automatically when the service is checked out. Leave empty for retail or occasional products.</p>
            <p className="mt-1 text-[12px] text-gray-400">Tip: if one {f.unit} lasts about 20 services, enter 0.05 (1 ÷ 20).</p>
            <div className="mt-2.5 space-y-2">
              {links.map((l, i) => (
                <div key={i} className="flex items-center gap-2">
                  <select className={selectCls} value={l.service_id} disabled={!isOwner} onChange={(e) => setLinks(links.map((x, j) => (j === i ? { ...x, service_id: e.target.value } : x)))} aria-label="Service">
                    <option value="">Choose a service…</option>
                    {services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                  <div className="relative w-36 shrink-0">
                    <Input type="number" min={0} step="any" value={l.quantity} disabled={!isOwner} onChange={(e) => setLinks(links.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x)))} className="pr-12" aria-label="Amount per service" />
                    <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-[12px] text-gray-400">{f.unit}</span>
                  </div>
                  {isOwner && <Button size="icon-sm" variant="ghost" onClick={() => setLinks(links.filter((_, j) => j !== i))} aria-label="Remove"><X className="size-4" /></Button>}
                </div>
              ))}
              {isOwner ? (
                <Button size="sm" variant="outline" onClick={() => setLinks([...links, { service_id: '', quantity: '' }])} className="gap-1"><Plus className="size-3.5" /> Link a service</Button>
              ) : <p className="text-[12px] text-gray-500">Only the owner can change service usage.</p>}
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={save} disabled={saving} className="gap-1.5">{saving && <Loader2 className="size-4 animate-spin" />} {item ? 'Save changes' : 'Add product'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ─── Stock movement ──────────────────────────────────────────────────────────

function MoveDialog({ item, initialKind, ownerId, isOwnerUser, formatAmount, onClose, onSaved }: {
  item: Item; initialKind: MoveKind; ownerId: string; isOwnerUser: boolean; formatAmount: (n: number) => string; onClose: () => void; onSaved: () => void
}) {
  const [kind, setKind] = useState<MoveKind>(initialKind)
  const [qty, setQty] = useState('')
  const [note, setNote] = useState('')
  const [cost, setCost] = useState('')
  const [asExpense, setAsExpense] = useState(true)
  const [saving, setSaving] = useState(false)

  const n = Number(qty)
  const preview = kind === 'count' ? n : kind === 'received' ? item.quantity + n : Math.max(0, item.quantity - n)
  const deliveryCost = cost !== '' ? Number(cost) : n * item.cost_price

  async function save() {
    if (!(n > 0) && !(kind === 'count' && qty !== '' && n >= 0)) { toast.error('Enter a quantity'); return }
    setSaving(true)
    const supabase = createClient()
    const { error } = await supabase.rpc('adjust_stock', {
      p_item: item.id, p_kind: kind, p_delta: kind === 'count' ? null : n, p_set_to: kind === 'count' ? n : null, p_note: note || null,
      p_unit_cost: kind === 'received' && n > 0 ? Math.round((deliveryCost / n) * 10000) / 10000 : null,
    })
    if (error) { setSaving(false); toast.error(error.message.includes('NOT_ALLOWED') ? 'Only owners and managers can change stock' : error.message); return }
    if (kind === 'received' && asExpense && deliveryCost > 0) {
      const today = new Date().toLocaleDateString('en-CA')
      const { error: e2 } = await supabase.from('expenses').insert({
        user_id: ownerId, category: 'inventory', description: `Stock: ${item.name} × ${qtyText(n)} ${item.unit}`,
        amount: Math.round(deliveryCost * 100) / 100, expense_date: today, notes: note || null, approval_status: isOwnerUser ? 'approved' : 'pending',
      })
      if (e2) toast.error(`Stock updated, but the expense wasn’t recorded: ${e2.message}`)
    }
    setSaving(false)
    toast.success(`${item.name}: ${qtyText(preview)} ${item.unit} in stock`)
    onSaved()
  }

  const opts: { k: MoveKind; label: string; icon: React.ElementType }[] = [
    { k: 'received', label: 'Received', icon: ArrowDownToLine },
    { k: 'used', label: 'Used', icon: Minus },
    { k: 'damaged', label: 'Damaged', icon: Trash },
    { k: 'count', label: 'Count', icon: ClipboardCheck },
  ]

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>{item.name}</DialogTitle></DialogHeader>
        <p className="-mt-2 text-sm text-gray-500">In stock: <span className="font-semibold text-gray-900">{qtyText(item.quantity)} {item.unit}</span></p>
        <div className="grid grid-cols-4 gap-1 rounded-[11px] bg-[#ecebf3] p-[3px] text-[13px] dark:bg-muted">
          {opts.map((o) => (
            <button key={o.k} type="button" onClick={() => setKind(o.k)} className={`flex items-center justify-center gap-1 rounded-[8px] px-2 py-1.5 font-medium transition ${kind === o.k ? 'bg-card text-gray-900 shadow-sm' : 'text-gray-500'}`}><o.icon className="size-3.5" /> {o.label}</button>
          ))}
        </div>
        <p className="text-[12.5px] text-gray-500">
          {kind === 'received' && 'A delivery arrived — add it to stock.'}
          {kind === 'used' && 'Used in the salon outside a linked service (e.g. a refill or a treatment not linked yet).'}
          {kind === 'damaged' && 'Broken, spilled or expired — removed from stock.'}
          {kind === 'count' && 'You counted the shelf — set the exact amount you have now.'}
        </p>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="mv-q">{kind === 'count' ? 'Counted amount' : 'Quantity'}</Label>
            <div className="relative"><Input id="mv-q" autoFocus type="number" min={0} step="any" value={qty} onChange={(e) => setQty(e.target.value)} className="pr-14" /><span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-[12px] text-gray-400">{item.unit}</span></div>
          </div>
          <div className="space-y-1.5">
            <Label>After this</Label>
            <p className="flex h-9 items-center rounded-[10px] bg-[#f6f5fb] px-3 text-sm font-semibold text-gray-900 dark:bg-white/5">{qty === '' ? '—' : `${qtyText(preview)} ${item.unit}`}</p>
          </div>
        </div>
        <div className="space-y-1.5"><Label htmlFor="mv-n">Note <span className="text-gray-400">(optional)</span></Label><Input id="mv-n" value={note} onChange={(e) => setNote(e.target.value)} placeholder={kind === 'received' ? 'Supplier / invoice no.' : 'Reason'} /></div>
        {kind === 'received' && (
          <div className="rounded-xl bg-[#f6f5fb] p-3 dark:bg-white/5">
            <label className="flex items-center gap-2 text-sm font-medium text-gray-900"><input type="checkbox" checked={asExpense} onChange={(e) => setAsExpense(e.target.checked)} className="size-4" /> Also record this purchase in Expenses</label>
            {asExpense && (
              <div className="mt-2 flex items-center gap-2">
                <Input type="number" min={0} step="any" value={cost} onChange={(e) => setCost(e.target.value)} placeholder={n > 0 ? String(Math.round(n * item.cost_price * 100) / 100) : 'Total cost'} className="max-w-[160px]" aria-label="Total cost" />
                <span className="text-[12.5px] text-gray-500">{n > 0 && cost === '' ? `= ${formatAmount(deliveryCost)} at cost price` : 'total paid'}</span>
              </div>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={save} disabled={saving} className="gap-1.5">{saving && <Loader2 className="size-4 animate-spin" />} Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
