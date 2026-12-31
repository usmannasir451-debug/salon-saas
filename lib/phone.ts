/**
 * Phone identity. The same rule as public.phone_key() in the database (20261231e_phone_identity.sql):
 * the national number, without country code or leading 0, so "050 123 4567" and "+971 50 123 4567"
 * are the same client in every country. Change both together; tests/logic.test.ts holds the shared examples.
 */
const CC = /^(1|7|2[07]|3[0-469]|4[013-9]|5[1-8]|6[0-6]|8[1246]|9[0-58]|(21[1-8]|2[2-69]\d|3[578]\d|42\d|50\d|59\d|6[789]\d|80\d|85\d|87\d|88\d|9[679]\d))/
const CC_NO_PLUS = /^(1(?=[2-9]\d{9}$)|7(?=[3-9]\d{9}$)|(2[07]|3[0-469]|4[013-9]|5[1-8]|6[0-6]|8[1246]|9[0-58])(?=\d{9,11}$)|(21[1-8]|2[2-69]\d|3[578]\d|42\d|50\d|59\d|6[789]\d|85\d|88\d|9[679]\d)(?=\d{8,10}$))/

export function phoneKey(p: string | null | undefined): string | null {
  // Arabic and Persian digits count as digits too
  const raw = (p ?? '').replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x6f0)).replace(/\D/g, '')
  if (!raw) return null
  let d = raw
  // "+971…" or "00971…": remove the country code
  if ((/^\(?\+/.test((p ?? '').trim()) && !d.startsWith('0')) || (/^00[1-9]/.test(d) && d.length >= 11)) {
    d = d.replace(/^00/, '')
    const n = d.replace(CC, '')
    if (n.length >= 6) d = n
  }
  d = d.replace(/^0+/, '')
  // country code typed without "+": only when the number is too long to be a national one
  for (let i = 0; i < 8 && d.length >= 11; i++) {
    let n = d.replace(CC_NO_PLUS, '')
    if (n === d) {
      if (d.length === 11) break
      n = d.slice(-11) // no national number is longer: keep the last digits
    }
    d = n.replace(/^0+/, '')
  }
  if (!d) return raw.slice(-10) // "0000000" and similar placeholders
  return d
}
