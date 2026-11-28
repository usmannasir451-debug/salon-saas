/**
 * Starter service menus offered during onboarding, by business type.
 * Prices are placeholders in the salon's own currency units; the owner reviews
 * and edits every row before anything is saved.
 */
export type ServiceTemplate = { name: string; duration: number; price: number }

const HAIR: ServiceTemplate[] = [
  { name: 'Women’s haircut & style', duration: 60, price: 60 },
  { name: 'Men’s haircut', duration: 30, price: 35 },
  { name: 'Blow-dry', duration: 45, price: 40 },
  { name: 'Root colour', duration: 90, price: 85 },
  { name: 'Full highlights', duration: 150, price: 160 },
  { name: 'Treatment / mask', duration: 30, price: 30 },
]

export const SERVICE_TEMPLATES: Record<string, ServiceTemplate[]> = {
  salon: HAIR,
  barbershop: [
    { name: 'Haircut', duration: 30, price: 30 },
    { name: 'Skin fade', duration: 45, price: 38 },
    { name: 'Beard trim', duration: 20, price: 18 },
    { name: 'Haircut & beard', duration: 50, price: 45 },
    { name: 'Hot towel shave', duration: 30, price: 32 },
  ],
  spa: [
    { name: 'Swedish massage (60 min)', duration: 60, price: 90 },
    { name: 'Deep tissue massage (60 min)', duration: 60, price: 105 },
    { name: 'Signature facial', duration: 60, price: 95 },
    { name: 'Body scrub', duration: 45, price: 70 },
    { name: 'Couples massage', duration: 60, price: 190 },
  ],
  nails: [
    { name: 'Classic manicure', duration: 30, price: 25 },
    { name: 'Gel manicure', duration: 45, price: 40 },
    { name: 'Classic pedicure', duration: 45, price: 40 },
    { name: 'Gel removal', duration: 15, price: 10 },
    { name: 'Nail art (per set)', duration: 30, price: 20 },
  ],
  beauty: [
    { name: 'Brow shape', duration: 20, price: 20 },
    { name: 'Lash lift & tint', duration: 60, price: 75 },
    { name: 'Full face makeup', duration: 60, price: 80 },
    { name: 'Facial', duration: 60, price: 85 },
    { name: 'Waxing — legs', duration: 45, price: 50 },
  ],
  medspa: [
    { name: 'Consultation', duration: 30, price: 0 },
    { name: 'HydraFacial', duration: 60, price: 199 },
    { name: 'Chemical peel', duration: 45, price: 150 },
    { name: 'Laser hair removal — small area', duration: 20, price: 99 },
    { name: 'Microneedling', duration: 60, price: 300 },
  ],
  massage: [
    { name: 'Relaxation massage (60 min)', duration: 60, price: 85 },
    { name: 'Sports massage (60 min)', duration: 60, price: 95 },
    { name: 'Massage (90 min)', duration: 90, price: 125 },
    { name: 'Hot stone massage', duration: 75, price: 115 },
  ],
  other: HAIR.slice(0, 3),
}

// Rough USD → local multipliers so starter prices look sensible (always editable).
const FX: Record<string, number> = {
  USD: 1, CAD: 1.35, GBP: 0.8, EUR: 0.92, AED: 3.67, SAR: 3.75, QAR: 3.64, PKR: 40, INR: 30,
  AUD: 1.5, NZD: 1.65, SGD: 1.35, MYR: 2.5, ZAR: 10, TRY: 15,
}

function roundNice(v: number): number {
  if (v === 0) return 0
  const step = v >= 10000 ? 500 : v >= 1000 ? 100 : v >= 100 ? 5 : 1
  return Math.round(v / step) * step
}

/** Starter menu for a business type with prices scaled to the salon's currency. */
export function templatesFor(type: string, currency: string): ServiceTemplate[] {
  const base = SERVICE_TEMPLATES[type] ?? SERVICE_TEMPLATES.salon
  const fx = FX[currency.toUpperCase()] ?? 1
  return base.map((t) => ({ ...t, price: roundNice(t.price * fx) }))
}
