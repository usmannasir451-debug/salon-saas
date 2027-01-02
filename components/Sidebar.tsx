'use client'

import type { FeatureMap } from '@/lib/features-core'
import Link from 'next/link'
import Image from 'next/image'
import { usePathname, useRouter } from 'next/navigation'
import { useState, useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { cn } from '@/lib/utils'
import type { UserRole } from '@/lib/types'
import { ROLE_LABELS, ROLE_NAV } from '@/lib/roles'
import { CreditCard,
  LayoutDashboard, CalendarDays, CalendarRange, Scissors, Users, LogOut, Menu, X, UserSearch, Building2,
  UserCog, Settings, Zap, Receipt, Package, Wallet, BarChart2, TrendingUp, Star, Sun, Moon,
  ClipboardList, Crown, LifeBuoy, ChevronsUpDown, Sparkles, Gift, Pin, PanelLeftClose, ReceiptText, Banknote, ListOrdered, Smartphone, Search, ChevronRight, FileSignature, Megaphone, Globe } from 'lucide-react'
import NotificationBell from '@/components/NotificationBell'
import Topbar from '@/components/Topbar'

/** localStorage key for the pinned sidebar (also read before first paint in the dashboard layout) */
export const PIN_KEY = 'sf.sidebar.pinned'

const PERM_TO_HREF: Record<string, string> = {
  dashboard: '/dashboard',
  appointments: '/appointments',
  calendar: '/calendar',
  walkin: '/walkin',
  queue: '/queue',
  services: '/services',
  staff: '/staff',
  performance: '/staff/performance',
  reviews: '/reviews',
  clients: '/clients',
  forms: '/forms',
  campaigns: '/campaigns',
  inventory: '/inventory',
  expenses: '/expenses',
  payroll: '/payroll',
  attendance: '/attendance',
  reports: '/reports',
  reports_pnl: '/reports',
  team: '/team',
  team_members: '/team',
  branches: '/branches',
  settings: '/settings',
  memberships: '/memberships',
}

// Maps module key → hrefs that module covers
const MODULE_HREFS: Record<string, string[]> = {
  dashboard: ['/dashboard'],
  appointments: ['/appointments'],
  calendar: ['/calendar'],
  walkin: ['/walkin', '/gift-cards', '/orders', '/payments', '/shifts'],
  queue: ['/queue'],
  services: ['/services'],
  staff: ['/staff'],
  performance: ['/staff/performance'],
  reviews: ['/reviews'],
  clients: ['/clients'],
  inventory: ['/inventory'],
  expenses: ['/expenses'],
  payroll: ['/payroll'],
  attendance: ['/attendance'],
  reports_pnl: ['/reports', '/reports/insights'],
  branches: ['/branches'],
  team_members: ['/team'],
  settings: ['/settings', '/settings/audit', '/settings/booking-site'],
  memberships: ['/memberships'],
}

/** Set once the platform's Stripe account is connected (SETUP.md §43); before that nothing about it is shown. */
export const ONLINE_PAYMENTS = process.env.NEXT_PUBLIC_ONLINE_PAYMENTS === '1'

export type NavItem = { href: string; label: string; icon: React.ElementType; group: string }

// `group` = the sidebar section (and the breadcrumb in the top bar). 'Main' items are always-visible links.
export const allNavItems: NavItem[] = [
  { href: '/dashboard', label: 'Home', icon: LayoutDashboard, group: 'Main' },
  { href: '/calendar', label: 'Calendar', icon: CalendarRange, group: 'Main' },
  { href: '/appointments', label: 'Appointments', icon: CalendarDays, group: 'Main' },
  { href: '/walkin', label: 'Checkout', icon: Zap, group: 'Main' },
  { href: '/queue', label: 'Queue', icon: ListOrdered, group: 'Walk-ins' },
  { href: '/my-queue', label: 'My queue', icon: Smartphone, group: 'Walk-ins' },
  { href: '/orders', label: 'Orders', icon: ReceiptText, group: 'Sales' },
  { href: '/payments', label: 'Online payments', icon: CreditCard, group: 'Sales' },
  { href: '/shifts', label: 'Shifts', icon: Banknote, group: 'Sales' },
  { href: '/gift-cards', label: 'Gift cards', icon: Gift, group: 'Sales' },
  { href: '/clients', label: 'Clients', icon: UserSearch, group: 'Clients' },
  { href: '/forms', label: 'Forms', icon: FileSignature, group: 'Clients' },
  { href: '/memberships', label: 'Memberships', icon: Crown, group: 'Clients' },
  { href: '/campaigns', label: 'Campaigns', icon: Megaphone, group: 'Clients' },
  { href: '/reviews', label: 'Reviews', icon: Star, group: 'Clients' },
  { href: '/services', label: 'Services', icon: Scissors, group: 'Catalog' },
  { href: '/inventory', label: 'Inventory', icon: Package, group: 'Catalog' },
  { href: '/staff', label: 'Staff', icon: Users, group: 'Team' },
  { href: '/staff/performance', label: 'Performance', icon: TrendingUp, group: 'Team' },
  { href: '/attendance', label: 'Attendance & Payroll', icon: ClipboardList, group: 'Team' },
  { href: '/payroll', label: 'Attendance & Payroll', icon: Wallet, group: 'Team' },
  { href: '/team', label: 'Users & roles', icon: UserCog, group: 'Team' },
  { href: '/reports/insights', label: 'Business insights', icon: Sparkles, group: 'Reports' },
  { href: '/reports', label: 'Reports', icon: BarChart2, group: 'Reports' },
  { href: '/expenses', label: 'Expenses', icon: Receipt, group: 'Business' },
  { href: '/branches', label: 'Locations', icon: Building2, group: 'Business' },
  { href: '/settings/booking-site', label: 'Booking website', icon: Globe, group: 'Business' },
  { href: '/settings', label: 'Settings', icon: Settings, group: 'Business' },
]

/** Collapsible sections, in order, with the icon shown for the section itself. */
export const NAV_SECTIONS: { key: string; icon: React.ElementType }[] = [
  { key: 'Walk-ins', icon: ListOrdered },
  { key: 'Sales', icon: ReceiptText },
  { key: 'Clients', icon: UserSearch },
  { key: 'Catalog', icon: Scissors },
  { key: 'Team', icon: Users },
  { key: 'Reports', icon: BarChart2 },
  { key: 'Business', icon: Building2 },
]
const OPEN_KEY = 'sf.sidebar.sections'

function getEnabledHrefs(enabledModules: string[] | null | undefined): Set<string> | null {
  if (!enabledModules) return null
  const hrefs = new Set<string>()
  for (const mod of enabledModules) {
    const paths = MODULE_HREFS[mod] ?? []
    for (const p of paths) hrefs.add(p)
  }
  // Export is always available if any module is enabled
  hrefs.add('/reports')
  // the queue is part of the core front desk (salons with a module list from before it existed keep it)
  hrefs.add('/queue')
  hrefs.add('/my-queue')
  hrefs.add('/forms')
  hrefs.add('/campaigns')
  return hrefs
}

/** Same visibility rules as before: role/permissions, then salon-level modules. */
export function visibleNavItems(role: UserRole, permissions: string[] | null | undefined, enabledModules: string[] | null | undefined, features?: Partial<FeatureMap>) {
  let allowedPaths: string[]
  if (role === 'owner') {
    allowedPaths = ROLE_NAV['owner']
  } else if (permissions && permissions.length > 0) {
    const permSet = new Set(permissions)
    allowedPaths = Object.entries(PERM_TO_HREF).filter(([key]) => permSet.has(key)).map(([, href]) => href)
    if (allowedPaths.includes('/reports')) allowedPaths.push('/reports/insights')
    if (allowedPaths.includes('/walkin')) allowedPaths.push('/shifts')
    // a team member's own walk-ins on their phone (the database checks who they may serve)
    if (allowedPaths.some((p) => p === '/appointments' || p === '/calendar' || p === '/queue')) allowedPaths.push('/my-queue')
    // orders and gift cards are their own permissions; older lists without them keep what checkout gave
    const detailed = permSet.has('v2') || permSet.has('orders') || permSet.has('gift_cards')
    if (permSet.has('orders') || (!detailed && allowedPaths.includes('/walkin'))) allowedPaths.push('/orders', '/payments')
    if (permSet.has('gift_cards') || (!detailed && allowedPaths.includes('/walkin'))) allowedPaths.push('/gift-cards')
  } else {
    allowedPaths = ROLE_NAV[role]
  }
  const enabledHrefs = getEnabledHrefs(enabledModules)
  if (enabledHrefs) {
    allowedPaths = allowedPaths.filter((p) => enabledHrefs.has(p) || p.startsWith('/reports') || p.startsWith('/export') || p.startsWith('/onboarding'))
  }
  // pages of features the salon switched off (Settings → Features)
  if (features?.gift_cards === false) allowedPaths = allowedPaths.filter((p) => p !== '/gift-cards')
  if (!ONLINE_PAYMENTS) allowedPaths = allowedPaths.filter((p) => p !== '/payments')
  if (features?.forms === false) allowedPaths = allowedPaths.filter((p) => p !== '/forms')
  if (features?.campaigns === false) allowedPaths = allowedPaths.filter((p) => p !== '/campaigns')
  if (features?.shifts !== true) allowedPaths = allowedPaths.filter((p) => p !== '/shifts')
  // Attendance & Payroll is one menu item: it opens attendance, or payroll for people who only have payroll
  return allNavItems.filter((item) => allowedPaths.includes(item.href) && !(item.href === '/payroll' && allowedPaths.includes('/attendance')))
}

export function isActivePath(pathname: string, href: string) {
  if (href === '/dashboard') return pathname === '/dashboard'
  if (href === '/attendance' || href === '/payroll') return ['/attendance', '/payroll'].some((p) => pathname === p || pathname.startsWith(p + '/'))
  if (href === '/reports') return pathname === '/reports'
  if (href === '/staff') return pathname === '/staff'
  if (href === '/settings') return pathname === '/settings' || pathname.startsWith('/settings/audit')
  return pathname === href || pathname.startsWith(href + '/')
}

interface SidebarProps {
  salonName?: string
  salonLogoUrl?: string
  userEmail?: string
  role?: UserRole
  ownerId?: string
  permissions?: string[] | null
  enabledModules?: string[] | null
  features?: FeatureMap
  displayName?: string | null
  roleName?: string | null
  /** Owner hasn't finished setup: hide the workspace menu until they do. */
  setupMode?: boolean
}

export default function Sidebar({
  salonName,
  salonLogoUrl,
  userEmail,
  role = 'owner',
  ownerId,
  permissions,
  enabledModules,
  features,
  displayName,
  roleName,
  setupMode = false,
}: SidebarProps) {
  const pathname = usePathname()
  const router = useRouter()
  const [mobileOpen, setMobileOpen] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)
  const [isDark, setIsDark] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)

  useEffect(() => {
    const saved = localStorage.getItem('theme')
    const prefersDark = saved === 'dark'
    setIsDark(prefersDark)
    document.documentElement.classList.toggle('dark', prefersDark)
  }, [])

  // close the mobile drawer on navigation
  useEffect(() => { setMobileOpen(false); setMenuOpen(false) }, [pathname])

  function toggleDarkMode() {
    const next = !isDark
    setIsDark(next)
    document.documentElement.classList.toggle('dark', next)
    localStorage.setItem('theme', next ? 'dark' : 'light')
  }

  const navItems = visibleNavItems(role, permissions, enabledModules, features)
  const home = setupMode ? '/onboarding' : navItems[0]?.href ?? '/appointments'

  async function handleLogout() {
    setLoggingOut(true)
    const supabase = createClient()
    await supabase.auth.signOut()
    toast.success('Logged out successfully')
    router.push('/')
    router.refresh()
  }

  const salonInitials = (salonName || 'My Salon').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('')
  const personLabel = displayName || (userEmail?.split('@')[0] ?? 'Account')
  const personInitial = (personLabel[0] ?? 'S').toUpperCase()

  // Desktop rail: 64px icons only; opens over the page on hover; pinned = stays open and the page moves over
  const [pinned, setPinned] = useState(false)
  const [hover, setHover] = useState(false)
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    try { setPinned(localStorage.getItem(PIN_KEY) === '1') } catch { /* private mode */ }
  }, [])
  function togglePin() {
    const next = !pinned
    setPinned(next)
    setHover(false)
    document.documentElement.dataset.sidebar = next ? 'pinned' : 'rail'
    try { localStorage.setItem(PIN_KEY, next ? '1' : '0') } catch { /* private mode */ }
  }
  function onEnter() {
    if (hoverTimer.current) clearTimeout(hoverTimer.current)
    hoverTimer.current = setTimeout(() => setHover(true), 90)
  }
  function onLeave() {
    if (hoverTimer.current) clearTimeout(hoverTimer.current)
    hoverTimer.current = setTimeout(() => { setHover(false); setMenuOpen(false) }, 160)
  }
  const open = pinned || hover || menuOpen

  // ── sections: open when you're on one of their pages; your own choices are remembered ──
  const [openSecs, setOpenSecs] = useState<Record<string, boolean>>({})
  const [query, setQuery] = useState('')
  useEffect(() => {
    try { setOpenSecs(JSON.parse(localStorage.getItem(OPEN_KEY) || '{}')) } catch { /* private mode */ }
  }, [])
  function toggleSection(k: string, isOpen: boolean) {
    const next = { ...openSecs, [k]: !isOpen }
    setOpenSecs(next)
    try { localStorage.setItem(OPEN_KEY, JSON.stringify(next)) } catch { /* private mode */ }
  }
  const q = query.trim().toLowerCase()
  const matches = (i: NavItem) => !q || i.label.toLowerCase().includes(q) || i.group.toLowerCase().includes(q)

  const linkCls = (active: boolean, wide: boolean, nested = false) => cn(
    'group relative flex h-9 items-center gap-3 rounded-lg text-[14px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-[#6a5fc9]/50',
    wide ? (nested ? 'w-full pl-9 pr-3' : 'w-full px-3') : 'mx-auto size-9 justify-center px-0',
    active
      ? 'bg-gradient-to-r from-[#3c3591] to-[#6a5fc9] text-white shadow-[0_2px_8px_-3px_rgb(60_53_145/0.45)]'
      : 'text-[#3d3c52] hover:bg-[#f3f2f8] hover:text-[#17163a] dark:text-white/70 dark:hover:bg-white/[0.06] dark:hover:text-white',
  )
  const iconCls = (active: boolean) => cn('size-[18px] shrink-0', active ? 'text-white' : 'text-[#6d6c80] group-hover:text-[#3c3591] dark:text-white/55 dark:group-hover:text-white')
  const label = (wide: boolean, text: React.ReactNode) => (
    <span className={cn('flex-1 truncate', wide ? '' : 'sr-only')}>{text}</span>
  )

  const navLink = (item: NavItem, wide: boolean, nested = false) => {
    const active = isActivePath(pathname, item.href)
    return (
      <Link key={item.href} href={item.href} className={linkCls(active, wide, nested)} aria-current={active ? 'page' : undefined} title={wide ? undefined : item.label}>
        {!(nested && wide) && <item.icon className={iconCls(active)} strokeWidth={1.8} />}
        {label(wide, item.label)}
      </Link>
    )
  }

  const renderSidebarContent = (wide: boolean, desktop: boolean) => {
    const main = navItems.filter((i) => i.group === 'Main' && matches(i))
    return (
    <div className="relative flex h-full flex-col">
      {/* Business */}
      <div className={cn('flex h-16 shrink-0 items-center gap-2', wide ? 'px-3' : 'justify-center px-0')}>
        <Link href={home} title={salonName || 'My Salon'} className={cn('flex min-w-0 items-center gap-2.5 rounded-lg p-1 outline-none focus-visible:ring-2 focus-visible:ring-[#6a5fc9]/50', wide && 'flex-1')}>
          <span className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-gradient-to-br from-[#f7cfe0] to-[#e2d4f6] text-[12px] font-semibold text-[#3c3591] ring-1 ring-black/5">
            {salonLogoUrl
              ? <Image src={salonLogoUrl} alt="" width={36} height={36} className="size-full object-cover" unoptimized />
              : salonInitials}
          </span>
          {wide && (
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px] font-semibold leading-tight text-[#17163a] dark:text-white">{salonName || 'My Salon'}</span>
              <span className="block text-[12px] leading-tight text-[#6d6c80] dark:text-white/50">{role === 'owner' ? 'Owner' : roleName || ROLE_LABELS[role]}</span>
            </span>
          )}
        </Link>
        {wide && desktop && (
          <button type="button" onClick={togglePin} aria-pressed={pinned} title={pinned ? 'Unpin sidebar' : 'Keep sidebar open'}
            className="flex size-8 shrink-0 items-center justify-center rounded-lg text-[#6d6c80] outline-none hover:bg-[#f3f2f8] hover:text-[#17163a] focus-visible:ring-2 focus-visible:ring-[#6a5fc9]/50 dark:text-white/50 dark:hover:bg-white/[0.07] dark:hover:text-white">
            {pinned ? <PanelLeftClose className="size-[17px]" strokeWidth={1.8} /> : <Pin className="size-[16px]" strokeWidth={1.8} />}
            <span className="sr-only">{pinned ? 'Unpin sidebar' : 'Keep sidebar open'}</span>
          </button>
        )}
      </div>

      {/* Search the menu */}
      {wide && !setupMode && (
        <div className="px-3 pb-2">
          <label className="flex h-9 items-center gap-2 rounded-lg bg-[#f5f5f9] px-2.5 text-[#6d6c80] ring-1 ring-transparent focus-within:bg-white focus-within:ring-[#6a5fc9]/40 dark:bg-white/[0.06] dark:text-white/50">
            <Search className="size-4 shrink-0" strokeWidth={1.8} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search menu…" aria-label="Search menu"
              className="min-w-0 flex-1 bg-transparent text-[13.5px] text-[#17163a] outline-none placeholder:text-[#9b9aad] dark:text-white" />
            {query && <button type="button" onClick={() => setQuery('')} aria-label="Clear search" className="rounded p-0.5 hover:bg-black/5"><X className="size-3.5" /></button>}
          </label>
        </div>
      )}
      {!wide && !setupMode && (
        // same height as the search box, so the icons don't jump when the menu opens on hover
        <div className="px-2 pb-2" aria-hidden><div className="flex h-9 items-center justify-center text-[#9b9aad]"><Search className="size-4" strokeWidth={1.8} /></div></div>
      )}

      {/* Navigation */}
      <nav className={cn('sf-no-scrollbar flex-1 overflow-y-auto overflow-x-hidden pb-6 [mask-image:linear-gradient(to_bottom,black_calc(100%-28px),transparent)]', wide ? 'px-3' : 'px-2')}>
        {setupMode && wide && (
          <div className="mb-3 rounded-lg bg-[#f3f2f8] p-3 text-[13px] leading-relaxed text-[#3d3c52] dark:bg-white/[0.06] dark:text-white/75">
            <p className="font-semibold text-[#17163a] dark:text-white">Finish setup to unlock your workspace</p>
            <p className="mt-1">Your calendar, checkout and reports appear here as soon as your plan is chosen and the four setup steps are done.</p>
          </div>
        )}
        {!setupMode && (
          <>
            <div className="space-y-0.5">{main.map((i) => navLink(i, wide))}</div>
            {main.length > 0 && <div aria-hidden className={cn('my-2.5 border-t border-[#ececf2] dark:border-white/[0.08]', wide ? 'mx-1' : 'mx-2')} />}
            <div className="space-y-0.5">
              {NAV_SECTIONS.map((sec) => {
                const items = navItems.filter((i) => i.group === sec.key && matches(i))
                if (!items.length) return null
                if (items.length === 1 && !q) return navLink(items[0], wide)   // one page: no need for a dropdown
                const hasActive = items.some((i) => isActivePath(pathname, i.href))
                const isOpen = q ? true : openSecs[sec.key] ?? hasActive
                const id = `nav-sec-${sec.key.toLowerCase().replace(/\W+/g, '-')}`
                if (!wide) {
                  // icon rail: the section's icon; the menu opens on hover to show its pages
                  return (
                    <button key={sec.key} type="button" title={sec.key} data-nav-section={sec.key} onClick={() => toggleSection(sec.key, false)}
                      className={cn(linkCls(false, false), hasActive && 'bg-[#efedfb] text-[#3c3591]')}>
                      <sec.icon className={cn('size-[18px]', hasActive ? 'text-[#3c3591]' : 'text-[#6d6c80]')} strokeWidth={1.8} />
                      <span className="sr-only">{sec.key}</span>
                    </button>
                  )
                }
                return (
                  <div key={sec.key}>
                    <button type="button" data-nav-section={sec.key} onClick={() => toggleSection(sec.key, isOpen)} aria-expanded={isOpen} aria-controls={id}
                      className={cn('group flex h-9 w-full items-center gap-3 rounded-lg px-3 text-left text-[14px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[#6a5fc9]/50',
                        hasActive && !isOpen ? 'bg-[#efedfb] text-[#3c3591] dark:bg-white/[0.08] dark:text-white' : 'text-[#3d3c52] hover:bg-[#f3f2f8] hover:text-[#17163a] dark:text-white/70 dark:hover:bg-white/[0.06] dark:hover:text-white')}>
                      <sec.icon className={cn('size-[18px] shrink-0', hasActive ? 'text-[#3c3591] dark:text-white' : 'text-[#6d6c80] group-hover:text-[#3c3591] dark:text-white/55')} strokeWidth={1.8} />
                      <span className="flex-1 truncate">{sec.key}</span>
                      <ChevronRight className={cn('size-4 shrink-0 text-[#9b9aad] transition-transform duration-150', isOpen && 'rotate-90')} strokeWidth={2} />
                    </button>
                    {isOpen && (
                      <div id={id} className="relative mt-0.5 mb-1 space-y-0.5 before:absolute before:top-1 before:bottom-1 before:left-[21px] before:w-px before:bg-[#e6e5ef] dark:before:bg-white/[0.08]">
                        {items.map((i) => navLink(i, wide, true))}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
            {q && main.length === 0 && !navItems.some((i) => i.group !== 'Main' && matches(i)) && (
              <p className="px-3 py-2 text-[13px] text-[#6d6c80]">Nothing matches “{query}”.</p>
            )}
          </>
        )}
      </nav>

      {/* Account */}
      <div className={cn('border-t border-[#ececf2] pt-2 dark:border-white/[0.08]', wide ? 'px-3' : 'px-2')}>
        <div className="space-y-0.5">
          <Link href="/support" className={linkCls(pathname.startsWith('/support'), wide)} title={wide ? undefined : 'Help & support'}>
            <LifeBuoy className={iconCls(pathname.startsWith('/support'))} strokeWidth={1.8} />{label(wide, 'Help & support')}
          </Link>
        </div>
      </div>

      {/* Person */}
      <div className={cn('relative py-2', wide ? 'px-3' : 'px-2')}>
        {menuOpen && wide && (
          <div className="absolute inset-x-3 bottom-[calc(100%-4px)] z-10 rounded-xl bg-white p-1 text-sm text-[#16152b] shadow-sf-pop ring-1 ring-black/5 dark:bg-[#1f1e40] dark:text-white">
            <p className="truncate px-2.5 pt-1.5 pb-2 text-xs text-[#6d6c80]">{userEmail}</p>
            <button type="button" onClick={toggleDarkMode} className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left hover:bg-[#f2f2f6] dark:hover:bg-white/5">
              {isDark ? <Sun className="size-4" /> : <Moon className="size-4" />} {isDark ? 'Light mode' : 'Dark mode'}
            </button>
            <button type="button" onClick={handleLogout} disabled={loggingOut} className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[#b42318] hover:bg-red-50 dark:hover:bg-white/5">
              <LogOut className="size-4" /> {loggingOut ? 'Logging out…' : 'Log out'}
            </button>
          </div>
        )}
        <button type="button" onClick={() => setMenuOpen((o) => !o)} aria-expanded={menuOpen} title={wide ? undefined : personLabel}
          className={cn('flex w-full items-center gap-3 rounded-xl p-1.5 text-left outline-none transition-colors hover:bg-[#f3f2f8] focus-visible:ring-2 focus-visible:ring-[#6a5fc9]/50 dark:hover:bg-white/[0.06]', !wide && 'justify-center')}>
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[#efedfb] text-xs font-semibold text-[#3c3591] dark:bg-white/10 dark:text-white">{personInitial}</span>
          {wide && (
            <>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] font-medium text-[#17163a] dark:text-white">{personLabel}</span>
                <span className="block truncate text-[12px] text-[#6d6c80] dark:text-white/50">{userEmail}</span>
              </span>
              <ChevronsUpDown className="size-4 shrink-0 text-[#9b9aad]" />
            </>
          )}
        </button>
      </div>
    </div>
    )
  }

  return (
    <>
      {/* Desktop sidebar: a rail that opens on hover, or stays open when pinned */}
      <aside
        onMouseEnter={onEnter} onMouseLeave={onLeave}
        onFocus={() => setHover(true)} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setHover(false) }}
        className={cn(
          'fixed top-0 left-0 z-40 hidden h-screen flex-col border-r border-[#ececf2] bg-white transition-[width,box-shadow] duration-200 ease-out lg:flex dark:border-white/[0.06] dark:bg-[#0e0d24]',
          open ? 'w-[240px]' : 'w-16',
          open && !pinned && 'shadow-[12px_0_40px_-16px_rgb(23_22_58/0.25)]',
        )}
        aria-label="Main menu"
      >
        {renderSidebarContent(open, true)}
      </aside>

      {/* Desktop top bar */}
      <Topbar navItems={navItems} ownerId={ownerId} role={role} isDark={isDark} onToggleDark={toggleDarkMode} />

      {/* Mobile Header */}
      <header className="fixed top-0 right-0 left-0 z-40 flex h-14 items-center gap-2 border-b border-[#ececf2] bg-white/95 px-3 text-[#17163a] backdrop-blur lg:hidden dark:border-white/[0.06] dark:bg-[#0e0d24] dark:text-white">
        <button className="rounded-md p-2 hover:bg-[#f3f2f8] dark:hover:bg-white/10" onClick={() => setMobileOpen(true)} aria-label="Open menu">
          <Menu className="size-5" />
        </button>
        <Link href={home} className="flex min-w-0 flex-1 items-center gap-2">
          <span className="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-gradient-to-br from-[#f7cfe0] to-[#e2d4f6] text-[11px] font-semibold text-[#3c3591]">
            {salonLogoUrl ? <Image src={salonLogoUrl} alt="" width={28} height={28} className="size-full object-cover" unoptimized /> : salonInitials}
          </span>
          <span className="truncate text-sm font-semibold" title={salonName || 'SnipForce'}>{salonName || 'SnipForce'}</span>
        </Link>
        {ownerId && <NotificationBell ownerId={ownerId} />}
      </header>

      {/* Mobile Overlay */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 bg-[#17163a]/50 backdrop-blur-sm lg:hidden" onClick={() => setMobileOpen(false)} />
      )}

      {/* Mobile Drawer */}
      <aside
        className={cn(
          'fixed top-0 left-0 z-50 h-full w-[290px] bg-white shadow-2xl transition-transform duration-300 lg:hidden dark:bg-[#0e0d24]',
          mobileOpen ? 'translate-x-0' : '-translate-x-full',
        )}
        aria-hidden={!mobileOpen}
      >
        <button className="absolute top-5 right-3 z-10 rounded-lg p-1.5 text-[#6d6c80] hover:bg-[#f3f2f8] dark:text-white/70 dark:hover:bg-white/10" onClick={() => setMobileOpen(false)} aria-label="Close menu">
          <X className="size-4" />
        </button>
        {renderSidebarContent(true, false)}
      </aside>
    </>
  )
}
