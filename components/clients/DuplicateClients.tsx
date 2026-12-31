'use client'

import { useCallback, useEffect, useState } from 'react'
import { Loader2, Merge } from 'lucide-react'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { useCurrency } from '@/hooks/useCurrency'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'

type Dup = { id: string; name: string; phone: string | null; email: string | null; wallet: number; loyalty: number; created: string }
type Group = { key: string; clients: Dup[] }

const ERRORS: Record<string, string> = {
  NOT_ALLOWED: 'You don’t have permission to merge clients.',
  CLIENT_NOT_FOUND: 'One of these records no longer exists. Refresh the page.',
  DIFFERENT_CLIENTS: 'These records have different phone numbers now. Refresh the page.',
}

/** Clients saved twice under differently typed versions of one phone number. Shown only when there are some. */
export function DuplicateClients({ onMerged }: { onMerged: () => void }) {
  const { formatAmount } = useCurrency()
  const [groups, setGroups] = useState<Group[]>([])
  const [open, setOpen] = useState(false)
  const [keep, setKeep] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async () => {
    // an error means no permission, or a database without the phone update: show nothing
    const { data, error } = await createClient().rpc('client_duplicates')
    setGroups(error ? [] : ((data ?? []) as Group[]))
  }, [])
  useEffect(() => { void load() }, [load])

  async function merge(g: Group) {
    const keepId = keep[g.key] ?? g.clients[0].id
    setBusy(g.key)
    const sb = createClient()
    for (const c of g.clients.filter((x) => x.id !== keepId)) {
      const { error } = await sb.rpc('client_merge', { p_keep: keepId, p_remove: c.id })
      if (error) {
        toast.error(Object.entries(ERRORS).find(([k]) => error.message.includes(k))?.[1] ?? error.message)
        setBusy(null); await load(); onMerged()
        return
      }
    }
    toast.success(`${g.clients.find((c) => c.id === keepId)?.name ?? 'Client'} is now one record`)
    setBusy(null)
    await load()
    onMerged()
  }

  if (!groups.length && !open) return null
  return (
    <>
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <Merge className="size-4 shrink-0" />
        <span className="flex-1">{groups.length === 1 ? '1 client is' : `${groups.length} clients are`} saved more than once, so their wallet and points are split.</span>
        <Button size="sm" variant="outline" onClick={() => setOpen(true)}>Review and merge</Button>
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Clients saved more than once</DialogTitle>
            <DialogDescription>Choose the record to keep. Wallet money and points are added together and visits stay. This can’t be undone.</DialogDescription>
          </DialogHeader>
          {groups.length === 0 && <p className="py-6 text-center text-sm text-gray-500">All merged. Every client has one record.</p>}
          <div className="space-y-4">
            {groups.slice(0, 50).map((g) => (
              <fieldset key={g.key} disabled={busy !== null} className="rounded-xl border border-gray-200 p-3">
                <legend className="sr-only">Records for {g.clients[0].name}</legend>
                {g.clients.map((c, i) => (
                  <label key={c.id} className="flex cursor-pointer items-start gap-3 rounded-lg px-2 py-2 hover:bg-gray-50">
                    <input type="radio" name={`keep-${g.key}`} className="mt-1 accent-[var(--primary)]" checked={(keep[g.key] ?? g.clients[0].id) === c.id} onChange={() => setKeep((k) => ({ ...k, [g.key]: c.id }))} />
                    <span className="min-w-0 flex-1 text-sm">
                      <span className="block font-medium text-gray-900">{c.name}{i === 0 && <span className="ml-2 text-xs font-normal text-gray-500">oldest</span>}</span>
                      <span className="block text-gray-500">{[c.phone, c.email].filter(Boolean).join(' · ')}</span>
                    </span>
                    <span className="shrink-0 text-right text-xs text-gray-500">
                      <span className="block">Wallet {formatAmount(Number(c.wallet))}</span>
                      <span className="block">{Number(c.loyalty)} points</span>
                    </span>
                  </label>
                ))}
                <div className="mt-2 flex justify-end">
                  <Button size="sm" onClick={() => merge(g)}>{busy === g.key && <Loader2 className="size-4 animate-spin" />} Merge into one</Button>
                </div>
              </fieldset>
            ))}
            {groups.length > 50 && <p className="text-xs text-gray-500">Showing the first 50 of {groups.length}.</p>}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
