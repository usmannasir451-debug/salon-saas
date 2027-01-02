/** Email HTML helpers (pure, no server imports, so they can be unit-tested). */

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
}

export type EmailBrand = { name: string; logo?: string | null; /** the language it is written in; English when left out */ text?: { lang: string; dir: 'rtl' | 'ltr'; powered: string } }

/**
 * Minimal branded wrapper so every email looks consistent.
 * Pass `brand` for emails a salon's clients receive: the salon's logo (or name) leads,
 * with a small "Powered by SnipForce" line. Without it, SnipForce's own branding is used.
 */
export function emailLayout(title: string, bodyHtml: string, brand?: EmailBrand | null): string {
  const logo = brand?.logo && /^https:\/\/[^\s"'<>]+$/.test(brand.logo) ? brand.logo : null
  const header = brand
    ? (logo
        ? `<img src="${escapeHtml(logo)}" alt="${escapeHtml(brand.name)}" style="display:block;border:0;max-height:56px;max-width:200px;height:auto;width:auto" />`
        : `<p style="margin:0;font-size:18px;font-weight:700;color:#17163a">${escapeHtml(brand.name)}</p>`)
    : `<img src="https://snip-force.com/brand/snipforce-logo.png" width="118" height="24" alt="snipforce." style="display:block;border:0;height:24px;width:118px;font-weight:700;font-size:15px;color:#1f1d4f" />`
  const footer = brand
    ? `${escapeHtml(brand.name)} · <a href="https://snip-force.com" style="color:#6c6b86;text-decoration:none">${escapeHtml(brand.text?.powered ?? 'Powered by SnipForce')}</a>`
    : 'SnipForce — a product by Mettle Technologies'
  const { lang, dir } = brand?.text ?? { lang: 'en', dir: 'ltr' }
  return `<!doctype html><html lang="${lang}" dir="${dir}"><body style="margin:0;background:#f4f3f9;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#17163a">
  <table width="100%" cellpadding="0" cellspacing="0" style="padding:32px 12px"><tr><td align="center">
  <table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#fff;border:1px solid #e6e5ef;border-radius:16px;overflow:hidden;text-align:${dir === 'rtl' ? 'right' : 'left'}" dir="${dir}">
  <tr><td style="height:6px;background:#3c3591;background-image:linear-gradient(90deg,#e9a5c6,#b9a8ee,#9fb6f0)"></td></tr>
  <tr><td style="padding:22px 28px 0">${header}</td></tr>
  <tr><td style="padding:16px 28px 28px"><h1 style="margin:0 0 16px;font-size:20px;line-height:1.3;color:#17163a">${escapeHtml(title)}</h1>${bodyHtml}</td></tr>
  <tr><td style="padding:16px 28px;border-top:1px solid #efeef5;font-size:12px;color:#6c6b86;background:#faf9fd">${footer}</td></tr>
  </table></td></tr></table></body></html>`
}

/** Render key/value rows (e.g. a lead) as an HTML table. */
export function detailsTable(rows: [string, string | null | undefined][]): string {
  return `<table cellpadding="6" style="border-collapse:collapse;font-size:14px">${rows
    .filter(([, v]) => v)
    .map(([k, v]) => `<tr><td style="color:#64748b;padding-right:16px">${escapeHtml(k)}</td><td>${escapeHtml(String(v))}</td></tr>`)
    .join('')}</table>`
}
