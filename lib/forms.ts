/**
 * Consultation and consent forms: question types, starter forms, checking answers, wording.
 * Pure (no React, no database) and unit-tested. The database checks everything again
 * (form_template_save / form_submit in 20261231g_consent_forms.sql): keep the two in step.
 */
export type FieldType = 'heading' | 'text' | 'long' | 'yes_no' | 'single' | 'multi' | 'date'
export type FormField = {
  id: string
  type: FieldType
  label: string
  help?: string
  required?: boolean
  /** yes_no: warn the team when the client answers yes */
  alert?: boolean
  /** yes_no: ask "please give details" after a yes */
  details?: boolean
  /** single / multi */
  options?: string[]
}
export type YesNo = { yes: boolean; details?: string }
export type Answer = string | string[] | YesNo
export type Answers = Record<string, Answer>
export type Applies = 'manual' | 'services' | 'all'
export type RepeatRule = 'once' | 'visit' | 'months'
export type FormContent = { name: string; intro: string | null; fields: FormField[]; consent_text: string | null }
export type FormTemplate = FormContent & {
  id: string; require_signature: boolean; applies: Applies; service_ids: string[]; repeat_rule: RepeatRule; valid_months: number | null; is_active: boolean; version: number
}
export type FormAlert = { question: string; details?: string }
export type FormStatus = 'pending' | 'signed' | 'void' | 'skipped'
export type FormRow = {
  id: string; name: string; status: FormStatus; client_name: string; client_phone: string | null; token: string | null
  signed_at: string | null; expires_on: string | null; sent_at: string | null; created_at: string; alerts: FormAlert[]; branch: string | null; appointment_date: string | null
}
export type FormDetail = FormRow & {
  snapshot: (FormContent & { version: number }) | null; answers: Answers | null; signed_name: string | null; signature: string | null; signed_in_salon: boolean
  void_reason: string | null; voided_at: string | null; can_void: boolean; can_erase: boolean
  business: { name: string | null; logo: string | null; phone: string | null; address: string | null; locale: string; timezone: string }
}
export type AppointmentForm = {
  id: string; name: string; status: FormStatus; signed_at: string | null; expires_on: string | null; sent_at: string | null; token: string | null
  can_open: boolean; flagged: boolean; alerts: FormAlert[]
}
export type PublicForm = {
  business: { name: string; logo: string | null; phone: string | null; locale: string; timezone: string }
  status: 'pending' | 'signed'; name: string; first_name: string; signed_at: string | null
  form: (FormContent & { require_signature: boolean; version: number }) | null
}

export const FIELD_TYPES: { type: FieldType; label: string }[] = [
  { type: 'yes_no', label: 'Yes or no' },
  { type: 'text', label: 'Short answer' },
  { type: 'long', label: 'Long answer' },
  { type: 'single', label: 'Pick one' },
  { type: 'multi', label: 'Pick any' },
  { type: 'date', label: 'Date' },
  { type: 'heading', label: 'Section title' },
]
export const MAX_FIELDS = 60
export const MAX_SIGNATURE_CHARS = 200_000

export const newFieldId = () => 'f' + Math.random().toString(36).slice(2, 10)

export function isAnswered(f: FormField, a: Answer | undefined): boolean {
  if (a === undefined || a === null) return false
  if (f.type === 'yes_no') return typeof a === 'object' && !Array.isArray(a) && typeof a.yes === 'boolean'
  if (f.type === 'multi') return Array.isArray(a) && a.length > 0
  return typeof a === 'string' && a.trim() !== ''
}

/** Ids of required questions without an answer, in order. */
export function missingAnswers(fields: FormField[], answers: Answers): string[] {
  return fields.filter((f) => f.type !== 'heading' && f.required && !isAnswered(f, answers[f.id])).map((f) => f.id)
}

/** One answer as text, for reading and printing. */
export function answerText(f: FormField, a: Answer | undefined, date: (iso: string) => string = (d) => d): string {
  if (!isAnswered(f, a)) return '—'
  if (f.type === 'yes_no') { const v = a as YesNo; return v.yes ? (v.details ? `Yes: ${v.details}` : 'Yes') : 'No' }
  if (f.type === 'multi') return (a as string[]).join(', ')
  if (f.type === 'date') return date(a as string)
  return a as string
}

/** What stops a form from being saved, in words; null when it's fine. */
export function templateProblem(t: Pick<FormTemplate, 'name' | 'fields' | 'consent_text' | 'applies' | 'service_ids' | 'repeat_rule' | 'valid_months'>): string | null {
  if (!t.name.trim()) return 'Give the form a name'
  const unnamed = t.fields.findIndex((f) => !f.label.trim())
  if (unnamed >= 0) return `Write the text of question ${unnamed + 1}, or remove it`
  const noOptions = t.fields.find((f) => (f.type === 'single' || f.type === 'multi') && !(f.options ?? []).some((o) => o.trim()))
  if (noOptions) return `Add at least one choice to “${noOptions.label}”`
  if (!t.consent_text?.trim() && !t.fields.some((f) => f.type !== 'heading')) return 'Add a question or the text the client agrees to'
  if (t.applies === 'services' && t.service_ids.length === 0) return 'Choose the services that need this form'
  if (t.repeat_rule === 'months' && !(Number(t.valid_months) >= 1 && Number(t.valid_months) <= 60)) return 'Enter how many months a signed form stays valid (1 to 60)'
  return null
}

export function appliesText(t: Pick<FormTemplate, 'applies' | 'service_ids'>, names: Record<string, string>): string {
  if (t.applies === 'all') return 'Every booking'
  if (t.applies === 'manual') return 'Only when you send it'
  const list = t.service_ids.map((id) => names[id]).filter(Boolean)
  return list.length === 0 ? 'No services' : list.length <= 3 ? list.join(', ') : `${list.slice(0, 2).join(', ')} and ${list.length - 2} more`
}
export function repeatText(t: Pick<FormTemplate, 'repeat_rule' | 'valid_months'>): string {
  if (t.repeat_rule === 'visit') return 'Before every visit'
  if (t.repeat_rule === 'months') return t.valid_months === 12 ? 'Once a year' : t.valid_months === 1 ? 'Every month' : `Every ${t.valid_months} months`
  return 'Once per client'
}

export const formPath = (token: string) => `/form/${token}`

/** The message the front desk sends from their own WhatsApp. Says nothing about health. */
export function formMessage(salon: string, firstName: string, formName: string, link: string): string {
  return `Hi ${firstName}, please fill in “${formName}” before your visit to ${salon}. It takes a couple of minutes: ${link}`
}

/** A line for booking emails; '' when nothing is waiting. */
export function formsLine(waiting: { name: string }[]): string {
  if (waiting.length === 0) return ''
  return waiting.length === 1 ? `Please fill in “${waiting[0].name}” before your visit.` : `Please fill in these ${waiting.length} forms before your visit: ${waiting.map((f) => f.name).join(', ')}.`
}

const ERRORS: Record<string, string> = {
  NOT_ALLOWED: 'Your role can’t do this. Ask the owner.',
  NOT_FOUND: 'This form is no longer there.',
  INVALID_FORM: 'Something in the form isn’t complete. Check each question.',
  EMPTY_FORM: 'Add a question or the text the client agrees to.',
  CHOOSE_SERVICES: 'Choose the services that need this form.',
  TOO_MANY_FORMS: 'You have reached 100 forms. Delete one you don’t use.',
  NAME_REQUIRED: 'Enter the full name.',
  REASON_REQUIRED: 'Enter the reason.',
  FORM_NOT_FOUND: 'This form is no longer needed. Please ask the salon.',
  FORM_CHANGED: 'The salon has just updated this form. Please read the new version and sign again.',
  ALREADY_SIGNED: 'This form is already signed.',
  ANSWER_REQUIRED: 'Please answer the marked questions.',
  INVALID_ANSWERS: 'One of the answers isn’t valid. Please check them.',
  SIGNATURE_REQUIRED: 'Please sign in the box.',
  INVALID_SIGNATURE: 'The signature couldn’t be read. Please clear it and sign again.',
  BRANCH_NOT_ALLOWED: 'You don’t have access to that location.',
}
export function formErrorCode(message: string | null | undefined): string | null {
  return Object.keys(ERRORS).sort((a, b) => b.length - a.length).find((k) => (message ?? '').includes(k)) ?? null
}
export function formError(message: string | null | undefined): string {
  const code = formErrorCode(message)
  if (code) return ERRORS[code]
  if (/form_|client_forms|forms_list|schema cache/i.test(message ?? '')) return 'Forms need the latest database update (20261231g_consent_forms.sql).'
  return 'Something went wrong. Please try again.'
}

// ─── Starter forms ──────────────────────────────────────────────────────────
// A starting point the salon must check and adapt: not legal or medical advice.
export type Starter = { key: string; description: string } & Omit<FormTemplate, 'id' | 'service_ids' | 'is_active' | 'version'>

const yn = (id: string, label: string, help?: string): FormField => ({ id, type: 'yes_no', label, required: true, alert: true, details: true, ...(help ? { help } : {}) })
const AGREE = 'The answers I have given are true and complete, and I will tell the salon if anything changes.'
const UNDER_18 = 'If the client is under 18, a parent or guardian must sign.'
const DATA = 'I agree that the salon keeps this form, including the health information in it, to provide my treatment safely.'

export const STARTERS: Starter[] = [
  {
    key: 'colour', name: 'Hair colour consultation', description: 'Allergies, patch test and colour history', applies: 'services', repeat_rule: 'months', valid_months: 6, require_signature: true,
    intro: 'A few questions so we can colour your hair safely.',
    fields: [
      { id: 'health', type: 'heading', label: 'Your health' },
      yn('reaction', 'Have you ever had a reaction to hair colour, a black henna tattoo or a cosmetic?'),
      yn('scalp', 'Do you have any cuts, irritation or a skin condition on your scalp, face or neck?'),
      yn('medical', 'Do you have any allergy or medical condition we should know about?'),
      yn('pregnant', 'Are you pregnant or breastfeeding?'),
      { id: 'history', type: 'heading', label: 'Your hair' },
      { id: 'treatments', type: 'multi', label: 'Which of these has your hair had in the last 12 months?', options: ['Permanent colour', 'Bleach or highlights', 'Henna', 'Box dye at home', 'Keratin or relaxer', 'Perm', 'None of these'] },
      { id: 'last', type: 'date', label: 'When was your hair last coloured?' },
      { id: 'patch', type: 'date', label: 'Date of your patch test, if you have had one' },
      { id: 'goal', type: 'long', label: 'What result would you like?' },
    ],
    consent_text: `${AGREE}\n\nI understand that colour can cause an allergic reaction even if I have had it before, and that a patch test is recommended before colouring. I understand that the final result depends on the condition and history of my hair.\n\n${DATA}\n\n${UNDER_18}`,
  },
  {
    key: 'lash', name: 'Lash and brow consent', description: 'Eye health, allergies and patch test', applies: 'services', repeat_rule: 'months', valid_months: 6, require_signature: true,
    intro: 'Please answer these questions before your lash or brow treatment.',
    fields: [
      yn('eyes', 'Do you have an eye condition or infection, or have you had eye surgery in the last 6 months?'),
      yn('allergy', 'Are you allergic to latex, adhesive, tint, plasters or eye make-up?'),
      yn('reaction', 'Have you ever reacted to a lash or brow treatment?'),
      yn('lenses', 'Do you wear contact lenses?', 'Please remove them before the treatment.'),
      yn('medical', 'Are you pregnant, or do you have a medical condition or take medicine we should know about?'),
      { id: 'patch', type: 'date', label: 'Date of your patch test, if you have had one' },
    ],
    consent_text: `${AGREE}\n\nI understand that products used near the eyes can cause irritation or an allergic reaction, and that I should follow the aftercare advice I am given.\n\n${DATA}\n\n${UNDER_18}`,
  },
  {
    key: 'wax', name: 'Waxing consultation', description: 'Skin, medicines and recent treatments', applies: 'services', repeat_rule: 'months', valid_months: 6, require_signature: true,
    intro: 'A short check so your skin is safe to wax.',
    fields: [
      yn('retinoid', 'Do you use, or have you used in the last 6 months, retinol, Roaccutane or another acne medicine?'),
      yn('skin', 'Do you have sunburn, broken skin, moles, varicose veins or a skin condition in the area?'),
      yn('recent', 'Have you had a peel, laser or other skin treatment in the area in the last 4 weeks?'),
      yn('medical', 'Do you have diabetes, take blood thinners, or have an allergy or medical condition we should know about?'),
      yn('pregnant', 'Are you pregnant?'),
    ],
    consent_text: `${AGREE}\n\nI understand that waxing can cause redness, bumps, ingrown hairs or, rarely, skin lifting, and that I should follow the aftercare advice I am given.\n\n${DATA}\n\n${UNDER_18}`,
  },
  {
    key: 'facial', name: 'Facial and skin consultation', description: 'Skin type, products and medical history', applies: 'services', repeat_rule: 'months', valid_months: 12, require_signature: true,
    intro: 'This helps us choose the right treatment for your skin.',
    fields: [
      { id: 'type', type: 'single', label: 'How would you describe your skin?', options: ['Normal', 'Dry', 'Oily', 'Combination', 'Sensitive', 'Not sure'], required: true },
      { id: 'concerns', type: 'multi', label: 'What would you like help with?', options: ['Acne', 'Dark marks', 'Fine lines', 'Redness', 'Dryness', 'Dullness', 'Large pores'] },
      yn('allergy', 'Are you allergic to any product, ingredient, food or metal?'),
      yn('actives', 'Do you use retinol, acids or prescribed skin cream?'),
      yn('recent', 'Have you had injectables, a peel, laser or micro-needling in the last 4 weeks?'),
      yn('medical', 'Do you have a pacemaker, epilepsy, metal implants, a skin condition or another medical condition?'),
      yn('pregnant', 'Are you pregnant or breastfeeding?'),
    ],
    consent_text: `${AGREE}\n\nI understand that my skin may be red or sensitive after the treatment and that results vary. I will follow the aftercare advice, including sun protection.\n\n${DATA}\n\n${UNDER_18}`,
  },
  {
    key: 'massage', name: 'Massage health check', description: 'Injuries, conditions and pressure', applies: 'services', repeat_rule: 'months', valid_months: 12, require_signature: true,
    intro: 'Please tell us about your health so we can adapt your massage.',
    fields: [
      yn('heart', 'Do you have a heart condition, high or low blood pressure, or have you had a blood clot?'),
      yn('injury', 'Have you had surgery, an injury or a broken bone in the last 6 months?'),
      yn('medical', 'Do you have an allergy, skin condition, epilepsy, diabetes, cancer or another medical condition?'),
      yn('pregnant', 'Are you pregnant?'),
      { id: 'pressure', type: 'single', label: 'What pressure do you prefer?', options: ['Light', 'Medium', 'Firm', 'Not sure'] },
      { id: 'areas', type: 'long', label: 'Any areas to focus on or avoid?' },
    ],
    consent_text: `${AGREE}\n\nI understand that massage is not medical treatment, and that I can ask to change the pressure or stop at any time.\n\n${DATA}\n\n${UNDER_18}`,
  },
]

export function blankTemplate(): Omit<FormTemplate, 'id' | 'version'> {
  return { name: '', intro: null, fields: [{ id: newFieldId(), type: 'yes_no', label: '', required: true, alert: true, details: true }], consent_text: null, require_signature: true, applies: 'services', service_ids: [], repeat_rule: 'once', valid_months: null, is_active: true }
}
