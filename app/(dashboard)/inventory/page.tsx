'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { formatDistanceToNow } from 'date-fns'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { useCurrency } from '@/hooks/useCurrency'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { LayoutDashboard,
  AlertTriangle, ArrowDownToLine, BarChart3, Boxes, CalendarClock, History, Link2, Minus, Package, PackageX, Pencil,
  Plus, Search, ShoppingCart, Trash2, Truck, Wallet, ClipboardList,
} from 'lucide-react'
import {
  EXPIRY_SOON_DAYS, expiryLabel, nextExpiry, qtyAt, qtyText, stockStatus, stockedAt, stockValue, daysUntil,
  type InvItem, type LocationKey, type StockBatch, type StockLevel, type Supplier, stockText, perBuy, buyUnit,
} from '@/lib/inventory'
import { KIND_META, PRESET_CATEGORIES, selectCls, type BranchLite } from '@/components/inventory/shared'
import ProductDialog from '@/components/inventory/ProductDialog'
import MoveDialog, { type MoveKind } from '@/components/inventory/MoveDialog'
import PurchaseDialog from '@/components/inventory/PurchaseDialog'
import PurchasesTab from '@/components/inventory/PurchasesTab'
import SuppliersTab, { type PurchaseRow } from '@/components/inventory/SuppliersTab'
import StockReportTab from '@/components/inventory/StockReportTab'
import InsightsTab from '@/components/inventory/InsightsTab'
import OrdersTab, { type GRNLite } from '@/components/inventory/OrdersTab'
import PODialog from '@/components/inventory/PODialog'
import ReceiveDialog from '@/components/inventory/ReceiveDialog'
import DocViewDialog, { loadDoc, sendAndLoad } from '@/components/inventory/DocViewDialog'
import { ShareDocDialog } from '@/components/inventory/ShareDocDialog'
import { Pagination, usePaged } from '@/components/ui/pagination'
import type { PORow, PurchaseDoc } from '@/lib/purchase-orders'
import { can } from '@/lib/permissions'
import { useConfirm } from '@/components/ConfirmProvider'

type Movement = {
  id: string; item_id: string; adjustment: number; reason: string; adjusted_by: string | null
  kind: string | null; quantity_after: number | null; created_at: string; branch_id: string | null
}
type Usage = { service_id: string; item_id: string; quantity: number }
type Tab = 'dashboard' | 'products' | 'orders' | 'purchases' | 'suppliers' | 'history' | 'reports'

const LOC_KEY = 'sf.inventoryLocation'

export default function InventoryPage() {
  const askConfirm = useConfirm()
  const { ownerId, role, isOwner, permissions } = useUserContext()
  const { formatAmount } = useCurrency()
  const canManage = can({ isOwner, role, permissions }, 'inventory_manage')
  const canDelete = can({ isOwner, role, permissions }, 'supervise')

  const [items, setItems] = useState<InvItem[]>([])
  const [levels, setLevels] = useState<StockLevel[]>([])
  const [batches, setBatches] = useState<StockBatch[]>([])
  const [moves, setMoves] = useState<Movement[]>([])
  const [usage, setUsage] = useState<Usage[]>([])
  const [services, setServices] = useState<{ id: string; name: string }[]>([])
  const [customCats, setCustomCats] = useState<string[]>([])
  const [branches, setBranches] = useState<BranchLite[]>([])
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [purchases, setPurchases] = useState<PurchaseRow[]>([])
  const [loading, setLoading] = useState(true)
  const [needsUpdate, setNeedsUpdate] = useState(false)
  const [loc, setLoc] = useState<LocationKey>('all')
  const [tabPick, setTab] = useState<Tab>('dashboard')
  const tab: Tab = tabPick
  const [q, setQ] = useState('')
  const [cat, setCat] = useState('')
  const [lowOnly, setLowOnly] = useState(false)
  const [historyItem, setHistoryItem] = useState('')

  const [editing, setEditing] = useState<InvItem | 'new' | null>(null)
  const [moving, setMoving] = useState<{ item: InvItem; kind: MoveKind } | null>(null)
  const [buying, setBuying] = useState<{ kind: 'purchase' | 'return'; itemId?: string } | null>(null)
  // purchase orders
  const [orders, setOrders] = useState<PORow[]>([])
  const [ordersReady, setOrdersReady] = useState(true)
  const [timezone, setTimezone] = useState<string | null>(null)
  const [poEditing, setPoEditing] = useState<PORow | 'new' | null>(null)
  const [poPreset, setPoPreset] = useState<string | undefined>(undefined)
  const [receiving, setReceiving] = useState<PORow | null>(null)
  const [viewing, setViewing] = useState<{ kind: 'po' | 'grn'; id: string } | null>(null)
  const [sharing, setSharing] = useState<PurchaseDoc | null>(null)

  const load = useCallback(async () => {
    const supabase = createClient()
    const [i, m, u, s, c, b, lv, bt, sp, pu, po, pr] = await Promise.all([
      supabase.from('inventory_items').select('*').eq('user_id', ownerId).order('name'),
      supabase.from('stock_adjustments').select('id, item_id, adjustment, reason, adjusted_by, kind, quantity_after, created_at, branch_id').eq('user_id', ownerId).order('created_at', { ascending: false }).limit(1000),
      supabase.from('service_products').select('service_id, item_id, quantity').eq('owner_id', ownerId),
      supabase.from('services').select('id, name').eq('user_id', ownerId).order('name'),
      supabase.from('custom_inventory_categories').select('name').eq('user_id', ownerId).order('name'),
      supabase.from('branches').select('id, name').eq('user_id', ownerId).order('name'),
      supabase.from('stock_levels').select('item_id, branch_id, quantity').eq('owner_id', ownerId),
      supabase.from('stock_batches').select('id, item_id, branch_id, expiry_date, quantity_left').eq('owner_id', ownerId).gt('quantity_left', 0),
      supabase.from('suppliers').select('id, name, contact_name, phone, email, address, notes, is_active').eq('owner_id', ownerId).order('name'),
      supabase.from('purchases').select('*, purchase_lines(name, quantity, unit_cost, expiry_date)').eq('owner_id', ownerId).order('purchased_on', { ascending: false }).order('created_at', { ascending: false }).limit(1000),
      supabase.from('purchase_orders').select('id, number, status, supplier_id, branch_id, order_date, expected_on, total, sent_at, notes, purchase_order_lines(id, item_id, name, unit_label, quantity, unit_cost, received, sort)').eq('owner_id', ownerId).order('number', { ascending: false }).limit(1000),
      supabase.from('profiles').select('salon_timezone').eq('id', ownerId).single(),
    ])
    // purchase orders need the 23 Dec update; until then the tab explains it
    setOrdersReady(!po.error)
    setOrders(((po.data ?? []) as PORow[]).map((o) => ({ ...o, total: Number(o.total), purchase_order_lines: (o.purchase_order_lines ?? []).map((l) => ({ ...l, quantity: Number(l.quantity), unit_cost: Number(l.unit_cost), received: Number(l.received) })) })))
    setTimezone((pr.data as { salon_timezone?: string | null } | null)?.salon_timezone ?? null)
    setNeedsUpdate(!!lv.error)
    const its = ((i.data ?? []) as InvItem[]).map((x) => ({ ...x, quantity: Number(x.quantity ?? 0), reorder_level: Number(x.reorder_level ?? 0), cost_price: Number(x.cost_price ?? 0) }))
    setItems(its)
    // before the 19 Dec update there are no per-location levels: use the salon total
    setLevels(lv.error ? its.map((x) => ({ item_id: x.id, branch_id: null, quantity: x.quantity })) : ((lv.data ?? []) as StockLevel[]).map((x) => ({ ...x, quantity: Number(x.quantity) })))
    setBatches(((bt.data ?? []) as StockBatch[]).map((x) => ({ ...x, quantity_left: Number(x.quantity_left) })))
    setMoves((m.data ?? []) as Movement[])
    setUsage(((u.data ?? []) as Usage[]).map((x) => ({ ...x, quantity: Number(x.quantity) })))
    setServices((s.data ?? []) as { id: string; name: string }[])
    setCustomCats(((c.data ?? []) as { name: string }[]).map((x) => x.name))
    const br = (b.data ?? []) as BranchLite[]
    setBranches(br)
    setSuppliers((sp.data ?? []) as Supplier[])
    setPurchases(((pu.data ?? []) as (Omit<PurchaseRow, 'lines'> & { purchase_lines: PurchaseRow['lines'] })[]).map(({ purchase_lines, ...p }) => ({ ...p, lines: purchase_lines ?? [] })))
    setLoc((cur) => {
      const saved = typeof window !== 'undefined' ? (() => { try { return localStorage.getItem(LOC_KEY) } catch { return null } })() : null
      const want = cur !== 'all' ? cur : saved ?? 'all'
      if (br.length <= 1) return br[0]?.id ?? ''
      return want === 'all' || br.some((x) => x.id === want) ? want : 'all'
    })
    setLoading(false)
  }, [ownerId])

  useEffect(() => { void load() }, [load])

  function chooseLoc(v: LocationKey) {
    setLoc(v)
    try { localStorage.setItem(LOC_KEY, v) } catch { /* private mode */ }
  }

  const multi = branches.length > 1
  const today = new Date().toLocaleDateString('en-CA')
  const branchName = useMemo(() => Object.fromEntries(branches.map((b) => [b.id, b.name])), [branches])
  const dialogBranch = loc === 'all' ? null : loc
  const catLabel = useMemo(() => {
    const m: Record<string, string> = Object.fromEntries(PRESET_CATEGORIES.map((c) => [c.value, c.label]))
    customCats.forEach((c) => { m[c] = c })
    return m
  }, [customCats])
  const svcName = useMemo(() => Object.fromEntries(services.map((s) => [s.id, s.name])), [services])
  const itemById = useMemo(() => Object.fromEntries(items.map((s) => [s.id, s])), [items])

  // the locations being looked at: one, or each visible one
  const locs = useMemo(() => (loc === 'all' ? (multi ? branches.map((b) => b.id) : ['']) : [loc]), [loc, multi, branches])

  // only locations that carry the product count (a location that never stocked it isn't "out")
  const carried = useCallback((itemId: string) => locs.filter((l) => stockedAt(levels, itemId, l)), [locs, levels])
  const restock = useMemo(() => items.flatMap((it) => carried(it.id).map((l) => ({ it, l, qty: qtyAt(levels, it.id, l) })))
    .filter(({ it, qty }) => stockStatus(qty, it.reorder_level) !== 'ok')
    .sort((a, b) => a.qty - b.qty), [items, levels, carried])

  const expiring = useMemo(() => batches
    .filter((b) => b.expiry_date && (loc === 'all' || (b.branch_id ?? '') === loc) && daysUntil(b.expiry_date, today) <= EXPIRY_SOON_DAYS && itemById[b.item_id])
    .sort((a, b) => (a.expiry_date ?? '').localeCompare(b.expiry_date ?? '')), [batches, loc, today, itemById])

  const stats = useMemo(() => {
    const st = items.filter((i) => carried(i.id).length > 0).map((i) => stockStatus(qtyAt(levels, i.id, loc), i.reorder_level))
    return {
      total: items.length,
      low: st.filter((s) => s === 'low').length,
      out: st.filter((s) => s === 'out').length,
      value: stockValue(items, levels, loc),
      linked: new Set(usage.map((u) => u.item_id)).size,
    }
  }, [items, levels, loc, usage, carried])

  const visible = useMemo(() => {
    const term = q.trim().toLowerCase()
    const supName = Object.fromEntries(suppliers.map((s) => [s.id, s.name]))
    return items.filter((i) =>
      (!term || i.name.toLowerCase().includes(term) || ((i.supplier_id && supName[i.supplier_id]) || i.supplier || '').toLowerCase().includes(term)) &&
      (!cat || i.category === cat) &&
      (!lowOnly || carried(i.id).some((l) => stockStatus(qtyAt(levels, i.id, l), i.reorder_level) !== 'ok')))
  }, [items, q, cat, lowOnly, levels, carried, suppliers])

  const shownMoves = useMemo(() => moves.filter((m) => (!historyItem || m.item_id === historyItem) && (loc === 'all' || (m.branch_id ?? '') === loc)), [moves, historyItem, loc])
  const productPages = usePaged(visible, 'inventory-products', [q, cat, lowOnly, loc])
  const movePages = usePaged(shownMoves, 'inventory-history', [historyItem, loc])
  const grns: GRNLite[] = useMemo(() => purchases.filter((p) => p.kind === 'purchase').map((p) => ({ id: p.id, po_id: p.po_id ?? null, grn_number: p.grn_number ?? null, purchased_on: p.purchased_on, total: Number(p.total), reference: p.reference })), [purchases])
  const shownOrders = useMemo(() => orders.filter((o) => loc === 'all' || (o.branch_id ?? '') === loc), [orders, loc])

  // send an order or delivery note: load the document, then show the Email / WhatsApp choice
  async function shareDoc(kind: 'po' | 'grn', id: string) {
    const d = await loadDoc(kind, id)
    if (d) setSharing(d)
  }

  async function remove(it: InvItem) {
    if (!(await askConfirm({ title: `Delete ${it.name}?`, body: 'Its stock history and past costs are kept, but services will no longer use it up.', confirmLabel: 'Delete', danger: true }))) return
    const { error } = await createClient().from('inventory_items').delete().eq('id', it.id)
    if (error) { toast.error(error.message); return }
    toast.success('Product deleted')
    void load()
  }

  const supplierName = (it: InvItem) => (it.supplier_id && suppliers.find((s) => s.id === it.supplier_id)?.name) || it.supplier

  return (
    <div className="mx-auto max-w-7xl space-y-6 p-4 sm:p-6 lg:p-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-gray-900"><Package className="h-6 w-6 text-primary" /> Inventory</h1>
          <p className="mt-0.5 max-w-2xl text-sm text-gray-500">Stock for everything you use and sell{multi ? ', kept separately for each location' : ''}. It goes down automatically when a linked service or a product is checked out, and up when you record a purchase.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {multi && (
            <select value={loc} onChange={(e) => chooseLoc(e.target.value)} aria-label="Location" className={`${selectCls.replace('w-full ', '')} w-auto min-w-[170px]`}>
              <option value="all">All locations</option>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          )}
          {canManage && ordersReady && <Button variant="outline" onClick={() => { setPoPreset(undefined); setPoEditing('new') }} className="gap-1.5"><ClipboardList className="size-4" /> New order</Button>}
          {canManage && <Button variant="outline" onClick={() => setBuying({ kind: 'purchase' })} className="gap-1.5"><ArrowDownToLine className="size-4" /> Record purchase</Button>}
          {canManage && <Button onClick={() => setEditing('new')} className="gap-1.5"><Plus className="size-4" /> Add product</Button>}
        </div>
      </div>

      {needsUpdate && (
        <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-800">Stock per location, suppliers and expiry dates need the 19 Dec database update (20261219_inventory_locations.sql).</p>
      )}

      {/* KPIs */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          { label: 'Products', value: String(stats.total), icon: Boxes, hint: `${stats.linked} linked to services` },
          { label: 'Running low', value: String(stats.low), icon: AlertTriangle, hint: 'At or below reorder level', warn: stats.low > 0 },
          { label: 'Out of stock', value: String(stats.out), icon: PackageX, hint: 'Reorder now', danger: stats.out > 0 },
          { label: 'Stock value', value: formatAmount(stats.value), icon: Wallet, hint: loc === 'all' && multi ? 'At cost, all locations' : 'At cost price' },
        ].map((k) => (
          <div key={k.label} className="rounded-2xl bg-card p-4 shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
            <div className="flex items-center justify-between">
              <p className="text-[12px] font-medium tracking-wide text-gray-500 uppercase">{k.label}</p>
              <span className={`flex size-8 items-center justify-center rounded-xl ${k.danger ? 'bg-[#fde2e2] text-[#b42318]' : k.warn ? 'bg-[#fce1cf] text-[#9a4a12]' : 'bg-[#f1f0f7] text-[#3c3591] dark:bg-white/5 dark:text-[#cfcbf2]'}`}><k.icon className="size-4" /></span>
            </div>
            <p className="mt-1.5 text-2xl font-bold tracking-tight text-gray-900 tabular-nums">{loading ? '—' : k.value}</p>
            <p className="mt-0.5 text-[12px] text-gray-500">{k.hint}</p>
          </div>
        ))}
      </div>

      {/* Needs attention: restock and expiry */}
      {!loading && (restock.length > 0 || expiring.length > 0) && (
        <div className="grid gap-3 lg:grid-cols-2">
          {restock.length > 0 && (
            <div className="rounded-2xl border border-[#f6d7c2] bg-[#fff7f1] p-4 dark:border-white/10 dark:bg-white/5">
              <p className="flex items-center gap-2 text-sm font-semibold text-[#9a4a12]"><AlertTriangle className="size-4" /> {restock.length} to restock</p>
              <div className="mt-2.5 flex flex-wrap gap-2">
                {restock.slice(0, 8).map(({ it, l, qty }) => (
                  <span key={it.id + l} className="inline-flex items-center gap-2 rounded-full bg-white py-1 pr-1 pl-3 text-[13px] ring-1 ring-[#f6d7c2] dark:bg-white/5 dark:ring-white/10">
                    <span className="font-medium text-gray-900">{it.name}{multi && l ? <span className="font-normal text-gray-500"> · {branchName[l]}</span> : null}</span>
                    <span className={qty <= 0 ? 'text-[#b42318]' : 'text-[#9a4a12]'}>{stockText(qty, it)}</span>
                    {canManage && <button onClick={() => { if (ordersReady) { setPoPreset(it.id); setPoEditing('new') } else setBuying({ kind: 'purchase', itemId: it.id }) }} className="rounded-full bg-[#1f1d4f] px-2.5 py-0.5 text-[12px] font-medium text-white hover:bg-[#2b2867]">Reorder</button>}
                  </span>
                ))}
              </div>
            </div>
          )}
          {expiring.length > 0 && (
            <div className="rounded-2xl border border-[#f3c8c8] bg-[#fff6f6] p-4 dark:border-white/10 dark:bg-white/5">
              <p className="flex items-center gap-2 text-sm font-semibold text-[#b42318]"><CalendarClock className="size-4" /> {expiring.length} {expiring.length === 1 ? 'batch expires' : 'batches expire'} within {EXPIRY_SOON_DAYS} days</p>
              <ul className="mt-2 space-y-1.5">
                {expiring.slice(0, 5).map((b) => {
                  const it = itemById[b.item_id]; const d = daysUntil(b.expiry_date!, today)
                  return (
                    <li key={b.id} className="flex flex-wrap items-center gap-x-2 text-[13px]">
                      <span className="font-medium text-gray-900">{it.name}</span>
                      <span className="text-gray-500">{stockText(b.quantity_left, it)}{multi && b.branch_id ? ` · ${branchName[b.branch_id]}` : ''}</span>
                      <span className={d < 0 ? 'font-semibold text-[#b42318]' : 'text-[#9a4a12]'}>{expiryLabel(d)}</span>
                      {canManage && d < 0 && <button onClick={() => { if (b.branch_id && loc === 'all') chooseLoc(b.branch_id); setMoving({ item: it, kind: 'damaged' }) }} className="text-[12px] font-medium text-[#1f1d4f] underline-offset-2 hover:underline dark:text-[#cfcbf2]">Write off</button>}
                    </li>
                  )
                })}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* Tabs */}
      <div role="tablist" aria-label="Inventory sections" className="flex items-center gap-1 overflow-x-auto rounded-[11px] bg-[#ecebf3] p-[3px] text-sm sm:w-fit dark:bg-muted">
        {([['dashboard', 'Dashboard', LayoutDashboard], ['products', 'Products', Boxes], ['orders', 'Orders', ClipboardList], ['purchases', 'Deliveries', ShoppingCart], ['suppliers', 'Suppliers', Truck], ['history', 'Stock history', History], ['reports', 'Reports', BarChart3]] as const).map(([k, l, I]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-[8px] px-3.5 py-1.5 font-medium transition ${tab === k ? 'bg-card text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-900'}`}><I className="size-4" /> {l}</button>
        ))}
      </div>

      {tab === 'products' && (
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
              <span className="flex size-12 items-center justify-center rounded-2xl bg-[#f1f0f7] text-[#3c3591]"><Package className="size-5" /></span>
              <p className="mt-3 font-semibold text-gray-900">{items.length ? 'No products match' : 'No products yet'}</p>
              <p className="mt-1 max-w-sm text-sm text-gray-500">{items.length ? 'Try another search or category.' : 'Add the products you use or sell — colour, developer, shampoo, gel polish — and set a reorder level for each.'}</p>
              {!items.length && canManage && <Button className="mt-4 gap-1.5" onClick={() => setEditing('new')}><Plus className="size-4" /> Add your first product</Button>}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[920px] text-sm">
                <thead className="border-b border-[#efeef5] bg-[#faf9fd] dark:border-white/8 dark:bg-white/3">
                  <tr className="text-left">
                    <th className="px-4 py-2.5">Product</th>
                    <th className="px-3 py-2.5">In stock{multi && loc !== 'all' ? ` · ${branchName[loc]}` : ''}</th>
                    <th className="px-3 py-2.5">Expiry</th>
                    <th className="px-3 py-2.5 text-right">Reorder at</th>
                    <th className="px-3 py-2.5 text-right">Cost / unit</th>
                    <th className="px-3 py-2.5 text-right">Sells for</th>
                    <th className="px-3 py-2.5 text-right">Value</th>
                    <th className="px-3 py-2.5">Used in</th>
                    <th className="px-3 py-2.5" />
                  </tr>
                </thead>
                <tbody>
                  {productPages.rows.map((it) => {
                    const qty = qtyAt(levels, it.id, loc)
                    const here = carried(it.id)
                    const st = here.length === 0 ? 'none'
                      : loc === 'all' && multi
                        ? (here.some((l) => qtyAt(levels, it.id, l) <= 0) ? 'out' : here.some((l) => qtyAt(levels, it.id, l) <= it.reorder_level) ? 'low' : 'ok')
                        : stockStatus(qty, it.reorder_level)
                    const used = usage.filter((u) => u.item_id === it.id)
                    const exp = nextExpiry(batches, it.id, loc, today)
                    const sup = supplierName(it)
                    return (
                      <tr key={it.id} className="border-b border-[#f2f1f7] last:border-0 hover:bg-[#f8f7fc] dark:border-white/5 dark:hover:bg-white/3">
                        <td className="px-4 py-3">
                          <p className="font-semibold text-gray-900">{it.name}</p>
                          <p className="text-[12.5px] text-gray-500">{catLabel[it.category] ?? it.category}{sup ? ` · ${sup}` : ''}</p>
                        </td>
                        <td className="px-3 py-3">
                          {st === 'none' ? <span className="text-[12.5px] text-gray-400">Not stocked here</span> : (
                            <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[12.5px] font-semibold ${st === 'out' ? 'bg-[#fde2e2] text-[#b42318]' : st === 'low' ? 'bg-[#fce1cf] text-[#9a4a12]' : 'bg-[#d3eedb] text-[#14532f]'}`}>
                              <span className={`size-1.5 rounded-full ${st === 'out' ? 'bg-[#b42318]' : st === 'low' ? 'bg-[#e07b2c]' : 'bg-[#1f9a70]'}`} />
                              {stockText(qty, it)}
                            </span>
                          )}
                          {loc === 'all' && multi && here.length > 0 && <p className="mt-1 text-[12px] text-gray-500">{branches.filter((b) => here.includes(b.id)).map((b) => `${b.name} ${qtyText(qtyAt(levels, it.id, b.id))}`).join(' · ')}</p>}
                        </td>
                        <td className="px-3 py-3 text-[12.5px]">
                          {exp ? <span className={exp.days < 0 ? 'font-semibold text-[#b42318]' : exp.days <= EXPIRY_SOON_DAYS ? 'text-[#9a4a12]' : 'text-gray-500'} title={exp.date}>{expiryLabel(exp.days)}</span> : <span className="text-gray-400">—</span>}
                        </td>
                        <td className="px-3 py-3 text-right tabular-nums text-gray-600">{qtyText(Math.round((it.reorder_level / perBuy(it)) * 100) / 100)}{perBuy(it) !== 1 ? <span className="text-[11.5px] text-gray-400"> {buyUnit(it)}</span> : null}</td>
                        <td className="px-3 py-3 text-right tabular-nums text-gray-600">{formatAmount(it.cost_price * perBuy(it))}{perBuy(it) !== 1 ? <span className="block text-[11.5px] text-gray-400">per {buyUnit(it)}</span> : null}</td>
                        <td className="px-3 py-3 text-right tabular-nums">{it.sell_in_pos && it.selling_price != null ? <span className="font-medium text-[#0f4f4c] dark:text-[#a9e2e0]">{formatAmount(it.selling_price)}</span> : <span className="text-[12.5px] text-gray-400">Salon use</span>}</td>
                        <td className="px-3 py-3 text-right font-medium tabular-nums text-gray-900">{formatAmount(Math.max(0, qty) * it.cost_price)}</td>
                        <td className="max-w-[200px] px-3 py-3">
                          {used.length ? (
                            <span className="inline-flex items-center gap-1 text-[12.5px] text-[#3c3591] dark:text-[#cfcbf2]" title={used.map((u) => `${svcName[u.service_id]}: ${qtyText(u.quantity)} ${it.unit}`).join('\n')}>
                              <Link2 className="size-3.5" /> {used.length} {used.length === 1 ? 'service' : 'services'}
                            </span>
                          ) : <span className="text-[12.5px] text-gray-400">—</span>}
                        </td>
                        <td className="px-3 py-3">
                          {canManage && (
                            <div className="flex justify-end gap-1">
                              <Button size="sm" variant="outline" onClick={() => setBuying({ kind: 'purchase', itemId: it.id })} className="gap-1" aria-label={`Receive ${it.name}`}><ArrowDownToLine className="size-3.5" /> Receive</Button>
                              <Button size="sm" variant="outline" onClick={() => setMoving({ item: it, kind: 'used' })} title="Use, damage, count or transfer" aria-label={`Adjust ${it.name}`}><Minus className="size-3.5" /> Adjust</Button>
                              <Button size="icon-sm" variant="ghost" onClick={() => setEditing(it)} aria-label={`Edit ${it.name}`}><Pencil className="size-3.5" /></Button>
                              {isOwner && <Button size="icon-sm" variant="ghost" onClick={() => remove(it)} aria-label={`Delete ${it.name}`} className="text-red-600 hover:bg-red-50"><Trash2 className="size-3.5" /></Button>}
                            </div>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              <div className="border-t border-[#efeef5] px-3 dark:border-white/8">
                <Pagination page={productPages.page} size={productPages.size} total={productPages.total} onPage={productPages.setPage} onSize={productPages.setSize} label="products" />
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'orders' && (ordersReady ? (
        <OrdersTab orders={shownOrders} grns={grns} suppliers={suppliers} branches={branches} canManage={canManage} formatAmount={formatAmount}
          onNew={() => { setPoPreset(undefined); setPoEditing('new') }} onEdit={(o) => setPoEditing(o)} onReceive={(o) => setReceiving(o)}
          onView={(kind, id) => setViewing({ kind, id })} onSend={(o) => void shareDoc('po', o.id)} onChanged={() => void load()} />
      ) : (
        <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-800">Purchase orders need the 23 Dec database update (20261223_po_staff_booking.sql).</p>
      ))}

      {tab === 'purchases' && (
        <PurchasesTab purchases={purchases.filter((p) => loc === 'all' || (p.branch_id ?? '') === loc)} suppliers={suppliers} branches={branches}
          canManage={canManage} formatAmount={formatAmount} onNew={(kind) => setBuying({ kind })}
          onView={(id) => setViewing({ kind: 'grn', id })} onShare={(id) => void shareDoc('grn', id)} />
      )}

      {tab === 'suppliers' && (
        <SuppliersTab ownerId={ownerId} suppliers={suppliers} items={items} purchases={purchases} canManage={canManage} canDelete={canDelete}
          formatAmount={formatAmount} onChanged={() => void load()} />
      )}

      {tab === 'dashboard' && (
        <InsightsTab branchId={loc === 'all' ? null : loc || null} branches={branches} formatAmount={formatAmount} />
      )}
      {tab === 'reports' && (
        <StockReportTab branchId={loc === 'all' ? null : loc || null} branches={branches} catLabel={catLabel} formatAmount={formatAmount} />
      )}

      {tab === 'history' && (
        <div className="overflow-hidden rounded-2xl bg-card shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
          <div className="flex flex-wrap items-center gap-2 border-b border-[#efeef5] p-3 dark:border-white/8">
            <select value={historyItem} onChange={(e) => setHistoryItem(e.target.value)} className={`${selectCls.replace('w-full ', '')} w-auto min-w-[200px]`} aria-label="Product">
              <option value="">All products</option>
              {items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
            </select>
            <span className="text-[12.5px] text-gray-500">Latest {moves.length} movements{multi && loc !== 'all' ? ` at ${branchName[loc]}` : ''}</span>
          </div>
          {shownMoves.length === 0 ? (
            <p className="px-6 py-14 text-center text-sm text-gray-500">No stock movements yet.</p>
          ) : (
            <ul className="divide-y divide-[#f2f1f7] dark:divide-white/5">
              {movePages.rows.map((m) => {
                const k = KIND_META[m.kind ?? (m.adjustment >= 0 ? 'received' : 'used')] ?? KIND_META.used
                const unit = itemById[m.item_id]?.unit ?? ''
                return (
                  <li key={m.id} className="flex items-center gap-3 px-4 py-2.5">
                    <span className={`flex size-8 shrink-0 items-center justify-center rounded-lg ${k.tint}`}><k.icon className="size-3.5" /></span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-gray-900">{itemById[m.item_id]?.name ?? 'Deleted product'} <span className="font-normal text-gray-500">· {m.reason}</span></p>
                      <p className="text-[12px] text-gray-500">{k.label}{multi && m.branch_id ? ` · ${branchName[m.branch_id] ?? ''}` : ''} · {m.adjusted_by ?? '—'} · {formatDistanceToNow(new Date(m.created_at), { addSuffix: true })}</p>
                    </div>
                    <div className="text-right">
                      <p className={`font-semibold tabular-nums ${Number(m.adjustment) >= 0 ? 'text-[#157f5d]' : 'text-gray-900'}`}>{Number(m.adjustment) >= 0 ? '+' : ''}{qtyText(Number(m.adjustment))} {unit}</p>
                      {m.quantity_after !== null && <p className="text-[12px] text-gray-500">{qtyText(Number(m.quantity_after))} left{multi && m.branch_id ? ' there' : ''}</p>}
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
          <div className="border-t border-[#efeef5] px-3 dark:border-white/8">
            <Pagination page={movePages.page} size={movePages.size} total={movePages.total} onPage={movePages.setPage} onSize={movePages.setSize} label="movements" />
          </div>
        </div>
      )}

      {editing && (
        <ProductDialog
          item={editing === 'new' ? null : editing}
          ownerId={ownerId} isOwner={isOwner} catLabel={catLabel} services={services}
          usage={editing === 'new' ? [] : usage.filter((u) => u.item_id === editing.id)}
          suppliers={suppliers} branches={branches} branchId={multi ? dialogBranch : (branches[0]?.id ?? null)}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); void load() }}
        />
      )}
      {moving && (
        <MoveDialog item={moving.item} initialKind={moving.kind} levels={levels} branches={branches}
          branchId={multi ? dialogBranch : (branches[0]?.id ?? '')}
          onClose={() => setMoving(null)} onSaved={() => { setMoving(null); void load() }} />
      )}
      {buying && (
        <PurchaseDialog kind={buying.kind} ownerId={ownerId} items={items} levels={levels} suppliers={suppliers} branches={branches}
          branchId={multi ? dialogBranch : (branches[0]?.id ?? '')} itemId={buying.itemId} formatAmount={formatAmount}
          onClose={() => setBuying(null)} onSaved={() => { setBuying(null); void load() }} />
      )}
      {poEditing && (
        <PODialog ownerId={ownerId} order={poEditing === 'new' ? null : poEditing} presetItemId={poEditing === 'new' ? poPreset : undefined} items={items} levels={levels} suppliers={suppliers} branches={branches}
          branchId={multi ? dialogBranch : (branches[0]?.id ?? '')} formatAmount={formatAmount}
          onClose={() => { setPoEditing(null); setPoPreset(undefined) }}
          onSaved={(id, send) => { setPoEditing(null); setPoPreset(undefined); setTab('orders'); void load(); if (send) void (async () => { const d = await loadDoc('po', id); if (d) setSharing(d) })() }} />
      )}
      {receiving && (
        <ReceiveDialog order={receiving} supplierName={suppliers.find((x) => x.id === receiving.supplier_id)?.name ?? 'the supplier'} formatAmount={formatAmount}
          onClose={() => setReceiving(null)} onSaved={() => { setReceiving(null); void load() }} />
      )}
      {viewing && (
        <DocViewDialog kind={viewing.kind} id={viewing.id} timezone={timezone} canManage={canManage}
          onClose={() => setViewing(null)} onChanged={() => void load()} />
      )}
      {sharing && (
        <ShareDocDialog open onOpenChange={(o) => { if (!o) setSharing(null) }} doc={sharing} timezone={timezone}
          prepare={sharing.kind === 'po' && sharing.id ? () => sendAndLoad(sharing.id!) : undefined}
          onShared={() => void load()} />
      )}
    </div>
  )
}
