'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, Clock, Mail, MapPin, Phone, Sparkles, X, ChevronLeft, ChevronRight, Globe, CalendarCheck } from 'lucide-react'
import BookingFlow, { BOOK_STAFF_EVENT, type BookingVisitor } from './BookingFlow'
import { formatPrice, hoursFor, weekdayOf, type BookingPageData } from '@/lib/booking'
import { siteCssVars, whatsappDigits, type ResolvedSite, type SectionKey } from '@/lib/booking-site'
import { regionFor } from '@/lib/region'
import { StaffAvatar } from '@/components/StaffAvatar'
import { LanguageSwitch } from '@/components/LanguageSwitch'
import { useClientText } from '@/components/ClientWords'

function initials(name: string): string {
  const w = name.trim().split(/\s+/).filter(Boolean)
  return (w.length > 1 ? w[0][0] + w[1][0] : name.slice(0, 2)).toUpperCase()
}

// Brand marks (drawn here: the icon set has no logos)
const Icon = {
  instagram: (p: { className?: string }) => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className={p.className} aria-hidden><rect x="3" y="3" width="18" height="18" rx="5" /><circle cx="12" cy="12" r="4" /><circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none" /></svg>),
  facebook: (p: { className?: string }) => (<svg viewBox="0 0 24 24" fill="currentColor" className={p.className} aria-hidden><path d="M13.5 21v-7.5h2.5l.4-3h-2.9V8.6c0-.9.3-1.5 1.5-1.5h1.5V4.4c-.3 0-1.2-.1-2.2-.1-2.2 0-3.7 1.3-3.7 3.8v2.4H8v3h2.6V21h2.9z" /></svg>),
  tiktok: (p: { className?: string }) => (<svg viewBox="0 0 24 24" fill="currentColor" className={p.className} aria-hidden><path d="M16.6 3c.3 2.1 1.5 3.4 3.4 3.6v2.9c-1.2.1-2.3-.3-3.4-1v6.1c0 4.3-4.7 6.9-8.3 4.4-2.2-1.6-2.8-4.6-1.4-6.9 1.1-1.8 3.2-2.8 5.3-2.4v3c-.5-.2-1.1-.2-1.6 0-1.3.4-1.9 1.9-1.3 3.1.7 1.3 2.6 1.6 3.6.5.4-.5.6-1.1.6-1.7V3h3.1z" /></svg>),
  youtube: (p: { className?: string }) => (<svg viewBox="0 0 24 24" fill="currentColor" className={p.className} aria-hidden><path d="M21.6 7.2c-.2-.9-.9-1.6-1.8-1.8C18.2 5 12 5 12 5s-6.2 0-7.8.4c-.9.2-1.6.9-1.8 1.8C2 8.8 2 12 2 12s0 3.2.4 4.8c.2.9.9 1.6 1.8 1.8C5.8 19 12 19 12 19s6.2 0 7.8-.4c.9-.2 1.6-.9 1.8-1.8.4-1.6.4-4.8.4-4.8s0-3.2-.4-4.8zM10 15V9l5.2 3L10 15z" /></svg>),
  whatsapp: (p: { className?: string }) => (<svg viewBox="0 0 24 24" fill="currentColor" className={p.className} aria-hidden><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2c-1.5 0-3-.4-4.3-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1-.7-.3-1.4-.7-2-1.3-.6-.5-1-1.1-1.4-1.8-.1-.2 0-.4.1-.5l.4-.5.3-.4v-.5l-.8-1.9c-.2-.5-.4-.4-.6-.4h-.5c-.2 0-.5.1-.7.3-.6.6-.9 1.4-.9 2.2.1.9.4 1.8 1 2.6 1.1 1.6 2.5 2.9 4.2 3.7.5.2.9.4 1.4.5.6.2 1.1.1 1.6.1.6-.1 1.4-.6 1.6-1.1.2-.5.2-1 .1-1.1l-.2-.3z" /></svg>),
}

/** Mosaic: the first photo is big; the last one widens to fill the row, so there are never holes. */
const MD_SPAN = ['', 'md:col-span-1', 'md:col-span-2', 'md:col-span-3', 'md:col-span-4']
function mosaicSpan(i: number, n: number): string {
  if (n < 3) return 'col-span-2 md:col-span-2 row-span-2'
  if (i === 0) return 'col-span-2 row-span-2'
  if (i !== n - 1) return ''
  const rest = n - 1                                  // small tiles after the big one
  const base = rest % 2 === 1 ? 'col-span-2' : ''      // phones: 2 columns
  const cells = 4 + rest, spare = (Math.ceil(cells / 4) * 4 - cells)   // desktop: 4 columns
  return `${base} ${MD_SPAN[1 + spare]}`.trim()
}

type Props = { slug: string; data: BookingPageData; site: ResolvedSite; preview?: boolean } & BookingVisitor

export default function BookingSite({ slug, data, site, preview = false, ...visitor }: Props) {
  const L = useClientText()
  const { t } = L
  const { business } = data
  const c = site.content
  // the salon's own button text stays as written; only the standard one is translated
  const cta = c.cta === 'Book now' ? t('Book now') : c.cta
  const offers = { memberships: data.site?.memberships ?? [], packages: data.site?.packages ?? [], deals: data.site?.deals ?? [] }
  const money = (n: number) => formatPrice(Number(n), business.currency, L.locale(business.locale))
  const dial = regionFor(data.site?.country ?? null).phonePrefix.replace('+', '')
  const wa = whatsappDigits(site.contact.whatsapp, dial)
  const phone = site.contact.phone ?? business.phone ?? null
  const address = site.contact.address ?? business.address ?? null
  const mapUrl = site.contact.map ?? (address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${c.name}, ${address}`)}` : null)
  const socials = (['instagram', 'facebook', 'tiktok', 'youtube'] as const).filter((k) => site.contact[k])
  const askStaff = (business.staff_choice ?? 'optional') !== 'hidden'

  // opening hours (salon-wide, or the first location's own)
  const hours = useMemo(() => hoursFor(data.hours, data.branches[0]?.id ?? null), [data.hours, data.branches])
  const todayWd = weekdayOf(business.today)
  const fmt = (hhmm: string) => L.time(hhmm.slice(0, 5), business.time_format)
  const dayHours = (wd: number) => hours.filter((h) => h.weekday === wd).map((h) => {
    const x = h as typeof h & { opens2?: string | null; closes2?: string | null }
    return `${fmt(h.opens)} – ${fmt(h.closes)}${x.opens2 && x.closes2 ? `, ${fmt(x.opens2)} – ${fmt(x.closes2)}` : ''}`
  })[0] ?? null
  const weekOrder = Array.from({ length: 7 }, (_, i) => (business.week_starts_on + i) % 7)
  const dayName = (wd: number, style: 'long' | 'short' = 'long') => new Intl.DateTimeFormat(L.locale(business.locale), { weekday: style, timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, 7 + wd)))
  const todayText = dayHours(todayWd)

  // which sections have something to show
  const has: Record<SectionKey, boolean> = {
    booking: true,
    about: !!(c.about || c.highlights.length),
    team: data.staff.length > 0,
    offers: offers.memberships.length + offers.packages.length + offers.deals.length > 0,
    gallery: c.gallery.length > 0,
    contact: true,
  }
  const sections = site.layout.sections.filter((s) => s.on && has[s.key]).map((s) => s.key)
  const navLabel: Partial<Record<SectionKey, string>> = { about: t('About'), team: t('Team'), offers: t('Offers'), gallery: t('Gallery'), contact: t('Contact') }

  const bookRef = useRef<HTMLElement>(null)
  const [bookInView, setBookInView] = useState(false)
  useEffect(() => {
    if (!bookRef.current || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(([e]) => setBookInView(e.isIntersecting), { rootMargin: '0px 0px -20% 0px' })
    io.observe(bookRef.current)
    return () => io.disconnect()
  }, [])
  const goBook = () => document.getElementById('book')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  const bookWith = (id: string) => { window.dispatchEvent(new CustomEvent(BOOK_STAFF_EVENT, { detail: id })); goBook() }
  const [lightbox, setLightbox] = useState<number | null>(null)

  const vars = siteCssVars(site) as React.CSSProperties
  const heroImg = c.hero
  const dark = site.theme === 'dark'

  // ── hero ────────────────────────────────────────────────────────────────
  const ctaRow = (light = false) => (
    <div className="mt-7 flex flex-wrap items-center gap-3">
      <button onClick={goBook} className="bs-btn inline-flex h-12 items-center gap-2 px-7 text-[15px] font-semibold">{cta}<ArrowRight className="h-4 w-4 rtl:-scale-x-100" /></button>
      {wa ? (
        <a href={`https://wa.me/${wa}`} target="_blank" rel="noopener noreferrer" className={`inline-flex h-12 items-center gap-2 px-5 text-[15px] font-medium ${light ? 'rounded-[var(--bs-radius-btn)] border border-white/40 text-white hover:bg-white/10' : 'bs-btn-ghost'}`}><Icon.whatsapp className="h-4 w-4" />WhatsApp</a>
      ) : phone ? (
        <a href={`tel:${phone}`} className={`inline-flex h-12 items-center gap-2 px-5 text-[15px] font-medium ${light ? 'rounded-[var(--bs-radius-btn)] border border-white/40 text-white hover:bg-white/10' : 'bs-btn-ghost'}`}><Phone className="h-4 w-4" />{t('Call us')}</a>
      ) : null}
    </div>
  )
  const facts = (light = false) => (
    <ul className={`mt-8 flex flex-wrap gap-x-6 gap-y-2 text-sm ${light ? 'text-white/85' : 'text-[var(--bs-muted)]'}`}>
      {todayText !== null ? <li className="flex items-center gap-1.5"><Clock className="h-4 w-4" />{t('Open today · {hours}', { hours: todayText })}</li> : hours.length ? <li className="flex items-center gap-1.5"><Clock className="h-4 w-4" />{t('Closed today')}</li> : null}
      {address && <li className="flex items-center gap-1.5"><MapPin className="h-4 w-4" /><span dir="auto" className="max-w-[28ch] truncate">{address}</span></li>}
      <li className="flex items-center gap-1.5"><CalendarCheck className="h-4 w-4" />{t('{services} to book online', { services: L.services(data.services.length) })}</li>
    </ul>
  )
  const placeholderArt = (
    <div className="relative h-full w-full overflow-hidden" style={{ background: `radial-gradient(120% 90% at 85% 10%, var(--bs-accent) 0%, transparent 55%), radial-gradient(90% 80% at 10% 90%, var(--bs-primary) 0%, transparent 60%), var(--bs-secondary)` }}>
      <div className="absolute inset-0 flex items-center justify-center">
        <span className="bs-h text-[min(28vw,9rem)] opacity-25" style={{ color: 'var(--bs-surface)' }}>{initials(c.name)}</span>
      </div>
    </div>
  )
  const title = c.tagline || c.name
  const sub = c.tagline ? c.name : null

  let hero: React.ReactNode
  if (site.layout.hero === 'banner') {
    hero = (
      <section className="relative isolate overflow-hidden">
        <div className="absolute inset-0 -z-10">
          {heroImg ? <img src={heroImg} alt="" fetchPriority="high" className="h-full w-full object-cover" /> : placeholderArt}
          <div className="absolute inset-0" style={{ background: `linear-gradient(180deg, rgba(0,0,0,${site.layout.overlay / 160}) 0%, rgba(0,0,0,${site.layout.overlay / 100}) 100%)` }} />
        </div>
        <div className="mx-auto flex min-h-[78vh] max-w-6xl flex-col justify-end px-5 pb-16 pt-32 sm:px-8">
          <div className="bs-rise max-w-3xl">
            {sub && <p className="bs-eyebrow" style={{ color: 'rgba(255,255,255,.85)' }}><bdi>{sub}</bdi></p>}
            <h1 className="bs-h mt-3 text-[clamp(2.5rem,6vw,4.75rem)]" style={{ color: '#fff' }}><bdi>{title}</bdi></h1>
            {c.about && <p className="mt-5 max-w-xl text-[17px] leading-relaxed text-white/85 line-clamp-3"><bdi>{c.about}</bdi></p>}
            {ctaRow(true)}
            {facts(true)}
          </div>
        </div>
      </section>
    )
  } else if (site.layout.hero === 'centered') {
    hero = (
      <section className="px-5 pt-14 sm:px-8 sm:pt-20">
        <div className="bs-rise mx-auto max-w-3xl text-center">
          {sub && <p className="bs-eyebrow"><bdi>{sub}</bdi></p>}
          <h1 className="bs-h mt-4 text-[clamp(2.4rem,5.5vw,4.25rem)]"><bdi>{title}</bdi></h1>
          {c.about && <p className="mx-auto mt-5 max-w-xl text-[17px] leading-relaxed text-[var(--bs-muted)] line-clamp-3"><bdi>{c.about}</bdi></p>}
          <div className="flex justify-center">{ctaRow()}</div>
          <div className="flex justify-center">{facts()}</div>
        </div>
        <div className="mx-auto mt-12 max-w-6xl">
          <div className={`aspect-[16/7] w-full overflow-hidden ${site.style.image === 'arch' ? 'bs-arch' : 'bs-img'}`}>{heroImg ? <img src={heroImg} alt={c.name} fetchPriority="high" className="h-full w-full object-cover" /> : placeholderArt}</div>
        </div>
      </section>
    )
  } else if (site.layout.hero === 'minimal') {
    hero = (
      <section className="px-5 pt-16 pb-6 sm:px-8 sm:pt-24">
        <div className="bs-rise mx-auto max-w-6xl">
          {sub && <p className="bs-eyebrow"><bdi>{sub}</bdi></p>}
          <h1 className="bs-h mt-4 max-w-4xl text-[clamp(2.6rem,7vw,5.5rem)]"><bdi>{title}</bdi></h1>
          <div className="mt-8 h-px w-full bg-[var(--bs-border)]" />
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
            {facts()}
            {ctaRow()}
          </div>
        </div>
      </section>
    )
  } else {
    hero = (
      <section className="px-5 pt-10 sm:px-8 sm:pt-16">
        <div className="mx-auto grid max-w-6xl items-center gap-10 lg:grid-cols-[1.05fr_1fr] lg:gap-14">
          <div className="bs-rise">
            {sub && <p className="bs-eyebrow"><bdi>{sub}</bdi></p>}
            <h1 className="bs-h mt-4 text-[clamp(2.3rem,5vw,4rem)]"><bdi>{title}</bdi></h1>
            {c.about && <p className="mt-5 max-w-xl text-[17px] leading-relaxed text-[var(--bs-muted)] line-clamp-4"><bdi>{c.about}</bdi></p>}
            {ctaRow()}
            {facts()}
          </div>
          <div className={`aspect-[4/5] max-h-[560px] w-full overflow-hidden sm:aspect-[5/4] lg:aspect-[4/5] ${site.style.image === 'arch' ? 'bs-arch' : 'bs-img'}`} style={{ boxShadow: 'var(--bs-shadow)' }}>
            {heroImg ? <img src={heroImg} alt={c.name} fetchPriority="high" className="h-full w-full object-cover" /> : placeholderArt}
          </div>
        </div>
      </section>
    )
  }

  const SectionHead = ({ eyebrow, title, intro }: { eyebrow: string; title: string; intro?: string }) => (
    <div className="mb-8 max-w-2xl">
      <p className="bs-eyebrow">{eyebrow}</p>
      <h2 className="bs-h mt-3 text-[clamp(1.75rem,3.4vw,2.6rem)]">{title}</h2>
      {intro && <p className="mt-3 text-[var(--bs-muted)]">{intro}</p>}
    </div>
  )

  const render: Record<SectionKey, () => React.ReactNode> = {
    booking: () => (
      <section id="book" ref={bookRef} key="booking" className="scroll-mt-16 px-5 py-16 sm:px-8 sm:py-20">
        <div className="mx-auto max-w-6xl">
          <SectionHead eyebrow={t('Book online')} title={t('Book your appointment')}
            intro={data.deposit ? t('Pick your services and choose a time.') : business.auto_confirm ? t('Pick your services, choose a time and you’re confirmed straight away.') : t('Pick your services and a time — we’ll confirm your request shortly.')} />
          {data.services.length === 0 || data.staff.length === 0 ? (
            <div className="bs-card p-8 text-center text-[var(--bs-muted)]">{t('Online booking is being set up. Please check back soon.')}{phone && <> <a dir="ltr" className="underline" href={`tel:${phone}`}>{phone}</a></>}</div>
          ) : (
            <BookingFlow slug={slug} data={data} embedded preview={preview} {...visitor} />
          )}
        </div>
      </section>
    ),
    about: () => (
      <section id="about" key="about" className="scroll-mt-16 px-5 py-16 sm:px-8 sm:py-20" style={{ background: 'var(--bs-surface)' }}>
        <div className={`mx-auto grid max-w-6xl gap-10 ${c.gallery[0] ? 'lg:grid-cols-[1fr_0.9fr] lg:items-center' : ''}`}>
          <div>
            <SectionHead eyebrow={t('About us')} title={t('Welcome to {salon}', { salon: c.name })} />
            {c.about && <p className="max-w-2xl text-[17px] leading-relaxed whitespace-pre-line text-[var(--bs-text)] opacity-90"><bdi>{c.about}</bdi></p>}
            {c.highlights.length > 0 && (
              <ul className="mt-8 grid gap-3 sm:grid-cols-2">
                {c.highlights.map((h) => (
                  <li key={h} className="flex items-center gap-3 text-[15px] font-medium"><span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full" style={{ background: 'var(--bs-primary-soft)', color: 'var(--bs-primary)' }}><Sparkles className="h-4 w-4" /></span><bdi>{h}</bdi></li>
                ))}
              </ul>
            )}
          </div>
          {c.gallery[0] && (
            <div className={`aspect-[4/3] overflow-hidden ${site.style.image === 'arch' ? 'bs-arch' : 'bs-img'}`}><img src={c.gallery[0].url} alt={c.gallery[0].caption || c.name} className="h-full w-full object-cover" loading="lazy" /></div>
          )}
        </div>
      </section>
    ),
    team: () => (
      <section id="team" key="team" className="scroll-mt-16 px-5 py-16 sm:px-8 sm:py-20">
        <div className="mx-auto max-w-6xl">
          <SectionHead eyebrow={t('Our team')} title={t('Meet the people behind your look')} />
          <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
            {data.staff.map((p) => (
              <li key={p.id} className="bs-card flex flex-col items-center p-5 text-center">
                <div className={`overflow-hidden ${site.style.image === 'square' ? 'rounded-[var(--bs-img-radius)]' : 'rounded-full'}`}>
                  {p.photo ? <img src={p.photo} alt={p.name} className="h-24 w-24 object-cover sm:h-28 sm:w-28" loading="lazy" /> : <StaffAvatar name={p.name} photo={null} size={104} />}
                </div>
                <p className="bs-h mt-4 text-lg" style={{ textTransform: 'none', letterSpacing: 'normal' }}><bdi>{p.name}</bdi></p>
                {(p.level || p.title) && <p className="mt-0.5 text-sm text-[var(--bs-muted)]"><bdi>{[p.level, p.title].filter(Boolean).join(' · ')}</bdi></p>}
                {askStaff && <button onClick={() => bookWith(p.id)} className="mt-4 text-sm font-semibold underline-offset-4 hover:underline" style={{ color: 'var(--bs-primary)' }}>{t('Book with {name}', { name: p.name.split(' ')[0] })}</button>}
              </li>
            ))}
          </ul>
        </div>
      </section>
    ),
    offers: () => (
      <section id="offers" key="offers" className="scroll-mt-16 px-5 py-16 sm:px-8 sm:py-20" style={{ background: 'var(--bs-surface)' }}>
        <div className="mx-auto max-w-6xl">
          <SectionHead eyebrow={t('Memberships & offers')} title={t('More for less')} intro={t('Ask us at your next visit, or mention it in your booking notes.')} />
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {offers.memberships.map((m) => (
              <article key={m.id} className="bs-card relative flex flex-col p-6">
                <span className="absolute end-5 top-5 rounded-full px-2.5 py-1 text-xs font-semibold" style={{ background: 'var(--bs-primary)', color: 'var(--bs-on-primary)' }}>{t('Membership')}</span>
                <h3 className="bs-h pe-24 text-xl" style={{ textTransform: 'none', letterSpacing: 'normal' }}><bdi>{m.name}</bdi></h3>
                <p className="mt-3"><span className="bs-h text-3xl" style={{ textTransform: 'none' }}>{money(m.price)}</span><span className="text-sm text-[var(--bs-muted)]"> {m.period === 'yearly' ? t('/ year') : m.period === 'quarterly' ? t('/ quarter') : t('/ month')}</span></p>
                {m.description && <p className="mt-3 text-sm text-[var(--bs-muted)]"><bdi>{m.description}</bdi></p>}
                <ul className="mt-4 space-y-1.5 text-sm">
                  {Number(m.discount) > 0 && <li className="flex gap-2"><Sparkles className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--bs-primary)' }} />{t('{percent}% off services', { percent: String(Number(m.discount)) })}</li>}
                  {m.services.map((s) => <li key={s} className="flex gap-2"><Sparkles className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--bs-primary)' }} />{t('{service} included', { service: s })}</li>)}
                </ul>
              </article>
            ))}
            {offers.packages.map((k) => (
              <article key={k.id} className="bs-card flex flex-col p-6">
                <p className="bs-eyebrow">{t('Package')}</p>
                <h3 className="bs-h mt-2 text-xl" style={{ textTransform: 'none', letterSpacing: 'normal' }}><bdi>{k.name}</bdi></h3>
                <p className="mt-3 bs-h text-3xl" style={{ textTransform: 'none' }}>{money(k.price)}</p>
                {k.description && <p className="mt-3 text-sm text-[var(--bs-muted)]"><bdi>{k.description}</bdi></p>}
                {k.services.length > 0 && <p className="mt-4 text-sm"><bdi>{k.services.join(' · ')}</bdi></p>}
                {k.validity_days ? <p className="mt-auto pt-4 text-xs text-[var(--bs-muted)]">{t('Valid for {days}', { days: L.days(k.validity_days) })}</p> : null}
              </article>
            ))}
            {offers.deals.map((d) => (
              <article key={d.id} className="bs-card flex flex-col p-6" style={{ background: 'var(--bs-primary-soft)' }}>
                <p className="bs-eyebrow">{t('Special offer')}</p>
                <h3 className="bs-h mt-2 text-xl" style={{ textTransform: 'none', letterSpacing: 'normal' }}><bdi>{d.name}</bdi></h3>
                <p className="mt-3 bs-h text-3xl" style={{ textTransform: 'none' }}>{money(d.price)}</p>
                {d.description && <p className="mt-3 text-sm text-[var(--bs-muted)]"><bdi>{d.description}</bdi></p>}
                {d.services.length > 0 && <p className="mt-4 text-sm"><bdi>{d.services.join(' + ')}</bdi></p>}
              </article>
            ))}
          </div>
        </div>
      </section>
    ),
    gallery: () => (
      <section id="gallery" key="gallery" className="scroll-mt-16 px-5 py-16 sm:px-8 sm:py-20">
        <div className="mx-auto max-w-6xl">
          <SectionHead eyebrow={t('Gallery')} title={t('Inside the studio')} />
          {site.layout.gallery === 'strip' ? (
            <div className="-mx-5 flex snap-x gap-4 overflow-x-auto px-5 pb-2 sm:-mx-8 sm:px-8">
              {c.gallery.map((g, i) => (
                <button key={g.url} onClick={() => setLightbox(i)} className="w-[72%] shrink-0 snap-start sm:w-[38%]">
                  <img src={g.url} alt={g.caption || t('{salon} photo {number}', { salon: c.name, number: String(i + 1) })} loading="lazy" className="bs-img aspect-[3/4] w-full" />
                  {g.caption && <p className="mt-2 text-start text-sm text-[var(--bs-muted)]"><bdi>{g.caption}</bdi></p>}
                </button>
              ))}
            </div>
          ) : (
            <div className={site.layout.gallery === 'mosaic' ? 'grid auto-rows-[150px] grid-cols-2 gap-3 sm:auto-rows-[200px] md:grid-cols-4' : 'grid grid-cols-2 gap-3 md:grid-cols-3'}>
              {c.gallery.map((g, i) => (
                <button key={g.url} onClick={() => setLightbox(i)}
                  className={`group relative overflow-hidden rounded-[var(--bs-img-radius)] ${site.layout.gallery === 'mosaic' ? mosaicSpan(i, c.gallery.length) : 'aspect-square'}`}>
                  <img src={g.url} alt={g.caption || t('{salon} photo {number}', { salon: c.name, number: String(i + 1) })} loading="lazy" className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.04]" />
                  {g.caption && <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/60 to-transparent p-3 text-start text-sm text-white opacity-0 transition-opacity group-hover:opacity-100"><bdi>{g.caption}</bdi></span>}
                </button>
              ))}
            </div>
          )}
        </div>
      </section>
    ),
    contact: () => (
      <section id="contact" key="contact" className="scroll-mt-16 px-5 py-16 sm:px-8 sm:py-20" style={{ background: 'var(--bs-surface)' }}>
        <div className="mx-auto grid max-w-6xl gap-10 lg:grid-cols-2">
          <div>
            <SectionHead eyebrow={t('Visit us')} title={t('Hours & contact')} />
            <ul className="space-y-4 text-[15px]">
              {address && <li className="flex gap-3"><MapPin className="mt-0.5 h-5 w-5 shrink-0 text-[var(--bs-primary)]" /><span><bdi>{address}</bdi>{mapUrl && <> · <a href={mapUrl} target="_blank" rel="noopener noreferrer" className="font-semibold underline-offset-4 hover:underline" style={{ color: 'var(--bs-primary)' }}>{t('Get directions')}</a></>}</span></li>}
              {phone && <li className="flex gap-3"><Phone className="mt-0.5 h-5 w-5 shrink-0 text-[var(--bs-primary)]" /><a href={`tel:${phone}`} dir="ltr" className="hover:underline">{phone}</a></li>}
              {wa && <li className="flex gap-3"><Icon.whatsapp className="mt-0.5 h-5 w-5 shrink-0 text-[var(--bs-primary)]" /><a href={`https://wa.me/${wa}`} target="_blank" rel="noopener noreferrer" className="hover:underline">{t('Message us on WhatsApp')}</a></li>}
              {site.contact.email && <li className="flex gap-3"><Mail className="mt-0.5 h-5 w-5 shrink-0 text-[var(--bs-primary)]" /><a href={`mailto:${site.contact.email}`} className="hover:underline">{site.contact.email}</a></li>}
              {site.contact.website && <li className="flex gap-3"><Globe className="mt-0.5 h-5 w-5 shrink-0 text-[var(--bs-primary)]" /><a href={site.contact.website} target="_blank" rel="noopener noreferrer" className="hover:underline">{site.contact.website.replace(/^https:\/\/(www\.)?/, '').replace(/\/$/, '')}</a></li>}
            </ul>
            {socials.length > 0 && (
              <div className="mt-8 flex gap-2">
                {socials.map((k) => { const I = Icon[k]; return (
                  <a key={k} href={site.contact[k]} target="_blank" rel="noopener noreferrer" aria-label={k} className="bs-btn-ghost flex h-11 w-11 items-center justify-center"><I className="h-5 w-5" /></a>
                ) })}
              </div>
            )}
          </div>
          {hours.length > 0 && (
            <div className="bs-card p-6 sm:p-8" style={{ background: 'var(--bs-bg)' }}>
              <p className="bs-h text-lg" style={{ textTransform: 'none', letterSpacing: 'normal' }}>{t('Opening hours')}</p>
              <dl className="mt-4 divide-y divide-[var(--bs-border)] text-[15px]">
                {weekOrder.map((wd) => { const open = dayHours(wd); return (
                  <div key={wd} className={`flex justify-between gap-4 py-2.5 ${wd === todayWd ? 'font-semibold' : ''}`}>
                    <dt>{dayName(wd)}{wd === todayWd && <span className="ms-2 rounded-full px-2 py-0.5 text-[11px] font-semibold" style={{ background: 'var(--bs-primary-soft)', color: 'var(--bs-primary)' }}>{t('Today')}</span>}</dt>
                    <dd className={open ? '' : 'text-[var(--bs-muted)]'}>{open ?? t('Closed')}</dd>
                  </div>
                ) })}
              </dl>
            </div>
          )}
        </div>
      </section>
    ),
  }

  return (
    <div dir={L.dir} lang={L.lang} className="bs-root min-h-screen" style={vars} data-btn={site.style.button} data-theme={dark ? 'dark' : 'light'}>
      {c.announcement && (
        <div className="px-4 py-2 text-center text-[13px] font-medium" style={{ background: 'var(--bs-primary)', color: 'var(--bs-on-primary)' }}><bdi>{c.announcement}</bdi></div>
      )}
      <header className={`sticky top-0 z-40 border-b border-[var(--bs-border)] backdrop-blur-md`} style={{ background: `color-mix(in srgb, var(--bs-bg) 86%, transparent)` }}>
        <div className="mx-auto flex h-16 max-w-6xl items-center gap-4 px-5 sm:px-8">
          <a href="#top" onClick={(e) => { e.preventDefault(); window.scrollTo({ top: 0, behavior: 'smooth' }) }} className="flex min-w-0 items-center gap-3">
            {c.logo
              ? <img src={c.logo} alt={c.name} className="h-10 max-w-[130px] object-contain" />
              : <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--bs-radius-sm)] text-sm font-bold" style={{ background: 'var(--bs-primary)', color: 'var(--bs-on-primary)' }}>{initials(c.name)}</span>}
            <span dir="auto" className={`bs-h truncate text-lg ${c.logo ? 'hidden sm:block' : ''}`} style={{ letterSpacing: site.typography.uppercase ? '0.12em' : undefined }}>{c.name}</span>
          </a>
          <nav className="ms-auto hidden items-center gap-6 text-sm md:flex" aria-label={t('Sections')}>
            {sections.filter((k) => navLabel[k]).map((k) => <a key={k} href={`#${k}`} className="text-[var(--bs-muted)] transition-colors hover:text-[var(--bs-text)]">{navLabel[k]}</a>)}
          </nav>
          {!preview && <LanguageSwitch site className="ms-auto md:ms-0" />}
          {/* phones have the button at the bottom of the screen: keep this row for the name and the language */}
          <button onClick={goBook} className="bs-btn inline-flex h-10 shrink-0 items-center px-5 text-sm font-semibold max-sm:hidden">{cta}</button>
        </div>
      </header>

      <main id="top">
        {hero}
        {sections.map((k) => render[k]())}
      </main>

      <footer className="border-t border-[var(--bs-border)] px-5 py-10 sm:px-8">
        <div className="mx-auto flex max-w-6xl flex-col items-center gap-4 text-center text-sm text-[var(--bs-muted)] sm:flex-row sm:justify-between sm:text-start">
          <p>© {new Date().getFullYear()} <bdi>{c.name}</bdi>{address && <> · <bdi>{address}</bdi></>}</p>
          <a href="https://snip-force.com" target="_blank" rel="noopener noreferrer" className="text-xs hover:text-[var(--bs-text)]">{t('Online booking by SnipForce')}</a>
        </div>
      </footer>

      {/* phones: a book button that stays in reach until the booking section is on screen */}
      {!bookInView && sections.includes('booking') && (
        <div className="fixed inset-x-0 bottom-0 z-30 p-3 md:hidden" style={{ background: `linear-gradient(transparent, color-mix(in srgb, var(--bs-bg) 92%, transparent) 40%)` }}>
          <button onClick={goBook} className="bs-btn bs-btn-solid flex h-12 w-full items-center justify-center gap-2 text-[15px] font-semibold shadow-lg">{cta}<ArrowRight className="h-4 w-4 rtl:-scale-x-100" /></button>
        </div>
      )}

      {lightbox !== null && c.gallery[lightbox] && (
        <div role="dialog" aria-modal="true" aria-label={t('Photo')} className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-4" onClick={() => setLightbox(null)}
          onKeyDown={(e) => { if (e.key === 'Escape') setLightbox(null); if (e.key === 'ArrowRight') setLightbox((i) => ((i ?? 0) + 1) % c.gallery.length); if (e.key === 'ArrowLeft') setLightbox((i) => ((i ?? 0) - 1 + c.gallery.length) % c.gallery.length) }} tabIndex={-1} ref={(el) => el?.focus()}>
          <button aria-label={t('Close')} className="absolute right-4 top-4 rounded-full bg-white/10 p-2 text-white hover:bg-white/20" onClick={() => setLightbox(null)}><X className="h-5 w-5" /></button>
          {c.gallery.length > 1 && <button aria-label={t('Previous photo')} className="absolute left-3 rounded-full bg-white/10 p-2 text-white hover:bg-white/20" onClick={(e) => { e.stopPropagation(); setLightbox((i) => ((i ?? 0) - 1 + c.gallery.length) % c.gallery.length) }}><ChevronLeft className="h-6 w-6" /></button>}
          <figure className="max-h-full max-w-5xl" onClick={(e) => e.stopPropagation()}>
            <img src={c.gallery[lightbox].url} alt={c.gallery[lightbox].caption || c.name} className="max-h-[82vh] w-auto rounded-lg object-contain" />
            {c.gallery[lightbox].caption && <figcaption className="mt-3 text-center text-sm text-white/80"><bdi>{c.gallery[lightbox].caption}</bdi></figcaption>}
          </figure>
          {c.gallery.length > 1 && <button aria-label={t('Next photo')} className="absolute right-3 rounded-full bg-white/10 p-2 text-white hover:bg-white/20" onClick={(e) => { e.stopPropagation(); setLightbox((i) => ((i ?? 0) + 1) % c.gallery.length) }}><ChevronRight className="h-6 w-6" /></button>}
        </div>
      )}
    </div>
  )
}
