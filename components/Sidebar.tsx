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
import {
  LayoutDashboard, CalendarDays, CalendarRange, Scissors, Users, LogOut, Menu, X, UserSearch, Building2,
  UserCog, Settings, Zap, Receipt, Package, Wallet, BarChart2, TrendingUp, Star, Download, Sun, Moon,
  ClipboardList, Crown, CreditCard, LifeBuoy, Globe, ChevronsUpDown, Sparkles, Gift, Pin, PanelLeftClose, ReceiptText, HandCoins, Banknote, ListOrdered, Smartphone } from 'lucide-react'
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
  inventory: '/inventory',
  expenses: '/expenses',
  payroll: '/payroll',
  attendance: '/attendance',
  reports: '/reports/pnl',
  reports_pnl: '/reports/pnl',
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
  walkin: ['/walkin', '/gift-cards', '/orders', '/shifts'],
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
  reports_pnl: ['/reports/pnl', '/reports/sales', '/reports/insights', '/reports/tips'],
  branches: ['/branches'],
  team_members: ['/team'],
  settings: ['/settings', '/settings/audit'],
  memberships: ['/memberships'],
}

export type NavItem = { href: string; label: string; icon: React.ElementType; group: string }

export const allNavItems: NavItem[] = [
  { href: '/dashboard', label: 'Home', icon: LayoutDashboard, group: 'Front desk' },
  { href: '/calendar', label: 'Calendar', icon: CalendarRange, group: 'Front desk' },
  { href: '/appointments', label: 'Appointments', icon: CalendarDays, group: 'Front desk' },
  { href: '/queue', label: 'Queue', icon: ListOrdered, group: 'Front desk' },
  { href: '/my-queue', label: 'My queue', icon: Smartphone, group: 'Front desk' },
  { href: '/walkin', label: 'Checkout', icon: Zap, group: 'Front desk' },
  { href: '/orders', label: 'Orders', icon: ReceiptText, group: 'Front desk' },
  { href: '/shifts', label: 'Shifts', icon: Banknote, group: 'Front desk' },
  { href: '/gift-cards', label: 'Gift cards', icon: Gift, group: 'Front desk' },
  { href: '/clients', label: 'Clients', icon: UserSearch, group: 'Clients' },
  { href: '/memberships', label: 'Memberships', icon: Crown, group: 'Clients' },
  { href: '/reviews', label: 'Reviews', icon: Star, group: 'Clients' },
  { href: '/services', label: 'Services', icon: Scissors, group: 'Catalog' },
  { href: '/inventory', label: 'Inventory', icon: Package, group: 'Catalog' },
  { href: '/staff', label: 'Staff', icon: Users, group: 'Team' },
  { href: '/staff/performance', label: 'Performance', icon: TrendingUp, group: 'Team' },
  { href: '/attendance', label: 'Attendance', icon: ClipboardList, group: 'Team' },
  { href: '/payroll', label: 'Payroll', icon: Wallet, group: 'Team' },
  { href: '/team', label: 'Users & roles', icon: UserCog, group: 'Team' },
  { href: '/reports/insights', label: 'Insights', icon: Sparkles, group: 'Business' },
  { href: '/reports/sales', label: 'Sales', icon: TrendingUp, group: 'Business' },
  { href: '/reports/tips', label: 'Tips', icon: HandCoins, group: 'Business' },
  { href: '/reports/pnl', label: 'Profit & loss', icon: BarChart2, group: 'Business' },
  { href: '/reports', label: 'Reports', icon: Download, group: 'Business' },
  { href: '/expenses', label: 'Expenses', icon: Receipt, group: 'Business' },
  { href: '/branches', label: 'Locations', icon: Building2, group: 'Business' },
  { href: '/settings', label: 'Settings', icon: Settings, group: 'Business' },
]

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
    if (allowedPaths.includes('/reports/pnl')) allowedPaths.push('/reports/sales', '/reports/insights', '/reports/tips')
    if (allowedPaths.includes('/walkin')) allowedPaths.push('/shifts')
    // a team member's own walk-ins on their phone (the database checks who they may serve)
    if (allowedPaths.some((p) => p === '/appointments' || p === '/calendar' || p === '/queue')) allowedPaths.push('/my-queue')
    // orders and gift cards are their own permissions; older lists without them keep what checkout gave
    const detailed = permSet.has('v2') || permSet.has('orders') || permSet.has('gift_cards')
    if (permSet.has('orders') || (!detailed && allowedPaths.includes('/walkin'))) allowedPaths.push('/orders')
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
  if (features?.tips === false) allowedPaths = allowedPaths.filter((p) => p !== '/reports/tips')
  if (features?.shifts !== true) allowedPaths = allowedPaths.filter((p) => p !== '/shifts')
  return allNavItems.filter((item) => allowedPaths.includes(item.href))
}

export function isActivePath(pathname: string, href: string) {
  if (href === '/dashboard') return pathname === '/dashboard'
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
  const groups = Array.from(new Set(navItems.map((i) => i.group)))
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

  const linkCls = (active: boolean, wide: boolean) => cn(
    'group relative flex h-9 items-center gap-3 rounded-md text-[14px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-white/40',
    wide ? 'px-3' : 'justify-center px-0',
    active ? 'bg-white/[0.09] text-white' : 'text-white/60 hover:bg-white/[0.05] hover:text-white',
  )
  const label = (wide: boolean, text: React.ReactNode) => (
    <span className={cn('flex-1 truncate transition-opacity duration-150', wide ? 'opacity-100' : 'sr-only')}>{text}</span>
  )

  const groupHead = (wide: boolean, text: string) => (
    <p className="flex h-6 items-center px-3 pb-1 text-[12px] font-medium leading-none text-white/40">
      {wide ? text : <span aria-hidden className="block w-full border-t border-white/[0.09]" />}
      {!wide && <span className="sr-only">{text}</span>}
    </p>
  )

  const renderSidebarContent = (wide: boolean, desktop: boolean) => (
    <div className="relative flex h-full flex-col">
      {/* Business */}
      <div className={cn('flex h-14 shrink-0 items-center gap-2 border-b border-white/[0.07]', wide ? 'px-3' : 'justify-center px-0')}>
        <Link href={home} title={salonName || 'My Salon'} className={cn('flex min-w-0 items-center gap-2.5 rounded-md p-1 outline-none focus-visible:ring-2 focus-visible:ring-white/40', wide && 'flex-1')}>
          <span className="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-md bg-[#f2a7c9] text-[12px] font-semibold text-[#1b1a3f]">
            {salonLogoUrl
              ? <Image src={salonLogoUrl} alt="" width={32} height={32} className="size-full object-cover" unoptimized />
              : salonInitials}
          </span>
          {wide && (
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[14px] font-semibold leading-tight text-white">{salonName || 'My Salon'}</span>
              <span className="block text-[12px] leading-tight text-white/45">{role === 'owner' ? 'Owner' : roleName || ROLE_LABELS[role]}</span>
            </span>
          )}
        </Link>
        {wide && desktop && (
          <button type="button" onClick={togglePin} aria-pressed={pinned} title={pinned ? 'Unpin sidebar' : 'Keep sidebar open'}
            className="flex size-8 shrink-0 items-center justify-center rounded-md text-white/50 outline-none hover:bg-white/[0.07] hover:text-white focus-visible:ring-2 focus-visible:ring-white/40">
            {pinned ? <PanelLeftClose className="size-[17px]" strokeWidth={1.8} /> : <Pin className="size-[16px]" strokeWidth={1.8} />}
            <span className="sr-only">{pinned ? 'Unpin sidebar' : 'Keep sidebar open'}</span>
          </button>
        )}
      </div>

      {/* Navigation */}
      <nav className={cn('sf-no-scrollbar flex-1 overflow-y-auto overflow-x-hidden py-3', wide ? 'px-3' : 'px-2')}>
        {setupMode && wide && (
          <div className="mb-3 rounded-md bg-white/[0.06] p-3 text-[13px] leading-relaxed text-white/75">
            <p className="font-semibold text-white">Finish setup to unlock your workspace</p>
            <p className="mt-1">Your calendar, checkout and reports appear here as soon as your plan is chosen and the four setup steps are done.</p>
          </div>
        )}
        {!setupMode && groups.map((g, gi) => (
          <div key={g} className={gi > 0 ? 'mt-4' : ''}>
            {/* same height open or closed, so items never move under the pointer */}
            {groupHead(wide, g)}
            <div className="space-y-px">
              {navItems.filter((i) => i.group === g).map((item) => {
                const active = isActivePath(pathname, item.href)
                return (
                  <Link key={item.href} href={item.href} className={linkCls(active, wide)} aria-current={active ? 'page' : undefined} title={wide ? undefined : item.label}>
                    {active && <span aria-hidden className={cn('absolute top-1.5 bottom-1.5 w-[3px] rounded-full bg-[#f2a7c9]', wide ? '-left-3' : '-left-2')} />}
                    <item.icon className={cn('size-[18px] shrink-0', active ? 'text-white' : 'text-white/55 group-hover:text-white/85')} strokeWidth={1.8} />
                    {label(wide, item.label)}
                  </Link>
                )
              })}
            </div>
          </div>
        ))}

        <div className="mt-4">
          {groupHead(wide, 'Account')}
          <div className="space-y-px">
            {role === 'owner' && !setupMode && (
              <Link href="/settings/booking" className={linkCls(pathname.startsWith('/settings/booking'), wide)} title={wide ? undefined : 'Online booking'}>
                <Globe className="size-[18px] shrink-0 text-white/55 group-hover:text-white/85" strokeWidth={1.8} />{label(wide, 'Online booking')}
              </Link>
            )}
            {role === 'owner' && (
              <Link href="/billing" className={linkCls(pathname.startsWith('/billing'), wide)} title={wide ? undefined : 'Plan & billing'}>
                <CreditCard className="size-[18px] shrink-0 text-white/55 group-hover:text-white/85" strokeWidth={1.8} />{label(wide, 'Plan & billing')}
              </Link>
            )}
            <Link href="/support" className={linkCls(pathname.startsWith('/support'), wide)} title={wide ? undefined : 'Help & support'}>
              <LifeBuoy className="size-[18px] shrink-0 text-white/55 group-hover:text-white/85" strokeWidth={1.8} />{label(wide, 'Help & support')}
            </Link>
          </div>
        </div>
      </nav>

      {/* Person */}
      <div className={cn('relative border-t border-white/[0.07] py-2', wide ? 'px-3' : 'px-2')}>
        {menuOpen && wide && (
          <div className="absolute inset-x-3 bottom-[calc(100%-4px)] z-10 rounded-lg bg-white p-1 text-sm text-[#16152b] shadow-sf-pop ring-1 ring-black/5 dark:bg-[#1f1e40] dark:text-white">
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
          className={cn('flex w-full items-center gap-3 rounded-md p-1.5 text-left outline-none transition-colors hover:bg-white/[0.06] focus-visible:ring-2 focus-visible:ring-white/40', !wide && 'justify-center')}>
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-white/10 text-xs font-semibold text-white">{personInitial}</span>
          {wide && (
            <>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] font-medium text-white">{personLabel}</span>
                <span className="block truncate text-[12px] text-white/45">{userEmail}</span>
              </span>
              <ChevronsUpDown className="size-4 shrink-0 text-white/40" />
            </>
          )}
        </button>
      </div>
    </div>
  )

  return (
    <>
      {/* Desktop sidebar: a rail that opens on hover, or stays open when pinned */}
      <aside
        onMouseEnter={onEnter} onMouseLeave={onLeave}
        onFocus={() => setHover(true)} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setHover(false) }}
        className={cn(
          'fixed top-0 left-0 z-40 hidden h-screen flex-col bg-[#1b1a3f] transition-[width,box-shadow] duration-200 ease-out lg:flex dark:bg-[#0e0d24]',
          open ? 'w-[240px]' : 'w-16',
          open && !pinned && 'shadow-[8px_0_32px_-12px_rgb(0_0_0/0.45)]',
        )}
        aria-label="Main menu"
      >
        {renderSidebarContent(open, true)}
      </aside>

      {/* Desktop top bar */}
      <Topbar navItems={navItems} ownerId={ownerId} role={role} isDark={isDark} onToggleDark={toggleDarkMode} />

      {/* Mobile Header */}
      <header className="fixed top-0 right-0 left-0 z-40 flex h-14 items-center gap-2 bg-[#1b1a3f] px-3 text-white lg:hidden">
        <button className="rounded-md p-2 hover:bg-white/10" onClick={() => setMobileOpen(true)} aria-label="Open menu">
          <Menu className="size-5" />
        </button>
        <Link href={home} className="flex min-w-0 flex-1 items-center gap-2">
          <span className="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-md bg-[#f2a7c9] text-[11px] font-semibold text-[#1b1a3f]">
            {salonLogoUrl ? <Image src={salonLogoUrl} alt="" width={28} height={28} className="size-full object-cover" unoptimized /> : salonInitials}
          </span>
          <span className="truncate text-sm font-semibold" title={salonName || 'SnipForce'}>{salonName || 'SnipForce'}</span>
        </Link>
        {ownerId && <div className="[&_button]:text-white [&_button:hover]:bg-white/10 [&_svg]:text-white"><NotificationBell ownerId={ownerId} /></div>}
      </header>

      {/* Mobile Overlay */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 bg-[#17163a]/50 backdrop-blur-sm lg:hidden" onClick={() => setMobileOpen(false)} />
      )}

      {/* Mobile Drawer */}
      <aside
        className={cn(
          'fixed top-0 left-0 z-50 h-full w-[280px] bg-[#1b1a3f] shadow-2xl transition-transform duration-300 lg:hidden',
          mobileOpen ? 'translate-x-0' : '-translate-x-full',
        )}
        aria-hidden={!mobileOpen}
      >
        <button className="absolute top-5 right-3 z-10 rounded-lg p-1.5 text-white/70 hover:bg-white/10" onClick={() => setMobileOpen(false)} aria-label="Close menu">
          <X className="size-4" />
        </button>
        {renderSidebarContent(true, false)}
      </aside>
    </>
  )
}
