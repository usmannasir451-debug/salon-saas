/**
 * Service pricing shared by online booking, checkout (POS) and the appointment form.
 * Mirrors the database functions service_unit_price / service_options_quote, so the
 * price a client sees is the price that gets saved and charged.
 *
 * Two optional layers on top of a service's normal price:
 *  - Stylist levels (Junior / Senior …): a price per level, used when the salon turns
 *    level pricing on and the staff member has a level with a price for that service.
 *  - Customizations: questions on a service whose answers add (or remove) price and time.
 */

export type StaffLevel = { id: string; name: string; sort: number }
export type LevelPrice = { service_id: string; level_id: string; price: number }
export type QuestionChoice = { id: string; label: string; price_delta: number; duration_delta: number }
export type ServiceQuestion = { id: string; service_id: string; label: string; kind: 'single' | 'multi'; required: boolean; choices: QuestionChoice[] }

/** answers for one service: questionId → chosen choice ids */
export type Answers = Record<string, string[]>
/** answers for a whole booking: serviceId → Answers */
export type BookingAnswers = Record<string, Answers>

export type PricingSetup = {
  levelPricing: boolean
  levelPrices: LevelPrice[]
  /** staffId → levelId */
  staffLevels: Record<string, string | null | undefined>
  questions: ServiceQuestion[]
}

export const EMPTY_PRICING: PricingSetup = { levelPricing: false, levelPrices: [], staffLevels: {}, questions: [] }

/** Price of one service done by a given person (null = not chosen yet → normal price). */
export function unitPrice(setup: PricingSetup, service: { id: string; price: number | null }, staffId?: string | null): number {
  const base = Number(service.price ?? 0)
  if (!setup.levelPricing || !staffId) return base
  const level = setup.staffLevels[staffId]
  if (!level) return base
  const lp = setup.levelPrices.find((p) => p.service_id === service.id && p.level_id === level)
  return lp ? Number(lp.price) : base
}

/** Lowest–highest price for a service across the staff who could do it ("anyone"). */
export function priceRange(setup: PricingSetup, service: { id: string; price: number | null }, staffIds: string[]): { min: number; max: number } {
  const prices = staffIds.length ? staffIds.map((s) => unitPrice(setup, service, s)) : [Number(service.price ?? 0)]
  return { min: Math.min(...prices), max: Math.max(...prices) }
}

export function questionsFor(setup: PricingSetup, serviceId: string): ServiceQuestion[] {
  return setup.questions.filter((q) => q.service_id === serviceId)
}

export type OptionsQuote = {
  priceDelta: number
  durationDelta: number
  summary: { question: string; answer: string; price_delta: number; duration_delta: number }[]
  missing: ServiceQuestion[]
}

/** Work out what the answers for one service add, and which required questions are unanswered. */
export function quoteOptions(questions: ServiceQuestion[], answers: Answers | undefined): OptionsQuote {
  const out: OptionsQuote = { priceDelta: 0, durationDelta: 0, summary: [], missing: [] }
  for (const q of questions) {
    let ids = (answers?.[q.id] ?? []).filter((id) => q.choices.some((c) => c.id === id))
    if (q.kind === 'single') ids = ids.slice(0, 1)
    if (ids.length === 0) { if (q.required) out.missing.push(q); continue }
    for (const c of q.choices.filter((c) => ids.includes(c.id))) {
      out.priceDelta += Number(c.price_delta)
      out.durationDelta += Number(c.duration_delta)
      out.summary.push({ question: q.label, answer: c.label, price_delta: Number(c.price_delta), duration_delta: Number(c.duration_delta) })
    }
  }
  return out
}

/** Full price of one service line: level price + chosen options. */
export function linePrice(setup: PricingSetup, service: { id: string; price: number | null }, staffId: string | null | undefined, answers?: Answers): number {
  return round2(unitPrice(setup, service, staffId) + quoteOptions(questionsFor(setup, service.id), answers).priceDelta)
}

export function round2(n: number) {
  return Math.round(n * 100) / 100
}

/** "+$40 · +30 min" style label for a choice. */
export function choiceExtra(c: QuestionChoice, money: (n: number) => string, minutes: (n: number) => string = (n) => `${n} min`): string {
  const parts: string[] = []
  if (Number(c.price_delta) > 0) parts.push(`+${money(Number(c.price_delta))}`)
  if (Number(c.price_delta) < 0) parts.push(`−${money(Math.abs(Number(c.price_delta)))}`)
  if (Number(c.duration_delta) > 0) parts.push(`+${minutes(Number(c.duration_delta))}`)
  if (Number(c.duration_delta) < 0) parts.push(`−${minutes(Math.abs(Number(c.duration_delta)))}`)
  return parts.join(' · ')
}

/** Loads the salon's pricing setup (levels, level prices, questions) with the signed-in client. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function loadPricingSetup(supabase: any, ownerId: string): Promise<PricingSetup> {
  const [prof, lp, st, qs] = await Promise.all([
    supabase.from('profiles').select('level_pricing_enabled').eq('id', ownerId).single(),
    supabase.from('service_level_prices').select('service_id, level_id, price').eq('owner_id', ownerId),
    supabase.from('staff').select('id, level_id').eq('user_id', ownerId),
    supabase.from('service_questions').select('id, service_id, label, kind, required, sort, service_question_choices(id, label, price_delta, duration_delta, sort)').eq('owner_id', ownerId).order('sort'),
  ])
  // Before the 2026-11-30 database update these tables don't exist: behave exactly as before.
  if (prof.error || lp.error || qs.error) return EMPTY_PRICING
  const staffLevels: Record<string, string | null> = {}
  for (const s of (st.data ?? []) as { id: string; level_id: string | null }[]) staffLevels[s.id] = s.level_id
  type QRow = { id: string; service_id: string; label: string; kind: 'single' | 'multi'; required: boolean; service_question_choices: (QuestionChoice & { sort: number })[] }
  return {
    levelPricing: !!prof.data?.level_pricing_enabled,
    levelPrices: ((lp.data ?? []) as LevelPrice[]).map((p) => ({ ...p, price: Number(p.price) })),
    staffLevels,
    questions: ((qs.data ?? []) as QRow[]).map((q) => ({
      id: q.id, service_id: q.service_id, label: q.label, kind: q.kind, required: q.required,
      choices: [...(q.service_question_choices ?? [])].sort((a, b) => a.sort - b.sort).map(({ id, label, price_delta, duration_delta }) => ({ id, label, price_delta: Number(price_delta), duration_delta: Number(duration_delta) })),
    })),
  }
}
