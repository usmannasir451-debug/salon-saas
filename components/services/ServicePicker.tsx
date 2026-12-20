'use client'

import { useMemo, useState } from 'react'
import { Search } from 'lucide-react'
import { Input } from '@/components/ui/input'

export type PickService = { id: string; name: string; category_id?: string | null }
export type PickCategory = { id: string; name: string }

/** Tick services, grouped by category (with "all in this category"), searchable. */
export function ServicePicker({ services, categories, value, onChange, idPrefix = 'svc' }: {
  services: PickService[]; categories: PickCategory[]; value: string[]; onChange: (ids: string[]) => void; idPrefix?: string
}) {
  const [q, setQ] = useState('')
  const picked = useMemo(() => new Set(value), [value])
  const groups = useMemo(() => {
    const term = q.trim().toLowerCase()
    const list = services.filter((s) => !term || s.name.toLowerCase().includes(term))
    const known = new Set(categories.map((c) => c.id))
    const out = categories.map((c) => ({ id: c.id, name: c.name, list: list.filter((s) => s.category_id === c.id) }))
    out.push({ id: '', name: categories.length ? 'Other services' : '', list: list.filter((s) => !s.category_id || !known.has(s.category_id)) })
    return out.filter((g) => g.list.length)
  }, [services, categories, q])

  const setMany = (ids: string[], on: boolean) => {
    const next = new Set(value)
    ids.forEach((id) => (on ? next.add(id) : next.delete(id)))
    onChange(services.map((s) => s.id).filter((id) => next.has(id)))
  }

  return (
    <div className="space-y-2">
      {services.length > 8 && (
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-gray-400" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a service" className="h-8 pl-8 text-sm" aria-label="Find a service" />
        </div>
      )}
      <div className="max-h-64 space-y-3 overflow-y-auto rounded-lg border border-gray-100 p-2.5 dark:border-white/10">
        {groups.length === 0 && <p className="py-3 text-center text-xs text-gray-500">No services match.</p>}
        {groups.map((g) => {
          const ids = g.list.map((s) => s.id)
          const all = ids.every((id) => picked.has(id))
          const some = !all && ids.some((id) => picked.has(id))
          return (
            <div key={g.id || 'other'}>
              {g.name && (
                <label className="mb-1 flex cursor-pointer items-center gap-2 text-[11.5px] font-semibold tracking-wide text-gray-500 uppercase">
                  <input type="checkbox" className="size-3.5" checked={all} ref={(el) => { if (el) el.indeterminate = some }}
                    onChange={(e) => setMany(ids, e.target.checked)} aria-label={`All of ${g.name}`} />
                  {g.name}
                </label>
              )}
              <div className="grid gap-x-3 gap-y-1 sm:grid-cols-2">
                {g.list.map((s) => (
                  <label key={s.id} htmlFor={`${idPrefix}-${s.id}`} className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-sm hover:bg-gray-50 dark:hover:bg-white/5">
                    <input id={`${idPrefix}-${s.id}`} type="checkbox" className="size-4" checked={picked.has(s.id)} onChange={(e) => setMany([s.id], e.target.checked)} />
                    <span className="truncate text-gray-800">{s.name}</span>
                  </label>
                ))}
              </div>
            </div>
          )
        })}
      </div>
      <div className="flex gap-3 text-[12px]">
        <button type="button" className="font-medium text-primary hover:underline" onClick={() => onChange(services.map((s) => s.id))}>Select all</button>
        <button type="button" className="font-medium text-primary hover:underline" onClick={() => onChange([])}>Clear</button>
        <span className="ml-auto text-gray-500">{value.length} of {services.length} selected</span>
      </div>
    </div>
  )
}
