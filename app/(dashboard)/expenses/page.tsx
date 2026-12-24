'use client'

import { useEffect, useState, useMemo, useRef } from 'react'
import { format, startOfMonth, endOfMonth, subMonths, parseISO } from 'date-fns'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { useCurrency } from '@/hooks/useCurrency'
import type { Expense, Branch } from '@/lib/types'
import {
  Receipt, Plus, Pencil, Trash2, Loader2, RefreshCw, ChevronLeft, ChevronRight,
  Building2, CheckCircle2, Clock, Upload, X, Tag, Settings2,
  ImageIcon,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Pagination, usePaged } from '@/components/ui/pagination'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
} from 'recharts'
import { useConfirm } from '@/components/ConfirmProvider'

// ─── Preset categories ────────────────────────────────────────────────────────

const PRESET_CATEGORIES: { value: string; label: string; color: string }[] = [
  { value: 'staff_refreshments', label: 'Staff Refreshments', color: '#5b50c4' },
  { value: 'salon_materials',    label: 'Salon supplies',     color: '#cc4486' },
  { value: 'inventory',          label: 'Stock purchases',    color: '#9a83e0' },
  { value: 'utilities',          label: 'Utilities',          color: '#5f9bdc' },
  { value: 'rent',               label: 'Rent',               color: '#f0a35e' },
  { value: 'marketing',          label: 'Marketing',          color: '#3fb187' },
  { value: 'maintenance',        label: 'Repairs & maintenance', color: '#e5b94e' },
  { value: 'miscellaneous',      label: 'Miscellaneous',      color: '#6f6e87' },
]

function getCategoryMeta(cat: string, customCategories: string[]) {
  const preset = PRESET_CATEGORIES.find(c => c.value === cat)
  if (preset) return preset
  if (customCategories.includes(cat)) return { value: cat, label: cat, color: '#8a80d9' }
  return { value: cat, label: cat, color: '#6f6e87' }
}

const PAYMENT_METHODS = [
  { value: 'cash', label: 'Cash' },
  { value: 'card', label: 'Card' },
  { value: 'bank_transfer', label: 'Bank transfer' },
  { value: 'other', label: 'Other' },
]

const emptyForm = {
  category:     '',
  description:  '',
  amount:       '',
  expense_date: format(new Date(), 'yyyy-MM-dd'),
  branch_id:    '',
  notes:        '',
  is_recurring: false,
  receipt_url:  '' as string,
  payment_method: '',
}

// ─── Main Component ───────────────────────────────────────────────────────────

export default function ExpensesPage() {
  const askConfirm = useConfirm()
  const { ownerId, isOwner, branchIds } = useUserContext()
  const { formatAmount } = useCurrency()
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const formatCurrency = (n: number, _currency?: string) => formatAmount(n)
  const [recurringDue, setRecurringDue] = useState<Expense[]>([])
  const [addingRecurring, setAddingRecurring] = useState<string | null>(null)

  const [expenses, setExpenses] = useState<Expense[]>([])
  const [branches, setBranches] = useState<Branch[]>([])
  const [customCategories, setCustomCategories] = useState<string[]>([])
  const [budgets, setBudgets] = useState<Record<string, number>>({})
  const [lastMonthTotal, setLastMonthTotal] = useState(0)
  const [currency, setCurrency] = useState('USD')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState<string | null>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [form, setForm] = useState(emptyForm)
  const [selectedMonth, setSelectedMonth] = useState(() => startOfMonth(new Date()))
  const [selectedBranch, setSelectedBranch] = useState('all')
  const [uploadingReceipt, setUploadingReceipt] = useState(false)
  const [receiptPreview, setReceiptPreview] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Custom category management
  const [showCustomInput, setShowCustomInput] = useState(false)
  const [newCustomCat, setNewCustomCat] = useState('')
  const [savingCat, setSavingCat] = useState(false)
  const [manageCatsOpen, setManageCatsOpen] = useState(false)

  useEffect(() => { loadAll() }, [ownerId, selectedMonth]) // eslint-disable-line react-hooks/exhaustive-deps

  async function loadAll() {
    setLoading(true)
    const supabase = createClient()
    const monthStart = format(selectedMonth, 'yyyy-MM-dd')
    const monthEnd   = format(endOfMonth(selectedMonth), 'yyyy-MM-dd')
    const lmStart    = format(startOfMonth(subMonths(selectedMonth, 1)), 'yyyy-MM-dd')
    const lmEnd      = format(endOfMonth(subMonths(selectedMonth, 1)), 'yyyy-MM-dd')

    const [profileRes, branchRes, expenseRes, lmExpenseRes, recurringRes] = await Promise.all([
      supabase.from('profiles').select('salon_currency, expense_categories, expense_budgets').eq('id', ownerId).single(),
      supabase.from('branches').select('*').eq('user_id', ownerId).order('name'),
      supabase.from('expenses').select('*').eq('user_id', ownerId)
        .gte('expense_date', monthStart).lte('expense_date', monthEnd)
        .order('expense_date', { ascending: false }),
      supabase.from('expenses').select('amount').eq('user_id', ownerId)
        .gte('expense_date', lmStart).lte('expense_date', lmEnd),
      // monthly bills from earlier months (to remind about ones not recorded yet this month)
      supabase.from('expenses').select('*').eq('user_id', ownerId).eq('is_recurring', true)
        .lt('expense_date', monthStart).order('expense_date', { ascending: false }).limit(200),
    ])

    setCurrency(profileRes.data?.salon_currency ?? 'USD')
    setCustomCategories((profileRes.data?.expense_categories as string[]) ?? [])
    setBudgets((profileRes.data?.expense_budgets as Record<string, number>) ?? {})
    setBranches(((branchRes.data as Branch[]) ?? []).filter(b => !branchIds?.length || branchIds.includes(b.id)))
    const monthRows = (expenseRes.data as Expense[]) ?? []
    setExpenses(monthRows)
    // latest copy of each recurring bill that has no entry in the selected month yet
    const seen = new Set<string>()
    const due: Expense[] = []
    const rootOf = (e: Expense & { recurring_source_id?: string | null }) => e.recurring_source_id || e.id
    const recordedRoots = new Set(monthRows.map((e) => rootOf(e as Expense & { recurring_source_id?: string | null })))
    const recordedSig = new Set(monthRows.map((e) => `${e.category}|${e.description.trim().toLowerCase()}`))
    for (const e of ((recurringRes.data as (Expense & { recurring_source_id?: string | null })[]) ?? [])) {
      const root = rootOf(e)
      const sig = `${e.category}|${e.description.trim().toLowerCase()}`
      if (seen.has(root) || seen.has(sig)) continue
      seen.add(root); seen.add(sig)
      if (!recordedRoots.has(root) && !recordedSig.has(sig)) due.push(e)
    }
    setRecurringDue(due)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    setLastMonthTotal((lmExpenseRes.data ?? []).reduce((s: number, e: any) => s + Number(e.amount ?? 0), 0))
    setLoading(false)
  }

  // ─── Branch-filtered expenses ────────────────────────────────────────────────

  const filteredExpenses = useMemo(() => {
    if (selectedBranch === 'all') return expenses
    return expenses.filter(e => e.branch_id === selectedBranch)
  }, [expenses, selectedBranch])
  const expensePages = usePaged(filteredExpenses, 'expenses', [selectedBranch])

  // ─── Stats ───────────────────────────────────────────────────────────────────

  const totalExpenses = useMemo(() => filteredExpenses.reduce((s, e) => s + Number(e.amount), 0), [filteredExpenses])
  const recurringCount = useMemo(() => filteredExpenses.filter(e => e.is_recurring).length, [filteredExpenses])
  const pendingApproval = useMemo(() => filteredExpenses.filter(e => e.approval_status === 'pending').length, [filteredExpenses])

  const categoryData = useMemo(() => {
    const allCats = [...PRESET_CATEGORIES.map(c => c.value), ...customCategories]
    return allCats.map(cat => {
      const meta = getCategoryMeta(cat, customCategories)
      return {
        name: meta.label,
        total: filteredExpenses.filter(e => e.category === cat).reduce((s, e) => s + Number(e.amount), 0),
        color: meta.color,
        budget: budgets[cat] ?? 0,
      }
    }).filter(d => d.total > 0).sort((a, b) => b.total - a.total)
  }, [filteredExpenses, customCategories, budgets])

  // ─── Month comparison ────────────────────────────────────────────────────────

  const monthChangePct = lastMonthTotal > 0
    ? Math.round(((totalExpenses - lastMonthTotal) / lastMonthTotal) * 100)
    : null

  // ─── Receipt upload ───────────────────────────────────────────────────────────

  async function handleReceiptFile(file: File) {
    setUploadingReceipt(true)
    const supabase = createClient()
    const ext  = file.name.split('.').pop() ?? 'jpg'
    const path = `${ownerId}/${Date.now()}.${ext}`
    const { error } = await supabase.storage.from('expense-receipts').upload(path, file, { upsert: true })
    if (error) {
      toast.error('Receipt upload failed — ensure "expense-receipts" bucket exists')
      setUploadingReceipt(false)
      return
    }
    const { data: urlData } = supabase.storage.from('expense-receipts').getPublicUrl(path)
    setForm(f => ({ ...f, receipt_url: urlData.publicUrl ?? '' }))
    setReceiptPreview(URL.createObjectURL(file))
    setUploadingReceipt(false)
    toast.success('Receipt uploaded')
  }

  // ─── Form helpers ─────────────────────────────────────────────────────────────

  function openCreate() {
    setEditingId(null)
    const autoBranch = branches.length === 1 ? branches[0].id : ''
    setForm({ ...emptyForm, expense_date: format(new Date(), 'yyyy-MM-dd'), branch_id: autoBranch })
    setReceiptPreview(null)
    setShowCustomInput(false)
    setDialogOpen(true)
  }

  function openEdit(exp: Expense) {
    setEditingId(exp.id)
    setForm({
      category:     exp.category,
      description:  exp.description,
      amount:       String(exp.amount),
      expense_date: exp.expense_date,
      branch_id:    exp.branch_id ?? '',
      notes:        exp.notes ?? '',
      is_recurring: exp.is_recurring,
      receipt_url:  exp.receipt_url ?? '',
      payment_method: (exp as Expense & { payment_method?: string | null }).payment_method ?? '',
    })
    setReceiptPreview(exp.receipt_url ?? null)
    setShowCustomInput(false)
    setDialogOpen(true)
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault()
    if (!form.category || !form.description.trim() || !form.amount || !form.expense_date) {
      toast.error('Please fill required fields')
      return
    }
    if (branches.length > 1 && !form.branch_id) {
      toast.error('Please select a branch')
      return
    }
    const resolvedBranchId = form.branch_id || (branches.length === 1 ? branches[0].id : null)
    setSaving(true)
    const supabase = createClient()
    const payload = {
      user_id:         ownerId,
      category:        form.category,
      description:     form.description.trim(),
      amount:          parseFloat(form.amount),
      expense_date:    form.expense_date,
      branch_id:       resolvedBranchId,
      notes:           form.notes.trim() || null,
      is_recurring:    form.is_recurring,
      receipt_url:     form.receipt_url || null,
      payment_method:  form.payment_method || null,
      // the owner's own expenses count straight away; team members' wait for approval
      ...(editingId ? {} : { approval_status: (isOwner ? 'approved' : 'pending') as 'approved' | 'pending' }),
    }

    if (editingId) {
      const { error } = await supabase.from('expenses').update(payload).eq('id', editingId)
      if (error) { toast.error(error.message); setSaving(false); return }
      toast.success('Expense updated')
    } else {
      const { error } = await supabase.from('expenses').insert(payload)
      if (error) { toast.error(error.message); setSaving(false); return }
      toast.success('Expense added')
    }

    setDialogOpen(false)
    await loadAll()
    setSaving(false)
  }

  async function handleDelete(id: string) {
    if (!(await askConfirm({ title: 'Delete this expense?', body: 'It’s removed from your expenses and profit reports. This can’t be undone.', confirmLabel: 'Delete', danger: true }))) return
    setDeleting(id)
    const supabase = createClient()
    const { error } = await supabase.from('expenses').delete().eq('id', id)
    if (error) toast.error(error.message)
    else toast.success('Expense deleted')
    setDeleting(null)
    await loadAll()
  }

  async function addRecurring(list: Expense[]) {
    if (list.length === 0) return
    setAddingRecurring(list.length === 1 ? list[0].id : 'all')
    const monthKey = format(selectedMonth, 'yyyy-MM')
    const rows = list.map((e) => {
      const day = Math.min(Number(e.expense_date.slice(8, 10)) || 1, Number(format(endOfMonth(selectedMonth), 'dd')))
      return {
        user_id: ownerId, category: e.category, description: e.description, amount: e.amount,
        expense_date: `${monthKey}-${String(day).padStart(2, '0')}`, branch_id: e.branch_id, notes: e.notes,
        is_recurring: true, payment_method: (e as Expense & { payment_method?: string | null }).payment_method ?? null,
        recurring_source_id: (e as Expense & { recurring_source_id?: string | null }).recurring_source_id || e.id,
        approval_status: isOwner ? 'approved' : 'pending',
      }
    })
    const { error } = await createClient().from('expenses').insert(rows)
    setAddingRecurring(null)
    if (error) { toast.error(error.message); return }
    toast.success(rows.length === 1 ? `${rows[0].description} added` : `${rows.length} monthly bills added`)
    await loadAll()
  }

  async function handleApprove(id: string) {
    const supabase = createClient()
    const { error } = await supabase.from('expenses').update({ approval_status: 'approved' }).eq('id', id)
    if (error) toast.error(error.message)
    else { toast.success('Expense approved'); await loadAll() }
  }

  // ─── Custom categories ────────────────────────────────────────────────────────

  async function handleAddCustomCategory() {
    const name = newCustomCat.trim()
    if (!name) return
    if (customCategories.includes(name) || PRESET_CATEGORIES.some(c => c.label.toLowerCase() === name.toLowerCase())) {
      toast.error('Category already exists')
      return
    }
    setSavingCat(true)
    const supabase = createClient()
    const updated = [...customCategories, name]
    const { error } = await supabase.from('profiles').update({ expense_categories: updated }).eq('id', ownerId)
    if (error) { toast.error(error.message); setSavingCat(false); return }
    setCustomCategories(updated)
    setNewCustomCat('')
    setShowCustomInput(false)
    // Set the new category in the form
    setForm(f => ({ ...f, category: name }))
    setSavingCat(false)
    toast.success('Custom category added')
  }

  async function handleDeleteCustomCategory(cat: string) {
    const supabase = createClient()
    const updated = customCategories.filter(c => c !== cat)
    const { error } = await supabase.from('profiles').update({ expense_categories: updated }).eq('id', ownerId)
    if (error) { toast.error(error.message); return }
    setCustomCategories(updated)
    toast.success('Category removed')
  }

  function prevMonth() { setSelectedMonth(m => startOfMonth(subMonths(m, 1))) }
  function nextMonth() { setSelectedMonth(m => startOfMonth(subMonths(m, -1))) }

  const allCategoryOptions = [
    ...PRESET_CATEGORIES,
    ...customCategories.map(c => ({ value: c, label: c, color: '#8a80d9' })),
  ]

  // ─── Render ───────────────────────────────────────────────────────────────────

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6">

      {/* Header */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Receipt className="w-5 h-5 text-primary" />
            <h1 className="text-2xl font-bold text-gray-900">Expenses</h1>
          </div>
          <p className="text-gray-500 text-sm">Everything the salon spends — rent, bills, supplies and stock. Stock deliveries recorded in Inventory appear here automatically. Stock purchases track your cash out; in Profit &amp; loss they count as a cost only once the stock is used or sold.</p>
        </div>
        <div className="flex items-center gap-2">
          <Button onClick={() => setManageCatsOpen(true)} variant="outline" size="sm"
            className="gap-1.5 text-gray-600 border-gray-200 hover:bg-gray-50">
            <Settings2 className="w-3.5 h-3.5" /> Categories
          </Button>
          <Button onClick={openCreate} className="bg-primary hover:bg-primary/90 gap-2">
            <Plus className="w-4 h-4" /> Add Expense
          </Button>
        </div>
      </div>

      {/* Month navigation */}
      <div className="flex items-center gap-3">
        <button onClick={prevMonth} className="p-1.5 rounded-lg hover:bg-gray-100 transition-colors">
          <ChevronLeft className="w-4 h-4 text-gray-600" />
        </button>
        <span className="font-semibold text-gray-900 min-w-[130px] text-center">{format(selectedMonth, 'MMMM yyyy')}</span>
        <button onClick={nextMonth} className="p-1.5 rounded-lg hover:bg-gray-100 transition-colors">
          <ChevronRight className="w-4 h-4 text-gray-600" />
        </button>
      </div>

      {/* Branch filter (only if multiple branches) */}
      {branches.length > 1 && (
        <div className="flex items-center gap-2 flex-wrap">
          <Building2 className="w-4 h-4 text-gray-400 flex-shrink-0" />
          {[{ id: 'all', name: 'All Branches' }, ...branches].map(b => (
            <button key={b.id} onClick={() => setSelectedBranch(b.id)}
              className={`px-3 py-1 rounded-full text-xs font-medium transition-all ${
                selectedBranch === b.id
                  ? 'bg-primary/15 text-primary border border-primary/30'
                  : 'bg-gray-50 text-gray-500 border border-gray-200 hover:bg-gray-100'
              }`}>
              {b.name}
            </button>
          ))}
        </div>
      )}

      {/* Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          {
            label: 'Spent this month', icon: Receipt, value: formatCurrency(totalExpenses),
            hint: lastMonthTotal > 0 && monthChangePct !== null
              ? <span className={monthChangePct >= 0 ? 'text-red-600' : 'text-green-700'}>{monthChangePct >= 0 ? '▲' : '▼'} {Math.abs(monthChangePct)}% vs last month</span>
              : 'No spending last month',
          },
          {
            label: 'Monthly bills', icon: RefreshCw, value: String(recurringCount),
            hint: recurringDue.length > 0 ? <span className="text-amber-700">{recurringDue.length} not recorded yet</span> : 'All recorded',
          },
          {
            label: 'Biggest category', icon: Tag, value: categoryData[0] ? formatCurrency(categoryData[0].total) : '—',
            hint: categoryData[0] ? <>{categoryData[0].name}{categoryData[0].budget > 0 && categoryData[0].total > categoryData[0].budget ? <span className="text-red-600"> · over budget</span> : ''}</> : 'No expenses yet',
          },
          isOwner && pendingApproval > 0
            ? { label: 'Waiting for approval', icon: Clock, value: String(pendingApproval), hint: <span className="text-amber-700">Added by your team</span> }
            : { label: 'Entries', icon: CheckCircle2, value: String(filteredExpenses.length), hint: 'This month' },
        ].map((c) => (
          <div key={c.label} className="rounded-2xl bg-card p-4 shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
            <div className="flex items-start justify-between">
              <p className="text-[11.5px] font-semibold uppercase tracking-[0.05em] text-gray-500">{c.label}</p>
              <span className="flex size-8 items-center justify-center rounded-[10px] bg-[#f1f0f7] text-[#3c3591] dark:bg-white/5"><c.icon className="size-4" /></span>
            </div>
            <p className="mt-1 text-[22px] font-bold tracking-tight text-gray-900 tabular-nums">{c.value}</p>
            <p className="mt-0.5 truncate text-xs text-gray-500">{c.hint}</p>
          </div>
        ))}
      </div>

      {/* Monthly bills not recorded yet */}
      {recurringDue.length > 0 && (
        <div className="rounded-2xl bg-card p-4 shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
          <div className="flex flex-wrap items-center gap-2">
            <RefreshCw className="w-4 h-4 text-[#6a5fc9]" />
            <p className="text-sm font-semibold text-gray-900">
              {recurringDue.length} monthly bill{recurringDue.length === 1 ? '' : 's'} not recorded for {format(selectedMonth, 'MMMM')} yet
            </p>
            <Button size="sm" variant="outline" className="ml-auto" disabled={!!addingRecurring} onClick={() => addRecurring(recurringDue)}>
              {addingRecurring === 'all' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />} Add all ({formatCurrency(recurringDue.reduce((t, e) => t + Number(e.amount), 0))})
            </Button>
          </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {recurringDue.map(e => (
              <div key={e.id} className="flex items-center gap-3 rounded-xl border border-[#efeef5] px-3 py-2 dark:border-white/8">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-gray-900">{e.description}</p>
                  <p className="text-xs text-gray-500">{getCategoryMeta(e.category, customCategories).label} · last {format(parseISO(e.expense_date), 'MMM d')}</p>
                </div>
                <span className="text-sm font-semibold tabular-nums text-gray-900">{formatCurrency(Number(e.amount))}</span>
                <Button size="icon-sm" variant="ghost" aria-label={`Add ${e.description}`} disabled={!!addingRecurring} onClick={() => addRecurring([e])}>
                  {addingRecurring === e.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-4 h-4" />}
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Budget warnings */}
      {Object.entries(budgets).some(([cat, budget]) => {
        const spent = filteredExpenses.filter(e => e.category === cat).reduce((s, e) => s + Number(e.amount), 0)
        return budget > 0 && spent > budget * 0.8
      }) && (
        <div className="space-y-1.5">
          {Object.entries(budgets).map(([cat, budget]) => {
            const spent = filteredExpenses.filter(e => e.category === cat).reduce((s, e) => s + Number(e.amount), 0)
            if (budget <= 0 || spent < budget * 0.8) return null
            const meta = getCategoryMeta(cat, customCategories)
            const pct  = Math.round((spent / budget) * 100)
            return (
              <div key={cat} className={`flex items-center gap-2 text-xs px-3 py-2 rounded-lg border ${
                spent > budget ? 'bg-red-50 border-red-200 text-red-700' : 'bg-yellow-50 border-yellow-200 text-yellow-700'
              }`}>
                <Tag className="w-3.5 h-3.5 flex-shrink-0" />
                <span><strong>{meta.label}</strong>: {formatCurrency(spent, currency)} / {formatCurrency(budget, currency)} budget ({pct}%)</span>
                {spent > budget && <Badge className="bg-red-100 text-red-700 border-red-300 text-[10px] ml-auto">Over Budget!</Badge>}
              </div>
            )
          })}
        </div>
      )}

      {/* Chart */}
      {categoryData.length > 0 && (
        <Card className="border-gray-100">
          <CardHeader className="pb-2 border-b border-gray-50">
            <CardTitle className="text-base">Expenses by Category</CardTitle>
          </CardHeader>
          <CardContent className="pt-4">
            <ResponsiveContainer width="100%" height={Math.max(120, categoryData.length * 44)}>
              <BarChart data={categoryData} layout="vertical" margin={{ top: 0, right: 16, left: 8, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#efeef5" horizontal={false} />
                <XAxis type="number" tick={{ fontSize: 11, fill: '#9d9cb2' }} axisLine={false} tickLine={false}
                  tickFormatter={v => v >= 1000 ? `${(v / 1000).toFixed(0)}k` : String(v)} />
                <YAxis type="category" dataKey="name" tick={{ fontSize: 11, fill: '#6f6e87' }} axisLine={false} tickLine={false} width={120} />
                <Tooltip formatter={(v) => [formatCurrency(Number(v ?? 0), currency), 'Amount']} />
                <Bar dataKey="total" fill="#5b50c4" radius={[0, 4, 4, 0]} maxBarSize={32} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      )}

      {/* Expense List */}
      <Card className="border-gray-100">
        <CardHeader className="pb-3 border-b border-gray-50">
          <div className="flex items-center justify-between">
            <CardTitle className="text-base">Expense Records</CardTitle>
            <Badge className="bg-primary/10 text-primary border-primary/20">{filteredExpenses.length} entries</Badge>
          </div>
        </CardHeader>
        <CardContent className="pt-4">
          {loading ? (
            <div className="flex items-center justify-center h-32">
              <Loader2 className="w-5 h-5 text-primary animate-spin" />
            </div>
          ) : filteredExpenses.length === 0 ? (
            <div className="text-center py-10">
              <Receipt className="w-10 h-10 text-gray-200 mx-auto mb-3" />
              <p className="text-gray-500">No expenses this month</p>
              <Button onClick={openCreate} variant="outline" size="sm" className="mt-3">Add Expense</Button>
            </div>
          ) : (
            <div className="space-y-2">
              {expensePages.rows.map(exp => {
                const meta = getCategoryMeta(exp.category, customCategories)
                const branchName = branches.find(b => b.id === exp.branch_id)?.name
                return (
                  <div key={exp.id} className="flex items-center gap-3 p-3 rounded-xl bg-gray-50 hover:bg-gray-100/80 transition-colors group">
                    <div className="w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0"
                      style={{ backgroundColor: meta.color + '20' }}>
                      <Receipt className="w-4 h-4" style={{ color: meta.color }} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="text-sm font-semibold text-gray-900">{exp.description}</p>
                        {exp.is_recurring && (
                          <Badge className="bg-orange-50 text-orange-600 border-orange-200 text-xs">Recurring</Badge>
                        )}
                        {exp.approval_status === 'approved' ? (
                          <Badge className="bg-green-50 text-green-700 border-green-200 text-xs flex items-center gap-0.5">
                            <CheckCircle2 className="w-3 h-3" /> Approved
                          </Badge>
                        ) : (
                          <Badge className="bg-yellow-50 text-yellow-700 border-yellow-200 text-xs flex items-center gap-0.5">
                            <Clock className="w-3 h-3" /> Pending
                          </Badge>
                        )}
                        {exp.receipt_url && (
                          <a href={exp.receipt_url} target="_blank" rel="noopener noreferrer"
                            className="text-blue-500 hover:text-blue-700">
                            <ImageIcon className="w-3.5 h-3.5" />
                          </a>
                        )}
                      </div>
                      <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                        <span className="text-xs text-gray-400">{format(parseISO(exp.expense_date), 'MMM d, yyyy')}</span>
                        <span className="text-gray-300">·</span>
                        <span className="text-xs px-1.5 py-0.5 rounded-full font-medium"
                          style={{ backgroundColor: meta.color + '15', color: meta.color }}>
                          {meta.label}
                        </span>
                        {exp.paid_by && (
                          <>
                            <span className="text-gray-300">·</span>
                            <span className="text-xs text-gray-400">Paid by: {exp.paid_by}</span>
                          </>
                        )}
                        {branchName && (
                          <>
                            <span className="text-gray-300">·</span>
                            <span className="text-xs text-gray-400">{branchName}</span>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 flex-shrink-0">
                      <span className="text-sm font-bold text-gray-900">{formatCurrency(Number(exp.amount), currency)}</span>
                      <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                        {isOwner && exp.approval_status !== 'approved' && (
                          <button onClick={() => handleApprove(exp.id)}
                            className="p-1.5 rounded-lg hover:bg-green-50 text-green-600 transition-colors" title="Approve">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button onClick={() => openEdit(exp)}
                          className="p-1.5 rounded-lg hover:bg-blue-50 text-blue-600 transition-colors">
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button onClick={() => handleDelete(exp.id)} disabled={deleting === exp.id}
                          className="p-1.5 rounded-lg hover:bg-red-50 text-red-500 transition-colors">
                          {deleting === exp.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    </div>
                  </div>
                )
              })}
              <Pagination page={expensePages.page} size={expensePages.size} total={expensePages.total} onPage={expensePages.setPage} onSize={expensePages.setSize} label="expenses" />
            </div>
          )}
        </CardContent>
      </Card>

      {/* Add/Edit Expense Dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editingId ? 'Edit Expense' : 'Add Expense'}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSave} className="space-y-4">

            {/* Category */}
            <div className="space-y-1.5">
              <Label>Category *</Label>
              {showCustomInput ? (
                <div className="flex gap-2">
                  <Input value={newCustomCat} onChange={e => setNewCustomCat(e.target.value)}
                    placeholder="New category name" autoFocus />
                  <Button type="button" size="sm" onClick={handleAddCustomCategory} disabled={savingCat}
                    className="bg-primary hover:bg-primary/90 flex-shrink-0">
                    {savingCat ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Add'}
                  </Button>
                  <Button type="button" size="sm" variant="outline" onClick={() => setShowCustomInput(false)}>
                    <X className="w-3.5 h-3.5" />
                  </Button>
                </div>
              ) : (
                <Select value={form.category} onValueChange={v => {
                  if (!v || v === '__add_custom__') { setShowCustomInput(true); return }
                  setForm(f => ({ ...f, category: v }))
                }}>
                  <SelectTrigger><SelectValue placeholder="Select category" /></SelectTrigger>
                  <SelectContent>
                    {allCategoryOptions.map(c => (
                      <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>
                    ))}
                    <SelectItem value="__add_custom__" className="text-primary font-medium border-t mt-1 pt-2">
                      + Add Custom Category
                    </SelectItem>
                  </SelectContent>
                </Select>
              )}
            </div>

            {/* Description */}
            <div className="space-y-1.5">
              <Label>Description *</Label>
              <Input value={form.description} onChange={e => setForm(f => ({ ...f, description: e.target.value }))}
                placeholder="e.g. Monthly rent payment" />
            </div>

            {/* Amount + Date */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Amount *</Label>
                <Input type="number" step="0.01" min="0" value={form.amount}
                  onChange={e => setForm(f => ({ ...f, amount: e.target.value }))} placeholder="0.00" />
              </div>
              <div className="space-y-1.5">
                <Label>Date *</Label>
                <Input type="date" value={form.expense_date}
                  onChange={e => setForm(f => ({ ...f, expense_date: e.target.value }))} />
              </div>
            </div>

            {/* Branch (only if multi-branch) */}
            {branches.length > 1 && (
              <div className="space-y-1.5">
                <Label>Branch *</Label>
                <Select value={form.branch_id} onValueChange={v => setForm(f => ({ ...f, branch_id: v ?? '' }))}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select branch">
                      {form.branch_id ? (branches.find(b => b.id === form.branch_id)?.name ?? undefined) : undefined}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {branches.map(b => <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}

            {/* Receipt upload */}
            <div className="space-y-1.5">
              <Label>Receipt (optional)</Label>
              <div className="flex items-center gap-2">
                <Button type="button" variant="outline" size="sm"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploadingReceipt}
                  className="gap-1.5 text-gray-600">
                  {uploadingReceipt ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                  {uploadingReceipt ? 'Uploading…' : 'Upload Photo'}
                </Button>
                {receiptPreview && (
                  <div className="flex items-center gap-1.5">
                    <img src={receiptPreview} alt="Receipt" className="h-8 w-8 object-cover rounded-md border" />
                    <button type="button" onClick={() => { setReceiptPreview(null); setForm(f => ({ ...f, receipt_url: '' })) }}
                      className="text-gray-400 hover:text-red-500">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={e => { const f = e.target.files?.[0]; if (f) handleReceiptFile(f) }}
              />
            </div>

            {/* Notes */}
            <div className="space-y-1.5">
              <Label>Notes</Label>
              <textarea
                value={form.notes}
                onChange={e => setForm(f => ({ ...f, notes: e.target.value }))}
                placeholder="Optional notes..."
                rows={2}
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-md focus:outline-none focus:ring-2 focus:ring-primary/30 resize-none"
              />
            </div>

            {/* Recurring */}
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={form.is_recurring}
                onChange={e => setForm(f => ({ ...f, is_recurring: e.target.checked }))}
                className="w-4 h-4 accent-primary" />
              <span className="text-sm text-gray-700">Repeats every month <span className="text-gray-400">(e.g. rent, internet) — we’ll remind you each month and share its cost across the month in profit</span></span>
            </label>

            {/* Payment method */}
            <div className="space-y-1.5">
              <Label htmlFor="exp-pm">Paid by <span className="text-gray-400 font-normal">(optional)</span></Label>
              <select id="exp-pm" value={form.payment_method} onChange={e => setForm(f => ({ ...f, payment_method: e.target.value }))}
                className="h-9 w-full rounded-[10px] border border-input bg-card px-2.5 text-sm shadow-[0_1px_2px_rgb(23_22_58/0.04)] outline-none focus-visible:ring-4 focus-visible:ring-[#6a5fc9]/15">
                <option value="">Not specified</option>
                {PAYMENT_METHODS.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
              <Button type="submit" className="bg-primary hover:bg-primary/90" disabled={saving}>
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : editingId ? 'Update' : 'Add Expense'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Manage Custom Categories Dialog */}
      <Dialog open={manageCatsOpen} onOpenChange={setManageCatsOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Custom Expense Categories</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-2">
              <p className="text-xs text-gray-500 font-medium">Preset categories (cannot be removed)</p>
              <div className="flex flex-wrap gap-1.5">
                {PRESET_CATEGORIES.map(c => (
                  <Badge key={c.value} style={{ backgroundColor: c.color + '20', color: c.color, borderColor: c.color + '40' }}
                    className="text-xs border">{c.label}</Badge>
                ))}
              </div>
            </div>

            {customCategories.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs text-gray-500 font-medium">Custom categories</p>
                <div className="space-y-1.5">
                  {customCategories.map(cat => (
                    <div key={cat} className="flex items-center justify-between bg-gray-50 rounded-lg px-3 py-2">
                      <span className="text-sm text-gray-700">{cat}</span>
                      <button onClick={() => handleDeleteCustomCategory(cat)}
                        className="text-gray-400 hover:text-red-500 transition-colors">
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-1.5 border-t pt-3">
              <p className="text-xs text-gray-500 font-medium">Add new category</p>
              <div className="flex gap-2">
                <Input value={newCustomCat} onChange={e => setNewCustomCat(e.target.value)}
                  placeholder="Category name" onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleAddCustomCategory() } }} />
                <Button type="button" onClick={handleAddCustomCategory} disabled={savingCat}
                  className="bg-primary hover:bg-primary/90 flex-shrink-0">
                  {savingCat ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                </Button>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setManageCatsOpen(false)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
