/**
 * The permissions an owner can give a role (Team → Users & roles → Roles). Each module has a page
 * permission (see the page) and, where it matters, separate actions inside it — so giving someone
 * Orders never gives them Refunds. The database enforces the same keys (20261222 migration), so
 * hiding a button here is only for clarity, never the protection. Pure — unit-tested.
 */
import type { UserRole } from './types'

export type Perm = { key: string; label: string; hint?: string; sensitive?: boolean }
export type Module = { key: string; label: string; page: Perm; actions: Perm[] }
export type Group = { group: string; modules: Module[] }

export const PERMISSION_GROUPS: Group[] = [
  { group: 'Front desk', modules: [
    { key: 'dashboard', label: 'Home dashboard', page: { key: 'dashboard', label: 'See the home dashboard', hint: 'Today’s revenue and business numbers', sensitive: true }, actions: [] },
    { key: 'calendar', label: 'Calendar', page: { key: 'calendar', label: 'Use the calendar', hint: 'See and move bookings' }, actions: [] },
    { key: 'appointments', label: 'Appointments', page: { key: 'appointments', label: 'Use appointments', hint: 'Book, confirm and check in' }, actions: [] },
    { key: 'walkin', label: 'Checkout', page: { key: 'walkin', label: 'Take payments', hint: 'Services, products, packages and gift cards' }, actions: [] },
    { key: 'queue', label: 'Queue', page: { key: 'queue', label: 'Run the walk-in queue', hint: 'Add, call, start and finish walk-ins' }, actions: [
      { key: 'queue_manage', label: 'Reorder the queue', hint: 'Move a customer ahead of others' },
    ] },
    { key: 'orders', label: 'Orders', page: { key: 'orders', label: 'See the list of orders' }, actions: [
      { key: 'orders_details', label: 'Open orders and reprint receipts' },
      { key: 'orders_refund', label: 'Refund orders', hint: 'Money goes back to the client — give this only to people you trust with cash', sensitive: true },
    ] },
  ] },
  { group: 'Clients', modules: [
    { key: 'clients', label: 'Clients', page: { key: 'clients', label: 'See clients' }, actions: [
      { key: 'clients_edit', label: 'Add and edit clients', hint: 'Includes importing from Excel' },
      { key: 'clients_delete', label: 'Delete clients', sensitive: true },
    ] },
    { key: 'memberships', label: 'Memberships & packages', page: { key: 'memberships', label: 'See and sell memberships & packages' }, actions: [
      { key: 'memberships_manage', label: 'Create and edit plans & packages, cancel memberships' },
    ] },
    { key: 'gift_cards', label: 'Gift cards', page: { key: 'gift_cards', label: 'See and sell gift cards' }, actions: [
      { key: 'gift_cards_manage', label: 'Void and reverse gift cards', sensitive: true },
    ] },
    { key: 'reviews', label: 'Reviews', page: { key: 'reviews', label: 'See reviews' }, actions: [] },
  ] },
  { group: 'Catalog', modules: [
    { key: 'services', label: 'Services', page: { key: 'services', label: 'See services and prices' }, actions: [
      { key: 'services_manage', label: 'Add and edit services, prices and deals', hint: 'Includes importing from Excel' },
      { key: 'services_delete', label: 'Delete services', sensitive: true },
    ] },
    { key: 'inventory', label: 'Inventory', page: { key: 'inventory', label: 'See stock and the inventory dashboard', hint: 'Includes stock value', sensitive: true }, actions: [
      { key: 'inventory_manage', label: 'Receive, adjust and move stock; add products' },
    ] },
  ] },
  { group: 'Team', modules: [
    { key: 'staff', label: 'Staff', page: { key: 'staff', label: 'See staff' }, actions: [
      { key: 'staff_manage', label: 'Add, edit and deactivate staff', hint: 'Includes importing from Excel' },
    ] },
    { key: 'performance', label: 'Performance', page: { key: 'performance', label: 'See staff performance', sensitive: true }, actions: [] },
    { key: 'attendance', label: 'Attendance', page: { key: 'attendance', label: 'Use attendance' }, actions: [] },
  ] },
  { group: 'Business', modules: [
    { key: 'reports_pnl', label: 'Reports', page: { key: 'reports_pnl', label: 'See sales & profit reports', sensitive: true }, actions: [] },
    { key: 'expenses', label: 'Expenses', page: { key: 'expenses', label: 'Add expenses', hint: 'Entries need owner approval' }, actions: [] },
    { key: 'branches', label: 'Locations', page: { key: 'branches', label: 'See and edit locations' }, actions: [] },
    { key: 'supervise', label: 'Supervisor', page: { key: 'supervise', label: 'Supervisor approvals', hint: 'Change tips, adjust client wallets, delete expenses and suppliers, supervise shifts', sensitive: true }, actions: [] },
  ] },
]

/** Always the owner's: never given to a role. */
export const OWNER_ONLY = ['Users & roles', 'Settings', 'Plan & billing', 'Payroll']

export const ALL_PERMS: Perm[] = PERMISSION_GROUPS.flatMap((g) => g.modules.flatMap((m) => [m.page, ...m.actions]))
export const PERM_LABEL: Record<string, string> = Object.fromEntries(ALL_PERMS.map((p) => [p.key, p.label]))

/** Actions need their page: turning a page off turns its actions off; an action turns its page on. */
export function togglePerm(current: string[], key: string, on: boolean): string[] {
  const set = new Set(current)
  const mod = PERMISSION_GROUPS.flatMap((g) => g.modules).find((m) => m.page.key === key || m.actions.some((a) => a.key === key))
  if (on) {
    set.add(key)
    if (mod && key !== mod.page.key) set.add(mod.page.key)
  } else {
    set.delete(key)
    if (mod && key === mod.page.key) for (const a of mod.actions) set.delete(a.key)
  }
  return [...set]
}

/** Starting points for a new role — optional; the owner edits them freely. */
export const ROLE_TEMPLATES: { name: string; description: string; permissions: string[]; scope: 'all' | 'own' }[] = [
  { name: 'Receptionist', description: 'Front desk: calendar, bookings, checkout and clients.', scope: 'all',
    permissions: ['calendar', 'appointments', 'walkin', 'queue', 'orders', 'orders_details', 'clients', 'clients_edit', 'memberships', 'gift_cards', 'reviews'] },
  { name: 'Cashier', description: 'Takes payments. Sees today’s orders, can’t refund.', scope: 'all',
    permissions: ['calendar', 'appointments', 'walkin', 'queue', 'orders', 'clients', 'memberships', 'gift_cards'] },
  { name: 'Branch manager', description: 'Runs a location: everything except users, settings, billing and payroll.', scope: 'all',
    permissions: ALL_PERMS.map((p) => p.key).filter((k) => !['clients_delete', 'services_delete'].includes(k)) },
  { name: 'Stylist', description: 'Sees only the appointments assigned to them.', scope: 'own', permissions: ['calendar', 'appointments'] },
]

/** Older team members without a permission list: what their fixed role allowed. */
const LEGACY: Partial<Record<UserRole, string[]>> = {
  manager: ALL_PERMS.map((p) => p.key).filter((k) => k !== 'clients_delete'),
  regional_manager: ['dashboard', 'branches', 'reports_pnl', 'orders', 'orders_details'],
  receptionist: ['appointments', 'calendar', 'walkin', 'queue', 'orders', 'orders_details', 'gift_cards', 'clients', 'clients_edit', 'memberships'],
  cashier: ['appointments', 'calendar', 'walkin', 'queue', 'orders', 'orders_details', 'gift_cards', 'memberships'],
  staff: ['appointments'],
}

/** May this user do it? The owner may do everything. */
export function can(ctx: { isOwner?: boolean; role?: UserRole; permissions?: string[] | null }, key: string): boolean {
  if (ctx.isOwner || ctx.role === 'owner') return true
  const list = ctx.permissions && ctx.permissions.length ? ctx.permissions : LEGACY[ctx.role as UserRole] ?? []
  return list.includes(key)
}
