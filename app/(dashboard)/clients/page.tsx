'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { useCurrency } from '@/hooks/useCurrency'
import { regionFor } from '@/lib/region'
import { nowInZone } from '@/lib/calendar'
import {
  SEGMENTS, daysBetween, segmentsFor, toCsv, vipThreshold, whatsappUrl,
  type ClientRow, type SegmentKey,
  readableDate,
} from '@/lib/clients'
import { Button } from '@/components/ui/button'
import { Pagination, usePaged } from '@/components/ui/pagination'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  AlertTriangle, CalendarCheck, Cake, Crown, Download, Gem, Loader2, MessageCircle, Moon, Plus, Repeat,
  Search, Sparkles, UserPlus, UserRoundX, Users, X, Ghost, TrendingUp, Wallet, UserCheck,
  FileSpreadsheet,
} from 'lucide-react'
import { BulkImportDialog } from '@/components/import/BulkImportDialog'
import { can } from '@/lib/permissions'
import { phoneKey } from '@/lib/phone'
import { DuplicateClients } from '@/components/clients/DuplicateClients'

const SEGMENT_STYLE: Record<SegmentKey, { icon: React.ElementType; tint: string }> = {
  new: { icon: Sparkles, tint: 'bg-[#e0daf8] text-[#3c3591]' },
  regular: { icon: Repeat, tint: 'bg-[#c6ebe9] text-[#0f4f4c]' },
  vip: { icon: Crown, tint: 'bg-[#f5ebbd] text-[#5c4500]' },
  at_risk: { icon: AlertTriangle, tint: 'bg-[#fce1cf] text-[#9a4a12]' },
  lapsed: { icon: Moon, tint: 'bg-[#e5e4ec] text-[#3f3f55]' },
  one_time: { icon: UserRoundX, tint: 'bg-[#f7d6e4] text-[#8f2a5c]' },
  booked: { icon: CalendarCheck, tint: 'bg-[#d3eedb] text-[#14532f]' },
  members: { icon: Gem, tint: 'bg-[#e0daf8] text-[#57409c]' },
  birthdays: { icon: Cake, tint: 'bg-[#f7d6e4] text-[#b4246e]' },
  no_shows: { icon: UserRoundX, tint: 'bg-[#fde2e2] text-[#b42318]' },
  never_visited: { icon: Ghost, tint: 'bg-[#d6e5f9] text-[#1f3d6b]' },
}

const TAG_STYLE: Partial<Record<SegmentKey, string>> = {
  vip: 'bg-[#f5ebbd] text-[#5c4500]',
  new: 'bg-[#e0daf8] text-[#3c3591]',
  at_risk: 'bg-[#fce1cf] text-[#9a4a12]',
  lapsed: 'bg-[#ecebf3] text-[#56556c]',
  members: 'bg-[#efe9fb] text-[#57409c]',
}
const TAG_LABEL: Partial<Record<SegmentKey, string>> = { vip: 'VIP', new: 'New', at_risk: 'At risk', lapsed: 'Lapsed', members: 'Member' }

type SortKey = 'spend' | 'visits' | 'last' | 'name'

export default function ClientsPage() {
  const { role, ownerId, isOwner, permissions } = useUserContext()
  const canEditClients = can({ isOwner, role, permissions }, 'clients_edit')
  const [importOpen, setImportOpen] = useState(false)
  const router = useRouter()
  const { formatAmount } = useCurrency()

  const [rows, setRows] = useState<ClientRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [today, setToday] = useState(() => nowInZone('UTC').date)
  const [prefix, setPrefix] = useState('')
  const [locale, setLocale] = useState('en-US')
  const [services, setServices] = useState<{ id: string; name: string }[]>([])

  const [q, setQ] = useState('')
  const [segment, setSegment] = useState<SegmentKey | null>(null)
  const [notSince, setNotSince] = useState('')        // '', '30', '60', '90'
  const [serviceId, setServiceId] = useState('')
  const [sort, setSort] = useState<SortKey>('spend')
  const [addOpen, setAddOpen] = useState(false)

  const load = useCallback(async () => {
    const supabase = createClient()
    const [dir, prof, svc] = await Promise.all([
      supabase.rpc('client_directory'),
      supabase.from('profiles').select('salon_timezone, country, locale').eq('id', ownerId).single(),
      supabase.from('services').select('id, name').eq('user_id', ownerId).order('name'),
    ])
    if (dir.error) {
      setError(/client_directory/.test(dir.error.message) ? 'The client update has not been installed in the database yet (run 20261129d_clients_inventory_memberships.sql in Supabase).' : dir.error.message)
    } else setError(null)
    setRows(((dir.data ?? []) as ClientRow[]).map((r) => ({ ...r, spend: Number(r.spend), avg_ticket: Number(r.avg_ticket), loyalty: Number(r.loyalty) })))
    setToday(nowInZone(prof.data?.salon_timezone || 'UTC').date)
    setPrefix(regionFor(prof.data?.country).phonePrefix)
    setLocale(prof.data?.locale || 'en-US')
    setServices((svc.data ?? []) as { id: string; name: string }[])
    setLoading(false)
  }, [ownerId])

  useEffect(() => {
    if (!['owner', 'manager', 'receptionist'].includes(role)) { router.replace('/appointments'); return }
    void load()
  }, [role, router, load])

  const vipMin = useMemo(() => vipThreshold(rows), [rows])
  const tagged = useMemo(() => rows.map((r) => ({ r, s: segmentsFor(r, today, vipMin) })), [rows, today, vipMin])
  const counts = useMemo(() => {
    const c = {} as Record<SegmentKey, number>
    for (const k of SEGMENTS) c[k.key] = 0
    for (const t of tagged) t.s.forEach((k) => { c[k]++ })
    return c
  }, [tagged])

  const kpis = useMemo(() => {
    const visited = rows.filter((r) => r.visits > 0)
    const returning = visited.filter((r) => r.visits >= 2).length
    const visits = visited.reduce((t, r) => t + r.visits, 0)
    const spend = visited.reduce((t, r) => t + r.spend, 0)
    const active = visited.filter((r) => r.last_visit && daysBetween(r.last_visit, today) <= 90).length
    return {
      total: rows.length,
      returnRate: visited.length ? Math.round((returning / visited.length) * 100) : 0,
      avgVisit: visits ? spend / visits : 0,
      active,
    }
  }, [rows, today])

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase()
    const digits = term.replace(/\D/g, '')
    let list = tagged.filter(({ r, s }) =>
      (!term || (r.name ?? '').toLowerCase().includes(term) || (term.length >= 3 && !!r.email?.toLowerCase().includes(term)) || (digits.length >= 3 && ((r.phone ?? '').replace(/\D/g, '').includes(digits) || ((phoneKey(term)?.length ?? 0) >= 6 && r.key.includes(phoneKey(term)!))))) &&
      (!segment || s.has(segment)) &&
      (!notSince || (r.last_visit !== null && daysBetween(r.last_visit, today) >= Number(notSince))) &&
      (!serviceId || r.service_ids.includes(serviceId)),
    ).map((t) => t.r)
    list = [...list].sort((a, b) =>
      sort === 'spend' ? b.spend - a.spend
        : sort === 'visits' ? b.visits - a.visits
          : sort === 'last' ? (b.last_visit ?? '').localeCompare(a.last_visit ?? '')
            : (a.name ?? '').localeCompare(b.name ?? ''))
    return list
  }, [tagged, q, segment, notSince, serviceId, sort, today])

  const paged = usePaged(filtered, 'clients', [q, segment, notSince, serviceId, sort])

  const anyFilter = !!(q || segment || notSince || serviceId)
  // a date the browser can't read (e.g. a year typed as 20262) is shown as stored instead of breaking the page
  const fmtDate = (iso: string | null) => {
    if (!iso) return '—'
    const d = readableDate(iso)
    return d ? new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: iso.slice(0, 4) === today.slice(0, 4) ? undefined : 'numeric', timeZone: 'UTC' }).format(d) : iso
  }
  const ago = (iso: string | null) => {
    if (!iso) return null
    const d = daysBetween(iso, today)
    return d <= 0 ? 'today' : d === 1 ? 'yesterday' : d < 30 ? `${d} days ago` : d < 365 ? `${Math.round(d / 30)} mo ago` : `${Math.floor(d / 365)} yr ago`
  }

  function exportCsv() {
    const blob = new Blob([toCsv(filtered)], { type: 'text/csv;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `clients${segment ? `-${segment}` : ''}-${today}.csv`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  return (
    <div className="mx-auto max-w-7xl space-y-6 p-4 sm:p-6 lg:p-8">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-gray-900"><Users className="h-6 w-6 text-primary" /> Clients</h1>
          <p className="mt-0.5 text-sm text-gray-500">Every client, their history and what they’re worth — one profile per phone number.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={exportCsv} disabled={!filtered.length} className="gap-1.5"><Download className="size-4" /> Export{anyFilter ? ' list' : ''}</Button>
          {canEditClients && <Button variant="outline" onClick={() => setImportOpen(true)} className="gap-1.5"><FileSpreadsheet className="size-4" /> Import / update</Button>}
          {canEditClients && <Button onClick={() => setAddOpen(true)} className="gap-1.5"><UserPlus className="size-4" /> Add client</Button>}
        </div>
      </div>

      {error && <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">{error}</div>}

      {/* KPIs */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          { label: 'Total clients', value: kpis.total.toLocaleString(), icon: Users, hint: `${kpis.active} visited in the last 90 days` },
          { label: 'Come back rate', value: `${kpis.returnRate}%`, icon: Repeat, hint: 'Visited more than once' },
          { label: 'Average spend per visit', value: formatAmount(kpis.avgVisit), icon: Wallet, hint: 'Across all visits' },
          { label: 'Booked ahead', value: counts.booked.toLocaleString(), icon: UserCheck, hint: 'Clients with an upcoming appointment' },
        ].map((k) => (
          <div key={k.label} className="rounded-2xl bg-card p-4 shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
            <div className="flex items-center justify-between">
              <p className="text-[12px] font-medium tracking-wide text-gray-500 uppercase">{k.label}</p>
              <span className="flex size-8 items-center justify-center rounded-xl bg-[#f1f0f7] text-[#3c3591] dark:bg-white/5 dark:text-[#cfcbf2]"><k.icon className="size-4" /></span>
            </div>
            <p className="mt-1.5 text-2xl font-bold tracking-tight text-gray-900 tabular-nums">{loading ? '—' : k.value}</p>
            <p className="mt-0.5 text-[12px] text-gray-500">{k.hint}</p>
          </div>
        ))}
      </div>

      <DuplicateClients onMerged={() => { void load() }} />

      {/* Smart segments */}
      <div>
        <div className="mb-2.5 flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-[15px] font-semibold text-gray-900"><TrendingUp className="size-4 text-primary" /> Smart segments</h2>
          {segment && <button onClick={() => setSegment(null)} className="flex items-center gap-1 text-[13px] text-primary hover:underline"><X className="size-3.5" /> Clear segment</button>}
        </div>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
          {SEGMENTS.filter((s) => s.key !== 'never_visited' || counts.never_visited > 0).map((s) => {
            const st = SEGMENT_STYLE[s.key]
            const on = segment === s.key
            return (
              <button key={s.key} type="button" onClick={() => setSegment(on ? null : s.key)} title={s.hint}
                className={`group rounded-2xl p-3 text-left transition ${on ? 'bg-[#1f1d4f] text-white shadow-[0_10px_24px_-12px_rgb(31_29_79/0.7)]' : 'bg-card ring-1 ring-[#e6e5ef] hover:ring-[#cfcbf2] hover:shadow-sf-card dark:ring-white/8'}`}>
                <div className="flex items-center justify-between">
                  <span className={`flex size-7 items-center justify-center rounded-lg ${on ? 'bg-white/15 text-white' : st.tint}`}><st.icon className="size-3.5" /></span>
                  <span className={`text-lg font-bold tabular-nums ${on ? 'text-white' : 'text-gray-900'}`}>{loading ? '–' : counts[s.key]}</span>
                </div>
                <p className={`mt-2 text-[13px] font-semibold ${on ? 'text-white' : 'text-gray-900'}`}>{s.label}</p>
                <p className={`mt-0.5 line-clamp-2 text-[11.5px] leading-snug ${on ? 'text-white/70' : 'text-gray-500'}`}>{s.hint}</p>
              </button>
            )
          })}
        </div>
      </div>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2 rounded-2xl bg-card p-3 shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-gray-400" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name, phone or email…" className="pl-9" />
        </div>
        <select value={notSince} onChange={(e) => setNotSince(e.target.value)} aria-label="Last visit" className="h-9 rounded-[10px] border border-input bg-card px-2.5 text-sm">
          <option value="">Any last visit</option>
          <option value="30">Not seen in 30+ days</option>
          <option value="60">Not seen in 60+ days</option>
          <option value="90">Not seen in 90+ days</option>
        </select>
        <select value={serviceId} onChange={(e) => setServiceId(e.target.value)} aria-label="Service" className="h-9 max-w-[220px] rounded-[10px] border border-input bg-card px-2.5 text-sm">
          <option value="">Any service</option>
          {services.map((s) => <option key={s.id} value={s.id}>Often books: {s.name}</option>)}
        </select>
        <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)} aria-label="Sort" className="h-9 rounded-[10px] border border-input bg-card px-2.5 text-sm">
          <option value="spend">Sort: highest spend</option>
          <option value="visits">Sort: most visits</option>
          <option value="last">Sort: most recent visit</option>
          <option value="name">Sort: name A–Z</option>
        </select>
        {anyFilter && (
          <Button variant="ghost" size="sm" onClick={() => { setQ(''); setSegment(null); setNotSince(''); setServiceId('') }} className="gap-1"><X className="size-3.5" /> Clear</Button>
        )}
        <span className="ml-auto rounded-full bg-[#efeefb] px-3 py-1 text-[12.5px] font-medium text-[#3c3591] dark:bg-white/10 dark:text-white">
          {filtered.length.toLocaleString()} {filtered.length === 1 ? 'client' : 'clients'}
        </span>
      </div>

      {/* Table */}
      <div className="overflow-hidden rounded-2xl bg-card shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
        {loading ? (
          <div className="space-y-2 p-4">{Array.from({ length: 6 }).map((_, i) => <div key={i} className="sf-skeleton h-12" />)}</div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center px-6 py-16 text-center">
            <span className="flex size-12 items-center justify-center rounded-2xl bg-[#f1f0f7] text-[#3c3591]"><Users className="size-5" /></span>
            <p className="mt-3 font-semibold text-gray-900">{rows.length ? 'No clients match these filters' : 'No clients yet'}</p>
            <p className="mt-1 max-w-sm text-sm text-gray-500">{rows.length ? 'Try another segment or clear the filters.' : 'Clients appear here automatically from bookings and checkouts, or add one yourself.'}</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[880px] text-sm">
              <thead className="border-b border-[#efeef5] bg-[#faf9fd] dark:border-white/8 dark:bg-white/3">
                <tr className="text-left">
                  <th className="px-4 py-2.5">Client</th>
                  <th className="px-3 py-2.5 text-right">Visits</th>
                  <th className="px-3 py-2.5 text-right">Lifetime spend</th>
                  <th className="px-3 py-2.5 text-right">Avg / visit</th>
                  <th className="px-3 py-2.5">Last visit</th>
                  <th className="px-3 py-2.5">Next booking</th>
                  <th className="px-3 py-2.5">Usually books</th>
                  <th className="px-3 py-2.5" />
                </tr>
              </thead>
              <tbody>
                {paged.rows.map((r) => {
                  const s = segmentsFor(r, today, vipMin)
                  const wa = whatsappUrl(r.phone, prefix)
                  const tags = (['vip', 'members', 'new', 'at_risk', 'lapsed'] as SegmentKey[]).filter((k) => s.has(k)).slice(0, 2)
                  return (
                    <tr key={r.key} onClick={() => router.push(`/clients/${r.key}`)}
                      className="cursor-pointer border-b border-[#f2f1f7] transition-colors last:border-0 hover:bg-[#f8f7fc] dark:border-white/5 dark:hover:bg-white/3">
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-3">
                          <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-[#ecebf5] text-[12px] font-semibold text-[#2c2771]">{initials(r.name)}</span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <Link href={`/clients/${r.key}`} onClick={(e) => e.stopPropagation()} className="truncate font-semibold text-gray-900 hover:underline">{r.name}</Link>
                              {tags.map((t) => <span key={t} className={`rounded-full px-1.5 py-px text-[10.5px] font-semibold ${TAG_STYLE[t]}`}>{TAG_LABEL[t]}</span>)}
                            </div>
                            <p className="truncate text-[12.5px] text-gray-500">{r.phone}{r.email && <span className="text-gray-400"> · {r.email}</span>}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right font-medium tabular-nums">{r.visits}</td>
                      <td className="px-3 py-2.5 text-right font-semibold tabular-nums text-gray-900">{formatAmount(r.spend)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-gray-600">{r.visits ? formatAmount(r.avg_ticket) : '—'}</td>
                      <td className="px-3 py-2.5">
                        <p className="text-gray-900">{fmtDate(r.last_visit)}</p>
                        {r.last_visit && <p className="text-[12px] text-gray-500">{ago(r.last_visit)}</p>}
                      </td>
                      <td className="px-3 py-2.5">{r.next_appointment ? <span className="rounded-full bg-[#d3eedb] px-2 py-0.5 text-[12px] font-medium text-[#14532f]">{fmtDate(r.next_appointment)}</span> : <span className="text-gray-400">—</span>}</td>
                      <td className="max-w-[180px] truncate px-3 py-2.5 text-gray-600">{r.top_service ?? '—'}</td>
                      <td className="px-3 py-2.5 text-right">
                        {wa && (
                          <a href={wa} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} title="WhatsApp"
                            className="inline-flex size-8 items-center justify-center rounded-[9px] text-emerald-700 transition hover:bg-emerald-50 dark:hover:bg-white/5">
                            <MessageCircle className="size-4" />
                          </a>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        {!loading && filtered.length > 0 && (
          <div className="border-t border-[#efeef5] px-3 dark:border-white/8">
            <Pagination page={paged.page} size={paged.size} total={paged.total} onPage={paged.setPage} onSize={paged.setSize} label="clients" />
          </div>
        )}
      </div>

      <AddClientDialog open={addOpen} onClose={() => setAddOpen(false)} onSaved={(key) => { setAddOpen(false); router.push(`/clients/${key}`) }} />
      {ownerId && <BulkImportDialog kind="clients" ownerId={ownerId} open={importOpen} onOpenChange={setImportOpen} onImported={() => void load()} />}
    </div>
  )
}

function initials(name: string | null) {
  return (name ?? '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?'
}

function AddClientDialog({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved: (key: string) => void }) {
  const [f, setF] = useState({ name: '', phone: '', email: '', birthday: '', notes: '' })
  const [saving, setSaving] = useState(false)
  const [emailMode, setEmailMode] = useState<'optional' | 'required' | 'off'>('optional')
  const [clash, setClash] = useState<string | null>(null)
  const { ownerId } = useUserContext()
  useEffect(() => {
    if (!open || !ownerId) return
    createClient().from('profiles').select('client_email_mode').eq('id', ownerId).single()
      .then(({ data, error }) => { const m = (data as { client_email_mode?: string } | null)?.client_email_mode; setEmailMode(!error && (m === 'required' || m === 'off') ? m : 'optional') })
  }, [open, ownerId])
  async function checkClash() {
    setClash(null)
    const e = f.email.trim()
    if (!e || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) return
    const { data } = await createClient().rpc('client_email_in_use', { p_email: e, p_phone: f.phone || null })
    const names = (data ?? []) as string[]
    if (names.length) setClash(names.slice(0, 2).join(', '))
  }
  async function save() {
    const digits = f.phone.replace(/\D/g, '')
    if (!f.name.trim()) { toast.error('Add the client’s name'); return }
    if (digits.length < 7) { toast.error('Add a valid phone number — it’s how SnipForce recognises the client'); return }
    if (emailMode === 'required' && !f.email.trim()) { toast.error('Add the client’s email — your salon asks for it'); return }
    if (f.email.trim() && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email.trim())) { toast.error('That email address doesn’t look right'); return }
    setSaving(true)
    const { error } = await createClient().rpc('client_save_details', {
      p_key: f.phone, p_name: f.name, p_phone: f.phone, p_email: f.email || null, p_birthday: f.birthday || null, p_notes: f.notes || null,
    })
    setSaving(false)
    if (error) { toast.error(error.message); return }
    toast.success('Client saved')
    setF({ name: '', phone: '', email: '', birthday: '', notes: '' })
    onSaved(phoneKey(f.phone) ?? digits)
  }
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Add client</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5"><Label htmlFor="ac-n">Name</Label><Input id="ac-n" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
          <div className="space-y-1.5"><Label htmlFor="ac-p">Phone</Label><Input id="ac-p" type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="Used to recognise the client" /></div>
          <div className="grid grid-cols-2 gap-3">
            {emailMode !== 'off' && (
              <div className="space-y-1.5">
                <Label htmlFor="ac-e">Email {emailMode === 'optional' && <span className="text-gray-400">(optional)</span>}</Label>
                <Input id="ac-e" type="email" value={f.email} onChange={(e) => { setF({ ...f, email: e.target.value }); setClash(null) }} onBlur={checkClash} />
                {clash && <p className="text-xs text-amber-700">Already saved for {clash}</p>}
              </div>
            )}
            <div className="space-y-1.5"><Label htmlFor="ac-b">Birthday <span className="text-gray-400">(optional)</span></Label><Input id="ac-b" type="date" value={f.birthday} onChange={(e) => setF({ ...f, birthday: e.target.value })} /></div>
          </div>
          <div className="space-y-1.5"><Label htmlFor="ac-no">Notes <span className="text-gray-400">(optional)</span></Label><Input id="ac-no" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} placeholder="Allergies, preferences, how they found you…" /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={save} disabled={saving} className="gap-1.5">{saving ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />} Save client</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
