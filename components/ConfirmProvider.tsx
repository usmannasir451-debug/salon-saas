'use client'

// L-2 (pre-launch audit): one styled confirmation dialog for the whole dashboard, replacing
// the browser's plain confirm(). Usage inside any dashboard component:
//   const askConfirm = useConfirm()
//   if (!(await askConfirm({ title: 'Delete this service?', body: '…', confirmLabel: 'Delete', danger: true }))) return
import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

export type ConfirmOptions = {
  title: string
  body?: ReactNode
  confirmLabel?: string
  cancelLabel?: string
  /** red confirm button, for deletes and other actions that can't be undone */
  danger?: boolean
}

type AskConfirm = (opts: ConfirmOptions) => Promise<boolean>

const ConfirmContext = createContext<AskConfirm | null>(null)

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [opts, setOpts] = useState<ConfirmOptions | null>(null)
  const resolver = useRef<((ok: boolean) => void) | null>(null)

  const askConfirm = useCallback<AskConfirm>((o) => {
    resolver.current?.(false)            // a newer question replaces an unanswered one
    setOpts(o)
    return new Promise<boolean>((resolve) => { resolver.current = resolve })
  }, [])

  const answer = (ok: boolean) => {
    resolver.current?.(ok)
    resolver.current = null
    setOpts(null)
  }

  return (
    <ConfirmContext.Provider value={askConfirm}>
      {children}
      <Dialog open={!!opts} onOpenChange={(o) => { if (!o) answer(false) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{opts?.title}</DialogTitle>
          </DialogHeader>
          {opts?.body && <div className="text-sm text-gray-600">{opts.body}</div>}
          <DialogFooter>
            <Button variant="outline" onClick={() => answer(false)}>{opts?.cancelLabel ?? 'Cancel'}</Button>
            <Button variant={opts?.danger ? 'destructive' : 'default'} onClick={() => answer(true)} autoFocus>
              {opts?.confirmLabel ?? 'Confirm'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </ConfirmContext.Provider>
  )
}

/** Styled replacement for window.confirm(). Falls back to the browser dialog outside the provider. */
export function useConfirm(): AskConfirm {
  const ctx = useContext(ConfirmContext)
  return ctx ?? ((o) => Promise.resolve(window.confirm(typeof o.body === 'string' ? `${o.title}\n\n${o.body}` : o.title)))
}
