'use client'

import { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { can } from '@/lib/permissions'
import { useCurrency } from '@/hooks/useCurrency'
import type { Service, Deal } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { FileSpreadsheet, Scissors, Plus, Pencil, Trash2, Loader2, Gift, ListChecks, Layers, FolderTree, Search, EyeOff } from 'lucide-react'
import { Pagination, usePaged } from '@/components/ui/pagination'
import { LevelPricingPanel } from '@/components/services/LevelPricingPanel'
import { ServiceOptionsDialog } from '@/components/services/ServiceOptionsDialog'
import { CategoriesDialog, type Category } from '@/components/services/CategoriesDialog'
import { BrandLoader } from '@/components/brand/BrandLoader'
import { BulkImportDialog } from '@/components/import/BulkImportDialog'
import { useConfirm } from '@/components/ConfirmProvider'

const emptyServiceForm = { name: '', duration: '', price: '', category_id: '', description: '', processing: '', finishing: '', buffer_before: '', buffer_after: '' }
type ServiceRow = Service & { category_id?: string | null; description?: string | null; processing_minutes?: number; finishing_minutes?: number; buffer_before?: number; buffer_after?: number; online_bookable?: boolean }
// one colour per category, so a category reads the same everywhere on the page
const CAT_COLORS = ['#7c6fd6', '#d9739b', '#2f9e8f', '#d48a2c', '#4f86d6', '#a066c2', '#6b9e3a', '#c45c5c']
const fmtMin = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`)
const minutes = (v: string) => (v.trim() === '' ? 0 : Math.round(Number(v)))
const emptyDealForm = { name: '', description: '', price: '', validity_days: '', service_ids: [] as string[] }

export default function ServicesPage() {
  const askConfirm = useConfirm()
  const { role, ownerId, isOwner, permissions } = useUserContext()
  const canManageSvc = can({ isOwner, role, permissions }, 'services_manage')
  const canDeleteSvc = can({ isOwner, role, permissions }, 'services_delete')
  const [importOpen, setImportOpen] = useState(false)
  const router = useRouter()
  const { formatAmount, currency } = useCurrency()

  const [services, setServices] = useState<ServiceRow[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [catsOpen, setCatsOpen] = useState(false)
  const [hasTiming, setHasTiming] = useState(true)
  const [deals, setDeals] = useState<(Deal & { deal_services?: { services: Service }[] })[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState<string | null>(null)

  // Service dialog
  const [serviceDialogOpen, setServiceDialogOpen] = useState(false)
  const [editingServiceId, setEditingServiceId] = useState<string | null>(null)
  const [serviceForm, setServiceForm] = useState(emptyServiceForm)

  // Deal dialog
  const [dealDialogOpen, setDealDialogOpen] = useState(false)
  const [editingDealId, setEditingDealId] = useState<string | null>(null)
  const [dealForm, setDealForm] = useState(emptyDealForm)

  // Options (customizations) dialog
  const [optionsFor, setOptionsFor] = useState<Service | null>(null)
  const [optionCounts, setOptionCounts] = useState<Record<string, number>>({})
  // who does each service (23 Dec update)
  const [team, setTeam] = useState<{ id: string; name: string; all_services?: boolean }[]>([])
  const [doneBy, setDoneBy] = useState<Record<string, string[]> | null>(null)
  const [svcQ, setSvcQ] = useState('')
  const [svcCat, setSvcCat] = useState('')
  const [dealQ, setDealQ] = useState('')

  // services in menu order (category, then name), filtered; paged with category headings inside each page
  const catIndex = useMemo(() => Object.fromEntries(categories.map((c, i) => [c.id, i])), [categories])
  const catColor = (id?: string | null) => (id && catIndex[id] !== undefined ? CAT_COLORS[catIndex[id] % CAT_COLORS.length] : '#a3a2b8')
  const shownServices = useMemo(() => {
    const term = svcQ.trim().toLowerCase()
    const known = (id?: string | null) => !!id && catIndex[id] !== undefined
    return services
      .filter((sv) => (!term || sv.name.toLowerCase().includes(term) || (sv.description ?? '').toLowerCase().includes(term)) &&
        (!svcCat || (svcCat === '__none' ? !known(sv.category_id) : sv.category_id === svcCat)))
      .sort((a, b) => (known(a.category_id) ? catIndex[a.category_id!] : 1e6) - (known(b.category_id) ? catIndex[b.category_id!] : 1e6) || a.name.localeCompare(b.name))
  }, [services, svcQ, svcCat, catIndex])
  const svcPages = usePaged(shownServices, 'services', [svcQ, svcCat])
  const shownDeals = useMemo(() => {
    const term = dealQ.trim().toLowerCase()
    return deals.filter((d) => !term || d.name.toLowerCase().includes(term) || (d.deal_services ?? []).some((x) => x.services?.name.toLowerCase().includes(term)))
  }, [deals, dealQ])
  const dealPages = usePaged(shownDeals, 'deals', [dealQ])
  /** "Everyone", "Maya, Jordan", or nobody (then it can't be booked) */
  function doneByText(serviceId: string): { text: string; warn: boolean; title: string } | null {
    if (!doneBy) return null
    const people = team.filter((t) => t.all_services !== false || (doneBy[serviceId] ?? []).includes(t.id))
    if (!people.length) return { text: 'Nobody yet', warn: true, title: 'No active team member does this service, so it can’t be booked. Choose who does it on the Staff page.' }
    if (people.length === team.length) return { text: 'Whole team', warn: false, title: people.map((p) => p.name).join(', ') }
    return { text: people.length <= 2 ? people.map((p) => p.name.split(' ')[0]).join(', ') : `${people.length} people`, warn: false, title: people.map((p) => p.name).join(', ') }
  }

  useEffect(() => {
    if (!['owner', 'manager'].includes(role)) { router.replace('/appointments'); return }
    loadAll()
  }, [role, router]) // eslint-disable-line react-hooks/exhaustive-deps

  async function loadAll() {
    const supabase = createClient()
    const [svcRes, dealRes] = await Promise.all([
      supabase.from('services').select('*').eq('user_id', ownerId).order('name'),
      supabase.from('deals').select('*, deal_services(services(*))').eq('user_id', ownerId).order('name'),
    ])
    setServices(svcRes.data ?? [])
    setHasTiming(!svcRes.data?.length || 'processing_minutes' in (svcRes.data[0] as object))
    const cats = await supabase.from('service_categories').select('id, name, sort').eq('owner_id', ownerId).order('sort').order('name')
    setCategories(cats.error ? [] : (cats.data as Category[]))
    const oq = await supabase.from('service_questions').select('service_id').eq('owner_id', ownerId)
    const counts: Record<string, number> = {}
    for (const q of (oq.error ? [] : oq.data ?? []) as { service_id: string }[]) counts[q.service_id] = (counts[q.service_id] ?? 0) + 1
    setOptionCounts(counts)
    setDeals((dealRes.data as unknown as (Deal & { deal_services: { services: Service }[] })[]) ?? [])
    const [st, ss] = await Promise.all([
      supabase.from('staff').select('*').eq('user_id', ownerId).eq('is_active', true).order('name'),
      supabase.from('staff_services').select('staff_id, service_id').eq('owner_id', ownerId),
    ])
    const people = ((st.data ?? []) as { id: string; name: string; all_services?: boolean; provides_services?: boolean | null }[]).filter((x) => x.provides_services !== false)
    setTeam(people)
    if (ss.error || people.some((x) => !('all_services' in x))) setDoneBy(null)
    else {
      const m: Record<string, string[]> = {}
      for (const r of (ss.data ?? []) as { staff_id: string; service_id: string }[]) (m[r.service_id] ??= []).push(r.staff_id)
      setDoneBy(m)
    }
    setLoading(false)
  }

  // ── Services CRUD ──

  function openCreateService() {
    setEditingServiceId(null)
    setServiceForm(emptyServiceForm)
    setServiceDialogOpen(true)
  }

  function openEditService(service: Service) {
    setEditingServiceId(service.id)
    const sv = service as ServiceRow
    setServiceForm({
      name: sv.name, duration: String(sv.duration), price: String(sv.price),
      category_id: sv.category_id ?? '', description: sv.description ?? '',
      processing: sv.processing_minutes ? String(sv.processing_minutes) : '', finishing: sv.finishing_minutes ? String(sv.finishing_minutes) : '',
      buffer_before: sv.buffer_before ? String(sv.buffer_before) : '', buffer_after: sv.buffer_after ? String(sv.buffer_after) : '',
    })
    setServiceDialogOpen(true)
  }

  async function handleSaveService(e: React.FormEvent) {
    e.preventDefault()
    if (!serviceForm.name.trim() || !serviceForm.duration || !serviceForm.price) {
      toast.error('Please fill all fields')
      return
    }
    const duration = parseInt(serviceForm.duration)
    const t = { p: minutes(serviceForm.processing), f: minutes(serviceForm.finishing), bb: minutes(serviceForm.buffer_before), ba: minutes(serviceForm.buffer_after) }
    if ([t.p, t.f, t.bb, t.ba].some((x) => !Number.isFinite(x) || x < 0) || t.bb > 120 || t.ba > 120) { toast.error('Check the timing minutes (buffers up to 120)'); return }
    if (t.p > 0 && t.p + t.f > duration - 5) { toast.error(`Processing + finishing must leave at least 5 minutes of work in a ${duration}-minute service`); return }
    setSaving(true)
    const supabase = createClient()

    const payload = {
      name: serviceForm.name.trim(),
      duration,
      price: parseFloat(serviceForm.price),
      user_id: ownerId,
      // the 4 Dec update adds these columns; older databases save without them
      ...(hasTiming ? {
        category_id: serviceForm.category_id || null,
        description: serviceForm.description.trim() || null,
        processing_minutes: t.p, finishing_minutes: t.p > 0 ? t.f : 0, buffer_before: t.bb, buffer_after: t.ba,
      } : {}),
    }

    if (editingServiceId) {
      const { error } = await supabase.from('services').update(payload).eq('id', editingServiceId)
      if (error) { toast.error(error.message); setSaving(false); return }
      toast.success('Service updated')
    } else {
      const { error } = await supabase.from('services').insert(payload)
      if (error) { toast.error(error.message); setSaving(false); return }
      toast.success('Service added')
    }

    setServiceDialogOpen(false)
    await loadAll()
    setSaving(false)
  }

  async function handleDeleteService(id: string) {
    if (!(await askConfirm({ title: 'Delete this service?', body: 'It’s removed from your menu and booking page. Past sales keep its name and amount in your reports.', confirmLabel: 'Delete', danger: true }))) return
    setDeleting(id)
    const supabase = createClient()
    const { error } = await supabase.from('services').delete().eq('id', id)
    if (error) { toast.error(error.message) } else { toast.success('Service deleted') }
    await loadAll()
    setDeleting(null)
  }

  // ── Deals CRUD ──

  function openCreateDeal() {
    setEditingDealId(null)
    setDealForm(emptyDealForm)
    setDealDialogOpen(true)
  }

  function openEditDeal(deal: Deal & { deal_services?: { services: Service }[] }) {
    setEditingDealId(deal.id)
    const svcIds = (deal.deal_services ?? []).map(ds => ds.services?.id).filter(Boolean) as string[]
    setDealForm({
      name: deal.name,
      description: deal.description ?? '',
      price: String(deal.price),
      validity_days: deal.validity_days != null ? String(deal.validity_days) : '',
      service_ids: svcIds,
    })
    setDealDialogOpen(true)
  }

  function toggleDealService(id: string) {
    setDealForm(f => ({
      ...f,
      service_ids: f.service_ids.includes(id) ? f.service_ids.filter(s => s !== id) : [...f.service_ids, id],
    }))
  }

  async function handleSaveDeal(e: React.FormEvent) {
    e.preventDefault()
    if (!dealForm.name.trim() || !dealForm.price) {
      toast.error('Name and price are required')
      return
    }
    setSaving(true)
    const supabase = createClient()

    const payload = {
      name: dealForm.name.trim(),
      description: dealForm.description.trim() || null,
      price: parseFloat(dealForm.price),
      validity_days: dealForm.validity_days ? parseInt(dealForm.validity_days) : null,
      user_id: ownerId,
    }

    if (editingDealId) {
      const { error } = await supabase.from('deals').update(payload).eq('id', editingDealId)
      if (error) { toast.error(error.message); setSaving(false); return }
      await supabase.from('deal_services').delete().eq('deal_id', editingDealId)
      if (dealForm.service_ids.length > 0) {
        await supabase.from('deal_services').insert(
          dealForm.service_ids.map(sid => ({ deal_id: editingDealId, service_id: sid, user_id: ownerId }))
        )
      }
      toast.success('Deal updated')
    } else {
      const { data: newDeal, error } = await supabase.from('deals').insert(payload).select('id').single()
      if (error) { toast.error(error.message); setSaving(false); return }
      if (dealForm.service_ids.length > 0 && newDeal) {
        await supabase.from('deal_services').insert(
          dealForm.service_ids.map(sid => ({ deal_id: newDeal.id, service_id: sid, user_id: ownerId }))
        )
      }
      toast.success('Deal created')
    }

    setDealDialogOpen(false)
    await loadAll()
    setSaving(false)
  }

  async function handleDeleteDeal(id: string) {
    if (!(await askConfirm({ title: 'Delete this deal?', body: 'It can no longer be chosen at checkout. Past sales are not changed.', confirmLabel: 'Delete', danger: true }))) return
    setDeleting(id)
    const supabase = createClient()
    const { error } = await supabase.from('deals').delete().eq('id', id)
    if (error) { toast.error(error.message) } else { toast.success('Deal deleted') }
    await loadAll()
    setDeleting(null)
  }

  if (!['owner', 'manager'].includes(role)) return null

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <Scissors className="w-6 h-6 text-primary" />
            Services & Deals
          </h1>
          <p className="text-sm text-gray-500 mt-0.5">Manage your menu and packages</p>
        </div>
      </div>

      <Tabs defaultValue="services">
        <TabsList className="mb-6 max-w-full justify-start overflow-x-auto [&>*]:shrink-0">
          <TabsTrigger value="services" className="gap-2">
            <Scissors className="w-4 h-4" /> Services ({services.length})
          </TabsTrigger>
          <TabsTrigger value="deals" className="gap-2">
            <Gift className="w-4 h-4" /> Deals & Packages ({deals.length})
          </TabsTrigger>
          <TabsTrigger value="levels" className="gap-2">
            <Layers className="w-4 h-4" /> Stylist levels
          </TabsTrigger>
        </TabsList>

        {/* ── SERVICES TAB ── */}
        <TabsContent value="services">
          <div className="flex flex-wrap justify-end items-center gap-2 mb-4">
            {services.length > 0 && (
              <div className="relative mr-auto min-w-[200px] flex-1 sm:max-w-xs">
                <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-gray-400" />
                <Input value={svcQ} onChange={(e) => setSvcQ(e.target.value)} placeholder="Search services" className="pl-9" aria-label="Search services" />
              </div>
            )}
            {categories.length > 0 && services.length > 0 && (
              <select value={svcCat} onChange={(e) => setSvcCat(e.target.value)} aria-label="Category"
                className="h-9 rounded-[10px] border border-input bg-card px-2.5 text-sm outline-none focus-visible:ring-4 focus-visible:ring-[#6a5fc9]/15">
                <option value="">All categories</option>
                {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                <option value="__none">Other services</option>
              </select>
            )}
            {hasTiming && canManageSvc && (
              <Button variant="outline" onClick={() => setCatsOpen(true)} className="gap-2">
                <FolderTree className="w-4 h-4" /> <span className="hidden sm:inline">Categories</span>
              </Button>
            )}
            {canManageSvc && (
<Button variant="outline" onClick={() => setImportOpen(true)} className="gap-2" aria-label="Import or export">
              <FileSpreadsheet className="w-4 h-4" /> <span className="hidden sm:inline">Import / export</span>
            </Button>
)}
            {canManageSvc && (
<Button onClick={openCreateService} className="bg-primary hover:bg-primary/90 gap-2">
              <Plus className="w-4 h-4" />
              <span className="hidden sm:inline">Add Service</span>
              <span className="sm:hidden">Add</span>
            </Button>
)}
          </div>

          {loading ? (
            <div className="flex items-center justify-center h-48">
              <BrandLoader />
            </div>
          ) : services.length === 0 ? (
            <div className="text-center py-16">
              <div className="w-16 h-16 bg-primary/10 rounded-2xl flex items-center justify-center mx-auto mb-4">
                <Scissors className="w-8 h-8 text-primary" />
              </div>
              <h3 className="text-lg font-semibold text-gray-900 mb-1">No services yet</h3>
              <p className="text-gray-400 text-sm mb-6">Add your first service to get started</p>
              {canManageSvc && (
<Button onClick={openCreateService} className="bg-primary hover:bg-primary/90 gap-2">
                <Plus className="w-4 h-4" /> Add Your First Service
              </Button>
)}
            </div>
          ) : (
            <div className="overflow-hidden rounded-2xl bg-card shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
              {shownServices.length === 0 ? (
                <p className="px-6 py-12 text-center text-sm text-gray-500">No services match. Try another search or category.</p>
              ) : (
              <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-sm">
                <thead className="border-b border-[#efeef5] bg-[#faf9fd] text-left dark:border-white/8 dark:bg-white/3">
                  <tr>
                    <th className="px-4 py-2.5">Service</th>
                    <th className="px-3 py-2.5">Duration</th>
                    <th className="px-3 py-2.5 text-right">Price</th>
                    {doneBy && <th className="hidden px-3 py-2.5 md:table-cell">Done by</th>}
                    <th className="hidden px-3 py-2.5 lg:table-cell">Options</th>
                    <th className="px-3 py-2.5" />
                  </tr>
                </thead>
                <tbody>
                  {svcPages.rows.map((service, i) => {
                    const prev = svcPages.rows[i - 1]
                    const known = !!service.category_id && catIndex[service.category_id] !== undefined
                    const groupKey = known ? service.category_id : ''
                    const prevKey = prev ? (prev.category_id && catIndex[prev.category_id] !== undefined ? prev.category_id : '') : null
                    const heading = categories.length > 0 && groupKey !== prevKey
                    const groupCount = shownServices.filter((x) => (x.category_id && catIndex[x.category_id] !== undefined ? x.category_id : '') === groupKey).length
                    const extra = (service.processing_minutes ?? 0) > 0 || (service.buffer_before ?? 0) > 0 || (service.buffer_after ?? 0) > 0
                    const who = doneByText(service.id)
                    return (
                      <FragmentRow key={service.id} heading={heading ? (
                        <tr className="bg-[#fbfbfd] dark:bg-white/2">
                          <td colSpan={doneBy ? 6 : 5} className="px-4 pt-3 pb-1.5 text-[11.5px] font-semibold tracking-[0.06em] text-gray-500 uppercase">
                            <span className="inline-flex items-center gap-2"><span className="size-2 rounded-full" style={{ background: catColor(groupKey) }} />{known ? categories[catIndex[groupKey!]].name : 'Other services'} <span className="font-normal tracking-normal normal-case text-gray-400">· {groupCount}</span></span>
                          </td>
                        </tr>
                      ) : null}>
                        <tr className="group border-b border-[#efeef5] last:border-0 hover:bg-[#f8f7fc] dark:border-white/6 dark:hover:bg-white/3">
                          <td className="px-4 py-2.5">
                            <div className="flex items-start gap-2.5">
                              {categories.length > 0 && <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ background: catColor(service.category_id) }} aria-hidden="true" />}
                              <div className="min-w-0">
                                <p className="font-medium text-gray-900">{service.name}{service.online_bookable === false && <span title="Not offered on your online booking page" className="ml-2 inline-flex items-center gap-1 rounded-full bg-gray-100 px-1.5 py-px align-middle text-[10.5px] font-medium text-gray-500"><EyeOff className="size-3" /> Not online</span>}</p>
                                {service.description && <p className="line-clamp-1 max-w-md text-xs text-gray-500">{service.description}</p>}
                              </div>
                            </div>
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap text-gray-700">
                            {fmtMin(Number(service.duration))}
                            {extra && <span className="block text-[11.5px] text-gray-400">{[(service.processing_minutes ?? 0) > 0 && `${service.processing_minutes} min processing`, ((service.buffer_before ?? 0) + (service.buffer_after ?? 0)) > 0 && `${(service.buffer_before ?? 0) + (service.buffer_after ?? 0)} min buffer`].filter(Boolean).join(' · ')}</span>}
                          </td>
                          <td className="px-3 py-2.5 text-right font-semibold whitespace-nowrap text-gray-900 tabular-nums">{formatAmount(service.price)}</td>
                          {doneBy && (
                            <td className="hidden px-3 py-2.5 md:table-cell">
                              {who && <span title={who.title} className={`text-xs ${who.warn ? 'font-medium text-amber-700' : 'text-gray-600'}`}>{who.text}</span>}
                            </td>
                          )}
                          <td className="hidden px-3 py-2.5 lg:table-cell">
                            <button type="button" onClick={() => setOptionsFor(service)} className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
                              <ListChecks className="size-3.5" />{optionCounts[service.id] ? `${optionCounts[service.id]} question${optionCounts[service.id] === 1 ? '' : 's'}` : 'Add options'}
                            </button>
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="flex justify-end gap-1">
                              <Button size="icon-sm" variant="ghost" className="lg:hidden" title="Options" aria-label={`Options for ${service.name}`} onClick={() => setOptionsFor(service)}><ListChecks className="size-4" /></Button>
                              {canManageSvc && <Button size="icon-sm" variant="ghost" title="Edit" aria-label={`Edit ${service.name}`} onClick={() => openEditService(service)}><Pencil className="size-4" /></Button>}
                              {canDeleteSvc && (
                                <Button size="icon-sm" variant="ghost" title="Delete" aria-label={`Delete ${service.name}`} className="text-red-600 hover:bg-red-50" disabled={deleting === service.id} onClick={() => handleDeleteService(service.id)}>
                                  {deleting === service.id ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      </FragmentRow>
                    )
                  })}
                </tbody>
              </table>
              </div>
              )}
              <div className="border-t border-[#efeef5] px-3 dark:border-white/8">
                <Pagination page={svcPages.page} size={svcPages.size} total={svcPages.total} onPage={svcPages.setPage} onSize={svcPages.setSize} label="services" />
              </div>
            </div>
          )}
        </TabsContent>

        {/* ── DEALS TAB ── */}
        <TabsContent value="deals">
          <div className="flex flex-wrap justify-end items-center gap-2 mb-4">
            {deals.length > 0 && (
              <div className="relative mr-auto min-w-[200px] flex-1 sm:max-w-xs">
                <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-gray-400" />
                <Input value={dealQ} onChange={(e) => setDealQ(e.target.value)} placeholder="Search deals or services" className="pl-9" aria-label="Search deals" />
              </div>
            )}
            {canManageSvc && (
<Button onClick={openCreateDeal} className="bg-primary hover:bg-primary/90 gap-2">
              <Plus className="w-4 h-4" />
              Create Deal
            </Button>
)}
          </div>

          {loading ? (
            <div className="flex items-center justify-center h-48">
              <BrandLoader />
            </div>
          ) : deals.length === 0 ? (
            <div className="text-center py-16">
              <div className="w-16 h-16 bg-primary/10 rounded-2xl flex items-center justify-center mx-auto mb-4">
                <Gift className="w-8 h-8 text-primary" />
              </div>
              <h3 className="text-lg font-semibold text-gray-900 mb-1">No deals yet</h3>
              <p className="text-gray-400 text-sm mb-6">Create combo packages to attract more clients</p>
              {canManageSvc && (
<Button onClick={openCreateDeal} className="bg-primary hover:bg-primary/90 gap-2">
                <Plus className="w-4 h-4" /> Create Your First Deal
              </Button>
)}
            </div>
          ) : (
            <div className="overflow-hidden rounded-2xl bg-card shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
              {shownDeals.length === 0 ? <p className="px-6 py-12 text-center text-sm text-gray-500">No deals match.</p> : (
              <div className="overflow-x-auto">
              <table className="w-full min-w-[680px] text-sm">
                <thead className="border-b border-[#efeef5] bg-[#faf9fd] text-left dark:border-white/8 dark:bg-white/3">
                  <tr><th className="px-4 py-2.5">Deal</th><th className="px-3 py-2.5">Includes</th><th className="px-3 py-2.5 text-right">Price</th><th className="hidden px-3 py-2.5 md:table-cell">Valid for</th><th className="px-3 py-2.5" /></tr>
                </thead>
                <tbody>
                  {dealPages.rows.map((deal) => {
                    const includedSvcs = (deal.deal_services ?? []).map(ds => ds.services).filter(Boolean)
                    const originalPrice = includedSvcs.reduce((t, svc) => t + Number(svc.price), 0)
                    const saving = originalPrice - deal.price
                    return (
                      <tr key={deal.id} className={`border-b border-[#efeef5] last:border-0 hover:bg-[#f8f7fc] dark:border-white/6 dark:hover:bg-white/3 ${deal.is_active === false ? 'opacity-60' : ''}`}>
                        <td className="px-4 py-2.5">
                          <p className="font-medium text-gray-900">{deal.name}{deal.is_active === false && <span className="ml-2 text-xs font-normal text-gray-500">(inactive)</span>}</p>
                          {deal.description && <p className="line-clamp-1 max-w-xs text-xs text-gray-500">{deal.description}</p>}
                        </td>
                        <td className="max-w-[320px] px-3 py-2.5">
                          <div className="flex flex-wrap gap-1">
                            {includedSvcs.slice(0, 3).map((svc) => <span key={svc.id} className="rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-600 dark:bg-white/10 dark:text-gray-300">{svc.name}</span>)}
                            {includedSvcs.length > 3 && <span className="px-1 py-0.5 text-xs text-gray-500" title={includedSvcs.slice(3).map((x) => x.name).join(', ')}>+{includedSvcs.length - 3} more</span>}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap">
                          <p className="font-semibold text-gray-900 tabular-nums">{formatAmount(deal.price)}</p>
                          {saving > 0 && originalPrice > 0 && <p className="text-[11.5px] text-green-700">saves {formatAmount(saving)} <span className="text-gray-400 line-through">{formatAmount(originalPrice)}</span></p>}
                        </td>
                        <td className="hidden px-3 py-2.5 text-gray-600 md:table-cell">{deal.validity_days ? `${deal.validity_days} days` : '—'}</td>
                        <td className="px-3 py-2.5">
                          <div className="flex justify-end gap-1">
                            {canManageSvc && <Button size="icon-sm" variant="ghost" title="Edit" aria-label={`Edit ${deal.name}`} onClick={() => openEditDeal(deal)}><Pencil className="size-4" /></Button>}
                            {canDeleteSvc && (
                              <Button size="icon-sm" variant="ghost" title="Delete" aria-label={`Delete ${deal.name}`} className="text-red-600 hover:bg-red-50" disabled={deleting === deal.id} onClick={() => handleDeleteDeal(deal.id)}>
                                {deleting === deal.id ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              </div>
              )}
              <div className="border-t border-[#efeef5] px-3 dark:border-white/8">
                <Pagination page={dealPages.page} size={dealPages.size} total={dealPages.total} onPage={dealPages.setPage} onSize={dealPages.setSize} label="deals" />
              </div>
            </div>
          )}
        </TabsContent>

        <TabsContent value="levels">
          <LevelPricingPanel ownerId={ownerId} isOwner={isOwner} services={services} money={formatAmount} currency={currency} />
        </TabsContent>
      </Tabs>

      <CategoriesDialog open={catsOpen} onOpenChange={setCatsOpen} ownerId={ownerId} categories={categories} onChanged={loadAll} />

      <ServiceOptionsDialog open={!!optionsFor} onOpenChange={(o) => { if (!o) setOptionsFor(null) }} ownerId={ownerId}
        service={optionsFor} currency={currency}
        onSaved={(n) => optionsFor && setOptionCounts((c) => ({ ...c, [optionsFor.id]: n }))} />

      {/* Service Add/Edit Dialog */}
      <Dialog open={serviceDialogOpen} onOpenChange={setServiceDialogOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{editingServiceId ? 'Edit Service' : 'Add New Service'}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSaveService} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="name">Service Name</Label>
              <Input id="name" placeholder="e.g. Hair Cut, Facial" value={serviceForm.name}
                onChange={(e) => setServiceForm({ ...serviceForm, name: e.target.value })} required className="h-9" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="duration">Duration (mins)</Label>
                <Input id="duration" type="number" min="5" max="480" placeholder="30" value={serviceForm.duration}
                  onChange={(e) => setServiceForm({ ...serviceForm, duration: e.target.value })} required className="h-9" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="price">Price ({currency})</Label>
                <Input id="price" type="number" min="0" step="any" placeholder="0" value={serviceForm.price}
                  onChange={(e) => setServiceForm({ ...serviceForm, price: e.target.value })} required className="h-9" />
              </div>
            </div>
            {hasTiming && (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="svc-cat">Category</Label>
                  <select id="svc-cat" value={serviceForm.category_id} onChange={(e) => setServiceForm({ ...serviceForm, category_id: e.target.value })}
                    className="h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm">
                    <option value="">No category</option>
                    {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                  {categories.length === 0 && <button type="button" onClick={() => setCatsOpen(true)} className="text-xs text-primary hover:underline">Add categories</button>}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="svc-desc">Description <span className="font-normal text-gray-400">(shown when booking online)</span></Label>
                  <textarea id="svc-desc" rows={2} maxLength={1000} value={serviceForm.description} placeholder="What's included, who it's for…"
                    onChange={(e) => setServiceForm({ ...serviceForm, description: e.target.value })}
                    className="w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm" />
                </div>
                <details className="rounded-lg border border-gray-100 px-3 py-2" open={!!(serviceForm.processing || serviceForm.buffer_before || serviceForm.buffer_after)}>
                  <summary className="cursor-pointer text-sm font-medium text-gray-800">Processing &amp; buffer time</summary>
                  <p className="mt-1 text-xs text-gray-500">Processing: the stylist is free to take another client (e.g. while colour develops). Buffer: time blocked before or after for set-up and cleaning.</p>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    {([['processing', 'Processing (min)'], ['finishing', 'Finishing after (min)'], ['buffer_before', 'Buffer before'], ['buffer_after', 'Buffer after']] as const).map(([k, l]) => (
                      <div key={k} className="space-y-1">
                        <Label className="text-xs" htmlFor={`svc-${k}`}>{l}</Label>
                        <Input id={`svc-${k}`} type="number" min="0" max={k.startsWith('buffer') ? 120 : 600} step="5" placeholder="0" value={serviceForm[k]}
                          disabled={k === 'finishing' && !serviceForm.processing}
                          onChange={(e) => setServiceForm({ ...serviceForm, [k]: e.target.value })} className="h-9" />
                      </div>
                    ))}
                  </div>
                  {minutes(serviceForm.processing) > 0 && Number(serviceForm.duration) > 0 && (
                    <p className="mt-2 text-xs text-gray-600">
                      Stylist busy for the first {Math.max(0, Number(serviceForm.duration) - minutes(serviceForm.processing) - minutes(serviceForm.finishing))} min, free for {minutes(serviceForm.processing)} min{minutes(serviceForm.finishing) ? `, then busy for the last ${minutes(serviceForm.finishing)} min` : ''}.
                    </p>
                  )}
                </details>
              </>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setServiceDialogOpen(false)} size="sm">Cancel</Button>
              <Button type="submit" className="bg-primary hover:bg-primary/90" size="sm" disabled={saving}>
                {saving && <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />}
                {editingServiceId ? 'Update' : 'Add Service'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Deal Add/Edit Dialog */}
      <Dialog open={dealDialogOpen} onOpenChange={setDealDialogOpen}>
        <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Gift className="w-4 h-4 text-primary" />
              {editingDealId ? 'Edit Deal' : 'Create New Deal'}
            </DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSaveDeal} className="space-y-4">
            <div className="space-y-1.5">
              <Label>Deal Name *</Label>
              <Input placeholder="e.g. Groom Package" value={dealForm.name}
                onChange={(e) => setDealForm({ ...dealForm, name: e.target.value })} required className="h-9" />
            </div>
            <div className="space-y-1.5">
              <Label>Description</Label>
              <Input placeholder="e.g. Haircut + Beard Trim + Cleansing" value={dealForm.description}
                onChange={(e) => setDealForm({ ...dealForm, description: e.target.value })} className="h-9" />
            </div>

            {/* Services selection */}
            <div className="space-y-2">
              <Label>Included Services</Label>
              <div className="rounded-xl border border-gray-200 bg-gray-50 p-3 space-y-2 max-h-48 overflow-y-auto">
                {services.map((s) => {
                  const selected = dealForm.service_ids.includes(s.id)
                  return (
                    <button key={s.id} type="button" onClick={() => toggleDealService(s.id)}
                      className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm transition-all ${
                        selected ? 'bg-primary text-white' : 'bg-white border border-gray-200 text-gray-700 hover:border-primary/40'
                      }`}>
                      <span>{s.name}</span>
                      <span className="text-xs opacity-75">{formatAmount(s.price)}</span>
                    </button>
                  )
                })}
              </div>
              {dealForm.service_ids.length > 0 && (
                <p className="text-xs text-gray-500">
                  Normal total: {formatAmount(services.filter(s => dealForm.service_ids.includes(s.id)).reduce((sum, s) => sum + s.price, 0))}
                </p>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Deal Price ({currency}) *</Label>
                <Input type="number" min="0" step="50" placeholder="1500" value={dealForm.price}
                  onChange={(e) => setDealForm({ ...dealForm, price: e.target.value })} required className="h-9" />
              </div>
              <div className="space-y-1.5">
                <Label>Valid for (days)</Label>
                <Input type="number" min="1" placeholder="e.g. 30" value={dealForm.validity_days}
                  onChange={(e) => setDealForm({ ...dealForm, validity_days: e.target.value })} className="h-9" />
              </div>
            </div>

            {dealForm.price && dealForm.service_ids.length > 0 && (
              <div className="bg-green-50 border border-green-200 rounded-xl p-3 text-sm">
                <div className="flex justify-between">
                  <span className="text-gray-600">Normal price</span>
                  <span className="line-through text-gray-400">
                    {formatAmount(services.filter(s => dealForm.service_ids.includes(s.id)).reduce((sum, s) => sum + s.price, 0))}
                  </span>
                </div>
                <div className="flex justify-between font-bold mt-1">
                  <span className="text-green-700">Deal price</span>
                  <span className="text-green-700">{formatAmount(parseFloat(dealForm.price) || 0)}</span>
                </div>
              </div>
            )}

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDealDialogOpen(false)} size="sm">Cancel</Button>
              <Button type="submit" className="bg-primary hover:bg-primary/90" size="sm" disabled={saving}>
                {saving && <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />}
                {editingDealId ? 'Update Deal' : 'Create Deal'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {ownerId && <BulkImportDialog kind="services" ownerId={ownerId} open={importOpen} onOpenChange={setImportOpen} onImported={() => void loadAll()} />}
    </div>
  )
}

/** A table row with an optional heading row above it (category headings inside a paged table). */
function FragmentRow({ heading, children }: { heading: React.ReactNode; children: React.ReactNode }) {
  return <>{heading}{children}</>
}
