/**
 * Regional defaults. Picking a country during signup/onboarding pre-fills
 * currency, time zone, locale and date format — every value stays editable
 * in Settings, so no market needs a code change.
 */
export type RegionDefaults = {
  code: string
  name: string
  currency: string
  timezone: string
  locale: string
  dateFormat: string
  timeFormat: '12h' | '24h'
  weekStartsOn: 0 | 1 | 6
  taxLabel: string
  /** menus there normally show prices with tax included (a starting point; changeable in Settings) */
  taxInclusive: boolean
  phonePrefix: string
}

export const COUNTRIES: RegionDefaults[] = [
  { code: 'US', name: 'United States',        currency: 'USD', timezone: 'America/New_York',   locale: 'en-US', dateFormat: 'MMM d, yyyy', timeFormat: '12h', weekStartsOn: 0, taxLabel: 'Sales tax', phonePrefix: '+1', taxInclusive: false },
  { code: 'CA', name: 'Canada',               currency: 'CAD', timezone: 'America/Toronto',    locale: 'en-CA', dateFormat: 'MMM d, yyyy', timeFormat: '12h', weekStartsOn: 0, taxLabel: 'GST/HST',   phonePrefix: '+1', taxInclusive: false },
  { code: 'GB', name: 'United Kingdom',       currency: 'GBP', timezone: 'Europe/London',      locale: 'en-GB', dateFormat: 'd MMM yyyy',  timeFormat: '24h', weekStartsOn: 1, taxLabel: 'VAT',       phonePrefix: '+44', taxInclusive: true },
  { code: 'IE', name: 'Ireland',              currency: 'EUR', timezone: 'Europe/Dublin',      locale: 'en-IE', dateFormat: 'd MMM yyyy',  timeFormat: '24h', weekStartsOn: 1, taxLabel: 'VAT',       phonePrefix: '+353', taxInclusive: true },
  { code: 'AE', name: 'United Arab Emirates', currency: 'AED', timezone: 'Asia/Dubai',         locale: 'en-AE', dateFormat: 'd MMM yyyy',  timeFormat: '12h', weekStartsOn: 1, taxLabel: 'VAT',       phonePrefix: '+971', taxInclusive: true },
  { code: 'SA', name: 'Saudi Arabia',         currency: 'SAR', timezone: 'Asia/Riyadh',        locale: 'en-SA', dateFormat: 'd MMM yyyy',  timeFormat: '12h', weekStartsOn: 6, taxLabel: 'VAT',       phonePrefix: '+966', taxInclusive: true },
  { code: 'QA', name: 'Qatar',                currency: 'QAR', timezone: 'Asia/Qatar',         locale: 'en-QA', dateFormat: 'd MMM yyyy',  timeFormat: '12h', weekStartsOn: 6, taxLabel: 'Tax',       phonePrefix: '+974', taxInclusive: false },
  { code: 'PK', name: 'Pakistan',             currency: 'PKR', timezone: 'Asia/Karachi',       locale: 'en-PK', dateFormat: 'd MMM yyyy',  timeFormat: '12h', weekStartsOn: 1, taxLabel: 'Sales tax', phonePrefix: '+92', taxInclusive: false },
  { code: 'IN', name: 'India',                currency: 'INR', timezone: 'Asia/Kolkata',       locale: 'en-IN', dateFormat: 'd MMM yyyy',  timeFormat: '12h', weekStartsOn: 1, taxLabel: 'GST',       phonePrefix: '+91', taxInclusive: false },
  { code: 'AU', name: 'Australia',            currency: 'AUD', timezone: 'Australia/Sydney',   locale: 'en-AU', dateFormat: 'd MMM yyyy',  timeFormat: '12h', weekStartsOn: 1, taxLabel: 'GST',       phonePrefix: '+61', taxInclusive: true },
  { code: 'NZ', name: 'New Zealand',          currency: 'NZD', timezone: 'Pacific/Auckland',   locale: 'en-NZ', dateFormat: 'd MMM yyyy',  timeFormat: '12h', weekStartsOn: 1, taxLabel: 'GST',       phonePrefix: '+64', taxInclusive: true },
  { code: 'SG', name: 'Singapore',            currency: 'SGD', timezone: 'Asia/Singapore',     locale: 'en-SG', dateFormat: 'd MMM yyyy',  timeFormat: '12h', weekStartsOn: 1, taxLabel: 'GST',       phonePrefix: '+65', taxInclusive: true },
  { code: 'MY', name: 'Malaysia',             currency: 'MYR', timezone: 'Asia/Kuala_Lumpur',  locale: 'en-MY', dateFormat: 'd MMM yyyy',  timeFormat: '12h', weekStartsOn: 1, taxLabel: 'SST',       phonePrefix: '+60', taxInclusive: false },
  { code: 'ZA', name: 'South Africa',         currency: 'ZAR', timezone: 'Africa/Johannesburg',locale: 'en-ZA', dateFormat: 'd MMM yyyy',  timeFormat: '24h', weekStartsOn: 1, taxLabel: 'VAT',       phonePrefix: '+27', taxInclusive: true },
  { code: 'DE', name: 'Germany',              currency: 'EUR', timezone: 'Europe/Berlin',      locale: 'de-DE', dateFormat: 'dd.MM.yyyy',  timeFormat: '24h', weekStartsOn: 1, taxLabel: 'MwSt.',     phonePrefix: '+49', taxInclusive: true },
  { code: 'FR', name: 'France',               currency: 'EUR', timezone: 'Europe/Paris',       locale: 'fr-FR', dateFormat: 'dd/MM/yyyy',  timeFormat: '24h', weekStartsOn: 1, taxLabel: 'TVA',       phonePrefix: '+33', taxInclusive: true },
  { code: 'NL', name: 'Netherlands',          currency: 'EUR', timezone: 'Europe/Amsterdam',   locale: 'nl-NL', dateFormat: 'dd-MM-yyyy',  timeFormat: '24h', weekStartsOn: 1, taxLabel: 'BTW',       phonePrefix: '+31', taxInclusive: true },
  { code: 'ES', name: 'Spain',                currency: 'EUR', timezone: 'Europe/Madrid',      locale: 'es-ES', dateFormat: 'dd/MM/yyyy',   timeFormat: '24h', weekStartsOn: 1, taxLabel: 'IVA',       phonePrefix: '+34', taxInclusive: true },
  { code: 'IT', name: 'Italy',                currency: 'EUR', timezone: 'Europe/Rome',        locale: 'it-IT', dateFormat: 'dd/MM/yyyy',   timeFormat: '24h', weekStartsOn: 1, taxLabel: 'IVA',       phonePrefix: '+39', taxInclusive: true },
  { code: 'PT', name: 'Portugal',             currency: 'EUR', timezone: 'Europe/Lisbon',      locale: 'pt-PT', dateFormat: 'dd/MM/yyyy',   timeFormat: '24h', weekStartsOn: 1, taxLabel: 'IVA',       phonePrefix: '+351', taxInclusive: true },
  { code: 'AT', name: 'Austria',              currency: 'EUR', timezone: 'Europe/Vienna',      locale: 'de-AT', dateFormat: 'dd.MM.yyyy',   timeFormat: '24h', weekStartsOn: 1, taxLabel: 'USt.',      phonePrefix: '+43', taxInclusive: true },
  { code: 'CH', name: 'Switzerland',          currency: 'CHF', timezone: 'Europe/Zurich',      locale: 'de-CH', dateFormat: 'dd.MM.yyyy',   timeFormat: '24h', weekStartsOn: 1, taxLabel: 'MwSt.',     phonePrefix: '+41', taxInclusive: true },
  { code: 'BE', name: 'Belgium',              currency: 'EUR', timezone: 'Europe/Brussels',    locale: 'nl-BE', dateFormat: 'dd/MM/yyyy',   timeFormat: '24h', weekStartsOn: 1, taxLabel: 'BTW/TVA',   phonePrefix: '+32', taxInclusive: true },
  { code: 'LU', name: 'Luxembourg',           currency: 'EUR', timezone: 'Europe/Luxembourg',  locale: 'fr-LU', dateFormat: 'dd.MM.yyyy',   timeFormat: '24h', weekStartsOn: 1, taxLabel: 'TVA',       phonePrefix: '+352', taxInclusive: true },
  { code: 'DK', name: 'Denmark',              currency: 'DKK', timezone: 'Europe/Copenhagen',  locale: 'da-DK', dateFormat: 'dd.MM.yyyy',   timeFormat: '24h', weekStartsOn: 1, taxLabel: 'Moms',      phonePrefix: '+45', taxInclusive: true },
  { code: 'SE', name: 'Sweden',               currency: 'SEK', timezone: 'Europe/Stockholm',   locale: 'sv-SE', dateFormat: 'yyyy-MM-dd',   timeFormat: '24h', weekStartsOn: 1, taxLabel: 'Moms',      phonePrefix: '+46', taxInclusive: true },
  { code: 'NO', name: 'Norway',               currency: 'NOK', timezone: 'Europe/Oslo',        locale: 'nb-NO', dateFormat: 'dd.MM.yyyy',   timeFormat: '24h', weekStartsOn: 1, taxLabel: 'MVA',       phonePrefix: '+47', taxInclusive: true },
  { code: 'FI', name: 'Finland',              currency: 'EUR', timezone: 'Europe/Helsinki',    locale: 'fi-FI', dateFormat: 'd.M.yyyy',     timeFormat: '24h', weekStartsOn: 1, taxLabel: 'ALV',       phonePrefix: '+358', taxInclusive: true },
  { code: 'PL', name: 'Poland',               currency: 'PLN', timezone: 'Europe/Warsaw',      locale: 'pl-PL', dateFormat: 'dd.MM.yyyy',   timeFormat: '24h', weekStartsOn: 1, taxLabel: 'VAT',       phonePrefix: '+48', taxInclusive: true },
  { code: 'CZ', name: 'Czechia',              currency: 'CZK', timezone: 'Europe/Prague',      locale: 'cs-CZ', dateFormat: 'd.M.yyyy',     timeFormat: '24h', weekStartsOn: 1, taxLabel: 'DPH',       phonePrefix: '+420', taxInclusive: true },
  { code: 'GR', name: 'Greece',               currency: 'EUR', timezone: 'Europe/Athens',      locale: 'el-GR', dateFormat: 'dd/MM/yyyy',   timeFormat: '24h', weekStartsOn: 1, taxLabel: 'ΦΠΑ',       phonePrefix: '+30', taxInclusive: true },
  { code: 'TR', name: 'Türkiye',              currency: 'TRY', timezone: 'Europe/Istanbul',    locale: 'tr-TR', dateFormat: 'dd.MM.yyyy',  timeFormat: '24h', weekStartsOn: 1, taxLabel: 'KDV',       phonePrefix: '+90', taxInclusive: true },
]

export const OTHER_COUNTRY: RegionDefaults = {
  code: 'XX', name: 'Other', currency: 'USD', timezone: 'UTC', locale: 'en-US',
  dateFormat: 'd MMM yyyy', timeFormat: '12h', weekStartsOn: 1, taxLabel: 'Tax', phonePrefix: '', taxInclusive: false,
}

export function regionFor(code?: string | null): RegionDefaults {
  return COUNTRIES.find((c) => c.code === code) ?? OTHER_COUNTRY
}

/** Every ISO currency Intl knows about, for the Settings dropdown. */
export function supportedCurrencies(): string[] {
  try {
    return Intl.supportedValuesOf('currency') as string[]
  } catch {
    return Array.from(new Set(COUNTRIES.map((c) => c.currency))).sort()
  }
}

export function supportedTimeZones(): string[] {
  try {
    return Intl.supportedValuesOf('timeZone') as string[]
  } catch {
    return Array.from(new Set(COUNTRIES.map((c) => c.timezone))).concat('UTC').sort()
  }
}

/** Locale-correct money formatting with the right number of decimals for the currency. */
export function formatMoney(amount: number, currency = 'USD', locale = 'en-US'): string {
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }).format(amount)
  } catch {
    return `${currency} ${amount.toFixed(2)}`
  }
}
