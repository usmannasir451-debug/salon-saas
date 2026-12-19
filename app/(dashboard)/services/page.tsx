'use client'

import { useEffect, useState } from 'react'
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
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import { Badge } from '@/components/ui/badge'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { FileSpreadsheet, Scissors, Plus, Pencil, Trash2, Loader2, Clock, Banknote, Tag, Gift, ListChecks, Layers, FolderTree, Hourglass } from 'lucide-react'
import { LevelPricingPanel } from '@/components/services/LevelPricingPanel'
import { ServiceOptionsDialog } from '@/components/services/ServiceOptionsDialog'
import { CategoriesDialog, type Category } from '@/components/services/CategoriesDialog'
import { BrandLoader } from '@/components/brand/BrandLoader'
import { BulkImportDialog } from '@/components/import/BulkImportDialog'

const emptyServiceForm = { name: '', duration: '', price: '', category_id: '', description: '', processing: '', finishing: '', buffer_before: '', buffer_after: '' }
type ServiceRow = Service & { category_id?: string | null; description?: string | null; processing_minutes?: number; finishing_minutes?: number; buffer_before?: number; buffer_after?: number }
const minutes = (v: string) => (v.trim() === '' ? 0 : Math.round(Number(v)))
const emptyDealForm = { name: '', description: '', price: '', validity_days: '', service_ids: [] as string[] }

export default function ServicesPage() {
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

  useEffect(() => {
    if (!['owner', 'manager'].includes(role)) { router.replace('/appointments'); return }
    loadAll()
  }, [role, router]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!['owner', 'manager'].includes(role)) return null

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
    if (!confirm('Delete this service? This cannot be undone.')) return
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
    if (!confirm('Delete this deal?')) return
    setDeleting(id)
    const supabase = createClient()
    const { error } = await supabase.from('deals').delete().eq('id', id)
    if (error) { toast.error(error.message) } else { toast.success('Deal deleted') }
    await loadAll()
    setDeleting(null)
  }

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
        <TabsList className="mb-6">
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
          <div className="flex justify-end items-center gap-2 mb-4">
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
            <div className="space-y-6">
            {[...categories.map((c) => ({ id: c.id, name: c.name })), { id: '', name: categories.length ? 'Other services' : '' }]
              .map((g) => ({ g, list: services.filter((sv) => (sv.category_id ?? '') === g.id || (g.id === '' && sv.category_id && !categories.some((c) => c.id === sv.category_id))) }))
              .filter((x) => x.list.length > 0)
              .map(({ g, list }) => (
            <section key={g.id || 'none'}>
              {g.name && <h3 className="mb-2 text-xs font-semibold uppercase tracking-[0.06em] text-gray-500">{g.name} <span className="font-normal text-gray-400">· {list.length}</span></h3>}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
              {list.map((service) => (
                <Card key={service.id} className="border-gray-100 hover:shadow-md transition-shadow group">
                  <CardHeader className="pb-2">
                    <div className="flex items-start justify-between">
                      <div className="w-10 h-10 bg-primary/10 rounded-xl flex items-center justify-center flex-shrink-0">
                        <Scissors className="w-5 h-5 text-primary" />
                      </div>
                      <div className="flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                        {canManageSvc && (
<button onClick={() => openEditService(service)}
                          className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-400 hover:text-primary transition-colors">
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
)}
                        {canDeleteSvc && (
<button onClick={() => handleDeleteService(service.id)} disabled={deleting === service.id}
                          className="p-1.5 rounded-lg hover:bg-red-50 text-gray-400 hover:text-red-500 transition-colors">
                          {deleting === service.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                        </button>
)}
                      </div>
                    </div>
                    <CardTitle className="text-sm mt-2 text-gray-900 leading-tight">{service.name}</CardTitle>
                  </CardHeader>
                  <CardContent className="pt-0 space-y-2">
                    <Badge className="bg-green-50 text-green-700 border-green-200 gap-1 text-xs">
                      <Banknote className="w-3 h-3" />
                      {formatAmount(service.price)}
                    </Badge>
                    <div className="flex items-center gap-1.5 text-xs text-gray-500">
                      <Clock className="w-3.5 h-3.5 text-gray-400" />
                      {service.duration} minutes
                    </div>
                    {((service.processing_minutes ?? 0) > 0 || (service.buffer_before ?? 0) > 0 || (service.buffer_after ?? 0) > 0) && (
                      <div className="flex items-center gap-1.5 text-xs text-gray-500">
                        <Hourglass className="w-3.5 h-3.5 text-gray-400" />
                        {[(service.processing_minutes ?? 0) > 0 && `${service.processing_minutes} min processing`,
                          ((service.buffer_before ?? 0) + (service.buffer_after ?? 0)) > 0 && `${(service.buffer_before ?? 0) + (service.buffer_after ?? 0)} min buffer`].filter(Boolean).join(' · ')}
                      </div>
                    )}
                    <button type="button" onClick={() => setOptionsFor(service)}
                      className="flex items-center gap-1.5 text-xs font-medium text-primary hover:underline">
                      <ListChecks className="w-3.5 h-3.5" />
                      {optionCounts[service.id] ? `${optionCounts[service.id]} question${optionCounts[service.id] === 1 ? '' : 's'} · edit options` : 'Add options'}
                    </button>
                  </CardContent>
                </Card>
              ))}
            </div>
            </section>
              ))}
            </div>
          )}
        </TabsContent>

        {/* ── DEALS TAB ── */}
        <TabsContent value="deals">
          <div className="flex justify-end items-center gap-2 mb-4">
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
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {deals.map((deal) => {
                const includedSvcs = (deal.deal_services ?? []).map(ds => ds.services).filter(Boolean)
                const originalPrice = includedSvcs.reduce((s, svc) => s + Number(svc.price), 0)
                const saving = originalPrice - deal.price
                return (
                  <Card key={deal.id} className="border-gray-100 hover:shadow-md transition-shadow group">
                    <CardHeader className="pb-2">
                      <div className="flex items-start justify-between">
                        <div className="w-10 h-10 bg-primary/10 rounded-xl flex items-center justify-center flex-shrink-0">
                          <Gift className="w-5 h-5 text-primary" />
                        </div>
                        <div className="flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                          {canManageSvc && (
<button onClick={() => openEditDeal(deal)}
                            className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-400 hover:text-primary transition-colors">
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
)}
                          {canDeleteSvc && (
<button onClick={() => handleDeleteDeal(deal.id)} disabled={deleting === deal.id}
                            className="p-1.5 rounded-lg hover:bg-red-50 text-gray-400 hover:text-red-500 transition-colors">
                            {deleting === deal.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                          </button>
)}
                        </div>
                      </div>
                      <CardTitle className="text-sm mt-2 text-gray-900">{deal.name}</CardTitle>
                      {deal.description && <p className="text-xs text-gray-500">{deal.description}</p>}
                    </CardHeader>
                    <CardContent className="pt-0 space-y-2">
                      {/* Included services */}
                      <div className="flex flex-wrap gap-1">
                        {includedSvcs.map((svc) => (
                          <span key={svc.id} className="bg-gray-100 text-gray-600 text-xs rounded px-1.5 py-0.5">{svc.name}</span>
                        ))}
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge className="bg-primary/10 text-primary border-primary/20 gap-1 text-xs font-bold">
                          <Tag className="w-3 h-3" />
                          {formatAmount(deal.price)}
                        </Badge>
                        {saving > 0 && originalPrice > 0 && (
                          <span className="text-xs text-green-600">Save {formatAmount(saving)}</span>
                        )}
                      </div>
                      {originalPrice > 0 && saving > 0 && (
                        <p className="text-xs text-gray-400 line-through">{formatAmount(originalPrice)} normally</p>
                      )}
                      {deal.validity_days && (
                        <p className="text-xs text-gray-500">Valid for {deal.validity_days} days</p>
                      )}
                    </CardContent>
                  </Card>
                )
              })}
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
