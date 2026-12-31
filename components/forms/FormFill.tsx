'use client'

import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { SignaturePad } from '@/components/forms/SignaturePad'
import { clientText, type ClientLang } from '@/lib/client-i18n'
import { missingAnswers, type Answer, type Answers, type FormContent, type FormField, type YesNo } from '@/lib/forms'

const box = 'w-full rounded-lg border border-gray-300 bg-white px-3 text-base text-gray-900 placeholder:text-gray-400'

function Choice({ on, onClick, children, multi, name }: { on: boolean; onClick: () => void; children: React.ReactNode; multi?: boolean; name?: string }) {
  return (
    <label className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-[15px] ${on ? 'border-[#3c3591] bg-[#f1f0f7] font-medium text-[#1b1a3f]' : 'border-gray-300 bg-white text-gray-800'}`}>
      <input type={multi ? 'checkbox' : 'radio'} name={name} checked={on} onChange={onClick} className="size-4 accent-[#3c3591]" />{children}
    </label>
  )
}

function Question({ f, value, onChange, invalid, t }: { t: ReturnType<typeof clientText>['t']; f: FormField; value: Answer | undefined; onChange: (a: Answer | undefined) => void; invalid: boolean }) {
  if (f.type === 'heading') return <h2 className="border-b border-gray-200 pt-3 pb-2 text-lg font-semibold text-gray-900"><bdi>{f.label}</bdi></h2>
  const id = `q-${f.id}`
  const text = typeof value === 'string' ? value : ''
  const list = Array.isArray(value) ? value : []
  const yn = value && typeof value === 'object' && !Array.isArray(value) ? (value as YesNo) : null
  const group = f.type === 'yes_no' || f.type === 'single' || f.type === 'multi'
  const label = <><bdi>{f.label}</bdi>{f.required ? <span className="text-red-600" aria-hidden> *</span> : <span className="font-normal text-gray-500"> {t('(optional)')}</span>}</>
  return (
    <div id={`w-${f.id}`} className="scroll-mt-6" role={group ? (f.type === 'multi' ? 'group' : 'radiogroup') : undefined} aria-labelledby={group ? `${id}-l` : undefined}>
      {group ? <p id={`${id}-l`} className="text-[15px] font-medium text-gray-900">{label}</p> : <label htmlFor={id} className="text-[15px] font-medium text-gray-900">{label}</label>}
      {f.help && <p className="mt-0.5 text-sm text-gray-500"><bdi>{f.help}</bdi></p>}
      <div className="mt-2">
        {f.type === 'text' && <input id={id} value={text} maxLength={500} onChange={(e) => onChange(e.target.value)} className={`${box} h-11`} />}
        {f.type === 'long' && <textarea id={id} value={text} maxLength={4000} rows={3} onChange={(e) => onChange(e.target.value)} className={`${box} py-2`} />}
        {f.type === 'date' && <input id={id} type="date" value={text} onChange={(e) => onChange(e.target.value)} className={`${box} h-11`} />}
        {f.type === 'single' && <div className="grid gap-2 sm:grid-cols-2">{(f.options ?? []).map((o) => <Choice key={o} name={id} on={text === o} onClick={() => onChange(o)}><bdi>{o}</bdi></Choice>)}</div>}
        {f.type === 'multi' && <div className="grid gap-2 sm:grid-cols-2">{(f.options ?? []).map((o) => (
          <Choice key={o} multi on={list.includes(o)} onClick={() => onChange(list.includes(o) ? list.filter((x) => x !== o) : [...list, o])}><bdi>{o}</bdi></Choice>))}</div>}
        {f.type === 'yes_no' && (
          <>
            <div className="grid grid-cols-2 gap-2">
              <Choice name={id} on={yn?.yes === true} onClick={() => onChange({ yes: true, details: yn?.details })}>{t('Yes')}</Choice>
              <Choice name={id} on={yn?.yes === false} onClick={() => onChange({ yes: false })}>{t('No')}</Choice>
            </div>
            {f.details && yn?.yes && <textarea aria-label={t('Please give details')} placeholder={t('Please give details')} value={yn.details ?? ''} maxLength={2000} rows={2}
              onChange={(e) => onChange({ yes: true, details: e.target.value })} className={`${box} mt-2 py-2`} />}
          </>
        )}
      </div>
      {invalid && <p className="mt-1.5 text-sm text-red-600">{t('Please answer this question.')}</p>}
    </div>
  )
}

export type Filled = { answers: Answers; name: string; signature: string | null }

/** The form as the client sees it: questions, what they agree to, their name and signature. */
export function FormFill({ form, version, requireSignature, busy, error, onSubmit, lang = 'en' }: { lang?: ClientLang; form: FormContent; version: number; requireSignature: boolean; busy: boolean; error: string | null; onSubmit: (f: Filled) => void }) {
  const { t } = clientText(lang)
  const [answers, setAnswers] = useState<Answers>({})
  const [name, setName] = useState('')
  // a signature belongs to the wording it was given for: new wording needs a new one
  const [signed, setSigned] = useState<{ version: number; png: string | null }>({ version, png: null })
  const signature = signed.version === version ? signed.png : null
  const [tried, setTried] = useState(false)
  const missing = missingAnswers(form.fields, answers)
  const noName = name.trim().length < 2
  const noSign = requireSignature && !signature

  function submit(e: React.FormEvent) {
    e.preventDefault()
    setTried(true)
    if (missing.length || noName || noSign) {
      const target = missing.length ? `w-${missing[0]}` : noName ? 'w-name' : 'w-sign'
      document.getElementById(target)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      return
    }
    onSubmit({ answers, name: name.trim(), signature })
  }
  const set = (id: string, a: Answer | undefined) => setAnswers((x) => { const n = { ...x }; if (a === undefined) delete n[id]; else n[id] = a; return n })

  return (
    <form onSubmit={submit} className="space-y-6" noValidate>
      {form.intro && <p dir="auto" className="text-[15px] whitespace-pre-wrap text-gray-600">{form.intro}</p>}
      {form.fields.map((f) => <Question key={f.id} t={t} f={f} value={answers[f.id]} onChange={(a) => set(f.id, a)} invalid={tried && missing.includes(f.id)} />)}
      {form.consent_text && (
        <div className="rounded-xl border border-gray-200 bg-[#f7f7fa] p-4">
          <p className="text-[15px] font-semibold text-gray-900">{t('Please read before you sign')}</p>
          <p dir="auto" className="mt-2 text-[15px] whitespace-pre-wrap text-gray-700">{form.consent_text}</p>
        </div>
      )}
      <div id="w-name" className="scroll-mt-6">
        <label htmlFor="form-name" className="text-[15px] font-medium text-gray-900">{t('Your full name')}<span className="text-red-600" aria-hidden> *</span></label>
        <input id="form-name" value={name} maxLength={120} autoComplete="name" onChange={(e) => setName(e.target.value)} className={`${box} mt-2 h-11`} />
        {tried && noName && <p className="mt-1.5 text-sm text-red-600">{t('Please enter your full name.')}</p>}
      </div>
      {requireSignature && (
        <div id="w-sign" className="scroll-mt-6">
          <p className="mb-2 text-[15px] font-medium text-gray-900">{t('Your signature')}<span className="text-red-600" aria-hidden> *</span></p>
          <SignaturePad key={version} lang={lang} typedName={name} onChange={(png) => setSigned({ version, png })} invalid={tried && noSign} />
          {tried && noSign && <p className="mt-1 text-sm text-red-600">{t('Please sign in the box.')}</p>}
        </div>
      )}
      {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      <button type="submit" disabled={busy} className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#3c3591] text-[15px] font-semibold text-white hover:bg-[#2f2978] disabled:opacity-60">
        {busy && <Loader2 className="size-4 animate-spin" />} {form.consent_text ? t('I agree and submit') : t('Submit')}
      </button>
    </form>
  )
}
