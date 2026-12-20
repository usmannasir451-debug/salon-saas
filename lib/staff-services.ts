/**
 * Which services each staff member does, and splitting a booking between several people.
 * A person with all_services (the default) does everything; otherwise only their listed services.
 * Pure — unit-tested. The database enforces the same rule (staff_does) for new bookings.
 */

export type StaffLite = { id: string; name: string; all_services?: boolean | null }
/** staff id → the services they do (only used when all_services is false) */
export type Assigned = Record<string, string[]>

export function staffDoes(s: StaffLite, serviceId: string, assigned: Assigned): boolean {
  return s.all_services !== false || (assigned[s.id] ?? []).includes(serviceId)
}

export function staffDoesAll(s: StaffLite, serviceIds: string[], assigned: Assigned): boolean {
  return serviceIds.every((id) => staffDoes(s, id, assigned))
}

/** The first of these services the person doesn't do (for "doesn't do Waxing"), or null. */
export function firstMissing(s: StaffLite, serviceIds: string[], assigned: Assigned): string | null {
  return serviceIds.find((id) => !staffDoes(s, id, assigned)) ?? null
}

export type Block = { staffId: string; serviceIds: string[]; offset: number; duration: number }

/**
 * Services in order, each with its person, back to back. Services in a row with the same person
 * become one appointment (block). offset = minutes after the booking's start.
 */
export function planBlocks(serviceIds: string[], staffFor: (serviceId: string) => string, duration: (serviceId: string) => number): Block[] {
  const out: Block[] = []
  let t = 0
  for (const sid of serviceIds) {
    const who = staffFor(sid)
    const d = Math.max(0, Math.round(duration(sid) || 0))
    const last = out[out.length - 1]
    if (last && last.staffId === who) { last.serviceIds.push(sid); last.duration += d }
    else out.push({ staffId: who, serviceIds: [sid], offset: t, duration: d })
    t += d
  }
  return out
}

/** "10:30" + 75 → "11:45" (same day; clamps at 23:59). */
export function addMinutes(hhmm: string, minutes: number): string {
  const [h, m] = hhmm.split(':').map(Number)
  const total = Math.min(Math.max(0, h * 60 + m + Math.round(minutes)), 23 * 60 + 59)
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

/** Readable text for the database's "this person doesn't do that service" refusal. */
export function eligibilityError(message: string, details?: string | null): string | null {
  if (!message.includes('STAFF_NOT_ELIGIBLE')) return null
  return `${details || 'That team member doesn’t do this service'}. Choose someone who does, or add it to their services on the Staff page.`
}
