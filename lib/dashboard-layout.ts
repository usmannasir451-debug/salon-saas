/**
 * The Home dashboard's cards, in their default order. A saved layout (the salon default, or a
 * person's own) only reorders and hides these; cards for modules someone can't use are left out
 * by the dashboard itself, whatever the layout says.
 */
export type WidgetSize = 'quarter' | 'tile' | 'third' | 'half' | 'twothirds' | 'full'
/** `top`: a card added after people saved their layout is shown first rather than last.
 *  `off`: hidden until someone turns it on in Customize (single-number tiles the Money summary already covers). */
export type WidgetDef = { id: string; label: string; size: WidgetSize; module?: string; top?: boolean; off?: boolean }

export const WIDGETS: WidgetDef[] = [
  { id: 'attention', label: 'Needs attention', size: 'full', top: true },
  { id: 'finance', label: 'Money summary', size: 'full', top: true },
  { id: 'pulse', label: 'Client & booking health', size: 'twothirds' },
  { id: 'insights', label: 'Business insights', size: 'third' },
  { id: 'revenue', label: 'Gross sales', size: 'quarter', off: true },
  { id: 'appointments', label: 'Appointments', size: 'quarter', off: true },
  { id: 'walkins', label: 'Walk-ins', size: 'quarter', off: true },
  { id: 'discounts', label: 'Discounts given', size: 'quarter', off: true },
  { id: 'net_revenue', label: 'Net revenue', size: 'tile', off: true },
  { id: 'rating', label: 'Average rating', size: 'tile', off: true },
  { id: 'profit', label: 'Net profit', size: 'tile', module: 'expenses', off: true },
  { id: 'clients', label: 'Unique clients', size: 'tile', off: true },
  { id: 'completed', label: 'Completed', size: 'tile', off: true },
  { id: 'memberships', label: 'Memberships sold', size: 'tile', module: 'memberships', off: true },
  { id: 'trend', label: 'Monthly sales trend', size: 'half', module: 'reports' },
  { id: 'sources', label: 'Sales by source', size: 'half', module: 'reports' },
  { id: 'services', label: 'Top services', size: 'half' },
  { id: 'payments', label: 'Payment methods', size: 'half' },
  { id: 'staff', label: 'Staff performance', size: 'half' },
  { id: 'busy', label: 'Busy hours', size: 'half' },
  { id: 'schedule', label: 'Today’s schedule', size: 'third' },
  { id: 'stock', label: 'Stock', size: 'third', module: 'inventory' },
  { id: 'expiring', label: 'Expiring soon', size: 'third', module: 'memberships' },
]

/** Grid classes per size: 2 columns on phones (small tiles side by side), 12 on large screens */
export const SIZE_CLASS: Record<WidgetSize, string> = {
  quarter: 'col-span-1 lg:col-span-3',
  tile: 'col-span-1 lg:col-span-4',
  third: 'col-span-2 sm:col-span-1 lg:col-span-4',
  half: 'col-span-2 lg:col-span-6',
  twothirds: 'col-span-2 lg:col-span-8',
  full: 'col-span-2 lg:col-span-12',
}

export type Layout = { widgets: { id: string; hidden?: boolean }[] }
export type LayoutItem = WidgetDef & { hidden: boolean }

/**
 * Put the cards in the saved order. Unknown ids are dropped, cards the saved layout doesn't
 * mention yet (new ones) are added at the end (or first, for `top` cards); `off` cards start hidden. No layout = the default.
 */
export function resolveLayout(layout: Layout | null | undefined, available: (w: WidgetDef) => boolean = () => true): LayoutItem[] {
  const byId = new Map(WIDGETS.map((w) => [w.id, w]))
  const out: LayoutItem[] = []
  const seen = new Set<string>()
  for (const x of Array.isArray(layout?.widgets) ? layout!.widgets : []) {
    const w = x && typeof x.id === 'string' ? byId.get(x.id) : undefined
    if (!w || seen.has(w.id)) continue
    seen.add(w.id); out.push({ ...w, hidden: x.hidden === true })
  }
  const fresh = WIDGETS.filter((w) => !seen.has(w.id)).map((w) => ({ ...w, hidden: w.off === true }))
  return [...fresh.filter((w) => w.top), ...out, ...fresh.filter((w) => !w.top)].filter(available)
}

/** What gets saved: the full order, with hidden flags only where set */
export function toLayout(items: LayoutItem[]): Layout {
  return { widgets: items.map((w) => (w.hidden ? { id: w.id, hidden: true } : { id: w.id })) }
}
