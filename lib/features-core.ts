/**
 * Optional capabilities a salon can switch on or off (Settings → Features).
 * Stored in profiles.features as { key: boolean }; a missing key means the default below.
 * Only features that are fully built are listed: a switch never shows for something that doesn't exist yet.
 */
export const FEATURES = {
  tips: { label: 'Tips at checkout', hint: 'Tip buttons at checkout, tips on receipts, the Tips report and tips in Payroll.', group: 'Checkout', default: true },
  gift_cards: { label: 'Gift cards', hint: 'Sell gift cards, take them as payment, and the Gift cards page.', group: 'Checkout', default: true },
  wallet: { label: 'Client wallet', hint: 'Clients keep money with you: top up, pay from it at checkout, keep change in it. When off, balances still show on client profiles.', group: 'Checkout', default: true },
  shifts: { label: 'Shifts and cash drawer', hint: 'Open a shift with a starting float before taking payments, record cash in and out and tips paid to staff, then count the drawer when closing. While on, payments need an open shift.', group: 'Checkout', default: false },
  review_prompt: { label: 'Ask for a review after payment', hint: 'After the receipt is closed, the client can rate their stylist on screen.', group: 'Checkout', default: true },
} as const

export type FeatureKey = keyof typeof FEATURES
export type FeatureMap = Record<FeatureKey, boolean>

export const DEFAULT_FEATURES = Object.fromEntries(Object.entries(FEATURES).map(([k, v]) => [k, v.default])) as FeatureMap

export function resolveFeatures(stored: unknown): FeatureMap {
  const s = (stored && typeof stored === 'object' ? stored : {}) as Record<string, unknown>
  return Object.fromEntries(Object.keys(FEATURES).map((k) => [k, typeof s[k] === 'boolean' ? s[k] : FEATURES[k as FeatureKey].default])) as FeatureMap
}
