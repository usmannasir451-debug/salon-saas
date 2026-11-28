'use client'

import Link from 'next/link'
import Image from 'next/image'
import { usePathname, useRouter } from 'next/navigation'
import { useState, useEffect } from 'react'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { cn } from '@/lib/utils'
import type { UserRole } from '@/lib/types'
import { ROLE_LABELS, ROLE_COLORS, ROLE_NAV } from '@/lib/roles'
import {
  LayoutDashboard,
  CalendarDays,
  CalendarRange,
  Scissors,
  Users,
  LogOut,
  Menu,
  X,
  ChevronRight,
  UserSearch,
  Building2,
  UserCog,
  Settings,
  Zap,
  DollarSign,
  Package,
  Wallet,
  BarChart2,
  TrendingUp,
  Star,
  Download,
  Sun,
  Moon,
  ClipboardList,
  Crown,
  CreditCard,
  LifeBuoy,
  Globe,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { Badge } from '@/components/ui/badge'
import NotificationBell from '@/components/NotificationBell'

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
  walkin: ['/walkin'],
  services: ['/services'],
  staff: ['/staff'],
  performance: ['/staff/performance'],
  reviews: ['/reviews'],
  clients: ['/clients'],
  inventory: ['/inventory'],
  expenses: ['/expenses'],
  payroll: ['/payroll'],
  attendance: ['/attendance'],
  reports_pnl: ['/reports/pnl'],
  branches: ['/branches'],
  team_members: ['/team'],
  settings: ['/settings', '/settings/audit'],
  memberships: ['/memberships'],
}

const allNavItems = [
  { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { href: '/appointments', label: 'Appointments', icon: CalendarDays },
  { href: '/calendar', label: 'Calendar', icon: CalendarRange },
  { href: '/walkin', label: 'Walk-In', icon: Zap },
  { href: '/services', label: 'Services', icon: Scissors },
  { href: '/memberships', label: 'Memberships', icon: Crown },
  { href: '/staff', label: 'Staff', icon: Users },
  { href: '/staff/performance', label: 'Performance', icon: TrendingUp },
  { href: '/reviews', label: 'Reviews', icon: Star },
  { href: '/clients', label: 'Clients', icon: UserSearch },
  { href: '/branches', label: 'Branches', icon: Building2 },
  { href: '/team', label: 'Team', icon: UserCog },
  { href: '/expenses', label: 'Expenses', icon: DollarSign },
  { href: '/inventory', label: 'Inventory', icon: Package },
  { href: '/payroll', label: 'Payroll', icon: Wallet },
  { href: '/attendance', label: 'Attendance', icon: ClipboardList },
  { href: '/reports/pnl', label: 'P&L Report', icon: BarChart2 },
  { href: '/reports', label: 'Reports', icon: Download },
  { href: '/settings', label: 'Settings', icon: Settings },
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

interface SidebarProps {
  salonName?: string
  salonLogoUrl?: string
  userEmail?: string
  role?: UserRole
  ownerId?: string
  permissions?: string[] | null
  enabledModules?: string[] | null
  displayName?: string | null
}

export default function Sidebar({
  salonName,
  salonLogoUrl,
  userEmail,
  role = 'owner',
  ownerId,
  permissions,
  enabledModules,
  displayName,
}: SidebarProps) {
  const pathname = usePathname()
  const router = useRouter()
  const [mobileOpen, setMobileOpen] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)
  const [isDark, setIsDark] = useState(false)

  useEffect(() => {
    const saved = localStorage.getItem('theme')
    const prefersDark = saved === 'dark' || (!saved && window.matchMedia('(prefers-color-scheme: dark)').matches)
    setIsDark(prefersDark)
    document.documentElement.classList.toggle('dark', prefersDark)
  }, [])

  function toggleDarkMode() {
    const next = !isDark
    setIsDark(next)
    document.documentElement.classList.toggle('dark', next)
    localStorage.setItem('theme', next ? 'dark' : 'light')
  }

  // Step 1: role/permission-based allowed paths
  let allowedPaths: string[]
  if (role === 'owner') {
    allowedPaths = ROLE_NAV['owner']
  } else if (permissions && permissions.length > 0) {
    const permSet = new Set(permissions)
    allowedPaths = Object.entries(PERM_TO_HREF)
      .filter(([key]) => permSet.has(key))
      .map(([, href]) => href)
  } else {
    allowedPaths = ROLE_NAV[role]
  }

  // Step 2: intersect with salon-level enabled modules
  const enabledHrefs = getEnabledHrefs(enabledModules)
  if (enabledHrefs) {
    allowedPaths = allowedPaths.filter((p) => {
      // Check if this path is covered by an enabled module
      return enabledHrefs.has(p) || p.startsWith('/reports') || p.startsWith('/export') || p.startsWith('/onboarding')
    })
  }

  const navItems = allNavItems.filter((item) => allowedPaths.includes(item.href))

  async function handleLogout() {
    setLoggingOut(true)
    const supabase = createClient()
    await supabase.auth.signOut()
    toast.success('Logged out successfully')
    router.push('/')
    router.refresh()
  }

  const initials = salonName ? salonName[0].toUpperCase() : userEmail?.[0]?.toUpperCase() ?? 'S'

  const renderSidebarContent = () => (
    <div className="flex flex-col h-full">
      {/* Brand */}
      <div className="px-4 py-4 border-b border-gray-100">
        <div className="flex items-center justify-between">
          <Link
            href={navItems[0]?.href ?? '/appointments'}
            className="flex items-center gap-2.5 group min-w-0 flex-1"
            onClick={() => setMobileOpen(false)}
          >
            <div className="w-8 h-8 bg-primary rounded-lg flex items-center justify-center shadow-sm shadow-primary/30 flex-shrink-0 overflow-hidden">
              {salonLogoUrl ? (
                <Image src={salonLogoUrl} alt="Salon logo" width={32} height={32} className="object-cover w-full h-full" unoptimized />
              ) : (
                <Scissors className="w-4 h-4 text-white" />
              )}
            </div>
            <div className="overflow-hidden min-w-0">
              <p
                className="font-bold text-sm text-gray-900 leading-tight truncate"
                title={salonName || 'My Salon'}
              >
                {salonName || 'My Salon'}
              </p>
              <p className="text-[10px] text-gray-400 font-medium leading-tight">SnipForce</p>
            </div>
          </Link>
          <div className="flex items-center gap-1">
            <button
              onClick={toggleDarkMode}
              className="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
              title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
            >
              {isDark
                ? <Sun className="w-4 h-4 text-yellow-400" />
                : <Moon className="w-4 h-4 text-gray-500" />
              }
            </button>
            {ownerId && <NotificationBell ownerId={ownerId} side="left" />}
          </div>
        </div>
      </div>

      {/* Navigation */}
      <nav className="flex-1 px-3 py-4 space-y-0.5 overflow-y-auto">
        {navItems.map((item) => {
          const active = pathname === item.href || (item.href !== '/dashboard' && pathname.startsWith(item.href))
          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={() => setMobileOpen(false)}
              className={cn(
                'flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-all group',
                active
                  ? 'bg-primary text-white shadow-sm shadow-primary/25'
                  : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'
              )}
            >
              <item.icon className={cn('w-4 h-4 flex-shrink-0', active ? 'text-white' : 'text-gray-400 group-hover:text-gray-600')} />
              <span className="flex-1">{item.label}</span>
              {active && <ChevronRight className="w-3 h-3 text-white/70" />}
            </Link>
          )
        })}
      </nav>

      <div className="px-3 pb-2 space-y-0.5">
        {role === 'owner' && (
          <Link href="/settings/booking" onClick={() => setMobileOpen(false)} className={cn('flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium', pathname.startsWith('/settings/booking') ? 'bg-gray-100 text-gray-900' : 'text-gray-500 hover:bg-gray-100 hover:text-gray-900')}>
            <Globe className="w-4 h-4 text-gray-400" /> Online booking
          </Link>
        )}
        {role === 'owner' && (
          <Link href="/billing" onClick={() => setMobileOpen(false)} className={cn('flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium', pathname.startsWith('/billing') ? 'bg-gray-100 text-gray-900' : 'text-gray-500 hover:bg-gray-100 hover:text-gray-900')}>
            <CreditCard className="w-4 h-4 text-gray-400" /> Plan & billing
          </Link>
        )}
        <Link href="/support" onClick={() => setMobileOpen(false)} className={cn('flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium', pathname.startsWith('/support') ? 'bg-gray-100 text-gray-900' : 'text-gray-500 hover:bg-gray-100 hover:text-gray-900')}>
          <LifeBuoy className="w-4 h-4 text-gray-400" /> Help & support
        </Link>
      </div>

      <Separator />

      {/* User section */}
      <div className="px-4 py-4 space-y-3">
        <div className="flex items-center gap-3 px-1">
          <div className="w-8 h-8 bg-primary/20 flex items-center justify-center rounded-full flex-shrink-0 overflow-hidden">
            {salonLogoUrl ? (
              <Image src={salonLogoUrl} alt="Logo" width={32} height={32} className="object-cover w-full h-full" unoptimized />
            ) : (
              <span className="text-primary text-xs font-bold">{initials}</span>
            )}
          </div>
          <div className="overflow-hidden flex-1">
            <div className="flex items-center gap-1.5 flex-wrap">
              <p className="text-xs font-semibold text-gray-800 truncate">
                {role !== 'owner' && displayName ? displayName : (salonName ?? 'My Salon')}
              </p>
              {role !== 'owner' && (
                <Badge className={cn('text-[10px] px-1.5 py-0', ROLE_COLORS[role])}>
                  {ROLE_LABELS[role]}
                </Badge>
              )}
            </div>
            <p className="text-[10px] text-gray-400 truncate">{userEmail}</p>
          </div>
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="w-full justify-start text-gray-500 hover:text-red-600 hover:bg-red-50 gap-2"
          onClick={handleLogout}
          disabled={loggingOut}
        >
          <LogOut className="w-4 h-4" />
          {loggingOut ? 'Logging out...' : 'Log Out'}
        </Button>
      </div>

      <div className="px-4 pb-3 text-center">
        <p className="text-[10px] text-gray-300">Powered by SnipForce</p>
      </div>
    </div>
  )

  return (
    <>
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex w-60 flex-col h-screen border-r border-gray-100 bg-white fixed top-0 left-0 z-40">
        {renderSidebarContent()}
      </aside>

      {/* Mobile Header */}
      <header className="lg:hidden fixed top-0 left-0 right-0 z-40 bg-white dark:bg-gray-900 border-b border-gray-100 dark:border-gray-800 px-4 py-3 flex items-center gap-2 shadow-sm">
        <Link href={navItems[0]?.href ?? '/appointments'} className="flex items-center gap-2 min-w-0 flex-1">
          <div className="w-7 h-7 bg-primary rounded-lg flex items-center justify-center overflow-hidden flex-shrink-0">
            {salonLogoUrl ? (
              <Image src={salonLogoUrl} alt="Logo" width={28} height={28} className="object-cover w-full h-full" unoptimized />
            ) : (
              <Scissors className="w-3.5 h-3.5 text-white" />
            )}
          </div>
          <span
            className="font-bold text-sm text-gray-900 dark:text-gray-100 truncate"
            title={salonName || 'Snipforce'}
          >
            {salonName || 'Snipforce'}
          </span>
        </Link>
        <div className="flex items-center gap-1 flex-shrink-0">
          <button
            onClick={toggleDarkMode}
            className="p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
            title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
          >
            {isDark
              ? <Sun className="w-4 h-4 text-yellow-400" />
              : <Moon className="w-4 h-4 text-gray-500" />
            }
          </button>
          {ownerId && <NotificationBell ownerId={ownerId} />}
          <button
            className="p-2 rounded-lg hover:bg-gray-100 transition-colors"
            onClick={() => setMobileOpen(true)}
          >
            <Menu className="w-5 h-5 text-gray-600" />
          </button>
        </div>
      </header>

      {/* Mobile Overlay */}
      {mobileOpen && (
        <div
          className="lg:hidden fixed inset-0 z-50 bg-black/50 backdrop-blur-sm"
          onClick={() => setMobileOpen(false)}
        />
      )}

      {/* Mobile Drawer */}
      <aside
        className={cn(
          'lg:hidden fixed top-0 left-0 z-50 h-full w-72 bg-white shadow-2xl transform transition-transform duration-300',
          mobileOpen ? 'translate-x-0' : '-translate-x-full'
        )}
      >
        <button
          className="absolute top-4 right-4 p-1.5 rounded-lg hover:bg-gray-100"
          onClick={() => setMobileOpen(false)}
        >
          <X className="w-4 h-4 text-gray-600" />
        </button>
        {renderSidebarContent()}
      </aside>
    </>
  )
}
