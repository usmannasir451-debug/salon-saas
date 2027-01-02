/**
 * Booking website design: types, presets, defaults and the helpers that turn a salon's saved
 * design into CSS variables. The design is stored in `booking_sites` (draft + published, see
 * supabase/migrations/20270101a_booking_website.sql) as *overrides* on top of a preset, so a salon
 * that never customised anything simply gets the default preset.
 */

export type FontKey =
  | 'inter' | 'manrope' | 'dm-sans' | 'outfit' | 'montserrat' | 'josefin-sans' | 'space-grotesk'
  | 'playfair-display' | 'cormorant-garamond' | 'fraunces' | 'lora' | 'bodoni-moda'
export type PresetKey = 'modern' | 'luxury' | 'minimal' | 'elegant' | 'classic' | 'bold'
export type SectionKey = 'booking' | 'about' | 'team' | 'offers' | 'gallery' | 'contact'
export type HeroLayout = 'split' | 'centered' | 'banner' | 'minimal'
export type CardStyle = 'flat' | 'bordered' | 'shadow' | 'outline-bold'
export type ButtonStyle = 'solid' | 'outline' | 'pill'
export type ImageStyle = 'rounded' | 'square' | 'arch'
export type GalleryLayout = 'grid' | 'mosaic' | 'strip'
export type Theme = 'light' | 'dark'

export type SiteColors = {
  primary: string; secondary: string; accent: string
  background: string; surface: string; text: string; muted: string
  /** button fill (defaults to primary) and the text on it (defaults to black/white for contrast) */
  button: string; buttonText: string
}
export type GalleryImage = { url: string; caption?: string }
export type SiteContact = {
  phone?: string; whatsapp?: string; email?: string; address?: string; map?: string
  instagram?: string; facebook?: string; tiktok?: string; youtube?: string; website?: string
}
export type SiteConfig = {
  preset?: PresetKey
  theme?: Theme
  colors?: Partial<SiteColors>
  typography?: { heading?: FontKey; body?: FontKey; scale?: 'compact' | 'regular' | 'large'; headingWeight?: number; uppercase?: boolean }
  style?: { radius?: number; card?: CardStyle; button?: ButtonStyle; image?: ImageStyle }
  layout?: { hero?: HeroLayout; overlay?: number; gallery?: GalleryLayout; sections?: { key: SectionKey; on: boolean }[] }
  content?: {
    name?: string; tagline?: string; about?: string; logo?: string; hero?: string
    gallery?: GalleryImage[]; cta?: string; announcement?: string; highlights?: string[]
  }
  contact?: SiteContact
  seo?: { title?: string; description?: string }
}

/** Everything resolved: what the page actually renders. */
export type ResolvedSite = {
  preset: PresetKey
  theme: Theme
  colors: SiteColors
  typography: { heading: FontKey; body: FontKey; scale: 'compact' | 'regular' | 'large'; headingWeight: number; uppercase: boolean }
  style: { radius: number; card: CardStyle; button: ButtonStyle; image: ImageStyle }
  layout: { hero: HeroLayout; overlay: number; gallery: GalleryLayout; sections: { key: SectionKey; on: boolean }[] }
  content: { name: string; tagline: string; about: string; logo: string | null; hero: string | null; gallery: GalleryImage[]; cta: string; announcement: string; highlights: string[] }
  contact: SiteContact
  seo: { title: string; description: string }
}

export const FONTS: Record<FontKey, { label: string; family: string; kind: 'sans' | 'serif' }> = {
  'inter': { label: 'Inter', family: "'SF Inter', system-ui, sans-serif", kind: 'sans' },
  'manrope': { label: 'Manrope', family: "'SF Manrope', system-ui, sans-serif", kind: 'sans' },
  'dm-sans': { label: 'DM Sans', family: "'SF DM Sans', system-ui, sans-serif", kind: 'sans' },
  'outfit': { label: 'Outfit', family: "'SF Outfit', system-ui, sans-serif", kind: 'sans' },
  'montserrat': { label: 'Montserrat', family: "'SF Montserrat', system-ui, sans-serif", kind: 'sans' },
  'josefin-sans': { label: 'Josefin Sans', family: "'SF Josefin Sans', system-ui, sans-serif", kind: 'sans' },
  'space-grotesk': { label: 'Space Grotesk', family: "'SF Space Grotesk', system-ui, sans-serif", kind: 'sans' },
  'playfair-display': { label: 'Playfair Display', family: "'SF Playfair Display', Georgia, serif", kind: 'serif' },
  'cormorant-garamond': { label: 'Cormorant Garamond', family: "'SF Cormorant Garamond', Georgia, serif", kind: 'serif' },
  'fraunces': { label: 'Fraunces', family: "'SF Fraunces', Georgia, serif", kind: 'serif' },
  'lora': { label: 'Lora', family: "'SF Lora', Georgia, serif", kind: 'serif' },
  'bodoni-moda': { label: 'Bodoni Moda', family: "'SF Bodoni Moda', Georgia, serif", kind: 'serif' },
}

export const SECTIONS: Record<SectionKey, { label: string; hint: string }> = {
  booking: { label: 'Book online', hint: 'Services, team, times and booking' },
  about: { label: 'About', hint: 'Your story and highlights' },
  team: { label: 'Team', hint: 'Photos and titles of your team' },
  offers: { label: 'Memberships & offers', hint: 'Memberships, packages and deals' },
  gallery: { label: 'Gallery', hint: 'Photos of your salon and work' },
  contact: { label: 'Hours & contact', hint: 'Opening hours, map, phone and social links' },
}
export const DEFAULT_SECTIONS: { key: SectionKey; on: boolean }[] =
  (['booking', 'about', 'team', 'offers', 'gallery', 'contact'] as SectionKey[]).map((key) => ({ key, on: true }))

type PresetDef = {
  label: string; blurb: string; theme: Theme
  light: Omit<SiteColors, 'button' | 'buttonText'>; dark: Omit<SiteColors, 'button' | 'buttonText'>
  typography: ResolvedSite['typography']; style: ResolvedSite['style']; hero: HeroLayout; overlay: number; gallery: GalleryLayout
}

export const PRESETS: Record<PresetKey, PresetDef> = {
  modern: {
    label: 'Modern', blurb: 'Clean, friendly and bright', theme: 'light',
    light: { primary: '#3c3591', secondary: '#ece9fb', accent: '#e0457b', background: '#f7f7fa', surface: '#ffffff', text: '#17163a', muted: '#6c6b86' },
    dark: { primary: '#8f86ff', secondary: '#2a2850', accent: '#ff6f9c', background: '#0f0e1c', surface: '#1a1930', text: '#f3f2fb', muted: '#a3a1c0' },
    typography: { heading: 'manrope', body: 'inter', scale: 'regular', headingWeight: 700, uppercase: false },
    style: { radius: 14, card: 'bordered', button: 'solid', image: 'rounded' }, hero: 'split', overlay: 35, gallery: 'grid',
  },
  luxury: {
    label: 'Luxury', blurb: 'Black, gold and quiet confidence', theme: 'dark',
    light: { primary: '#9b7a3c', secondary: '#efe7d8', accent: '#1c1a17', background: '#faf7f1', surface: '#ffffff', text: '#1c1a17', muted: '#7a7264' },
    dark: { primary: '#c8a45d', secondary: '#2a251c', accent: '#e9d8b4', background: '#0d0c0b', surface: '#171512', text: '#f4efe5', muted: '#a69c8a' },
    typography: { heading: 'cormorant-garamond', body: 'montserrat', scale: 'large', headingWeight: 500, uppercase: true },
    style: { radius: 2, card: 'bordered', button: 'outline', image: 'square' }, hero: 'banner', overlay: 55, gallery: 'mosaic',
  },
  minimal: {
    label: 'Minimal', blurb: 'Quiet, airy and type-led', theme: 'light',
    light: { primary: '#111111', secondary: '#f1f1f1', accent: '#8a8a8a', background: '#ffffff', surface: '#ffffff', text: '#111111', muted: '#6b6b6b' },
    dark: { primary: '#f2f2f2', secondary: '#1d1d1d', accent: '#9a9a9a', background: '#0b0b0b', surface: '#111111', text: '#f2f2f2', muted: '#9a9a9a' },
    typography: { heading: 'dm-sans', body: 'dm-sans', scale: 'regular', headingWeight: 600, uppercase: false },
    style: { radius: 6, card: 'flat', button: 'solid', image: 'square' }, hero: 'minimal', overlay: 20, gallery: 'strip',
  },
  elegant: {
    label: 'Elegant', blurb: 'Soft blush, serif headlines', theme: 'light',
    light: { primary: '#9c4f5f', secondary: '#f3e4df', accent: '#c88f6d', background: '#fbf6f3', surface: '#ffffff', text: '#3a2a2d', muted: '#8a7376' },
    dark: { primary: '#e7a4b1', secondary: '#3a2629', accent: '#e2b494', background: '#1a1214', surface: '#24191c', text: '#f7ecee', muted: '#bfa5aa' },
    typography: { heading: 'playfair-display', body: 'outfit', scale: 'regular', headingWeight: 500, uppercase: false },
    style: { radius: 22, card: 'shadow', button: 'pill', image: 'arch' }, hero: 'centered', overlay: 30, gallery: 'mosaic',
  },
  classic: {
    label: 'Classic', blurb: 'Deep green, cream and craft', theme: 'light',
    light: { primary: '#1f3d36', secondary: '#e9e1cf', accent: '#b08a4a', background: '#f6f1e7', surface: '#fffdf8', text: '#1f2421', muted: '#6d6a5f' },
    dark: { primary: '#d2b47a', secondary: '#23302b', accent: '#9fc2b4', background: '#111a17', surface: '#18231f', text: '#f1ece0', muted: '#a9a594' },
    typography: { heading: 'fraunces', body: 'lora', scale: 'regular', headingWeight: 600, uppercase: false },
    style: { radius: 8, card: 'bordered', button: 'solid', image: 'rounded' }, hero: 'split', overlay: 40, gallery: 'grid',
  },
  bold: {
    label: 'Bold', blurb: 'Loud colour, chunky shapes', theme: 'light',
    light: { primary: '#ff3d71', secondary: '#fff1c2', accent: '#ffd23f', background: '#fffaf0', surface: '#ffffff', text: '#16141f', muted: '#5c5868' },
    dark: { primary: '#ff5c88', secondary: '#2a2440', accent: '#ffd23f', background: '#121019', surface: '#1c1926', text: '#fbf8ff', muted: '#b3aec4' },
    typography: { heading: 'space-grotesk', body: 'outfit', scale: 'large', headingWeight: 700, uppercase: false },
    style: { radius: 18, card: 'outline-bold', button: 'pill', image: 'rounded' }, hero: 'centered', overlay: 45, gallery: 'grid',
  },
}
export const PRESET_KEYS = Object.keys(PRESETS) as PresetKey[]

const HEX = /^#[0-9a-fA-F]{6}$/
const pick = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T => (typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback)
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const num = (v: unknown, lo: number, hi: number, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : fallback)

/** Only https (or a local dev http) addresses, never javascript:, data: … */
export function safeUrl(v: unknown, opts: { allowHttp?: boolean } = {}): string | null {
  if (typeof v !== 'string') return null
  const s = v.trim()
  if (!s || s.length > 600 || /[\s"'<>\\]/.test(s)) return null
  try {
    const u = new URL(s)
    if (u.protocol === 'https:') return u.toString()
    if (u.protocol === 'http:' && (opts.allowHttp || u.hostname === 'localhost' || u.hostname === '127.0.0.1')) return u.toString()
  } catch { /* not a URL */ }
  return null
}

/** Digits for wa.me links (local numbers keep their leading digits; the salon's country code is added when given). */
export function whatsappDigits(raw: string | undefined, countryCode?: string): string | null {
  if (!raw) return null
  let d = raw.replace(/[^0-9+]/g, '')
  if (!d) return null
  if (d.startsWith('+')) return d.slice(1).replace(/\D/g, '') || null
  if (d.startsWith('00')) return d.slice(2)
  if (countryCode && d.startsWith('0')) d = countryCode + d.slice(1)
  return d.replace(/\D/g, '') || null
}

/** The design to render: preset → theme palette → the salon's own overrides, everything checked. */
export function resolveSite(config: SiteConfig | null | undefined, business: { name: string; logo?: string | null; phone?: string | null; address?: string | null }): ResolvedSite {
  const c: SiteConfig = config && typeof config === 'object' ? config : {}
  const preset = pick(c.preset, PRESET_KEYS, 'modern')
  const p = PRESETS[preset]
  const theme = pick(c.theme, ['light', 'dark'] as const, p.theme)
  const base = theme === 'dark' ? p.dark : p.light
  const colors = { ...base, button: base.primary, buttonText: '' } as SiteColors
  for (const [k, v] of Object.entries(c.colors ?? {})) {
    if (k in colors && typeof v === 'string' && HEX.test(v)) (colors as Record<string, string>)[k] = v.toLowerCase()
  }
  if (!(c.colors?.button && HEX.test(c.colors.button))) colors.button = colors.primary
  if (!(c.colors?.buttonText && HEX.test(c.colors.buttonText))) colors.buttonText = readableOn(colors.button)
  const fontKeys = Object.keys(FONTS) as FontKey[]
  const t = c.typography ?? {}
  const s = c.style ?? {}
  const l = c.layout ?? {}
  const sections = normalizeSections(l.sections)
  const ct = c.content ?? {}
  const gallery = Array.isArray(ct.gallery)
    ? ct.gallery.map((g) => ({ url: safeUrl(g?.url) ?? '', caption: str(g?.caption, 120) })).filter((g) => g.url).slice(0, 12)
    : []
  const contact: SiteContact = {}
  const cc = c.contact ?? {}
  for (const k of ['instagram', 'facebook', 'tiktok', 'youtube', 'website', 'map'] as const) { const u = safeUrl(cc[k]); if (u && u.startsWith('https://')) contact[k] = u }
  for (const k of ['phone', 'whatsapp'] as const) { const v = str(cc[k], 25); if (/^[+0-9 ()-]{3,25}$/.test(v)) contact[k] = v }
  const em = str(cc.email, 120); if (/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(em)) contact.email = em
  const ad = str(cc.address, 300); if (ad) contact.address = ad
  if (!contact.phone && business.phone) contact.phone = business.phone
  if (!contact.address && business.address) contact.address = business.address
  const name = str(ct.name, 80) || business.name
  return {
    preset, theme, colors,
    typography: {
      heading: pick(t.heading, fontKeys, p.typography.heading), body: pick(t.body, fontKeys, p.typography.body),
      scale: pick(t.scale, ['compact', 'regular', 'large'] as const, p.typography.scale),
      headingWeight: num(t.headingWeight, 300, 800, p.typography.headingWeight),
      uppercase: typeof t.uppercase === 'boolean' ? t.uppercase : p.typography.uppercase,
    },
    style: {
      radius: num(s.radius, 0, 28, p.style.radius),
      card: pick(s.card, ['flat', 'bordered', 'shadow', 'outline-bold'] as const, p.style.card),
      button: pick(s.button, ['solid', 'outline', 'pill'] as const, p.style.button),
      image: pick(s.image, ['rounded', 'square', 'arch'] as const, p.style.image),
    },
    layout: {
      hero: pick(l.hero, ['split', 'centered', 'banner', 'minimal'] as const, p.hero),
      overlay: num(l.overlay, 0, 85, p.overlay),
      gallery: pick(l.gallery, ['grid', 'mosaic', 'strip'] as const, p.gallery),
      sections,
    },
    content: {
      name, tagline: str(ct.tagline, 140), about: str(ct.about, 2000),
      logo: safeUrl(ct.logo) ?? safeUrl(business.logo) ?? null, hero: safeUrl(ct.hero),
      gallery, cta: str(ct.cta, 30) || 'Book now', announcement: str(ct.announcement, 160),
      highlights: Array.isArray(ct.highlights) ? ct.highlights.map((h) => str(h, 60)).filter(Boolean).slice(0, 4) : [],
    },
    contact,
    seo: { title: str(c.seo?.title, 70) || `${name} — Book online`, description: str(c.seo?.description, 200) || str(ct.tagline, 140) || `Book an appointment at ${name} online in a few taps.` },
  }
}

/** Keeps the saved order, drops unknown/duplicate keys and adds any section that is missing (switched on). */
export function normalizeSections(list: unknown): { key: SectionKey; on: boolean }[] {
  const out: { key: SectionKey; on: boolean }[] = []
  if (Array.isArray(list)) {
    for (const x of list) {
      const key = (x as { key?: unknown })?.key
      if (typeof key === 'string' && key in SECTIONS && !out.some((o) => o.key === key)) out.push({ key: key as SectionKey, on: (x as { on?: unknown }).on !== false })
    }
  }
  for (const d of DEFAULT_SECTIONS) if (!out.some((o) => o.key === d.key)) out.push({ ...d })
  return out
}

// ─── colour maths ───────────────────────────────────────────────────────────
export function hexToRgb(hex: string): [number, number, number] {
  const h = HEX.test(hex) ? hex.slice(1) : '000000'
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
}
const toHex = (r: number, g: number, b: number) => '#' + [r, g, b].map((x) => Math.round(Math.min(255, Math.max(0, x))).toString(16).padStart(2, '0')).join('')
/** a weighted mix of two colours (w = share of `a`) */
export function mix(a: string, b: string, w: number): string {
  const [r1, g1, b1] = hexToRgb(a); const [r2, g2, b2] = hexToRgb(b)
  return toHex(r1 * w + r2 * (1 - w), g1 * w + g2 * (1 - w), b1 * w + b2 * (1 - w))
}
export function luminance(hex: string): number {
  const ch = hexToRgb(hex).map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 })
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2]
}
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}
/** black or white, whichever reads better on the colour */
export function readableOn(bg: string): string {
  return contrast(bg, '#ffffff') >= contrast(bg, '#111111') ? '#ffffff' : '#111111'
}
export const rgba = (hex: string, a: number) => { const [r, g, b] = hexToRgb(hex); return `rgba(${r}, ${g}, ${b}, ${a})` }

/** Problems worth flagging in the builder (text that would be hard to read). */
export function contrastWarnings(site: ResolvedSite): string[] {
  const c = site.colors
  const out: string[] = []
  if (contrast(c.text, c.background) < 4.5) out.push('Text is hard to read on the background colour.')
  if (contrast(c.text, c.surface) < 4.5) out.push('Text is hard to read on the card colour.')
  if (contrast(c.buttonText, c.button) < 3) out.push('Button text is hard to read on the button colour.')
  if (contrast(c.muted, c.surface) < 3) out.push('Secondary text is very faint on cards.')
  return out
}

/** CSS custom properties for the page root. Everything on the page reads these. */
export function siteCssVars(site: ResolvedSite): Record<string, string> {
  const c = site.colors
  const dark = luminance(c.background) < 0.2
  const scale = site.typography.scale === 'compact' ? 0.94 : site.typography.scale === 'large' ? 1.08 : 1
  const r = site.style.radius
  return {
    '--bs-primary': c.primary, '--bs-secondary': c.secondary, '--bs-accent': c.accent,
    '--bs-bg': c.background, '--bs-surface': c.surface, '--bs-text': c.text, '--bs-muted': c.muted,
    '--bs-button': c.button, '--bs-on-button': c.buttonText, '--bs-on-primary': readableOn(c.primary),
    '--bs-border': mix(c.text, c.surface, dark ? 0.16 : 0.12),
    '--bs-border-strong': site.style.card === 'outline-bold' ? c.text : mix(c.text, c.surface, dark ? 0.3 : 0.22),
    '--bs-subtle': mix(c.text, c.surface, dark ? 0.06 : 0.035),
    '--bs-primary-soft': rgba(c.primary, dark ? 0.18 : 0.1),
    '--bs-ring': rgba(c.primary, 0.28),
    '--bs-radius': `${r}px`, '--bs-radius-sm': `${Math.round(r * 0.65)}px`, '--bs-radius-lg': `${Math.round(r * 1.35)}px`,
    '--bs-radius-btn': site.style.button === 'pill' ? '999px' : `${Math.round(r * 0.75)}px`,
    '--bs-heading': FONTS[site.typography.heading].family, '--bs-body': FONTS[site.typography.body].family,
    '--bs-heading-weight': String(site.typography.headingWeight),
    '--bs-heading-transform': site.typography.uppercase ? 'uppercase' : 'none',
    '--bs-heading-tracking': site.typography.uppercase ? '0.08em' : FONTS[site.typography.heading].kind === 'serif' ? '-0.005em' : '-0.02em',
    '--bs-scale': String(scale),
    '--bs-shadow': site.style.card === 'shadow' ? `0 1px 2px ${rgba('#000000', dark ? 0.4 : 0.04)}, 0 12px 32px -12px ${rgba(dark ? '#000000' : c.text, dark ? 0.6 : 0.16)}`
      : site.style.card === 'outline-bold' ? `4px 4px 0 ${c.text}` : 'none',
    '--bs-card-border': site.style.card === 'flat' ? 'transparent' : site.style.card === 'outline-bold' ? c.text : mix(c.text, c.surface, dark ? 0.16 : 0.12),
    '--bs-card-border-width': site.style.card === 'outline-bold' ? '2px' : '1px',
    '--bs-img-radius': site.style.image === 'square' ? `${Math.min(r, 4)}px` : `${Math.max(r, 10)}px`,
  }
}

/** A preset applied fresh: keeps the salon's words, pictures, contact and section order; resets looks. */
export function applyPreset(config: SiteConfig, preset: PresetKey): SiteConfig {
  return { preset, content: config.content, contact: config.contact, seo: config.seo, layout: config.layout?.sections ? { sections: config.layout.sections } : undefined }
}

/** Removes empty values so the saved draft stays small and only holds real choices. */
export function compactConfig<T>(v: T): T {
  if (Array.isArray(v)) return v.map(compactConfig) as T
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) {
      const y = compactConfig(x)
      if (y === undefined || y === null || y === '' || (typeof y === 'object' && !Array.isArray(y) && Object.keys(y as object).length === 0)) continue
      out[k] = y
    }
    return out as T
  }
  return v
}

/** Database error codes from the booking_site_* functions → friendly text. */
export const SITE_ERRORS: Record<string, string> = {
  INVALID_COLOR: 'One of the colours isn’t valid. Use the colour picker.',
  INVALID_IMAGE: 'One of the pictures couldn’t be used. Please upload it again.',
  INVALID_LINK: 'Social and map links must start with https://',
  INVALID_PHONE: 'Phone and WhatsApp numbers may only contain digits, spaces and + ( ) -',
  INVALID_EMAIL: 'Please check the email address.',
  TEXT_TOO_LONG: 'Some text is too long. Please shorten it.',
  SITE_TOO_LARGE: 'The design is too large to save. Remove some pictures or text.',
  NOT_ALLOWED: 'Only the salon owner can change the booking website.',
  SLUG_TAKEN: 'That link name is already taken.',
  SLUG_RESERVED: 'That link name is reserved. Please choose another.',
  SLUG_INVALID: 'Use 3–40 lowercase letters, numbers or dashes.',
}
export function siteErrorMessage(raw: string | null | undefined): string {
  if (!raw) return 'Something went wrong. Please try again.'
  const k = Object.keys(SITE_ERRORS).find((x) => raw.includes(x))
  return k ? SITE_ERRORS[k] : /booking_site|function/i.test(raw) ? 'The booking website needs the 1 Jan database update (20270101a_booking_website.sql).' : 'Something went wrong. Please try again.'
}

/** Offers shown on the page (from booking_page.site). */
export type SiteOffers = {
  memberships: { id: string; name: string; description: string | null; price: number; period: string; discount: number; services: string[] }[]
  packages: { id: string; name: string; description: string | null; price: number; validity_days: number | null; services: string[] }[]
  deals: { id: string; name: string; description: string | null; price: number; validity_days: number | null; services: string[] }[]
}
export type SitePayload = { config: SiteConfig | null; published_at?: string | null; slug: string | null } & Partial<SiteOffers>
