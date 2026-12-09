'use client'

import type { FeatureMap } from '@/lib/features-core'
import Link from 'next/link'
import Image from 'next/image'
import { usePathname, useRouter } from 'next/navigation'
import { useState, useEffect } from 'react'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { cn } from '@/lib/utils'
import type { UserRole } from '@/lib/types'
import { ROLE_LABELS, ROLE_NAV } from '@/lib/roles'
import {
  LayoutDashboard, CalendarDays, CalendarRange, Scissors, Users, LogOut, Menu, X, UserSearch, Building2,
  UserCog, Settings, Zap, Receipt, Package, Wallet, BarChart2, TrendingUp, Star, Download, Sun, Moon,
  ClipboardList, Crown, CreditCard, LifeBuoy, Globe, ChevronsUpDown, Sparkles, Gift,
} from 'lucide-react'
import NotificationBell from '@/components/NotificationBell'
import Topbar from '@/components/Topbar'

const PERM_TO_HREF: Record<string, string> = {
  dashboard: '/dashboard',
  appointments: '/appointments',
  calendar: '/calendar',
  walkin: '/walkin',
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
  walkin: ['/walkin', '/gift-cards'],
  services: ['/services'],
  staff: ['/staff'],
  performance: ['/staff/performance'],
  reviews: ['/reviews'],
  clients: ['/clients'],
  inventory: ['/inventory'],
  expenses: ['/expenses'],
  payroll: ['/payroll'],
  attendance: ['/attendance'],
  reports_pnl: ['/reports/pnl', '/reports/sales', '/reports/insights'],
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
  { href: '/walkin', label: 'Checkout', icon: Zap, group: 'Front desk' },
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
    if (allowedPaths.includes('/reports/pnl')) allowedPaths.push('/reports/sales', '/reports/insights')
    if (allowedPaths.includes('/walkin')) allowedPaths.push('/gift-cards')
  } else {
    allowedPaths = ROLE_NAV[role]
  }
  const enabledHrefs = getEnabledHrefs(enabledModules)
  if (enabledHrefs) {
    allowedPaths = allowedPaths.filter((p) => enabledHrefs.has(p) || p.startsWith('/reports') || p.startsWith('/export') || p.startsWith('/onboarding'))
  }
  // pages of features the salon switched off (Settings → Features)
  if (features?.gift_cards === false) allowedPaths = allowedPaths.filter((p) => p !== '/gift-cards')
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

  const linkCls = (active: boolean) => cn(
    'group relative flex items-center gap-3 rounded-[10px] px-3 py-[7px] text-[13.5px] font-medium transition-colors',
    active ? 'bg-white/[0.12] text-white shadow-[inset_0_0_0_1px_rgb(255_255_255/0.06)]' : 'text-white/65 hover:bg-white/[0.06] hover:text-white',
  )

  const renderSidebarContent = () => (
    <div className="relative flex h-full flex-col overflow-hidden">
      {/* soft glow */}
      <div aria-hidden className="pointer-events-none absolute -top-24 -left-16 size-64 rounded-full bg-[#b4246e]/25 blur-3xl" />
      <div aria-hidden className="pointer-events-none absolute top-1/3 -right-24 size-64 rounded-full bg-[#6a5fc9]/25 blur-3xl" />

      {/* Business */}
      <div className="relative px-3 pt-4 pb-3">
        <Link href={home} className="flex items-center gap-3 rounded-xl p-2 transition-colors hover:bg-white/[0.06]">
          <div className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-[10px] bg-gradient-to-br from-[#f7cfe0] via-[#dcd6f7] to-[#a9c4f5] text-[13px] font-bold text-[#1f1d4f] shadow-[0_4px_14px_-4px_rgb(0_0_0/0.5)]">
            {salonLogoUrl
              ? <Image src={salonLogoUrl} alt="" width={36} height={36} className="size-full object-cover" unoptimized />
              : salonInitials}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[14px] font-semibold leading-tight text-white" title={salonName || 'My Salon'}>{salonName || 'My Salon'}</p>
            <p className="mt-0.5 text-[11px] font-medium leading-tight text-white/45">{role === 'owner' ? 'Owner' : roleName || ROLE_LABELS[role]}</p>
          </div>
        </Link>
      </div>

      {/* Navigation */}
      <nav className="relative flex-1 space-y-5 overflow-y-auto px-3 pb-4 [scrollbar-color:rgb(255_255_255/0.15)_transparent]">
        {setupMode && (
          <div className="mx-1 rounded-xl bg-white/[0.06] p-3.5 text-[13px] leading-relaxed text-white/75 ring-1 ring-white/[0.08]">
            <p className="font-semibold text-white">Finish setup to unlock your workspace</p>
            <p className="mt-1">Your calendar, checkout and reports appear here as soon as your plan is chosen and the four setup steps are done.</p>
          </div>
        )}
        {!setupMode && groups.map((g) => (
          <div key={g}>
            <p className="px-3 pb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.09em] text-white/35">{g}</p>
            <div className="space-y-0.5">
              {navItems.filter((i) => i.group === g).map((item) => {
                const active = isActivePath(pathname, item.href)
                return (
                  <Link key={item.href} href={item.href} className={linkCls(active)} aria-current={active ? 'page' : undefined}>
                    {active && <span className="absolute top-1/2 -left-3 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-[#ee97bf]" />}
                    <item.icon className={cn('size-[17px] shrink-0', active ? 'text-white' : 'text-white/50 group-hover:text-white/80')} strokeWidth={1.9} />
                    <span className="flex-1 truncate">{item.label}</span>
                  </Link>
                )
              })}
            </div>
          </div>
        ))}

        <div>
          <p className="px-3 pb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.09em] text-white/35">Account</p>
          <div className="space-y-0.5">
            {role === 'owner' && !setupMode && (
              <Link href="/settings/booking" className={linkCls(pathname.startsWith('/settings/booking'))}>
                <Globe className="size-[17px] shrink-0 text-white/50 group-hover:text-white/80" strokeWidth={1.9} /> Online booking
              </Link>
            )}
            {role === 'owner' && (
              <Link href="/billing" className={linkCls(pathname.startsWith('/billing'))}>
                <CreditCard className="size-[17px] shrink-0 text-white/50 group-hover:text-white/80" strokeWidth={1.9} /> Plan & billing
              </Link>
            )}
            <Link href="/support" className={linkCls(pathname.startsWith('/support'))}>
              <LifeBuoy className="size-[17px] shrink-0 text-white/50 group-hover:text-white/80" strokeWidth={1.9} /> Help & support
            </Link>
          </div>
        </div>
      </nav>

      {/* Person */}
      <div className="relative border-t border-white/[0.07] p-3">
        {menuOpen && (
          <div className="absolute inset-x-3 bottom-[calc(100%-4px)] z-10 rounded-xl bg-white p-1.5 text-sm text-[#17163a] shadow-sf-pop ring-1 ring-black/5 dark:bg-[#1f1e40] dark:text-white">
            <p className="truncate px-2.5 pt-1.5 pb-2 text-xs text-[#6c6b86]">{userEmail}</p>
            <button type="button" onClick={toggleDarkMode} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-[#f2f1fc] dark:hover:bg-white/5">
              {isDark ? <Sun className="size-4" /> : <Moon className="size-4" />} {isDark ? 'Light mode' : 'Dark mode'}
            </button>
            <button type="button" onClick={handleLogout} disabled={loggingOut} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[#b42318] hover:bg-red-50 dark:hover:bg-white/5">
              <LogOut className="size-4" /> {loggingOut ? 'Logging out…' : 'Log out'}
            </button>
          </div>
        )}
        <button type="button" onClick={() => setMenuOpen((o) => !o)} aria-expanded={menuOpen}
          className="flex w-full items-center gap-3 rounded-xl p-2 text-left transition-colors hover:bg-white/[0.06]">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-white/10 text-xs font-semibold text-white ring-1 ring-white/15">{personInitial}</span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium text-white">{personLabel}</span>
            <span className="block truncate text-[11px] text-white/45">{userEmail}</span>
          </span>
          <ChevronsUpDown className="size-4 shrink-0 text-white/40" />
        </button>
      </div>
    </div>
  )

  return (
    <>
      {/* Desktop Sidebar */}
      <aside className="fixed top-0 left-0 z-40 hidden h-screen w-[248px] flex-col bg-gradient-to-b from-[#221f57] to-[#1a1845] lg:flex dark:from-[#100f28] dark:to-[#0b0a1e]">
        {renderSidebarContent()}
      </aside>

      {/* Desktop top bar */}
      <Topbar navItems={navItems} ownerId={ownerId} role={role} isDark={isDark} onToggleDark={toggleDarkMode} />

      {/* Mobile Header */}
      <header className="fixed top-0 right-0 left-0 z-40 flex h-14 items-center gap-2 bg-[#1f1d4f] px-3 text-white shadow-[0_6px_20px_-12px_rgb(0_0_0/0.6)] lg:hidden">
        <button className="rounded-lg p-2 hover:bg-white/10" onClick={() => setMobileOpen(true)} aria-label="Open menu">
          <Menu className="size-5" />
        </button>
        <Link href={home} className="flex min-w-0 flex-1 items-center gap-2">
          <span className="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-gradient-to-br from-[#f7cfe0] via-[#dcd6f7] to-[#a9c4f5] text-[11px] font-bold text-[#1f1d4f]">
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
          'fixed top-0 left-0 z-50 h-full w-[280px] bg-gradient-to-b from-[#221f57] to-[#1a1845] shadow-2xl transition-transform duration-300 lg:hidden',
          mobileOpen ? 'translate-x-0' : '-translate-x-full',
        )}
        aria-hidden={!mobileOpen}
      >
        <button className="absolute top-5 right-3 z-10 rounded-lg p-1.5 text-white/70 hover:bg-white/10" onClick={() => setMobileOpen(false)} aria-label="Close menu">
          <X className="size-4" />
        </button>
        {renderSidebarContent()}
      </aside>
    </>
  )
}
