'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { CalendarPlus, ChevronRight, CornerDownLeft, LifeBuoy, Moon, Plus, Search, Sun, User, Zap } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { cn } from '@/lib/utils'
import { canCreate } from '@/lib/roles'
import type { UserRole } from '@/lib/types'
import NotificationBell from '@/components/NotificationBell'
import { isActivePath, type NavItem } from '@/components/Sidebar'

type Cmd = { id: string; label: string; hint?: string; icon: React.ElementType; href: string; group: string }

const EXTRA_TITLES: Record<string, string> = {
  '/settings/booking': 'Online booking',
  '/settings/features': 'Features',
  '/settings/printing': 'Printing',
  '/settings/notifications': 'Notifications',
  '/settings/audit': 'Activity log',
  '/billing': 'Plan & billing',
  '/support': 'Help & support',
  '/onboarding': 'Get started',
  '/export': 'Export',
}

export default function Topbar({ navItems, ownerId, role, isDark, onToggleDark }: {
  navItems: NavItem[]
  ownerId?: string
  role: UserRole
  isDark: boolean
  onToggleDark: () => void
}) {
  const pathname = usePathname()
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [newOpen, setNewOpen] = useState(false)
  const newRef = useRef<HTMLDivElement>(null)

  const current = navItems.find((i) => isActivePath(pathname, i.href))
  const extra = Object.entries(EXTRA_TITLES).find(([p]) => pathname.startsWith(p))
  const crumbGroupRaw = current?.group ?? (extra ? 'Account' : '')
  const crumbTitle = current?.label ?? extra?.[1] ?? ''
  // the four everyday pages sit at the top of the menu, outside any section: no section crumb
  const crumbGroup = crumbGroupRaw === crumbTitle || crumbGroupRaw === 'Main' ? '' : crumbGroupRaw

  const mayCreate = canCreate(role)
  const canCheckout = navItems.some((i) => i.href === '/walkin')

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setOpen((o) => !o) }
      if (e.key === '/' && !(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLTextAreaElement) && !(e.target as HTMLElement)?.isContentEditable) {
        e.preventDefault(); setOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    if (!newOpen) return
    const close = (e: MouseEvent) => { if (!newRef.current?.contains(e.target as Node)) setNewOpen(false) }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [newOpen])

  useEffect(() => { setNewOpen(false) }, [pathname])

  const actions: Cmd[] = useMemo(() => {
    const a: Cmd[] = []
    if (mayCreate && navItems.some((i) => i.href === '/appointments')) a.push({ id: 'new-appt', label: 'New appointment', icon: CalendarPlus, href: '/appointments?new=1', group: 'Actions' })
    if (canCheckout) a.push({ id: 'checkout', label: 'New checkout (walk-in)', icon: Zap, href: '/walkin', group: 'Actions' })
    return a
  }, [mayCreate, canCheckout, navItems])

  return (
    <>
      <div className="fixed top-0 right-0 left-[var(--sf-sidebar-w)] z-30 hidden h-14 items-center gap-3 border-b border-[#e4e4ea] bg-white px-6 transition-[left] duration-200 ease-out lg:flex dark:border-white/8 dark:bg-[#141332]">
        <div className="flex min-w-0 items-center gap-1.5 text-[13px]">
          {crumbGroup && <span className="text-[#8c8ba3]">{crumbGroup}</span>}
          {crumbGroup && <ChevronRight className="size-3.5 text-[#c0bfd0]" />}
          <span className="truncate font-semibold text-foreground">{crumbTitle}</span>
        </div>

        <button
          type="button"
          onClick={() => setOpen(true)}
          className="mx-auto flex h-9 w-full max-w-md items-center gap-2.5 rounded-[10px] border border-[#e6e5ef] bg-white/80 px-3 text-left text-[13px] text-[#8c8ba3] shadow-[0_1px_2px_rgb(23_22_58/0.04)] transition hover:border-[#cfcbf2] hover:text-[#56556c] dark:border-white/10 dark:bg-white/5"
        >
          <Search className="size-4" />
          <span className="flex-1">Search clients, pages and actions…</span>
          <kbd className="rounded-md border border-[#e6e5ef] bg-[#f7f7fa] px-1.5 py-0.5 font-sans text-[11px] font-medium text-[#8c8ba3] dark:border-white/10 dark:bg-white/5">Ctrl K</kbd>
        </button>

        <div className="flex items-center gap-1.5">
          <button type="button" onClick={onToggleDark} title={isDark ? 'Light mode' : 'Dark mode'}
            className="rounded-[9px] p-2 text-[#6f6e87] transition hover:bg-[#efeefb] hover:text-[#3c3591] dark:hover:bg-white/5">
            {isDark ? <Sun className="size-[18px]" /> : <Moon className="size-[18px]" />}
          </button>
          <Link href="/support" title="Help & support" className="rounded-[9px] p-2 text-[#6f6e87] transition hover:bg-[#efeefb] hover:text-[#3c3591] dark:hover:bg-white/5">
            <LifeBuoy className="size-[18px]" />
          </Link>
          {ownerId && <NotificationBell ownerId={ownerId} />}
          {actions.length > 0 && (
            <div className="relative ml-1" ref={newRef}>
              <button type="button" onClick={() => setNewOpen((o) => !o)} aria-expanded={newOpen}
                className="flex h-9 items-center gap-1.5 rounded-[10px] bg-[#b4246e] px-3.5 text-[13px] font-semibold text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.16),0_4px_12px_-4px_rgb(180_36_110/0.5)] transition hover:bg-[#9e1f60]">
                <Plus className="size-4" /> New
              </button>
              {newOpen && (
                <div className="absolute top-[calc(100%+6px)] right-0 w-60 rounded-xl bg-popover p-1.5 shadow-sf-pop ring-1 ring-[#e6e5ef] dark:ring-white/10">
                  {actions.map((a) => (
                    <Link key={a.id} href={a.href} className="flex items-center gap-3 rounded-lg px-2.5 py-2 text-sm hover:bg-[#f2f1fc] dark:hover:bg-white/5">
                      <span className="flex size-8 items-center justify-center rounded-lg bg-[#f1f0f7] text-[#3c3591] dark:bg-white/5 dark:text-[#cfcbf2]"><a.icon className="size-4" /></span>
                      {a.label}
                    </Link>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {open && (
        <CommandPalette
          onClose={() => setOpen(false)}
          navItems={navItems}
          actions={actions}
          ownerId={ownerId}
          canSeeClients={navItems.some((i) => i.href === '/clients')}
          go={(href) => { setOpen(false); router.push(href) }}
        />
      )}
    </>
  )
}

function CommandPalette({ onClose, navItems, actions, ownerId, canSeeClients, go }: {
  onClose: () => void
  navItems: NavItem[]
  actions: Cmd[]
  ownerId?: string
  canSeeClients: boolean
  go: (href: string) => void
}) {
  const [q, setQ] = useState('')
  const [clients, setClients] = useState<Cmd[]>([])
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => { inputRef.current?.focus() }, [])

  // client search (name or phone), debounced
  useEffect(() => {
    const term = q.trim().replace(/[^\p{L}\p{N} +]/gu, '')
    if (!canSeeClients || !ownerId || term.length < 2) { setClients([]); return }
    const t = setTimeout(async () => {
      const { data } = await createClient().from('clients').select('name, phone')
        .eq('user_id', ownerId).or(`name.ilike.%${term}%,phone.ilike.%${term}%`).limit(6)
      setClients((data ?? []).map((c: { name: string; phone: string | null }) => ({
        id: `c-${c.name}`, label: c.name, hint: c.phone ?? undefined, icon: User, href: `/clients/${c.phone ? (c.phone.replace(/\D/g, '').length >= 10 ? c.phone.replace(/\D/g, '').slice(-10) : c.phone.replace(/\D/g, '')) : encodeURIComponent(c.name)}`, group: 'Clients',
      })))
    }, 180)
    return () => clearTimeout(t)
  }, [q, ownerId, canSeeClients])

  const items: Cmd[] = useMemo(() => {
    const term = q.trim().toLowerCase()
    const pages: Cmd[] = navItems.map((n) => ({ id: n.href, label: n.label, hint: n.group === 'Main' ? undefined : n.group, icon: n.icon, href: n.href, group: 'Go to' }))
    const match = (c: Cmd) => !term || c.label.toLowerCase().includes(term) || (c.hint ?? '').toLowerCase().includes(term)
    return [...actions.filter(match), ...clients, ...pages.filter(match)]
  }, [q, navItems, actions, clients])

  useEffect(() => { setActive(0) }, [q, clients.length])

  const onKey = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Escape') onClose()
    else if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(items.length - 1, a + 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)) }
    else if (e.key === 'Enter' && items[active]) { e.preventDefault(); go(items[active].href) }
  }, [items, active, go, onClose])

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-idx="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active])

  let lastGroup = ''
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-[#17163a]/35 px-4 pt-[12vh] backdrop-blur-[3px]" onMouseDown={onClose}>
      <div className="w-full max-w-xl overflow-hidden rounded-2xl bg-popover shadow-sf-pop ring-1 ring-[#e6e5ef] dark:ring-white/10" onMouseDown={(e) => e.stopPropagation()} onKeyDown={onKey}>
        <div className="flex items-center gap-3 border-b border-[#efeef5] px-4 dark:border-white/8">
          <Search className="size-[18px] text-[#8c8ba3]" />
          <input ref={inputRef} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search clients, pages and actions…"
            className="h-14 flex-1 bg-transparent text-[15px] outline-none placeholder:text-[#9d9cb2]" aria-label="Search" />
          <kbd className="rounded-md border border-[#e6e5ef] px-1.5 py-0.5 text-[11px] text-[#8c8ba3] dark:border-white/10">Esc</kbd>
        </div>
        <div ref={listRef} className="max-h-[52vh] overflow-y-auto p-2">
          {items.length === 0 && <p className="px-3 py-10 text-center text-sm text-[#8c8ba3]">No matches for “{q}”.</p>}
          {items.map((c, i) => {
            const header = c.group !== lastGroup ? (lastGroup = c.group) : null
            return (
              <div key={c.id}>
                {header && <p className="px-3 pt-2.5 pb-1 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[#9d9cb2]">{header}</p>}
                <button type="button" data-idx={i} onMouseEnter={() => setActive(i)} onClick={() => go(c.href)}
                  className={cn('flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm', i === active ? 'bg-[#f2f1fc] text-[#2c2771] dark:bg-white/8 dark:text-white' : 'text-foreground')}>
                  <c.icon className={cn('size-4 shrink-0', i === active ? 'text-[#3c3591] dark:text-[#cfcbf2]' : 'text-[#9d9cb2]')} />
                  <span className="flex-1 truncate">{c.label}</span>
                  {c.hint && <span className="truncate text-xs text-[#9d9cb2]">{c.hint}</span>}
                  {i === active && <CornerDownLeft className="size-3.5 text-[#9d9cb2]" />}
                </button>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
