/**
 * Bulk import / export of services, staff and clients: the columns of each sheet, and turning an
 * uploaded file's rows into records for import_services / import_staff / import_clients. Pure — unit-tested.
 */
import Papa from 'papaparse'

export type ImportKind = 'services' | 'staff' | 'clients'
export type Column = { key: string; label: string; required?: 'new' ; hint: string; example?: string }

export const COLUMNS: Record<ImportKind, Column[]> = {
  services: [
    { key: 'id', label: 'ID', hint: 'Filled in when you download your services. Keep it to update that service; leave empty to add a new one.' },
    { key: 'name', label: 'Name', required: 'new', hint: 'Service name', example: 'Women’s haircut' },
    { key: 'category', label: 'Category', hint: 'A category name. New names are created.', example: 'Hair' },
    { key: 'price', label: 'Price', required: 'new', hint: 'Number, without the currency', example: '2500' },
    { key: 'duration', label: 'Duration (minutes)', required: 'new', hint: 'Minutes', example: '45' },
    { key: 'description', label: 'Description', hint: 'Shown on your booking page' },
    { key: 'online_booking', label: 'Online booking', hint: 'yes or no (new services: yes)', example: 'yes' },
    { key: 'processing_minutes', label: 'Processing minutes', hint: 'Minutes the client waits (e.g. colour developing)' },
    { key: 'finishing_minutes', label: 'Finishing minutes', hint: 'Minutes after processing' },
    { key: 'buffer_before', label: 'Buffer before (minutes)', hint: 'Set-up time before' },
    { key: 'buffer_after', label: 'Buffer after (minutes)', hint: 'Clean-up time after' },
  ],
  staff: [
    { key: 'id', label: 'ID', hint: 'Filled in when you download your staff. Keep it to update that person; leave empty to add someone new.' },
    { key: 'name', label: 'Name', required: 'new', hint: 'Full name', example: 'Sana Khan' },
    { key: 'phone', label: 'Phone', required: 'new', hint: 'Used to recognise the same person in later uploads', example: '0300 1234567' },
    { key: 'designation', label: 'Designation', hint: 'Job title', example: 'Senior stylist' },
    { key: 'gender', label: 'Gender', hint: 'male, female or other' },
    { key: 'birthday', label: 'Birthday', hint: 'Date: 2026-03-14 or 14/03/2026' },
    { key: 'joining_date', label: 'Joining date', hint: 'Date: 2026-03-14 or 14/03/2026' },
    { key: 'emergency_contact_name', label: 'Emergency contact', hint: 'Name' },
    { key: 'emergency_contact_phone', label: 'Emergency phone', hint: 'Phone' },
    { key: 'pay_type', label: 'Pay type', hint: 'fixed, commission or both', example: 'commission' },
    { key: 'fixed_salary', label: 'Fixed salary', hint: 'Monthly amount (fixed or both)' },
    { key: 'commission_pct', label: 'Commission %', hint: '0–100 (commission or both)', example: '40' },
    { key: 'active', label: 'Active', hint: 'yes or no (new staff: yes)' },
    { key: 'takes_appointments', label: 'Takes appointments', hint: 'yes or no — front desk and admin: no (they don’t count towards your plan)' },
    { key: 'online_booking', label: 'Online booking', hint: 'yes or no — can clients pick them online' },
    { key: 'level', label: 'Level', hint: 'A stylist level name, if you use level pricing' },
    { key: 'locations', label: 'Locations', hint: 'Location names separated by ; — or All' },
  ],
  clients: [
    { key: 'id', label: 'ID', hint: 'Filled in when you download your clients. Keep it to update that client; leave empty to add a new one.' },
    { key: 'name', label: 'Name', required: 'new', hint: 'Full name', example: 'Ayesha Malik' },
    { key: 'phone', label: 'Phone', required: 'new', hint: 'One client per phone number — an existing number updates that client', example: '0321 5550001' },
    { key: 'email', label: 'Email', hint: 'Optional; each email belongs to one client' },
    { key: 'birthday', label: 'Birthday', hint: 'Date: 1992-11-05 or 05/11/1992' },
    { key: 'notes', label: 'Notes', hint: 'Allergies, preferences…' },
  ],
}

const norm = (s: string) => s.toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z0-9%]+/g, '')

/** Header cell → column key (matches the label, the key, or the label without its "(…)"). */
export function headerKey(kind: ImportKind, header: string): string | null {
  const h = norm(header)
  if (!h) return null
  for (const c of COLUMNS[kind]) if (norm(c.label) === h || norm(c.key) === h || norm(c.key.replace(/_/g, ' ')) === h) return c.key
  const alias: Record<string, string> = { servicename: 'name', staffname: 'name', clientname: 'name', fullname: 'name', mobile: 'phone', phonenumber: 'phone', cost: 'price', minutes: 'duration', commission: 'commission_pct', salary: 'fixed_salary', dob: 'birthday', dateofbirth: 'birthday', title: 'designation', role: 'designation', location: 'locations', branch: 'locations', branches: 'locations' }
  const k = alias[h]
  return k && COLUMNS[kind].some((c) => c.key === k) ? k : null
}

export type Mapped = { records: Record<string, string>[]; rowNumbers: number[]; unknown: string[]; skipped: number; error?: string }

/** Sheet rows (first row = headers) → records keyed by column; fully empty rows are skipped. */
export function mapRows(kind: ImportKind, rows: string[][]): Mapped {
  const header = (rows[0] ?? []).map((h) => String(h ?? '').replace(/^﻿/, '').trim())
  const keys = header.map((h) => headerKey(kind, h))
  const unknown = header.filter((h, i) => h && !keys[i])
  if (!keys.includes('name') && !keys.includes('id') && !(kind !== 'services' && keys.includes('phone'))) {
    return { records: [], rowNumbers: [], unknown, skipped: 0, error: 'The first row must be the column names from the template (at least Name).' }
  }
  const records: Record<string, string>[] = [], rowNumbers: number[] = []
  let skipped = 0
  rows.slice(1).forEach((r, i) => {
    const rec: Record<string, string> = {}
    keys.forEach((k, j) => { if (k && rec[k] === undefined) rec[k] = String(r[j] ?? '').trim() })
    if (Object.values(rec).every((v) => !v)) { skipped++; return }
    records.push(rec); rowNumbers.push(i + 2)
  })
  return { records, rowNumbers, unknown, skipped }
}

export function parseCsv(text: string): string[][] {
  const res = Papa.parse<string[]>(text.replace(/^﻿/, ''), { skipEmptyLines: false })
  return (res.data ?? []).filter((r) => Array.isArray(r))
}

const cell = (v: unknown) => {
  const s = v == null ? '' : String(v)
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** CSV that Excel opens correctly (UTF-8 with BOM). */
export function toCsv(kind: ImportKind, rows: Record<string, unknown>[]): string {
  const cols = COLUMNS[kind]
  const lines = [cols.map((c) => cell(c.label)).join(','), ...rows.map((r) => cols.map((c) => cell(r[c.key])).join(','))]
  return '﻿' + lines.join('\r\n') + '\r\n'
}

export const yesNo = (b: boolean | null | undefined, dflt = true) => ((b ?? dflt) ? 'yes' : 'no')
