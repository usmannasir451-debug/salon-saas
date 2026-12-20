'use client'

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Printer, Send } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { BrandLoader } from '@/components/brand/BrandLoader'
import { poError, type PurchaseDoc } from '@/lib/purchase-orders'
import { PurchaseDocView } from './PurchaseDocView'
import { ShareDocDialog } from './ShareDocDialog'

/** Load a PO or GRN document for the team. */
export async function loadDoc(kind: 'po' | 'grn', id: string): Promise<PurchaseDoc | null> {
  const { data, error } = await createClient().rpc(kind === 'po' ? 'po_document' : 'grn_document', kind === 'po' ? { p_po: id } : { p_purchase: id })
  if (error) { toast.error(poError(error.message)); return null }
  return (data as PurchaseDoc) ?? null
}

/** Mark a draft order as sent (so its supplier link works) and return the fresh document. */
export async function sendAndLoad(id: string): Promise<PurchaseDoc | null> {
  const { error } = await createClient().rpc('po_set_status', { p_po: id, p_action: 'send' })
  if (error && !/PO_CLOSED/.test(error.message)) { toast.error(poError(error.message)); return null }
  return loadDoc('po', id)
}

export function openPrint(kind: 'po' | 'grn', id: string) {
  window.open(`/print/${kind}/${id}`, '_blank', 'noopener')
}

/** A PO or GRN on screen, with Print and Send to supplier. */
export default function DocViewDialog({ kind, id, timezone, canManage, onClose, onChanged }: {
  kind: 'po' | 'grn'; id: string; timezone?: string | null; canManage: boolean; onClose: () => void; onChanged?: () => void
}) {
  const [doc, setDoc] = useState<PurchaseDoc | null>(null)
  const [missing, setMissing] = useState(false)
  const [share, setShare] = useState(false)
  const reload = useCallback(async () => {
    const d = await loadDoc(kind, id)
    setDoc(d); setMissing(!d)
  }, [kind, id])
  useEffect(() => { void reload() }, [reload])

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-h-[94vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader><DialogTitle>{doc?.number ?? (kind === 'po' ? 'Purchase order' : 'Goods received note')}</DialogTitle></DialogHeader>
        {missing ? <p className="py-10 text-center text-sm text-gray-500">This document couldn’t be loaded.</p>
          : !doc ? <div className="flex justify-center py-16"><BrandLoader /></div>
          : (
            <>
              <div className="max-h-[60vh] overflow-y-auto rounded-lg ring-1 ring-[#e6e5ef]"><PurchaseDocView doc={doc} /></div>
              <div className="flex flex-wrap justify-end gap-2">
                <Button variant="outline" size="sm" className="gap-1.5" onClick={() => openPrint(kind, id)}><Printer className="size-4" /> Print / PDF</Button>
                {canManage && !(doc.kind === 'po' && doc.status === 'cancelled') && <Button size="sm" className="gap-1.5" onClick={() => setShare(true)}><Send className="size-4" /> Send to supplier</Button>}
              </div>
              <ShareDocDialog open={share} onOpenChange={setShare} doc={doc} timezone={timezone}
                prepare={doc.kind === 'po' ? async () => { const d = await sendAndLoad(id); if (d) setDoc(d); return d } : undefined}
                onShared={() => { void reload(); onChanged?.() }} />
            </>
          )}
      </DialogContent>
    </Dialog>
  )
}
