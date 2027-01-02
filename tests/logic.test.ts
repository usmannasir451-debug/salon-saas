import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as FM from '../lib/forms'
import * as CP from '../lib/campaigns/core'
import * as TX from '../lib/texts/core'
import { textProblem } from '../lib/texts/words'
import { countedUrl } from '../lib/analytics'
import * as I18N from '../lib/client-i18n'
import { serverText, WORDS } from '../lib/client-words'
import { confirmedEmail, reminderEmail } from '../lib/client-emails'
import * as APP from '../lib/client-app/core'
import { encryptPush, vapidHeader } from '../lib/client-app/webpush'
import { codeEmail } from '../lib/client-app/email'
import { BOOKING_ERRORS } from '../lib/booking'
import { depositFor, type DepositInfo } from '../lib/deposits'
import * as ST from '../lib/stripe/core'
import { mapRows, parseCsv, toCsv, headerKey } from '../lib/import/spec'
import { readXlsx, excelDate } from '../lib/import/xlsx-read'
import { stockText, changeFactor, unitFactor, perBuy, buyUnit } from '../lib/inventory'
import { togglePerm, can, ROLE_TEMPLATES, ALL_PERMS } from '../lib/permissions'
import { xlsxBlob } from '../lib/xlsx'
import crypto from 'node:crypto'
import { accessState } from '../lib/billing/access'
import { stripQuotedReply, htmlToText } from '../lib/support'
import { templatesFor } from '../lib/onboarding-templates'
import { regionFor } from '../lib/region'
import * as cal from '../lib/calendar'
import * as cl from '../lib/clients'
import { slugify, isValidSlug, addDays, weekdayOf, hoursFor, formatTime, buildIcs, bookingErrorMessage, staffDoesOnline, addTime } from '../lib/booking'
import { receiveProgress, remaining, validateReceipt, validatePOLines, poError, docText, poNumber, grnNumber, type PODoc, type GRNDoc } from '../lib/purchase-orders'
import { clampPage, pageSlice, rangeLabel, pageNumbers } from '../lib/pagination'
import { staffDoes, staffDoesAll, firstMissing, planBlocks, addMinutes, eligibilityError } from '../lib/staff-services'
import { sessionsOf, dayProblem, sessionsLabel, calendarWindows, sameEveryDay, openLength, type DayHours } from '../lib/hours'
import { formatWait, minutesToTime, shortName, maskPhone, queueErrorMessage, doesAll, trackUrl, checkinUrl, groupTickets, whereLabel, displayUrl, pct, formatMinutes, type BoardTicket } from '../lib/queue'

import * as BS from '../lib/booking-site'

let passed = 0
async function t(name: string, fn: () => void | Promise<void>) {
  try { await fn(); passed++; console.log('  ✓', name) } catch (e) { console.log('  ✗', name); throw e }
}


async function main() {
  console.log('access rules')
  // accounts are set up after a demo: no trial or online billing; only a suspension locks an account
  await t('active account is ok', () => assert.deepEqual(accessState({ subscription_status: 'active' }), { kind: 'ok' }))
  await t('suspended account is blocked', () => assert.deepEqual(accessState({ subscription_status: 'suspended' }), { kind: 'blocked', reason: 'suspended' }))
  for (const st of ['trialing', 'past_due', 'canceled', 'unpaid', 'incomplete'])
    await t(`old billing status "${st}" no longer locks anyone out`, () => assert.deepEqual(accessState({ subscription_status: st }), { kind: 'ok' }))

  console.log('support email parsing')
  await t('strips Gmail quoted history', () => assert.equal(stripQuotedReply('Thanks, that fixed it!\n\nOn Tue, 3 Dec 2026 at 10:00, SnipForce <hello@x.com> wrote:\n> old text'), 'Thanks, that fixed it!'))
  await t('strips > quoted tail', () => assert.equal(stripQuotedReply('New info here\n> previous\n> more'), 'New info here'))
  await t('keeps message without quotes', () => assert.equal(stripQuotedReply('Calendar is blank today'), 'Calendar is blank today'))
  await t('html to text', () => assert.equal(htmlToText('<p>Hello</p><p>World &amp; more</p>'), 'Hello\nWorld & more'))

  console.log('regional defaults')
  await t('Pakistan → PKR, Asia/Karachi', () => { const r = regionFor('PK'); assert.equal(r.currency, 'PKR'); assert.equal(r.timezone, 'Asia/Karachi') })
  await t('unknown country falls back safely', () => assert.equal(regionFor('ZZ').currency, 'USD'))
  await t('starter prices scale to PKR', () => assert.equal(templatesFor('barbershop', 'PKR')[0].price, 1200))
  await t('starter prices in USD unchanged', () => assert.equal(templatesFor('barbershop', 'USD')[0].price, 30))

  console.log('online booking helpers')
  await t('slugify business names', () => { assert.equal(slugify('Glow Studio & Spa!'), 'glow-studio-spa'); assert.equal(slugify('  Café Noël  '), 'cafe-noel') })
  await t('valid / invalid / reserved links', () => { assert.ok(isValidSlug('glow-studio')); assert.ok(!isValidSlug('ab')); assert.ok(!isValidSlug('-glow')); assert.ok(!isValidSlug('admin')) })
  await t('addDays crosses month and year', () => { assert.equal(addDays('2026-11-30', 1), '2026-12-01'); assert.equal(addDays('2026-12-31', 1), '2027-01-01') })
  await t('weekday of a date (Sunday = 0)', () => { assert.equal(weekdayOf('2026-11-29'), 0); assert.equal(weekdayOf('2026-11-30'), 1) })
  const hrs = [{ branch_id: null, weekday: 1, opens: '10:00', closes: '19:00' }, { branch_id: 'b2', weekday: 1, opens: '12:00', closes: '14:00' }]
  await t('location uses its own hours when it has them', () => assert.equal(hoursFor(hrs, 'b2')[0].opens, '12:00'))
  await t('location falls back to default hours', () => assert.equal(hoursFor(hrs, 'b1')[0].opens, '10:00'))
  await t('12h / 24h time format', () => { assert.equal(formatTime('00:30', '12h'), '12:30 AM'); assert.equal(formatTime('13:05', '12h'), '1:05 PM'); assert.equal(formatTime('9:00', '24h'), '09:00') })
  await t('calendar file has correct start/end', () => { const ics = buildIcs({ title: 'Cut, Glow', date: '2026-12-01', time: '23:30', durationMin: 60 }); assert.ok(ics.includes('DTSTART:20261201T233000')); assert.ok(ics.includes('DTEND:20261202T003000')); assert.ok(ics.includes('SUMMARY:Cut\\, Glow')) })
  await t('database errors become friendly messages', () => { assert.match(bookingErrorMessage('ERROR: SLOT_TAKEN'), /just taken/); assert.match(bookingErrorMessage('weird'), /Something went wrong/) })

  console.log('webhook signature checks (route handlers)')
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:9'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'x'
  process.env.RESEND_WEBHOOK_SECRET = 'whsec_' + Buffer.from('supersecretkey123').toString('base64')
  process.env.RESEND_API_KEY = 're_dummy'
  const { POST: inboundPost } = await import('../app/api/support/inbound/route')
  const body = JSON.stringify({ type: 'email.received', data: { email_id: 'abc', from: 'a@b.com' } })
  const id = 'msg_1', ts = String(Math.floor(Date.now() / 1000))
  const sig = crypto.createHmac('sha256', Buffer.from('supersecretkey123')).update(`${id}.${ts}.${body}`).digest('base64')
  const forged = await inboundPost(new Request('http://x', { method: 'POST', body, headers: { 'svix-id': id, 'svix-timestamp': ts, 'svix-signature': 'v1,AAAA' } }))
  await t('inbound email: forged signature rejected (401)', () => assert.equal(forged.status, 401))
  const old = await inboundPost(new Request('http://x', { method: 'POST', body, headers: { 'svix-id': id, 'svix-timestamp': String(Number(ts) - 3600), 'svix-signature': `v1,${sig}` } }))
  await t('inbound email: replayed old timestamp rejected (401)', () => assert.equal(old.status, 401))
  const valid = await inboundPost(new Request('http://x', { method: 'POST', body, headers: { 'svix-id': id, 'svix-timestamp': ts, 'svix-signature': `v1,${sig}` } }))
  await t('inbound email: valid signature accepted (passes to fetch step)', () => assert.notEqual(valid.status, 401))

  console.log('reminder job security')
  delete process.env.CRON_SECRET
  const { GET: cronGet } = await import('../app/api/cron/reminders/route')
  const noSecret = await cronGet(new Request('http://x/api/cron/reminders', { headers: { authorization: 'Bearer anything' } }))
  await t('refuses to run when CRON_SECRET is not set (401)', () => assert.equal(noSecret.status, 401))
  process.env.CRON_SECRET = 'cron-secret-123'
  const wrong = await cronGet(new Request('http://x/api/cron/reminders', { headers: { authorization: 'Bearer nope' } }))
  await t('wrong secret rejected (401)', () => assert.equal(wrong.status, 401))
  const missing = await cronGet(new Request('http://x/api/cron/reminders'))
  await t('missing header rejected (401)', () => assert.equal(missing.status, 401))
  delete process.env.RESEND_API_KEY
  const ok = await cronGet(new Request('http://x/api/cron/reminders', { headers: { authorization: 'Bearer cron-secret-123' } }))
  await t('right secret passes auth (then reports email not configured, 503)', () => assert.equal(ok.status, 503))

  console.log('calendar')
  await t('toMin / toTime round-trip', () => { assert.equal(cal.toMin('09:45:00'), 585); assert.equal(cal.toTime(585), '09:45'); assert.equal(cal.toTime(2000), '23:59') })
  await t('snap to 15 minutes', () => { assert.equal(cal.snap(607), 600); assert.equal(cal.snap(608), 615) })
  await t('duration: override → services sum → main service → 30', () => {
    assert.equal(cal.apptDuration({ duration_override: 75, services: { duration: 30 } }), 75)
    assert.equal(cal.apptDuration({ appointment_services: [{ services: { duration: 60 } }, { services: { duration: 45 } }], services: { duration: 60 } }), 105)
    assert.equal(cal.apptDuration({ appointment_services: [], services: { duration: 40 } }), 40)
    assert.equal(cal.apptDuration({}), 30)
  })
  await t('lanes: non-overlapping share one lane', () => {
    const l = cal.layoutLanes([{ id: 'a', start: 600, end: 660 }, { id: 'b', start: 660, end: 720 }])
    assert.deepEqual(l.get('a'), { lane: 0, lanes: 1 }); assert.deepEqual(l.get('b'), { lane: 0, lanes: 1 })
  })
  await t('lanes: overlaps go side by side, chain shares width, lane reused', () => {
    const l = cal.layoutLanes([{ id: 'a', start: 600, end: 720 }, { id: 'b', start: 630, end: 660 }, { id: 'c', start: 670, end: 700 }, { id: 'd', start: 800, end: 830 }])
    assert.equal(l.get('a')!.lanes, 2); assert.equal(l.get('b')!.lane, 1); assert.equal(l.get('c')!.lane, 1); assert.deepEqual(l.get('d'), { lane: 0, lanes: 1 })
  })
  await t('overlappingIds flags double-bookings and time off', () => {
    const ids = cal.overlappingIds([{ id: 'a', start: 600, end: 660 }, { id: 'b', start: 630, end: 690 }, { id: 'c', start: 700, end: 730 }, { id: 'e', start: 900, end: 930 }], [{ start: 720, end: 780 }])
    assert.deepEqual([...ids].sort(), ['a', 'b', 'c'])
  })
  await t('gridRange rounds out to hours, default 9–18', () => {
    assert.deepEqual(cal.gridRange([]), { start: 540, end: 1080 })
    assert.deepEqual(cal.gridRange([{ start: 610, end: 1140 }, { start: 1150, end: 1200 }]), { start: 600, end: 1200 })
  })
  await t('outsideWindows shades before, between and after', () => {
    assert.deepEqual(cal.outsideWindows({ start: 480, end: 1200 }, [{ start: 600, end: 780 }, { start: 840, end: 1140 }]),
      [{ start: 480, end: 600 }, { start: 780, end: 840 }, { start: 1140, end: 1200 }])
    assert.deepEqual(cal.outsideWindows({ start: 480, end: 600 }, []), [{ start: 480, end: 600 }])
  })
  await t('week start respects setting (Mon / Sun)', () => {
    assert.equal(cal.weekStart('2026-12-03', 1), '2026-11-30'); assert.equal(cal.weekStart('2026-12-03', 0), '2026-11-29')
    assert.equal(cal.isoAddDays('2026-12-31', 1), '2027-01-01')
  })
  await t('month view covers whole weeks', () => {
    const d = cal.monthDays('2026-02-10', 1)
    assert.equal(d[0], '2026-01-26'); assert.equal(d.length % 7, 0); assert.ok(d.includes('2026-02-28'))
  })
  await t('now in salon time zone', () => {
    assert.deepEqual(cal.nowInZone('Asia/Karachi', new Date('2026-11-29T20:30:00Z')), { date: '2026-11-30', minutes: 90 })
    assert.equal(cal.nowInZone('Not/AZone', new Date('2026-11-29T20:30:00Z')).date, '2026-11-29')
  })
  await t('WhatsApp only for international numbers', () => {
    assert.equal(cal.whatsappLink('+92 300 1234567'), 'https://wa.me/923001234567')
    assert.equal(cal.whatsappLink('0300 1234567'), null)
    assert.equal(cal.whatsappLink(''), null)
  })

  console.log('clients')
  await t('phone identity ignores formatting', () => {
    assert.equal(cl.phoneKey('+92 300 1234567'), '3001234567'); assert.equal(cl.phoneKey('0300-1234567'), '3001234567')
    assert.equal(cl.phoneKey('(212) 555-0100'), '2125550100'); assert.equal(cl.phoneKey(''), null)
  })
  await t('one client per phone in every country, however it is typed', () => {
    const same: [string, ...string[]][] = [
      ['501234567', '050 123 4567', '+971 50 123 4567', '00971501234567', '971501234567', '+966 50 123 4567', '٠٥٠ ١٢٣ ٤٥٦٧'],
      ['412345678', '0412 345 678', '+61 412 345 678', '61412345678'],
      ['33123456', '3312 3456', '+974 3312 3456', '97433123456'],
      ['91234567', '9123 4567', '+65 9123 4567'],
      ['7911123456', '07911 123456', '+44 7911 123456', '+44 (0)7911 123456', '447911123456'],
      ['2125550100', '(212) 555-0100', '+1 212 555 0100', '1-212-555-0100'],
      ['3001234567', '0300 1234567', '+92 300 1234567', '923001234567', '0092 300 1234567'],
      ['9876543210', '098765 43210', '+91 98765 43210', '919876543210'],
      ['612345678', '06 12 34 56 78', '+33 6 12 34 56 78', '+31 6 12345678'],
      ['0000000000', '0000000000'],
    ]
    for (const [key, ...forms] of same) for (const f of forms) assert.equal(cl.phoneKey(f), key, f)
    for (const [key] of same) assert.equal(cl.phoneKey(key), key, `key of a key: ${key}`)
    assert.equal(cl.phoneKey('+86 138 1234 5678'), cl.phoneKey('138 1234 5678'))
    assert.equal(cl.phoneKey('+55 11 98765 4321'), cl.phoneKey('011 98765 4321'))
    assert.notEqual(cl.phoneKey('050 123 4567'), cl.phoneKey('050 123 4568'))
    assert.equal(cl.phoneKey('no phone'), null)
  })
  await t('WhatsApp uses the salon country code for local numbers', () => {
    assert.equal(cl.whatsappUrl('0300 1234567', '+92'), 'https://wa.me/923001234567')
    assert.equal(cl.whatsappUrl('+44 7700 900123', '+92'), 'https://wa.me/447700900123')
    assert.equal(cl.whatsappUrl('07700 900123', '+44'), 'https://wa.me/447700900123')
    assert.equal(cl.whatsappUrl('0300 1234567', ''), null)
  })
  const row = (o: Partial<cl.ClientRow>): cl.ClientRow => ({ key: 'k', name: 'N', phone: '1', email: null, birthday: null, notes: null, first_visit: null, last_visit: null, visits: 0, spend: 0, avg_ticket: 0, avg_gap_days: null, no_shows: 0, cancellations: 0, next_appointment: null, upcoming: 0, top_service: null, service_ids: [], membership: null, package: null, loyalty: 0, created: null, ...o })
  const today = '2026-11-30'
  await t('segments: new, regular, lapsed, at risk, one-time, never visited, birthdays', () => {
    assert.ok(cl.segmentsFor(row({ visits: 1, first_visit: '2026-11-20', last_visit: '2026-11-20' }), today, Infinity).has('new'))
    assert.ok(cl.segmentsFor(row({ visits: 4, first_visit: '2026-06-01', last_visit: '2026-11-01' }), today, Infinity).has('regular'))
    assert.ok(cl.segmentsFor(row({ visits: 2, first_visit: '2026-05-01', last_visit: '2026-07-01' }), today, Infinity).has('lapsed'))
    assert.ok(cl.segmentsFor(row({ visits: 5, first_visit: '2026-06-01', last_visit: '2026-09-15', avg_gap_days: 21 }), today, Infinity).has('at_risk'))
    assert.ok(!cl.segmentsFor(row({ visits: 5, first_visit: '2026-06-01', last_visit: '2026-09-15', avg_gap_days: 21, upcoming: 1 }), today, Infinity).has('at_risk'))
    assert.ok(cl.segmentsFor(row({ visits: 1, first_visit: '2026-09-01', last_visit: '2026-09-01' }), today, Infinity).has('one_time'))
    assert.ok(cl.segmentsFor(row({ visits: 0, upcoming: 1 }), today, Infinity).has('never_visited'))
    assert.ok(cl.segmentsFor(row({ birthday: '1990-11-04' }), today, Infinity).has('birthdays'))
  })
  await t('VIP = top 10% of returning clients by spend', () => {
    const rows = Array.from({ length: 20 }, (_, i) => row({ key: String(i), visits: 3, spend: (i + 1) * 100 }))
    const min = cl.vipThreshold(rows)
    assert.equal(min, 1900)
    assert.ok(cl.segmentsFor(rows[19], today, min).has('vip')); assert.ok(!cl.segmentsFor(rows[10], today, min).has('vip'))
    assert.equal(cl.vipThreshold([]), Infinity)
  })
  await t('CSV export escapes commas and quotes', () => {
    const csv = cl.toCsv([row({ name: 'Lee, "Jo"', phone: '+1 555' })])
    assert.ok(csv.split('\n')[1].startsWith('"Lee, ""Jo""",+1 555'))
  })

  console.log('pricing: stylist levels & customizations')
  {
    const P = await import('../lib/pricing')
    const setup = { levelPricing: true, levelPrices: [{ service_id: 'cut', level_id: 'jr', price: 100 }, { service_id: 'cut', level_id: 'sr', price: 200 }],
      staffLevels: { amy: 'jr', sam: 'sr', new: null }, questions: [{ id: 'q1', service_id: 'col', label: 'Going lighter?', kind: 'single' as const, required: true,
        choices: [{ id: 'yes', label: 'Yes', price_delta: 40, duration_delta: 30 }, { id: 'no', label: 'No', price_delta: 0, duration_delta: 0 }] },
        { id: 'q2', service_id: 'col', label: 'Add-ons', kind: 'multi' as const, required: false,
        choices: [{ id: 'gloss', label: 'Gloss', price_delta: 15, duration_delta: 10 }, { id: 'treat', label: 'Treatment', price_delta: 20, duration_delta: 15 }] }] }
    const cut = { id: 'cut', price: 150 }, col = { id: 'col', price: 90 }
    await t('level price per stylist; no level → normal price', () => {
      assert.equal(P.unitPrice(setup, cut, 'amy'), 100); assert.equal(P.unitPrice(setup, cut, 'sam'), 200)
      assert.equal(P.unitPrice(setup, cut, 'new'), 150); assert.equal(P.unitPrice(setup, cut, null), 150)
    })
    await t('level pricing switched off → normal price for everyone', () => assert.equal(P.unitPrice({ ...setup, levelPricing: false }, cut, 'sam'), 150))
    await t('"anyone" shows the range', () => assert.deepEqual(P.priceRange(setup, cut, ['amy', 'sam']), { min: 100, max: 200 }))
    await t('required question unanswered is reported', () => assert.equal(P.quoteOptions(P.questionsFor(setup, 'col'), {}).missing.length, 1))
    await t('answers add price and time; multi-select adds both', () => {
      const q = P.quoteOptions(P.questionsFor(setup, 'col'), { q1: ['yes'], q2: ['gloss', 'treat'] })
      assert.equal(q.priceDelta, 75); assert.equal(q.durationDelta, 55); assert.equal(q.missing.length, 0); assert.equal(q.summary.length, 3)
    })
    await t('single-choice keeps one answer; unknown choices ignored', () => {
      const q = P.quoteOptions(P.questionsFor(setup, 'col'), { q1: ['no', 'yes', 'forged'] })
      assert.equal(q.priceDelta, 0); assert.equal(q.summary.length, 1)
      assert.equal(P.quoteOptions(P.questionsFor(setup, 'col'), { q1: ['forged'] }).missing.length, 1)
    })
    await t('line price = level price + options', () => assert.equal(P.linePrice(setup, col, 'amy', { q1: ['yes'] }), 130))
  }

  console.log('payroll: attendance rules')
  {
    const PR = await import('../lib/payroll')
    // November 2026: 30 days, Mon–Sat = 25 working days
    const base = { monthlySalary: 25000, year: 2026, month: 10, openWeekdays: [1, 2, 3, 4, 5, 6], records: [] as { date: string; status: 'present' | 'half_day' | 'absent' | 'leave' | 'holiday' }[] }
    const pol = (o: Partial<import('../lib/payroll').PayPolicy> = {}) => ({ ...PR.DEFAULT_POLICY, ...o })
    await t('no records + "not marked = worked" → full salary', () => assert.equal(PR.calculateFixedPay({ ...base, policy: pol() }).fixed, 25000))
    await t('25 working days → 1,000 a day; 2 absent deducted', () => {
      const r = PR.calculateFixedPay({ ...base, policy: pol(), records: [{ date: '2026-11-02', status: 'absent' }, { date: '2026-11-03', status: 'absent' }] })
      assert.equal(r.workingDays, 25); assert.equal(r.dayRate, 1000); assert.equal(r.fixed, 23000)
    })
    await t('absent with "no deduction" → full pay', () => assert.equal(PR.calculateFixedPay({ ...base, policy: pol({ absent: 'none' }), records: [{ date: '2026-11-02', status: 'absent' }] }).fixed, 25000))
    await t('half day deducts half', () => assert.equal(PR.calculateFixedPay({ ...base, policy: pol(), records: [{ date: '2026-11-02', status: 'half_day' }] }).fixed, 24500))
    await t('leave: paid / unpaid / within a 1-day allowance', () => {
      const recs = [{ date: '2026-11-02', status: 'leave' as const }, { date: '2026-11-03', status: 'leave' as const }]
      assert.equal(PR.calculateFixedPay({ ...base, policy: pol(), records: recs }).fixed, 25000)
      assert.equal(PR.calculateFixedPay({ ...base, policy: pol({ leave: 'unpaid' }), records: recs }).fixed, 23000)
      assert.equal(PR.calculateFixedPay({ ...base, policy: pol({ leave: 'allowance' }), records: recs, leaveAllowance: 1 }).fixed, 24000)
      assert.equal(PR.calculateFixedPay({ ...base, policy: pol({ leave: 'allowance' }), records: recs, leaveAllowance: 12, leaveUsedEarlierThisYear: 11 }).fixed, 24000)
    })
    await t('holiday paid by default, unpaid if chosen', () => {
      const recs = [{ date: '2026-11-02', status: 'holiday' as const }]
      assert.equal(PR.calculateFixedPay({ ...base, policy: pol(), records: recs }).fixed, 25000)
      assert.equal(PR.calculateFixedPay({ ...base, policy: pol({ holiday: 'unpaid' }), records: recs }).fixed, 24000)
    })
    await t('"not marked = absent" deducts unmarked working days only', () => {
      const recs = Array.from({ length: 30 }, (_, i) => i + 1).filter((d) => new Date(2026, 10, d).getDay() !== 0).slice(0, 20).map((d) => ({ date: `2026-11-${String(d).padStart(2, '0')}`, status: 'present' as const }))
      assert.equal(PR.calculateFixedPay({ ...base, policy: pol({ unmarked: 'absent' }), records: recs }).fixed, 20000)
    })
    await t('joined on the 16th: paid from that day only, no double deduction', () => {
      const r = PR.calculateFixedPay({ ...base, policy: pol({ unmarked: 'absent' }), joiningDate: '2026-11-16', records: [] })
      assert.equal(r.employedDays, 13); assert.equal(r.fixed, 0)
      const r2 = PR.calculateFixedPay({ ...base, policy: pol(), joiningDate: '2026-11-16', records: [{ date: '2026-11-02', status: 'absent' }] })
      assert.equal(r2.fixed, 13000)
    })
    await t('calendar-day basis: 30 days', () => assert.equal(PR.calculateFixedPay({ ...base, monthlySalary: 30000, policy: pol({ day_basis: 'calendar_days' }), records: [{ date: '2026-11-01', status: 'absent' }] }).fixed, 29000))
    await t('deduction never exceeds pay', () => {
      const recs = Array.from({ length: 30 }, (_, i) => ({ date: `2026-11-${String(i + 1).padStart(2, '0')}`, status: 'absent' as const }))
      assert.equal(PR.calculateFixedPay({ ...base, policy: pol(), records: recs }).fixed, 0)
    })
    await t('unknown policy values fall back to defaults', () => assert.deepEqual(PR.normalizePolicy({ absent: 'weird', leave: 'unpaid' }), { ...PR.DEFAULT_POLICY, leave: 'unpaid' }))
  }

  console.log('insights: only from real numbers')
  {
    const I = await import('../lib/insights')
    const money = (v: number) => `$${Math.round(v)}`
    const pnl = (o: Record<string, unknown> = {}) => ({ revenue: 10000, sales: { sales: 100, gross: 10500, discounts: 200, refunds: 0, refunded_amount: 0, services: 9000, products: 1000, with_products: 30,
      by_service: [{ id: 's1', name: 'Cut', qty: 60, amount: 6000 }, { id: 's2', name: 'Colour', qty: 20, amount: 3000 }] },
      cogs: { total: 1000 }, gross_profit: 9000, expenses: [{ category: 'rent', amount: 3000, n: 1 }], expenses_total: 3000, payroll: 3000, net_profit: 3000,
      writeoffs: 0, stock_purchases: 500, stock_purchase_expenses: 0, pending_expenses: 0, ...o })
    const facts = (o: Record<string, unknown> = {}) => ({ appointments: { total: 50, completed: 45, cancelled: 2, no_show: 1, online: 15 }, weekday_8w: [], open_weekdays: [],
      clients: { unique: 40, new: 10, lapsed: 0 }, staff: [], service_costs: [], inventory: { items: 0, value: 0, low: [], frequent: [], idle: [] }, memberships_expiring: 0, ...o })
    const ids = (r: ReturnType<typeof I.buildInsights>) => r.insights.map((i) => i.id)
    await t('too little data → no insights, flagged', () => {
      const r = I.buildInsights({ current: pnl({ sales: { ...pnl().sales, sales: 2 } }), previous: null, facts: facts({ appointments: { total: 1, completed: 1, cancelled: 0, no_show: 0, online: 0 } }), money })
      assert.equal(r.enoughData, false); assert.equal(r.insights.length, 0)
    })
    await t('healthy salon: margin + retention good, nothing alarming', () => {
      const r = I.buildInsights({ current: pnl(), previous: pnl(), facts: facts(), money })
      assert.ok(ids(r).includes('margin-good')); assert.ok(ids(r).includes('retention-good'))
      assert.equal(r.byKind.money.length, 0); assert.ok(!ids(r).includes('revenue-down'))
    })
    await t('revenue drop and loss flagged with the real figures', () => {
      const r = I.buildInsights({ current: pnl({ revenue: 7000, net_profit: -500 }), previous: pnl(), facts: facts(), money })
      const down = r.insights.find((i) => i.id === 'revenue-down')!
      assert.ok(down.title.includes('30%')); assert.ok(down.detail.includes('$7000') && down.detail.includes('$10000'))
      assert.equal(r.priorities[0].id, 'loss')
    })
    await t('no-shows: lost share and missed sales from the average bill', () => {
      const r = I.buildInsights({ current: pnl(), previous: null, facts: facts({ appointments: { total: 50, completed: 40, cancelled: 4, no_show: 6, online: 15 } }), money })
      const i = r.insights.find((x) => x.id === 'no-shows')!
      assert.ok(i.title.includes('20%')); assert.ok(i.detail.includes('$1000'))   // 10 lost × $100 average
    })
    await t('stock, lapsed clients, service cost, quiet day', () => {
      const r = I.buildInsights({ current: pnl(), previous: null, money, facts: facts({
        clients: { unique: 40, new: 10, lapsed: 12 },
        service_costs: [{ id: 's2', name: 'Colour', price: 100, product_cost: 40 }],
        inventory: { items: 5, value: 900, low: [{ name: 'Shampoo', quantity: 1, reorder_level: 3, unit: 'btl' }], frequent: [], idle: [{ name: 'Old wax', value: 250 }] },
        open_weekdays: [1, 2, 3, 4, 5, 6], weekday_8w: [{ dow: 1, n: 3 }, { dow: 2, n: 20 }, { dow: 3, n: 20 }, { dow: 4, n: 20 }, { dow: 5, n: 25 }, { dow: 6, n: 30 }] }) })
      for (const id of ['lapsed', 'svc-cost-s2', 'low-stock', 'idle-stock', 'quiet-days']) assert.ok(ids(r).includes(id), id)
      assert.ok(r.insights.find((i) => i.id === 'quiet-days')!.title.startsWith('Monday'))
      assert.ok(r.priorities.length <= 3 && r.priorities.every((p) => p.kind !== 'good'))
    })
    await t('stock bought as an expense but never received is pointed out', () => {
      const r = I.buildInsights({ current: pnl({ stock_purchases: 0, stock_purchase_expenses: 800 }), previous: null, facts: facts(), money })
      assert.ok(ids(r).includes('stock-not-received'))
    })
  }

  console.log('support inbox: spam check')
  {
    const S = await import('../lib/support-spam')
    const teams = { subject: 'New Message on Microsoft Teams Meeting - hello', text: 'YOUR TEAMMATES ARE TRYING TO REACH YOU IN MICROSOFT TEAMS. 1 unread mention. Reply, Go to conversation [https://cloudmegs.site/scsnew/indexx.html]', knownSender: false }
    await t('the fake Teams email is caught', () => assert.ok(S.spamReason(teams)))
    await t('same wording from a SnipForce customer is not flagged', () => assert.equal(S.spamReason({ ...teams, knownSender: true }), null))
    await t('a normal question from a stranger is not flagged', () => assert.equal(S.spamReason({ subject: 'Pricing for 3 locations?', text: 'Hi, we run 3 salons, see https://mysalon.pk — what would it cost?', knownSender: false }), null))
    await t('failed sender checks are caught even for known senders', () =>
      assert.ok(S.spamReason({ subject: 'hi', text: 'hello', knownSender: true, headers: { 'authentication-results': 'mx.resend.com; spf=pass; dmarc=fail (p=reject)' } })))
    await t('passing sender checks are fine', () => assert.equal(S.spamReason({ subject: 'hi', text: 'hello', knownSender: false, headers: { 'authentication-results': 'spf=pass; dkim=pass; dmarc=pass' } }), null))
  }

  console.log('calendar: processing & buffer time')
  {
    const C = await import('../lib/calendar')
    const colour = { duration: 150, processing_minutes: 60, finishing_minutes: 30 }
    await t('colour: busy 0–60, free 60–120 (processing), busy 120–150', () =>
      assert.deepEqual(C.timingSegments([colour]).map((x) => [x.start, x.end, x.kind]), [[0, 60, 'work'], [60, 120, 'processing'], [120, 150, 'work']]))
    await t('processing that leaves under 5 min of work is ignored', () => assert.equal(C.timingSegments([{ duration: 30, processing_minutes: 28 }]).length, 1))
    await t('buffers: before the first service and after the last', () =>
      assert.deepEqual(C.busySegments(600, [{ duration: 30, buffer_before: 10 }, { duration: 45, buffer_after: 15 }]), [{ start: 600, end: 630 }, { start: 630, end: 675 }, { start: 590, end: 600 }, { start: 675, end: 690 }]))
    await t('custom length: extra time busy at the end, buffer after moves', () =>
      assert.deepEqual(C.timingSegments([{ duration: 60, buffer_after: 10 }], 90).map((x) => [x.start, x.end]), [[0, 60], [60, 90], [90, 100]]))
    await t('a booking inside another\'s processing gap is not a conflict', () => {
      const a = { id: 'a', start: 600, end: 750, busy: C.busySegments(600, [colour]) }
      const b = { id: 'b', start: 660, end: 705, busy: C.busySegments(660, [{ duration: 45 }]) }
      assert.equal(C.overlappingIds([a, b]).size, 0)
      const late = { id: 'c', start: 690, end: 735, busy: C.busySegments(690, [{ duration: 45 }]) }
      assert.deepEqual([...C.overlappingIds([a, late])].sort(), ['a', 'c'])
    })
    await t('buffer overlapping time off counts as a conflict', () => {
      const a = { id: 'a', start: 600, end: 660, busy: C.busySegments(600, [{ duration: 60, buffer_after: 15 }]) }
      assert.ok(C.overlappingIds([a], [{ start: 665, end: 700 }]).has('a'))
    })
  }

  console.log('appointment statuses')
  {
    const S = await import('../lib/appointment-status')
    await t('front desk flow: pending → confirmed → arrived → in service → checkout', () => {
      assert.equal(S.nextStep('pending'), 'confirmed'); assert.equal(S.nextStep('confirmed'), 'arrived')
      assert.equal(S.nextStep('arrived'), 'in_service'); assert.equal(S.nextStep('in_service'), 'checkout'); assert.equal(S.nextStep('completed'), null)
    })
    await t('arrival time saved; going back to confirmed clears it', () => {
      assert.ok(typeof S.statusPatch('arrived').arrived_at === 'string')
      assert.deepEqual(S.statusPatch('confirmed'), { status: 'confirmed', arrived_at: null, started_at: null })
      assert.deepEqual(S.statusPatch('cancelled'), { status: 'cancelled' })
    })
  }

  {
    const { shareByMethod } = await import('../lib/checkout/split')
    await t('split payment: value shared by what each method paid', () => {
      assert.deepEqual(shareByMethod('split', [{ method: 'cash', amount: 60 }, { method: 'card', amount: 40 }], 50), [{ method: 'cash', amount: 30 }, { method: 'card', amount: 20 }])
    })
    await t('one method (or a split with nothing paid) keeps the whole value', () => {
      assert.deepEqual(shareByMethod('card', null, 80), [{ method: 'card', amount: 80 }])
      assert.deepEqual(shareByMethod('split', [], 10), [{ method: 'split', amount: 10 }])
      assert.deepEqual(shareByMethod(null, null, 5), [{ method: 'cash', amount: 5 }])
    })
  }

  {
    const R = await import('../lib/receipt')
    const base = { kind: 'sale', invoice_no: 7, created_at: '2026-12-10T10:00:00Z', timezone: 'UTC', currency: 'USD', salon: { name: 'S', logo_url: null, address: null, phone: null, email: null, branch: null },
      client: { name: 'A', phone: '1' }, staff: null, lines: [], subtotal: 0, discount: 0, loyalty: 0, tax: 0, tax_pct: 0, total: 0, tip: 0, gift_card_used: 0, gift_card_code: null,
      cards_sold: [], payments: [], amount: 0, tendered: null, change: 0, status: 'paid', refund: null, settings: {} } as unknown as import('../lib/receipt').Receipt
    await t('wallet top-up receipt: one total, no sale lines', () => {
      const r = { ...base, kind: 'wallet_topup', amount: 500, lines: [{ kind: 'wallet', name: 'Wallet top-up', qty: 1, unit: 500, amount: 500 }] } as typeof base
      assert.deepEqual(R.receiptTotals(r).map((x) => x.label), ['Total'])
    })
    await t('change kept in wallet and wallet balance on the receipt', () => {
      const r = { ...base, tendered: 50, change: 0, change_to_wallet: 20, wallet_balance: 220, payments: [{ method: 'cash', type: 'cash', label: 'Cash', amount: 30 }] } as typeof base
      assert.deepEqual(R.receiptPayments(r).map((x) => x.label), ['Cash', 'Cash received', 'Change', 'Change added to wallet', 'Wallet balance now'])
    })
  }

  {
    const { differenceText } = await import('../lib/shifts')
    await t('shift count result in words', () => {
      assert.equal(differenceText(0, 'USD'), 'Drawer balances')
      assert.equal(differenceText(-5, 'USD'), '$5.00 short')
      assert.equal(differenceText(12.5, 'USD'), '$12.50 over')
      assert.equal(differenceText(0.001, 'USD'), 'Drawer balances')
    })
  }

  {
    const L = await import('../lib/dashboard-layout')
    await t('dashboard: no layout = default order; single-number tiles start hidden', () => {
      const r = L.resolveLayout(null)
      assert.deepEqual(r.slice(0, 3).map((w) => w.id), ['attention', 'finance', 'pulse']); assert.equal(r.length, L.WIDGETS.length)
      assert.deepEqual(r.filter((w) => w.hidden).map((w) => w.id), ['revenue', 'appointments', 'walkins', 'discounts', 'net_revenue', 'rating', 'profit', 'clients', 'completed', 'memberships'])
    })
    await t('dashboard: saved order first, unknown dropped, new cards appended', () => {
      const r = L.resolveLayout({ widgets: [{ id: 'staff' }, { id: 'nope' }, { id: 'pulse', hidden: true }, { id: 'staff' }] })
      // attention and money summary are new: they go first for layouts saved before they existed
      assert.deepEqual(r.slice(0, 4).map((w) => [w.id, w.hidden]), [['attention', false], ['finance', false], ['staff', false], ['pulse', true]])
      assert.equal(r.length, L.WIDGETS.length)
      assert.equal(L.resolveLayout({ widgets: [{ id: 'pulse' }, { id: 'finance', hidden: true }] })[2].id, 'finance')
      // a saved layout keeps the tiles it lists as they were
      assert.equal(L.resolveLayout({ widgets: [{ id: 'revenue' }] }).find((w) => w.id === 'revenue')?.hidden, false)
    })
    await t('dashboard: modules that are off are left out; save keeps hidden flags', () => {
      const r = L.resolveLayout(null, (w) => w.module !== 'inventory')
      assert.ok(!r.some((w) => w.id === 'stock'))
      assert.deepEqual(L.toLayout([{ ...L.WIDGETS[0], hidden: true }, { ...L.WIDGETS[1], hidden: false }]), { widgets: [{ id: 'attention', hidden: true }, { id: 'finance' }] })
    })
  }

  {
    const I = await import('../lib/inventory')
    const levels = [
      { item_id: 'a', branch_id: 'g', quantity: 4 }, { item_id: 'a', branch_id: 'd', quantity: 1.5 }, { item_id: 'b', branch_id: 'g', quantity: 0 },
    ]
    await t('inventory: quantity per location and across all', () => {
      assert.equal(I.qtyAt(levels, 'a', 'g'), 4); assert.equal(I.qtyAt(levels, 'a', 'all'), 5.5); assert.equal(I.qtyAt(levels, 'a', 'x'), 0)
      assert.equal(I.stockedAt(levels, 'b', 'g'), true); assert.equal(I.stockedAt(levels, 'b', 'd'), false)
    })
    await t('inventory: status — out, low at reorder level, ok', () => {
      assert.equal(I.stockStatus(0, 2), 'out'); assert.equal(I.stockStatus(2, 2), 'low'); assert.equal(I.stockStatus(3, 2), 'ok')
    })
    await t('inventory: soonest expiry at a location, quantities of the same date added', () => {
      const b = [
        { id: '1', item_id: 'a', branch_id: 'g', expiry_date: '2026-12-20', quantity_left: 2 },
        { id: '2', item_id: 'a', branch_id: 'g', expiry_date: '2026-12-20', quantity_left: 1 },
        { id: '3', item_id: 'a', branch_id: 'd', expiry_date: '2026-12-05', quantity_left: 1 },
        { id: '4', item_id: 'a', branch_id: 'g', expiry_date: null, quantity_left: 9 },
      ]
      assert.deepEqual(I.nextExpiry(b, 'a', 'g', '2026-12-10'), { date: '2026-12-20', quantity: 3, days: 10 })
      assert.equal(I.nextExpiry(b, 'a', 'all', '2026-12-10')?.days, -5)
      assert.equal(I.expiryLabel(-5), 'Expired 5 days ago'); assert.equal(I.expiryLabel(1), 'Expires tomorrow')
    })
    await t('inventory: stock value at cost ignores negative stock', () => {
      const items = [{ id: 'a', cost_price: 10 }, { id: 'b', cost_price: 3 }] as unknown as Parameters<typeof I.stockValue>[0]
      assert.equal(I.stockValue(items, levels, 'all'), 55); assert.equal(I.stockValue(items, [{ item_id: 'a', branch_id: 'g', quantity: -2 }], 'g'), 0)
    })
    await t('inventory: purchase lines are checked before saving', () => {
      assert.deepEqual(I.validatePurchaseLines([{ item_id: '', quantity: '', unit_cost: '', expiry_date: '' }], 'purchase'), { error: 'Add at least one product' })
      assert.deepEqual(I.validatePurchaseLines([{ item_id: 'a', quantity: '0', unit_cost: '1', expiry_date: '' }], 'purchase'), { error: 'Enter a quantity above zero on every line' })
      assert.deepEqual(I.validatePurchaseLines([{ item_id: 'a', quantity: '2', unit_cost: '-1', expiry_date: '' }], 'purchase'), { error: 'Cost can’t be negative' })
      const ok = I.validatePurchaseLines([{ item_id: 'a', quantity: '2', unit_cost: '2.5', expiry_date: '2027-01-01' }, { item_id: '', quantity: '', unit_cost: '', expiry_date: '' }], 'return')
      assert.deepEqual(ok, { lines: [{ item_id: 'a', quantity: 2, unit_cost: 2.5, expiry_date: null }], total: 5 })
    })
    await t('inventory: database errors read plainly', () => {
      assert.equal(I.stockError('ERROR: NOT_ENOUGH_STOCK'), 'There isn’t that much in stock at this location')
      assert.match(I.stockError('Could not find the function public.record_purchase'), /19 Dec database update/)
    })
  }

  {
    const R = await import('../lib/notify/report')
    const A = await import('../lib/notify/alerts')
    const facts = { appointments: { total: 12, completed: 10, cancelled: 1, no_show: 1, online: 3 }, weekday_8w: [], open_weekdays: [], clients: { unique: 40, new: 6, lapsed: 3 },
      staff: [{ id: 's', name: 'Maya', revenue: 500, sales: 9, completed: 9, lost: 0 }], service_costs: [], inventory: { items: 0, value: 0, low: [], frequent: [], idle: [] }, memberships_expiring: 0 }
    const data = {
      from: '2026-12-01', to: '2026-12-07', days: 7,
      current: { revenue: 1200, sales: { total: 1200, sales: 20, tips: 40, discounts: 30, by_method: [{ method: 'cash', amount: 700, n: 12 }], by_service: [{ name: 'Balayage', qty: 3, amount: 540 }], by_product: [] }, gross_profit: 1100, expenses_total: 300, payroll: 200, net_profit: 600 },
      previous: { revenue: 1000, sales: { total: 1000, sales: 16 }, gross_profit: 900, expenses_total: 250, payroll: 200, net_profit: 450 },
      facts, previous_facts: { ...facts, clients: { unique: 35, new: 4, lapsed: 2 } }, next_day_bookings: 8,
      stock: { low: [{ item: 'Olaplex', unit: 'bottle', quantity: 1, branch: 'DHA' }], out: [], value: 300 }, expiring: [], purchases: 90,
    }
    const ctx = { salonName: 'Glow & <Co>', currency: 'USD', appUrl: 'https://app.test', unsubscribeUrl: 'https://app.test/unsubscribe/x' }
    await t('reports: change vs previous period', () => {
      assert.deepEqual(R.change(120, 100), { pct: 20, up: true, text: '+20%' }); assert.equal(R.change(5, 0), null); assert.equal(R.change(80, 100)?.text, '-20%')
    })
    await t('reports: weekly email has headline, comparisons, sections and escapes names', () => {
      const e = R.buildReportEmail('weekly', data as never, ctx)
      assert.match(e.subject, /^Glow & <Co>: weekly report — \$1,200\.00 · Dec 1 – Dec 7, 2026$/)
      for (const bit of ['+20%', 'Top services', 'Balayage', 'Team', 'Maya', 'Net profit', 'Clients', 'Running low', 'Olaplex', 'Stop these emails']) assert.ok(e.html.includes(bit), bit)
      assert.ok(e.html.includes('Glow &amp; &lt;Co&gt;') && !e.html.includes('<Co>'))
      assert.match(e.text, /Revenue \$1,200\.00/)
    })
    await t('reports: sections switched off are left out; daily shows today’s bookings', () => {
      const e = R.buildReportEmail('daily', { ...data, from: '2026-12-07', to: '2026-12-07' } as never, { ...ctx, sections: ['sales'] })
      assert.ok(e.html.includes('Booked for today') && !e.html.includes('Top services') && !e.html.includes('Running low'))
      assert.match(e.subject, /daily report .* Monday, December 7$/)
    })
    await t('reports: a quiet day still makes a readable email', () => {
      const e = R.buildReportEmail('daily', { from: '2026-12-07', to: '2026-12-07', days: 1, current: {}, previous: null, facts: null } as never, ctx)
      assert.ok(e.html.includes('No sales were recorded'))
    })
    const ev = (id: number, kind: string, payload: Record<string, unknown>, topic = 'inventory') => ({ id, topic, kind, payload, created_at: '' }) as never
    await t('alerts: inventory events become one email with clear subject', () => {
      const one = A.buildAlertEmail('inventory', [ev(1, 'out_of_stock', { item: 'Olaplex', branch: 'DHA' })], ctx)!
      assert.equal(one.subject, 'Glow & <Co>: Olaplex is out of stock')
      const many = A.buildAlertEmail('inventory', [ev(1, 'low_stock', { item: 'Gel', quantity: 2, unit: 'bottle', reorder_level: 3 }), ev(2, 'expired', { item: 'Mask', quantity: 4, days_left: -2 })], ctx)!
      assert.equal(many.subject, 'Glow & <Co>: 2 inventory alerts')
      assert.ok(many.html.includes('expired 2 days ago') && many.html.includes('reorder at 3'))
    })
    await t('alerts: shift summary and cash difference', () => {
      const s = A.buildAlertEmail('sales', [ev(3, 'shift_closed', { branch: 'Gulberg', takings: 450, sales: 9, expected_cash: 200, counted_cash: 195, difference: -5 }, 'sales')], ctx)!
      assert.match(s.subject, /shift closed — \$450\.00 taken/); assert.ok(s.html.includes('short by $5.00'))
      const a = A.buildAlertEmail('alerts', [ev(4, 'cash_difference', { branch: 'Gulberg', difference: -5 }, 'alerts')], ctx)!
      assert.equal(a.subject, 'Glow & <Co>: cash drawer short by $5.00')
      assert.equal(A.buildAlertEmail('alerts', [], ctx), null)
    })
  }

  {
    const T = await import('../lib/checkout/tax')
    await t('tax: services and products taxed at their own rates', () => {
      const r = T.splitTax({ services: 100, products: 50, memberDiscount: 0, otherDeductions: 0, rates: { service: 15, product: 10 } })
      assert.deepEqual([r.serviceTax, r.productTax, r.tax], [15, 5, 20])
    })
    await t('tax: 0% or switched off means no tax on that part', () => {
      const r = T.splitTax({ services: 100, products: 50, memberDiscount: 0, otherDeductions: 0, rates: { service: 0, product: 10 } })
      assert.deepEqual([r.serviceTax, r.productTax], [0, 5])
      assert.deepEqual(T.effectiveRates({ service_tax_enabled: false, service_tax_rate: 15, product_tax_enabled: true, product_tax_rate: 10 }), { service: 0, product: 10 })
      assert.deepEqual(T.effectiveRates({ tax_percentage: 8 }), { service: 8, product: 8 })
    })
    await t('tax: membership discount only lowers the service part; other discounts are shared', () => {
      const r = T.splitTax({ services: 100, products: 100, memberDiscount: 20, otherDeductions: 18, rates: { service: 10, product: 10 } })
      // services 80, products 100 → 18 shared 8 / 10 → bases 72 / 90
      assert.deepEqual([r.serviceBase, r.productBase, r.serviceTax, r.productTax], [72, 90, 7.2, 9])
    })
    await t('tax: same rates give the same tax as one rate on the whole bill', () => {
      const r = T.splitTax({ services: 123.45, products: 67.8, memberDiscount: 0, otherDeductions: 11.25, rates: { service: 16, product: 16 } })
      assert.ok(Math.abs(r.tax - Math.round((123.45 + 67.8 - 11.25) * 16) / 100) <= 0.01)
    })
    await t('tax: deductions bigger than the bill never make negative tax', () => {
      const r = T.splitTax({ services: 30, products: 0, memberDiscount: 0, otherDeductions: 99, rates: { service: 15, product: 10 } })
      assert.equal(r.tax, 0)
      assert.equal(T.taxLabel('product', 10), 'Product tax (10%)')
    })
    await t('tax inclusive: found inside the price, never added to it', () => {
      const r = T.splitTax({ services: 120, products: 0, memberDiscount: 0, otherDeductions: 0, rates: { service: 20, product: 20 }, inclusive: true })
      assert.deepEqual([r.serviceBase, r.serviceTax, r.tax], [100, 20, 20])
      // 10% off 120 → 108 paid, 18 of it VAT; a 0% product carries none
      const d = T.splitTax({ services: 120, products: 50, memberDiscount: 0, otherDeductions: 17, rates: { service: 20, product: 0 }, inclusive: true })
      assert.deepEqual([d.serviceTax, d.productTax, d.serviceBase + d.serviceTax, d.productBase], [18, 0, 108, 45])
      assert.equal(T.splitTax({ services: 30, products: 0, memberDiscount: 0, otherDeductions: 99, rates: { service: 5, product: 5 }, inclusive: true }).tax, 0)
    })
    await t('tax inclusive: before-tax amounts and tax always add up to the exact price, at every rate', () => {
      for (const rate of [5, 8.875, 10, 13, 15, 16, 18, 20, 21, 25]) for (let c = 1; c <= 20000; c += 37) {
        const price = c / 100, tax = T.taxOn(price, rate, true)
        assert.ok(tax >= 0 && Math.abs(tax * 100 - Math.round(tax * 100)) < 1e-6)
        assert.ok(Math.abs((price - tax) * (1 + rate / 100) - price) < 0.0076, `${price} @ ${rate}`)
        const s = T.splitTax({ services: price, products: price * 2, memberDiscount: 0, otherDeductions: price / 3, rates: { service: rate, product: 5 }, inclusive: true })
        const bill = Math.round((price * 3 - price / 3) * 100) / 100
        assert.ok(Math.abs(s.serviceBase + s.productBase + s.tax - bill) < 0.0051, `${price} @ ${rate}: ${s.serviceBase + s.productBase + s.tax} vs ${bill}`)
      }
    })
    await t('tax labels: the salon’s own tax name, and "Includes" when it is inside the price', () => {
      assert.equal(T.taxLabel('service', 20, { name: 'VAT' }), 'VAT on services (20%)')
      assert.equal(T.taxLabel('service', 20, { name: 'VAT', inclusive: true }), 'Includes VAT on services (20%)')
      assert.equal(T.taxLabel('product', 5, { name: 'Tax', inclusive: true }), 'Includes product tax (5%)')
    })
    await t('receipt: included tax is listed after the total and never changes it; tax on top still comes before it', async () => {
      const R = await import('../lib/receipt')
      const base = { kind: 'sale', invoice_no: 1, created_at: '2026-12-31T10:00:00Z', timezone: 'UTC', currency: 'GBP', salon: {}, client: {}, staff: null, lines: [{ kind: 'service', name: 'Cut', qty: 1, unit: 120, amount: 120 }],
        subtotal: 120, discount: 0, loyalty: 0, tip: 0, gift_card_used: 0, gift_card_code: null, cards_sold: [], payments: [], amount: 120, tendered: null, change: 0, status: 'paid', refund: null, settings: {}, tax_pct: 20, tax_label: 'VAT' }
      const inc = R.receiptTotals({ ...base, total: 120, tax: 20, service_tax: 20, product_tax: 0, service_tax_rate: 20, product_tax_rate: 20, tax_inclusive: true, tax_number: 'GB123' } as never)
      assert.deepEqual(inc.map((x) => x.label), ['Subtotal', 'Total', 'Includes VAT on services (20%)'])
      const add = R.receiptTotals({ ...base, total: 144, tax: 24, service_tax: 24, product_tax: 0, service_tax_rate: 20, product_tax_rate: 20 } as never)
      assert.deepEqual(add.map((x) => x.label), ['Subtotal', 'VAT on services (20%)', 'Total'])
      assert.equal(R.taxNumberLine({ ...base, tax_number: 'GB123' } as never), 'VAT no. GB123')
    })
  }

  // ── bulk import: file reading and column mapping ──
    await t('import: CSV template round-trips and maps labels to keys', async () => {
    const csv = toCsv('services', [{ id: 'abc', name: 'Cut, wash', price: 25, duration: 45, online_booking: 'yes' }])
    assert.ok(csv.startsWith('\uFEFF'))
    const m = mapRows('services', parseCsv(csv))
    assert.equal(m.records.length, 1)
    assert.equal(m.records[0].name, 'Cut, wash'); assert.equal(m.records[0].duration, '45'); assert.equal(m.records[0].id, 'abc')
    assert.deepEqual(m.unknown, [])
  })
    await t('import: header aliases, unknown columns, empty rows skipped with sheet row numbers', async () => {
    assert.equal(headerKey('staff', 'Commission %'), 'commission_pct')
    assert.equal(headerKey('clients', 'Mobile'), 'phone')
    assert.equal(headerKey('services', 'Duration (minutes)'), 'duration')
    const m = mapRows('clients', [['Name', 'Mobile', 'Favourite colour'], ['A', '1'], ['', ''], ['B', '2']])
    assert.deepEqual(m.unknown, ['Favourite colour']); assert.equal(m.skipped, 1); assert.deepEqual(m.rowNumbers, [2, 4])
    assert.ok(mapRows('clients', [['foo', 'bar'], ['1', '2']]).error)
  })
    await t('import: reads an Excel file saved with compression (dates, numbers, shared strings, booleans)', async () => {
    const buf = fs.readFileSync('tests/fixtures/clients.xlsx')
    const rows = await readXlsx(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))
    const m = mapRows('clients', rows)
    assert.equal(m.records.length, 2); assert.equal(m.skipped, 1)
    assert.equal(m.records[0].birthday, '1992-11-05'); assert.equal(m.records[0].notes, 'Likes "tea", & quiet')
    assert.equal(m.records[1].phone, '3001234567'); assert.equal(m.records[1].birthday, '05/11/1990'); assert.equal(m.records[1].notes, 'yes')
    assert.deepEqual(m.unknown, ['Something else'])
    assert.equal(excelDate(45000), '2023-03-15')
  })
    await t('import: reads the app’s own uncompressed .xlsx exports', async () => {
    const ab = await xlsxBlob([['Name', 'Price', 'Duration'], ['Blow-dry', 30, 40]]).arrayBuffer()
    const m = mapRows('services', await readXlsx(ab))
    assert.deepEqual(m.records, [{ name: 'Blow-dry', price: '30', duration: '40' }])
  })

    await t('units: stock shown in counting and bought units', () => {
      const sh = { unit: 'g', purchase_unit: 'bottle', per_purchase: 500 }
      assert.equal(stockText(6985, sh), '6985 g · 13.97 bottle')
      assert.equal(stockText(4, { unit: 'pcs', purchase_unit: null, per_purchase: 1 }), '4 pcs')
      assert.equal(perBuy(sh), 500); assert.equal(buyUnit(sh), 'bottle'); assert.equal(perBuy({ purchase_unit: null, per_purchase: 500 }), 1)
    })
    await t('units: conversion factor matches the database rule', () => {
      assert.equal(unitFactor('kg', 'g'), 1000); assert.equal(unitFactor('L', 'ml'), 1000); assert.equal(unitFactor('g', 'ml'), null)
      assert.equal(changeFactor({ unit: 'bottle' }, { unit: 'g', purchase_unit: 'bottle', per_purchase: 500 }), 500)
      assert.equal(changeFactor({ unit: 'g', purchase_unit: 'bottle', per_purchase: 500 }, { unit: 'bottle', purchase_unit: null, per_purchase: 1 }), 0.002)
      assert.equal(changeFactor({ unit: 'g', purchase_unit: 'bottle', per_purchase: 500 }, { unit: 'g', purchase_unit: 'bottle', per_purchase: 450 }), 1)
      assert.equal(changeFactor({ unit: 'pcs' }, { unit: 'box', purchase_unit: null, per_purchase: 1 }), null)
    })

    await t('permissions: actions need their page, and leave with it', () => {
      assert.deepEqual(togglePerm([], 'orders_refund', true).sort(), ['orders', 'orders_refund'])
      assert.deepEqual(togglePerm(['orders', 'orders_details', 'orders_refund', 'walkin'], 'orders', false).sort(), ['walkin'])
      assert.deepEqual(togglePerm(['orders', 'orders_refund'], 'orders_refund', false), ['orders'])
    })
    await t('permissions: owner can do all; a role only what it lists; older roles keep their access', () => {
      assert.equal(can({ isOwner: true }, 'orders_refund'), true)
      assert.equal(can({ role: 'cashier', permissions: ['walkin', 'orders'] }, 'orders_refund'), false)
      assert.equal(can({ role: 'cashier', permissions: ['walkin', 'orders'] }, 'orders'), true)
      assert.equal(can({ role: 'manager', permissions: null }, 'orders_refund'), true)
      assert.equal(can({ role: 'cashier', permissions: null }, 'orders_refund'), false)
      const cashier = ROLE_TEMPLATES.find((r) => r.name === 'Cashier')!
      assert.ok(!cashier.permissions.includes('orders_refund') && cashier.permissions.includes('walkin'))
      assert.equal(new Set(ALL_PERMS.map((p) => p.key)).size, ALL_PERMS.length)
    })

    // ── 23 Dec: purchase orders, pagination, services per staff member ──
    await t('purchase orders: progress, remaining and numbers', () => {
      const p = receiveProgress([{ quantity: 8, received: 5 }, { quantity: 50, received: 50 }, { quantity: 2, received: 3 }])
      assert.deepEqual(p, { ordered: 60, received: 57, outstanding: 3, pct: 88 })
      assert.equal(remaining({ quantity: 8, received: 5 }), 3)
      assert.equal(remaining({ quantity: 2, received: 3 }), 0)
      assert.equal(poNumber(7), 'PO-0007')
      assert.equal(grnNumber(12), 'GRN-0012')
      assert.equal(grnNumber(null), null)
    })
    await t('purchase orders: a delivery skips lines left at 0, flags more than ordered, needs a cost', () => {
      const order = [{ id: 'a', name: 'Shampoo', quantity: 8, received: 5 }, { id: 'b', name: 'Files', quantity: 50, received: 0 }]
      const ok = validateReceipt([{ po_line_id: 'a', quantity: '3', unit_cost: '22', expiry_date: '' }, { po_line_id: 'b', quantity: '0', unit_cost: '0.5', expiry_date: '' }], order)
      assert.ok(!('error' in ok))
      if (!('error' in ok)) { assert.equal(ok.lines.length, 1); assert.deepEqual(ok.over, []); assert.equal(ok.total, 66) }
      const over = validateReceipt([{ po_line_id: 'a', quantity: '4', unit_cost: '20', expiry_date: '' }], order)
      assert.ok(!('error' in over) && over.over[0] === 'Shampoo')
      assert.ok('error' in validateReceipt([{ po_line_id: 'a', quantity: '0', unit_cost: '20', expiry_date: '' }], order))
      assert.ok('error' in validateReceipt([{ po_line_id: 'a', quantity: '-1', unit_cost: '20', expiry_date: '' }], order))
      assert.ok('error' in validateReceipt([{ po_line_id: 'a', quantity: '1', unit_cost: '', expiry_date: '' }], order))
      assert.ok('error' in validateReceipt([{ po_line_id: 'zz', quantity: '1', unit_cost: '1', expiry_date: '' }], order))
    })
    await t('purchase orders: order lines need a product once each and a quantity', () => {
      const v = validatePOLines([{ item_id: 'x', quantity: '6', unit_cost: '20' }, { item_id: '', quantity: '', unit_cost: '' }])
      assert.ok(!('error' in v) && v.lines.length === 1 && v.total === 120)
      assert.ok('error' in validatePOLines([{ item_id: 'x', quantity: '1', unit_cost: '' }, { item_id: 'x', quantity: '2', unit_cost: '' }]))
      assert.ok('error' in validatePOLines([{ item_id: 'x', quantity: '0', unit_cost: '1' }]))
      assert.ok('error' in validatePOLines([]))
      assert.match(poError('ERROR: OVER_RECEIPT'), /More than was ordered/)
      assert.match(poError('Could not find the function public.po_save'), /23 Dec database update/)
    })
    await t('purchase orders: the WhatsApp/email text lists lines, totals, price changes and the link', () => {
      const salon = { name: 'Glow', logo: null, address: '1 High St', phone: null, email: null, location: null, currency: 'USD', locale: 'en-US' }
      const po: PODoc = { kind: 'po', number: 'PO-0001', status: 'sent', order_date: '2026-12-20', expected_on: '2026-12-23', notes: 'Before 10am', total: 185, sent_at: null, close_reason: null,
        salon, supplier: { name: 'Glow Supplies' }, lines: [{ name: 'Shampoo', unit: 'bottle', quantity: 8, unit_cost: 20, received: 0, total: 160 }] }
      const money = (n: number) => `$${n.toFixed(2)}`
      const t1 = docText(po, money, 'https://x/po/abc')
      assert.match(t1, /Purchase order PO-0001 from Glow/)
      assert.match(t1, /Shampoo — 8 bottle × \$20\.00 = \$160\.00/)
      assert.match(t1, /Needed by 2026-12-23/)
      assert.match(t1, /https:\/\/x\/po\/abc$/)
      const grn: GRNDoc = { kind: 'grn', number: 'GRN-0001', po_number: 'PO-0001', date: '2026-12-21', reference: 'INV-9', notes: null, total: 110, salon, supplier: { name: 'Glow Supplies' },
        lines: [{ name: 'Shampoo', unit: 'bottle', quantity: 5, unit_cost: 22, expiry_date: null, ordered: 8, ordered_cost: 20, received_total: 5, total: 110 }] }
      const t2 = docText(grn, money)
      assert.match(t2, /received 5 bottle \(ordered 8\) × \$22\.00 \(ordered at \$20\.00\)/)
      assert.match(t2, /For order PO-0001 · Your ref INV-9/)
    })
    await t('pagination: pages, slices, labels and page numbers', () => {
      assert.equal(clampPage(9, 45, 20), 3)
      assert.equal(clampPage(0, 45, 20), 1)
      assert.equal(clampPage(2, 0, 20), 1)
      assert.deepEqual(pageSlice([1, 2, 3, 4, 5], 2, 2), [3, 4])
      assert.deepEqual(pageSlice([1, 2, 3, 4, 5], 9, 2), [5])
      assert.equal(rangeLabel(2, 20, 135), '21–40 of 135')
      assert.equal(rangeLabel(1, 20, 0), '0 results')
      assert.deepEqual(pageNumbers(1, 5), [1, 2, 3, 4, 5])
      assert.deepEqual(pageNumbers(6, 20), [1, '…', 5, 6, 7, '…', 20])
      assert.deepEqual(pageNumbers(1, 20), [1, 2, 3, 4, '…', 20])
      assert.deepEqual(pageNumbers(20, 20), [1, '…', 17, 18, 19, 20])
    })
    await t('services per staff member: who does what, and a booking split between people', () => {
      const maya = { id: 'm', name: 'Maya', all_services: false }, jo = { id: 'j', name: 'Jo' }
      const assigned = { m: ['cut', 'blow'] }
      assert.equal(staffDoes(maya, 'cut', assigned), true)
      assert.equal(staffDoes(maya, 'facial', assigned), false)
      assert.equal(staffDoes(jo, 'facial', assigned), true)
      assert.equal(staffDoesAll(maya, ['cut', 'blow'], assigned), true)
      assert.equal(firstMissing(maya, ['cut', 'facial', 'wax'], assigned), 'facial')
      const who: Record<string, string> = { cut: 'm', blow: 'm', facial: 'p' }
      const dur: Record<string, number> = { cut: 60, blow: 30, facial: 75 }
      assert.deepEqual(planBlocks(['cut', 'blow', 'facial'], (s) => who[s], (s) => dur[s]), [
        { staffId: 'm', serviceIds: ['cut', 'blow'], offset: 0, duration: 90 },
        { staffId: 'p', serviceIds: ['facial'], offset: 90, duration: 75 },
      ])
      assert.equal(addMinutes('10:30', 75), '11:45')
      assert.equal(addMinutes('23:30', 90), '23:59')
      assert.match(eligibilityError('STAFF_NOT_ELIGIBLE', 'Maya doesn’t do Facial') ?? '', /^Maya doesn’t do Facial\. Choose someone/)
      assert.equal(eligibilityError('other'), null)
    })
    await t('operating hours: overnight, two sessions, closed days', () => {
      const day = (p: Partial<DayHours>): DayHours => ({ weekday: 1, open: true, opens: '11:00', closes: '03:00', split: false, opens2: '17:00', closes2: '23:00', ...p })
      assert.deepEqual(sessionsOf(day({})), [{ s: 660, e: 1620 }])                                  // 11 am → 3 am next day
      assert.deepEqual(sessionsOf(day({ closes: '23:00' })), [{ s: 660, e: 1380 }])
      assert.deepEqual(sessionsOf(day({ closes: '15:00', split: true, opens2: '17:00', closes2: '02:00' })), [{ s: 660, e: 900 }, { s: 1020, e: 1560 }])
      assert.deepEqual(sessionsOf(day({ closes: '23:00', split: true, opens2: '00:30', closes2: '03:00' })), [{ s: 660, e: 1380 }, { s: 1470, e: 1620 }])
      assert.deepEqual(sessionsOf(day({ open: false })), [])
      assert.equal(dayProblem(day({ closes: '11:00' })), 'Opening and closing times can’t be the same')
      assert.match(dayProblem(day({ closes: '15:00', split: true, opens2: '14:00', closes2: '20:00' })) ?? '', /longer than 24 hours|after the first half/)
      assert.equal(dayProblem(day({ closes: '15:00', split: true, opens2: '17:00', closes2: '02:00' })), null)
      assert.equal(sessionsLabel(sessionsOf(day({}))), '11:00 AM – 3:00 AM (next day)')
      assert.equal(openLength(sessionsOf(day({}))), '16 h')
      // Tuesday on the calendar: Monday's after-midnight part, then Tuesday's own hours
      assert.deepEqual(calendarWindows(sessionsOf(day({ closes: '23:00' })), sessionsOf(day({}))), [{ start: 0, end: 180 }, { start: 660, end: 1380 }])
      assert.equal(sameEveryDay([day({}), day({ weekday: 2 }), day({ weekday: 3, open: false, closes: '20:00' })]), true)
      assert.equal(sameEveryDay([day({}), day({ weekday: 2, closes: '01:00' })]), false)
    })
    await t('walk-in queue: waits, names on show, links and board groups', () => {
      assert.equal(formatWait(0), 'Now')
      assert.equal(formatWait(2), 'Now')
      assert.equal(formatWait(7), 'about 10 min')
      assert.equal(formatWait(3), 'about 5 min')
      assert.equal(formatWait(60), 'about 1 h')
      assert.equal(formatWait(72), 'about 1 h 15 min')
      assert.equal(formatWait(null), 'Not today')
      assert.equal(minutesToTime(875), '2:35 pm')
      assert.equal(minutesToTime(30), '12:30 am')
      assert.equal(minutesToTime(875, '24h'), '14:35')
      assert.equal(shortName('  Ali  Raza Khan '), 'Ali K.')
      assert.equal(shortName('Hina'), 'Hina')
      assert.equal(maskPhone('+92 300 123-4567'), '•••• 4567')
      assert.match(queueErrorMessage('ERROR: ALREADY_IN_QUEUE'), /already in today/)
      assert.match(queueErrorMessage('permission denied for function queue_board'), /permission/)
      assert.equal(queueErrorMessage('weird'), 'Something went wrong. Please try again.')
      assert.equal(doesAll(null, ['a']), true)
      assert.equal(doesAll(['a'], ['a', 'b']), false)
      assert.equal(trackUrl('https://x.com/', 'tok'), 'https://x.com/q/tok')
      assert.equal(checkinUrl('https://x.com', 'glow', 'gulberg', true), 'https://x.com/book/glow/gulberg?kiosk=1')
      assert.equal(checkinUrl('https://x.com', 'glow', null), 'https://x.com/book/glow/main')
      assert.equal(whereLabel('Chair 3', 'Maya'), 'Chair 3 · Maya')
      assert.equal(whereLabel(null, 'Maya'), 'Maya')
      assert.equal(displayUrl('https://x.com/', 'tok'), 'https://x.com/display/tok')
      assert.equal(pct(7, 20), '35%')
      assert.equal(pct(1, 0), '—')
      assert.equal(formatMinutes(12.4), '12 min')
      assert.equal(formatMinutes(75), '1 h 15 min')
      assert.equal(formatMinutes(120), '2 h')
      assert.equal(formatMinutes(null), '—')
      const tk = (id: string, status: BoardTicket['status'], extra: Partial<BoardTicket> = {}) => ({ id, status, appointment_id: null, paid: false, ...extra }) as BoardTicket
      const g = groupTickets([tk('1', 'waiting'), tk('2', 'called'), tk('3', 'in_service'), tk('4', 'done', { appointment_id: 'a' }), tk('5', 'done', { appointment_id: 'b', paid: true }), tk('6', 'no_show')])
      assert.deepEqual([g.waiting, g.called, g.serving, g.toPay, g.finished].map((x) => x.map((t) => t.id).join()), ['1', '2', '3', '4', '5,6'])
    })
    await t('online booking: who is offered for a service at a location, and plan times', () => {
      const p = { id: 'a', name: 'A', title: null, services: ['cut'], branch_ids: ['b1'] }
      assert.equal(staffDoesOnline(p, 'cut', 'b1'), true)
      assert.equal(staffDoesOnline(p, 'cut', 'b2'), false)
      assert.equal(staffDoesOnline(p, 'wax', 'b1'), false)
      assert.equal(staffDoesOnline({ id: 'b', name: 'B', title: null }, 'wax', null), true)
      assert.equal(addTime('10:00', 75), '11:15')
      assert.equal(bookingErrorMessage('POLICY_REQUIRED'), 'Please accept the booking policy to continue.')
    })

  console.log('salon time zone days')
  await t('a Karachi day starts at 19:00 UTC the day before', () => {
    assert.equal(cal.zoneDayStart('2026-12-24', 'Asia/Karachi'), '2026-12-23T19:00:00.000Z')
    assert.deepEqual(cal.zoneDayRange('2026-12-24', '2026-12-24', 'Asia/Karachi'), { from: '2026-12-23T19:00:00.000Z', to: '2026-12-24T18:59:59.999Z' })
  })
  await t('a sale at 00:30 Karachi time belongs to that Karachi day', () => {
    const p = cal.zoneParts('2026-12-23T19:30:00Z', 'Asia/Karachi')
    assert.equal(p.date, '2026-12-24'); assert.equal(p.hour, 0); assert.equal(p.weekday, 4)
  })
  await t('day bounds follow clock changes (New York, DST start)', () => {
    assert.equal(cal.zoneDayStart('2026-03-08', 'America/New_York'), '2026-03-08T05:00:00.000Z')
    assert.equal(cal.zoneDayStart('2026-03-09', 'America/New_York'), '2026-03-09T04:00:00.000Z')
    assert.equal(cal.zoneDayStart('2026-12-24', 'UTC'), '2026-12-24T00:00:00.000Z')
  })

  console.log('attendance & payroll')
  const AP = await import('../lib/ap')
  const P = await import('../lib/permissions')
  await t('permissions: attendance and payroll are separate, each action its own', () => {
    assert.deepEqual(togglePerm([], 'attendance_mark', true).sort(), ['attendance', 'attendance_mark'])
    assert.deepEqual(togglePerm([], 'payroll_pay', true).sort(), ['payroll', 'payroll_pay'])
    assert.deepEqual(togglePerm(['attendance', 'attendance_mark', 'payroll'], 'attendance', false), ['payroll'])
    // the module page never brings its actions
    assert.equal(can({ role: 'receptionist', permissions: ['payroll'] }, 'payroll_approve'), false)
    assert.equal(can({ role: 'receptionist', permissions: ['attendance', 'attendance_mark'] }, 'payroll'), false)
    // older managers keep attendance, never payroll
    assert.equal(can({ role: 'manager', permissions: null }, 'attendance_edit'), true)
    for (const k of P.PAYROLL_KEYS) assert.equal(can({ role: 'manager', permissions: null }, k), false, k)
    const bm = ROLE_TEMPLATES.find((r) => r.name === 'Branch manager')!
    assert.ok(bm.permissions.includes('attendance_approve') && !bm.permissions.some((k) => P.PAYROLL_KEYS.includes(k)))
    const po = ROLE_TEMPLATES.find((r) => r.name === 'Payroll officer')!
    assert.ok(po.permissions.includes('payroll_generate') && !po.permissions.includes('payroll_approve') && !po.permissions.includes('payroll_pay'))
    for (const k of P.PAYROLL_KEYS) assert.ok(P.PERM_LABEL[k], k)
    assert.equal(P.OWNER_ONLY.includes('Payroll'), false)
  })
  await t('time formatting', () => {
    assert.equal(AP.hm(485), '8h 05m'); assert.equal(AP.hm(0), '0h'); assert.equal(AP.hm(120), '2h')
    assert.equal(AP.clockLabel(600), '10:00 AM'); assert.equal(AP.clockLabel(1080), '6:00 PM'); assert.equal(AP.clockLabel(1500), '1:00 AM'); assert.equal(AP.clockLabel(0), '12:00 AM')
    assert.equal(AP.periodLabel('2026-12-01', '2026-12-31'), 'December 2026')
    assert.equal(AP.periodLabel('2026-12-14', '2026-12-20'), '14–20 Dec 2026')
    assert.equal(AP.periodLabel('2026-12-28', '2027-01-03'), '28 Dec 2026 – 3 Jan 2027')
    assert.equal(AP.periodLabel('2026-12-01', '2026-12-15'), '1–15 Dec 2026')
  })
  await t('a local time becomes the right moment (Karachi, New York with DST)', () => {
    assert.equal(AP.zonedIso('2026-12-22', '10:00', 'Asia/Karachi'), '2026-12-22T05:00:00.000Z')
    assert.equal(AP.zonedIso('2026-07-01', '09:30', 'America/New_York'), '2026-07-01T13:30:00.000Z')
    assert.equal(AP.zonedIso('2026-01-15', '09:30', 'America/New_York'), '2026-01-15T14:30:00.000Z')
    assert.equal(AP.zonedHm('2026-12-22T05:00:00Z', 'Asia/Karachi'), '10:00')
  })
  await t('database errors become plain sentences', () => {
    assert.match(AP.apError({ message: 'BRANCH_NOT_ALLOWED' }), /location/)
    assert.match(AP.apError({ message: 'NOT_ALLOWED' }), /permission/)
    assert.match(AP.apError({ message: 'NEGATIVE_PAY', details: 'Mona' }), /Mona/)
    assert.match(AP.apError({ message: 'WRONG_DAY', details: '2026-12-06' }), /2026-12-06/)
    assert.equal(AP.apError({ message: 'something else' }), 'something else')
  })
  await t('payslip rows: only what applies, deductions shown apart', () => {
    const base = { pay_type: 'monthly', base_pay: 28129.63, attendance_deduction: 2870.37, overtime_pay: 0, service_commission: 0, product_commission: 0, commission_clawback: 0,
      target_bonus: 0, bonuses: 1000, allowances: 0, deductions: 300, advances: 5000 } as unknown as import('../lib/ap').PayItem
    const rows = AP.earningsRows(base)
    assert.deepEqual(rows.map((r) => r.label), ['Salary', 'Absence and leave deductions', 'Bonuses'])
    assert.equal(Math.round(rows[0].amount * 100) / 100, 31000)
    assert.deepEqual(AP.deductionRows(base).map((r) => r.amount), [300, 5000])
    const comm = { ...base, pay_type: 'commission', base_pay: 0, attendance_deduction: 0, service_commission: 556, commission_clawback: -400, bonuses: 0, deductions: 0, advances: 0 } as import('../lib/ap').PayItem
    assert.deepEqual(AP.earningsRows(comm).map((r) => r.label), ['Service commission', 'Commission on refunded sales'])
  })

  // ── consultation and consent forms ──
  await t('every starter form is complete and can be saved once services are chosen', () => {
    for (const s of FM.STARTERS) {
      const t2 = { ...s, service_ids: ['x'] }
      assert.equal(FM.templateProblem(t2), null, s.name)
      assert.equal(FM.templateProblem({ ...t2, service_ids: [] }), 'Choose the services that need this form')
      assert.equal(new Set(s.fields.map((f) => f.id)).size, s.fields.length)
      assert.ok(s.fields.some((f) => f.alert) && s.fields.length <= FM.MAX_FIELDS)
    }
  })
  await t('forms: what stops a form being saved', () => {
    const base = { name: 'A', fields: [] as FM.FormField[], consent_text: 'I agree', applies: 'manual' as const, service_ids: [], repeat_rule: 'once' as const, valid_months: null }
    assert.equal(FM.templateProblem(base), null)
    assert.match(FM.templateProblem({ ...base, name: ' ' })!, /name/)
    assert.match(FM.templateProblem({ ...base, consent_text: ' ' })!, /question or the text/)
    assert.match(FM.templateProblem({ ...base, fields: [{ id: 'a', type: 'single', label: 'Skin', options: [' '] }] })!, /Skin/)
    assert.match(FM.templateProblem({ ...base, fields: [{ id: 'a', type: 'text', label: '' }] })!, /question 1/)
    assert.match(FM.templateProblem({ ...base, repeat_rule: 'months', valid_months: 0 })!, /months/)
  })
  await t('forms: required answers and how answers read', () => {
    const f: FM.FormField[] = [{ id: 'h', type: 'heading', label: 'H', required: true }, { id: 'a', type: 'yes_no', label: 'A', required: true }, { id: 'b', type: 'multi', label: 'B', required: true, options: ['x', 'y'] },
      { id: 'c', type: 'text', label: 'C', required: true }, { id: 'd', type: 'date', label: 'D' }]
    assert.deepEqual(FM.missingAnswers(f, {}), ['a', 'b', 'c'])
    assert.deepEqual(FM.missingAnswers(f, { a: { yes: false }, b: [], c: '  ' }), ['b', 'c'])
    assert.deepEqual(FM.missingAnswers(f, { a: { yes: false }, b: ['x'], c: 'ok' }), [])
    assert.equal(FM.answerText(f[1], { yes: true, details: 'PPD' }), 'Yes: PPD')
    assert.equal(FM.answerText(f[1], { yes: false }), 'No')
    assert.equal(FM.answerText(f[1], undefined), '—')
    assert.equal(FM.answerText(f[2], ['x', 'y']), 'x, y')
    assert.equal(FM.answerText(f[4], '2026-05-01', () => '1 May 2026'), '1 May 2026')
  })
  await t('forms: wording, and messages that say nothing about health', () => {
    assert.equal(FM.appliesText({ applies: 'services', service_ids: ['1', '2', '3', '4'] }, { 1: 'a', 2: 'b', 3: 'c', 4: 'd' }), 'a, b and 2 more')
    assert.equal(FM.repeatText({ repeat_rule: 'months', valid_months: 12 }), 'Once a year')
    assert.equal(FM.formErrorCode('FORM_NOT_FOUND'), 'FORM_NOT_FOUND')
    assert.equal(FM.formErrorCode('NOT_FOUND'), 'NOT_FOUND')
    assert.match(FM.formError('Could not find the function public.forms_list in the schema cache'), /database update/)
    assert.equal(FM.formMessage('Glow', 'Sara', 'Colour', 'https://x/form/1'), 'Hi Sara, please fill in “Colour” before your visit to Glow. It takes a couple of minutes: https://x/form/1')
  })
  await t('forms permission: on for new branch managers and stylists, never for cashiers', () => {
    const p = (n: string) => ROLE_TEMPLATES.find((r) => r.name === n)!.permissions
    assert.ok(p('Branch manager').includes('forms_manage') && p('Stylist').includes('forms') && !p('Stylist').includes('forms_manage'))
    assert.ok(!p('Cashier').includes('forms') && !p('Receptionist').includes('forms'))
    assert.deepEqual(togglePerm([], 'forms_manage', true).sort(), ['forms', 'forms_manage'])
    assert.deepEqual(togglePerm(['forms', 'forms_manage'], 'forms', false), [])
  })

  // ── email campaigns ──
  const person = (over: Partial<CP.CampaignPerson> = {}): CP.CampaignPerson => ({ key: '7911000001', name: 'Sara Khan', phone: '07911000001', email: 'sara@x.co', birthday: null, first_visit: '2026-01-01', last_visit: '2026-10-01', visits: 4, spend: 100,
    avg_ticket: 25, avg_gap_days: 30, no_shows: 0, upcoming: 0, service_ids: [], membership: null, package: null, consent: 'yes', emailable: true, last_campaign: null, ...over })
  await t('campaigns: only clients who agreed, unless the owner includes those never asked; never a no', () => {
    const people = [person(), person({ key: '2', email: 'b@x.co', consent: null }), person({ key: '3', email: 'c@x.co', consent: 'no' }), person({ key: '4', email: null, emailable: false }), person({ key: '5', email: ' SARA@x.co' })]
    const strict = CP.audienceCount(people, { segment: 'all' }, '2026-12-31', 'opted_in')
    assert.deepEqual([strict.group, strict.list.length, strict.noEmail, strict.saidNo, strict.notAsked], [5, 1, 1, 1, 1])
    assert.deepEqual(CP.audienceCount(people, {}, '2026-12-31', 'not_opted_out').list.map((p) => p.key), ['7911000001', '2'])
  })
  await t('campaigns: groups follow the Clients page, narrowed by service', () => {
    const people = [person({ service_ids: ['cut'] }), person({ key: '2', email: 'b@x.co', last_visit: '2026-12-20', service_ids: ['cut'] }), person({ key: '3', email: 'c@x.co', service_ids: [] })]
    assert.deepEqual(CP.inAudience(people, { segment: 'lapsed' }, '2026-12-31').map((p) => p.key), ['7911000001', '3'])
    assert.deepEqual(CP.inAudience(people, { segment: 'lapsed', service_id: 'cut' }, '2026-12-31').map((p) => p.key), ['7911000001'])
  })
  await t('campaigns: birthdays across the new year, leap days, and up to two days late', () => {
    assert.equal(CP.birthdayDue('1990-01-02', '2026-12-30', 3), '2027-01-02')
    assert.equal(CP.birthdayDue('1990-01-02', '2027-01-01', 3), '2027-01-02')
    assert.equal(CP.birthdayDue('1990-01-02', '2027-01-02', 3), null)
    assert.equal(CP.birthdayDue('1990-01-02', '2026-12-29', 3), null)
    assert.equal(CP.birthdayDue('1990-12-31', '2027-01-01', 0), '2026-12-31')
    assert.equal(CP.birthdayDue('1992-02-29', '2027-02-28', 0), '2027-02-28')
    assert.equal(CP.birthdayDue('1992-02-29', '2028-02-29', 0), '2028-02-29')
    assert.equal(CP.birthdayDue('20262-01-01', '2026-01-01', 0), null)
    const base = { id: 'c', kind: 'birthday' as const, audience: {}, days_before: 3, inactive_days: 60, rule: 'opted_in' as const }
    const a = CP.peopleFor({ ...base, today: '2026-12-30' }, [person({ birthday: '1990-01-02' })]), b = CP.peopleFor({ ...base, today: '2027-01-01' }, [person({ birthday: '1990-01-02' })])
    assert.equal(a[0].dedupe, 'b:7911000001:2027')
    assert.equal(a[0].dedupe, b[0].dedupe)   // the late run can't send a second one
  })
  await t('campaigns: win-back once per gap, not years later, not when booked or just emailed', () => {
    const due = (over: Partial<CP.CampaignPerson>) => CP.winBackDue(person(over), '2026-12-31', 60)
    assert.equal(due({ last_visit: '2026-11-01' }), true)      // 60 days
    assert.equal(due({ last_visit: '2026-11-02' }), false)     // 59
    assert.equal(due({ last_visit: '2026-10-02' }), false)     // 90: outside the window
    assert.equal(due({ last_visit: '2026-11-01', upcoming: 1 }), false)
    assert.equal(due({ last_visit: '2026-11-01', last_campaign: '2026-12-28T10:00:00Z' }), false)
    assert.equal(due({ last_visit: null }), false)
  })
  await t('campaign email: names filled in, unsafe text escaped, unsubscribe and address always there', () => {
    const base = { subject: 'Hi {first_name}', body: 'Hello {First_Name} <b>x</b>\n\nSee https://glow.co/a?b=1&c=2.', book_button: true, name: 'Sara Khan', salon_name: 'Glow & Co', salon_logo: null, salon_address: '1 High St', salon_phone: null, booking_slug: 'glow',
      unsubscribe_url: 'https://s.co/unsubscribe/offers/t', site: 'https://s.co' }
    const m = CP.buildCampaignEmail(base)
    assert.equal(m.subject, 'Hi Sara')
    assert.ok(m.html.includes('&lt;b&gt;x&lt;/b&gt;') && !m.html.includes('<b>x</b>'))
    assert.ok(m.html.includes('href="https://glow.co/a?b=1&amp;c=2"'))
    for (const x of [m.html, m.text]) assert.ok(x.includes('https://s.co/unsubscribe/offers/t') && x.includes('1 High St') && x.includes('https://s.co/book/glow'))
    assert.ok(!CP.buildCampaignEmail({ ...base, booking_slug: null }).html.includes('Book now'))
    assert.equal(CP.fillIn('Hi {first_name}', { name: null, salon: 'x' }), 'Hi there')
    assert.equal(CP.fillIn('{first_name}', { name: '$& $1', salon: 'x' }), '$&')
  })
  await t('campaigns: what stops one being saved', () => {
    for (const k of ['birthday', 'win_back'] as const) assert.equal(CP.draftProblem(CP.STARTER[k]), null)
    assert.match(CP.draftProblem(CP.STARTER.broadcast)!, /subject/)
    assert.match(CP.draftProblem({ ...CP.STARTER.birthday, body: 'Hi {name}' })!, /\{name\}/)
    assert.match(CP.draftProblem({ ...CP.STARTER.win_back, inactive_days: 5 })!, /14/)
    assert.ok(!ROLE_TEMPLATES.some((r) => r.permissions.includes('campaigns')) && !can({ role: 'manager' }, 'campaigns'))
  })

  const due = (o: Partial<TX.DueText> = {}): TX.DueText => ({ id: 'i', phone: '07911 123456', channel: 'sms', client_name: 'Sara Khan', date: '2027-01-02', time: '14:30', token: '11111111-1111-4111-8111-111111111111', salon: 'Glow Studio', country: 'GB', locale: 'en-GB', time_format: '24h', ...o })
  await t('texts: numbers become international, and never guessed without a country', () => {
    const n = TX.internationalDigits
    for (const p of ['07911 123456', '+44 7911 123456', '0044 7911 123456', '447911123456', '+44 (0)7911 123456']) assert.equal(n(p, 'GB'), '447911123456', p)
    assert.equal(n('0300 1234567', 'PK'), '923001234567')
    assert.equal(n('(415) 555-0100', 'US'), '14155550100')
    assert.equal(n('050 123 4567', 'AE'), '971501234567')
    assert.equal(n('+971 50 123 4567', 'GB'), '971501234567')
    assert.equal(n('07911 123456', null), null)
    assert.equal(n('07911 123456', 'ZZ'), null)
    assert.equal(n('12', 'GB'), null)
    assert.equal(TX.smsAllowed('447911123456', 'GB'), true)
    assert.equal(TX.smsAllowed('971501234567', 'GB'), false)
    assert.equal(TX.smsAllowed('447911123456', null), false)
  })
  await t('texts: an SMS fits in one part, whatever the salon’s language settings', () => {
    const b = TX.smsBody(due(), 'https://snip-force.com')
    assert.equal(b, 'Glow Studio: see you Sat 2 Jan 14:30. Change or cancel: https://snip-force.com/my-booking/11111111-1111-4111-8111-111111111111 STOP to opt out')
    for (const locale of ['en-US', 'en-GB', 'en-AE', 'not a locale!', null]) {
      const x = TX.smsBody(due({ locale, time_format: '12h', salon: 'Sara’s\nHair' }), 'https://snip-force.com')
      assert.ok(x.length <= 160 && /^[\x20-\x7e]+$/.test(x), x)
    }
    const v = TX.whatsappVariables(due({ client_name: null, salon: '  ' }))
    assert.ok(Object.values(v).every((x) => x.trim() && !/\n/.test(x)))
  })
  await t('texts: Twilio’s signature matches its published example, and nothing else passes', () => {
    const url = 'https://mycompany.com/myapp.php?foo=1&bar=2'
    const p = { CallSid: 'CA1234567890ABCDE', Caller: '+14158675309', Digits: '1234', From: '+14158675309', To: '+18005551212' }
    assert.equal(TX.twilioSignature('12345', url, p), 'RSOYDt4T1cUTdK1PDd93/VVr8B8=')
    assert.ok(TX.twilioSignatureOk('12345', url, p, 'RSOYDt4T1cUTdK1PDd93/VVr8B8='))
    assert.ok(!TX.twilioSignatureOk('12345', url, { ...p, Digits: '9' }, 'RSOYDt4T1cUTdK1PDd93/VVr8B8='))
    assert.ok(!TX.twilioSignatureOk('12345', url, p, null))
  })
  await t('texts: STOP only when it is the whole reply', () => {
    for (const w of ['STOP', 'stop ', 'Stop.', 'unsubscribe', 'توقف']) assert.equal(TX.optKeyword(w), 'stop')
    assert.equal(TX.optKeyword('Start'), 'start')
    for (const w of ['please don’t stop', '', null, 'yes']) assert.equal(TX.optKeyword(w), null)
    assert.equal(TX.textStatus('queued'), null)
    assert.equal(textProblem('21610'), 'The client replied STOP to texts')
  })

  await t('languages: every phrase clients see is in every language, with the same blanks', () => {
    const keys = new Set<string>(Object.values(BOOKING_ERRORS))
    for (const f of I18N.CLIENT_FILES) {
      const src = fs.readFileSync(f, 'utf8')
      for (const m of src.matchAll(/\b(?:t\(|boldLine\(L, )'((?:[^'\\]|\\.)*)'/g)) keys.add(m[1])
      for (const m of src.matchAll(/^\s+[A-Z_]{4,}: '([^']+)',$/gm)) keys.add(m[1])       // error lists
      // text left outside t(): a word straight after a tag
      const loose = [...src.matchAll(/>\s*([A-Z][a-z]+(?: [a-z’]+)+)[^<>{}=;()]*</g)].map((m) => m[1]).filter((w) => !/^Open (appointments|payments)$/.test(w))   // those are in the salon's own emails
      assert.deepEqual(loose, [], f)
    }
    for (const c of ['FORM_NOT_FOUND', 'FORM_CHANGED', 'ALREADY_SIGNED', 'ANSWER_REQUIRED', 'INVALID_ANSWERS', 'NAME_REQUIRED', 'SIGNATURE_REQUIRED', 'INVALID_SIGNATURE', '']) keys.add(FM.formError(c))
    for (const v of fs.readFileSync('app/my/[slug]/ClientApp.tsx', 'utf8').match(/const WALLET[^\n]*/)![0].matchAll(/: '([^']+)'/g)) keys.add(v[1])
    assert.ok(keys.size > 300, String(keys.size))
    const blanks = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join()
    const all = Object.keys(WORDS.ar)
    for (const [lang, words] of Object.entries(WORDS)) {
      if (lang === 'en') continue
      assert.deepEqual([...keys].filter((k) => !words[k]), [], lang)
      assert.deepEqual(Object.keys(words), all, lang)
      for (const [en, w] of Object.entries(words)) { assert.equal(blanks(w), blanks(en), `${lang}: ${en}`); assert.ok(w.trim() && !/[<>]/.test(w), en) }
      // a phrase left in English by mistake: these are the only long ones allowed to look the same
      assert.deepEqual(Object.entries(words).filter(([en, w]) => en === w && en.length > 12).map(([en]) => en), [], lang)
    }
    for (const [en, ar] of Object.entries(WORDS.ar)) assert.ok(/[\u0600-\u06ff]/.test(ar), en)
  })
  await t('languages: visitors only download their own (no browser code imports them all)', () => {
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${d}/${e.name}`] : []))
    for (const f of ['app', 'components', 'hooks'].flatMap(walk)) {
      const src = fs.readFileSync(f, 'utf8')
      if (/^['"]use client['"]/.test(src)) assert.ok(!/client-words|lib\/client-lang/.test(src), f)
    }
  })
  await t('languages: emails to clients in their own language, with every name made safe', () => {
    const d = { client_name: 'Zoë <b>X</b>', client_email: 'a@b.co', appointment_date: '2027-01-04', appointment_time: '14:30:00', services: 'Cut', staff_name: 'Ana', branch_name: null, branch_address: null, salon_name: 'Haar & <i>Co</i>',
      salon_email: null, salon_phone: '+49 30 1234567', salon_address: 'Weg 1', locale: 'en-GB', time_format: '12h', booking_slug: 'haar', manage_token: 'tok', forms: [{ name: 'F' }] }
    const de = reminderEmail({ ...d, client_lang: 'de' })
    assert.equal(de.subject, 'Erinnerung: Ihr Termin bei Haar & <i>Co</i>, Montag, 4. Januar um 14:30 Uhr')
    assert.ok(de.html.includes('<strong>Haar &amp; &lt;i&gt;Co&lt;/i&gt;</strong>') && !de.html.includes('<b>X') && !de.html.includes('<i>Co') && de.html.includes('lang="de" dir="ltr"') && de.html.includes('/book/haar?lang=de'))
    assert.ok(!/\{\w+\}/.test(de.html), 'a blank was left open')
    assert.ok(confirmedEmail({ ...d, client_lang: 'ar' }).html.includes('lang="ar" dir="rtl"'))
    assert.equal(confirmedEmail({ ...d, client_lang: 'ar' }).html.split('\u2066+49 30 1234567\u2069').length, 3)   // digits kept in order, in both places
    assert.match(confirmedEmail({ ...d, client_lang: null, locale: 'fr-FR' }).subject, /^Confirmé : votre rendez-vous/)          // no choice known: the salon's language
    assert.match(confirmedEmail({ ...d, client_lang: 'xx', locale: 'tr-TR' }).subject, /^Confirmed: .*Monday 4 January at 2:30 PM$/) // one we don't have: English
  })
  await t('client app: notifications are encrypted exactly as the standard says (RFC 8291 example)', () => {
    const b = (s: string) => Buffer.from(s, 'base64url')
    const out = encryptPush('When I grow up, I want to be a watermelon', { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' },
      { salt: b('DGv6ra1nlYgDCS1FRnbzlw'), privateKey: b('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw') })
    assert.equal(out.toString('base64url'), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN')
  })
  await t('client app: the sender’s signature can be checked by the push service', () => {
    const k = crypto.createECDH('prime256v1'); k.generateKeys()
    const h = vapidHeader('https://web.push.apple.com/abc', k.getPublicKey('base64url'), k.getPrivateKey('base64url'), 'mailto:a@b.co', 0)
    const [, head, body, sig] = h.match(/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=/)!
    const pub = k.getPublicKey(), key = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') } })
    assert.ok(crypto.verify('sha256', Buffer.from(`${head}.${body}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')))
    assert.deepEqual(JSON.parse(Buffer.from(body, 'base64url').toString()), { aud: 'https://web.push.apple.com', exp: 43200, sub: 'mailto:a@b.co' })
  })
  await t('client app: notifications can’t be pointed at other servers', () => {
    for (const u of ['https://fcm.googleapis.com/fcm/send/x', 'https://web.push.apple.com/x', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://db5p.notify.windows.com/w/?token=x']) assert.ok(APP.pushEndpointOk(u), u)
    for (const u of ['http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.co/x', 'https://evil.co/fcm.googleapis.com', 'https://169.254.169.254/x', 'https://fcm.googleapis.com:8080/x', 'https://a@fcm.googleapis.com/x', 'https://evilpush.apple.com/x', '', null, 5]) assert.ok(!APP.pushEndpointOk(u), String(u))
  })
  await t('client app: codes, tokens and links', () => {
    for (let i = 0; i < 200; i++) assert.match(APP.newCode(), /^\d{6}$/)
    const tok = APP.newToken(); assert.ok(APP.isToken(tok)); assert.ok(!APP.isToken(tok + 'x')); assert.ok(!APP.isToken(''))
    const h = APP.hashCode('glow', 'A@x.co ', '123 456', 's')
    assert.equal(h, APP.hashCode('glow', 'a@x.co', '123456', 's'))
    for (const other of [APP.hashCode('other', 'a@x.co', '123456', 's'), APP.hashCode('glow', 'b@x.co', '123456', 's'), APP.hashCode('glow', 'a@x.co', '123456', 't'), APP.hashCode('glow', 'a@x.co', '123457', 's')]) assert.notEqual(h, other)
    assert.equal(APP.cleanSlug(' Glow-1 '), 'glow-1'); for (const s of ['../x', 'a', 'a b', 'a;b', '-ab', '']) assert.equal(APP.cleanSlug(s), null)
    assert.equal(APP.againUrl('glow', { again: ['1', '2'], staff_id: '3', branch_id: null }), '/book/glow?services=1%2C2&staff=3')
    assert.equal(APP.deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'), 'iPhone'); assert.equal(APP.deviceName(null), 'Browser')
  })
  await t('client app: the code email, in the client’s language, safe with odd salon names', () => {
    const en = codeEmail('012345', '<b>Glow & Co</b>', null, 'en'); assert.equal(en.subject, '012345 is your code for <b>Glow & Co</b>')
    assert.ok(en.html.includes('012345') && en.html.includes('&lt;b&gt;Glow &amp; Co') && !en.html.includes('<b>Glow'))
    const ar = codeEmail('012345', 'Glow', null, 'ar'); assert.ok(ar.html.includes('dir="rtl"') && /رمز/.test(ar.subject))
  })
  await t('languages: counts, times and dates read naturally; English is unchanged', () => {
    const ar = serverText('ar'), en = serverText('en'), de = serverText('de'), fr = serverText('fr')
    assert.deepEqual([1, 2, 3, 10, 11, 45, 60, 90, 120, 125].map(ar.duration), ['دقيقة واحدة', 'دقيقتان', '3 دقائق', '10 دقائق', '11 دقيقة', '45 دقيقة', 'ساعة واحدة', 'ساعة واحدة و30 دقيقة', 'ساعتان', 'ساعتان و5 دقائق'])
    assert.deepEqual([1, 2, 5, 12].map(ar.services), ['خدمة واحدة', 'خدمتان', '5 خدمات', '12 خدمة'])
    assert.equal(ar.time('14:30', '12h'), '2:30 م'); assert.equal(ar.time('14:30', '24h'), '14:30')
    assert.match(ar.date('2027-01-02', 'ar-SA'), /2 يناير/)    // not the Hijri calendar, and ordinary digits
    assert.equal(en.date('2027-01-02', 'en-GB'), 'Saturday 2 January')
    assert.equal(en.duration(90), '1 hr 30 min'); assert.equal(en.services(2), '2 services'); assert.equal(en.t('with {name}', { name: '$& x' }), 'with $& x')
    assert.deepEqual([30, 60, 90].map(de.duration), ['30 Min.', '1 Std.', '1 Std. 30 Min.']); assert.deepEqual([1, 2].map(de.services), ['1 Leistung', '2 Leistungen'])
    assert.deepEqual([1, 24].map(fr.hours), ['1 heure', '24 heures']); assert.equal(fr.time('21:05', '12h'), '21:05')
    assert.deepEqual(['2027-01-01', '2027-01-11', '2027-01-21'].map((x) => fr.date(x, 'fr-FR')), ['vendredi 1er janvier', 'lundi 11 janvier', 'jeudi 21 janvier'])
    assert.equal(de.date('2027-01-04', 'de-AT'), 'Montag, 4. Jänner'); assert.equal(de.date('2027-01-04', 'en-AE'), 'Montag, 4. Januar')
    assert.equal(en.date('2027-01-04', 'de-DE'), 'Monday 4 January')   // English page of a German salon
    for (const l of Object.keys(WORDS) as I18N.ClientLang[]) { const x = serverText(l); assert.ok(x.duration(0) && x.minutes(5) && x.date('2027-01-04', 'en-US')) }
  })
  await t('languages: changing the salon’s language keeps its country', () => {
    assert.equal(I18N.withLang('nl-BE', 'BE', 'fr'), 'fr-BE'); assert.equal(I18N.withLang('de-CH', null, 'it'), 'it-CH'); assert.equal(I18N.withLang('en-AE', 'AE', 'de'), 'de-AE')
    assert.equal(I18N.withLang(null, null, 'en'), 'en-US'); assert.equal(I18N.withLang('en', 'XX', 'fr'), 'fr-FR'); assert.equal(I18N.withLang('da-DK', 'DK', 'en'), 'en-DK')
    for (const l of ['fr-BE', 'it-CH', 'de-AE', 'en-DK']) assert.ok(I18N.langOf(l) && new Intl.NumberFormat(l).format(1))
  })
  await t('languages: the client’s own choice wins, then the link, then the browser', () => {
    assert.equal(I18N.pickLang('en', 'ar', 'ar-AE'), 'en')
    assert.equal(I18N.pickLang(undefined, 'ar', 'en-GB'), 'ar')
    assert.equal(I18N.pickLang(undefined, undefined, 'ar-SA,ar;q=0.9,en;q=0.8'), 'ar')
    assert.equal(I18N.pickLang('xx', 'pt', 'en-US,ar;q=0.5'), 'en')
    assert.equal(I18N.pickLang(undefined, 'fr', 'en-US'), 'fr')
    assert.equal(I18N.pickLang(undefined, undefined, 'de-CH,de;q=0.9,en;q=0.8'), 'de')
    assert.equal(I18N.pickLang(undefined, undefined, 'pl-PL,pl;q=0.9,de;q=0.5,en;q=0.7'), 'en')   // the best one we have, by the browser's own order
    assert.equal(I18N.pickLang('constructor', '__proto__', 'x'.repeat(9000)), 'en')
    assert.equal(I18N.pickLang(null, null, null), 'en')
  })

  await t('visitor count: only the public website, never private links or what comes after "?"', () => {
    const s = 'https://snip-force.com'
    for (const p of ['/', '/product', '/features/online-booking', '/industries', '/industries/med-spas', '/demo', '/legal/privacy']) assert.equal(countedUrl(s + p), s + p)
    assert.equal(countedUrl(`${s}/demo?email=a@b.co#x`), `${s}/demo`)
    for (const p of ['/my-booking/abc', '/form/abc', '/r/abc', '/q/abc', '/book/glow', '/dashboard', '/clients/123', '/login', '/unsubscribe/offers/abc', '/features/a/b']) assert.equal(countedUrl(s + p), null, p)
    assert.equal(countedUrl('not a url'), null)
  })

  console.log('\nonline payments')
  await t('deposit: the amount shown is the amount charged (same rules as the database)', () => {
    const d = (o: Partial<DepositInfo> = {}): DepositInfo => ({ kind: 'percent', value: 25, refund_hours: 24, max: 100, minimum: 0.3, decimals: 2, ...o })
    assert.equal(depositFor(d(), 120), 30)
    assert.equal(depositFor(d({ value: 33 }), 9.99), 3.3)
    assert.equal(depositFor(d({ value: 100 }), 80), 80)
    assert.equal(depositFor(d({ value: 100 }), 500), 100)              // never above the salon's limit
    assert.equal(depositFor(d({ kind: 'fixed', value: 50 }), 40), 40)  // never above the price
    assert.equal(depositFor(d({ value: 1 }), 5), 0.3)                  // Stripe's smallest amount
    assert.equal(depositFor(d(), 0), 0)
    assert.equal(depositFor(d(), 0.2), 0)
    assert.equal(depositFor(d({ decimals: 0, minimum: 80, max: 20000, value: 20 }), 5503), 1101)
    assert.equal(depositFor(null, 100), 0)
  })
  await t('stripe: amounts in the smallest unit, for currencies with 0, 2 and 3 decimals', () => {
    assert.equal(ST.toMinor(19.99, 'GBP'), 1999)
    assert.equal(ST.toMinor(1.005 * 100, 'eur'), 10050)
    assert.equal(ST.toMinor(5000, 'JPY'), 5000)
    assert.equal(ST.toMinor(5, 'ISK'), 500)
    assert.equal(ST.toMinor(1.23, 'KWD'), 1230)
    for (const c of ['GBP', 'JPY', 'KWD', 'ISK', 'PKR']) assert.equal(ST.fromMinor(ST.toMinor(125, c), c), 125)
  })
  await t('stripe: nested values the way its API reads them', () => {
    assert.equal(decodeURIComponent(ST.formEncode({ mode: 'payment', a: { b: ['x', { c: 1 }] }, skip: undefined, none: null }).toString()), 'mode=payment&a[b][0]=x&a[b][1][c]=1')
  })
  await t('stripe: only its own, fresh, unchanged messages are read', () => {
    const now = 1_798_000_000, body = '{"id":"evt_1"}', secret = 'whsec_abc'
    const sig = (b: string, at: number, s = secret) => crypto.createHmac('sha256', s).update(`${at}.${b}`).digest('hex')
    assert.ok(ST.stripeSignatureOk(secret, body, `t=${now},v1=${sig(body, now)}`, now))
    assert.ok(ST.stripeSignatureOk(secret, body, `t=${now},v1=${'0'.repeat(64)},v1=${sig(body, now)},v0=x,destination=we_1`, now)) // two secrets while changing one
    assert.ok(!ST.stripeSignatureOk(secret, body + ' ', `t=${now},v1=${sig(body, now)}`, now))
    assert.ok(!ST.stripeSignatureOk(secret, body, `t=${now},v1=${sig(body, now, 'other')}`, now))
    assert.ok(!ST.stripeSignatureOk(secret, body, `t=${now - 301},v1=${sig(body, now - 301)}`, now))   // an old message sent again
    assert.ok(!ST.stripeSignatureOk(secret, body, `t=${now},v0=${sig(body, now)}`, now))
    assert.ok(!ST.stripeSignatureOk('', body, `t=${now},v1=${sig(body, now, '')}`, now))
    for (const h of [null, '', 't=,v1=', 'garbage', `t=${now}`]) assert.ok(!ST.stripeSignatureOk(secret, body, h, now))
  })
  await t('stripe: a salon name that is safe on a bank statement', () => {
    assert.equal(ST.statementSuffix('Glów & Co. *Beauty*'), 'Glow & Co. Bea')
    assert.equal(ST.statementSuffix('صالون'), undefined)
    assert.equal(ST.statementSuffix('123'), undefined)
    assert.ok(ST.isLiveKey('rk_live_x') && !ST.isLiveKey('rk_test_x'))
    assert.notEqual(ST.visitorHash('k', '1.2.3.4'), ST.visitorHash('k', '1.2.3.5'))
  })

  console.log('booking website')
  const biz = { name: 'Glow Studio', logo: null, phone: '0300 1234567', address: 'MM Alam Road' }
  await t('no design = the default (Modern) preset, salon name and phone filled in', () => {
    const s = BS.resolveSite(null, biz)
    assert.equal(s.preset, 'modern'); assert.equal(s.theme, 'light'); assert.equal(s.content.name, 'Glow Studio')
    assert.equal(s.contact.phone, '0300 1234567'); assert.equal(s.colors.primary, '#3c3591'); assert.equal(s.content.cta, 'Book now')
    assert.deepEqual(s.layout.sections.map((x) => x.key), ['booking', 'about', 'team', 'offers', 'gallery', 'contact'])
  })
  await t('preset → theme palette → own overrides', () => {
    const s = BS.resolveSite({ preset: 'luxury', theme: 'light', colors: { primary: '#AA0000' } }, biz)
    assert.equal(s.colors.background, BS.PRESETS.luxury.light.background); assert.equal(s.colors.primary, '#aa0000')
    assert.equal(s.colors.button, '#aa0000', 'button follows primary'); assert.equal(s.colors.buttonText, '#ffffff')
    assert.equal(s.typography.heading, 'cormorant-garamond')
  })
  await t('bad values fall back safely (colours, fonts, enums, numbers)', () => {
    const s = BS.resolveSite({ preset: 'nope' as BS.PresetKey, colors: { primary: 'red;x' }, typography: { heading: 'comic' as BS.FontKey }, style: { radius: 999, card: 'x' as BS.CardStyle } }, biz)
    assert.equal(s.preset, 'modern'); assert.equal(s.colors.primary, '#3c3591'); assert.equal(s.typography.heading, 'manrope')
    assert.equal(s.style.radius, 28); assert.equal(s.style.card, 'bordered')
  })
  await t('unsafe links and pictures are dropped', () => {
    const s = BS.resolveSite({ content: { hero: 'javascript:alert(1)', gallery: [{ url: 'data:image/png;base64,xx' }, { url: 'https://a.co/x.jpg', caption: 'ok' }] },
      contact: { instagram: 'javascript:alert(1)', facebook: 'http://fb.com/x', website: 'https://salon.pk', whatsapp: 'call me', email: 'a@b.co' } }, biz)
    assert.equal(s.content.hero, null); assert.deepEqual(s.content.gallery, [{ url: 'https://a.co/x.jpg', caption: 'ok' }])
    assert.equal(s.contact.instagram, undefined); assert.equal(s.contact.facebook, undefined); assert.equal(s.contact.website, 'https://salon.pk/')
    assert.equal(s.contact.whatsapp, undefined); assert.equal(s.contact.email, 'a@b.co')
  })
  await t('sections keep their order, unknown/duplicates dropped, missing ones added', () => {
    const out = BS.normalizeSections([{ key: 'gallery', on: false }, { key: 'x' }, { key: 'booking', on: true }, { key: 'gallery', on: true }])
    assert.deepEqual(out.slice(0, 2), [{ key: 'gallery', on: false }, { key: 'booking', on: true }])
    assert.equal(out.length, 6)
  })
  await t('contrast helpers and readable button text', () => {
    assert.ok(BS.contrast('#000000', '#ffffff') > 20); assert.equal(BS.readableOn('#ffd23f'), '#111111'); assert.equal(BS.readableOn('#1f3d36'), '#ffffff')
    assert.equal(BS.mix('#000000', '#ffffff', 0.5), '#808080')
    const warn = BS.contrastWarnings(BS.resolveSite({ colors: { text: '#f7f7fa' } }, biz))
    assert.ok(warn.some((w) => w.includes('background')))
    assert.deepEqual(BS.contrastWarnings(BS.resolveSite(null, biz)), [], 'every preset reads well out of the box')
    for (const k of BS.PRESET_KEYS) for (const th of ['light', 'dark'] as const) assert.deepEqual(BS.contrastWarnings(BS.resolveSite({ preset: k, theme: th }, biz)), [], `${k}/${th}`)
  })
  await t('applying a preset keeps words, pictures, contact and section order', () => {
    const cfg: BS.SiteConfig = { preset: 'modern', colors: { primary: '#123456' }, content: { tagline: 'Hi' }, contact: { phone: '0300' }, layout: { hero: 'banner', sections: [{ key: 'gallery', on: true }] } }
    const next = BS.applyPreset(cfg, 'bold')
    assert.deepEqual(next, { preset: 'bold', content: { tagline: 'Hi' }, contact: { phone: '0300' }, seo: undefined, layout: { sections: [{ key: 'gallery', on: true }] } })
  })
  await t('compactConfig drops empty values', () => {
    assert.deepEqual(BS.compactConfig({ a: '', b: { c: null, d: [] as string[] }, e: { f: 'x' }, g: {} }), { b: { d: [] }, e: { f: 'x' } })
  })
  await t('WhatsApp numbers: local, + and 00 forms', () => {
    assert.equal(BS.whatsappDigits('0300 123 4567', '92'), '923001234567'); assert.equal(BS.whatsappDigits('+92 300 1234567'), '923001234567')
    assert.equal(BS.whatsappDigits('0092 300 1234567'), '923001234567'); assert.equal(BS.whatsappDigits(''), null)
  })
  await t('CSS variables carry the design (pill buttons, bold cards)', () => {
    const v = BS.siteCssVars(BS.resolveSite({ preset: 'bold' }, biz))
    assert.equal(v['--bs-radius-btn'], '999px'); assert.equal(v['--bs-card-border-width'], '2px'); assert.ok(v['--bs-heading'].includes('Space Grotesk'))
  })
  await t('database error codes → friendly text', () => {
    assert.match(BS.siteErrorMessage('ERROR: INVALID_IMAGE'), /picture/); assert.match(BS.siteErrorMessage('SLUG_TAKEN'), /taken/)
    assert.match(BS.siteErrorMessage('Could not find the function public.booking_site_save'), /database update/)
  })

  console.log(`\n${passed} passed`)
}
main().catch((e) => { console.error(e); process.exit(1) })
