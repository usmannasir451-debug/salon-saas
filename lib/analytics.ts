/** The public website's own pages: the only ones whose visits are counted. */
const PUBLIC = /^\/(|product|industries(\/[a-z0-9-]+)?|features\/[a-z0-9-]+|about|contact|demo|legal\/[a-z-]+)$/

/** The address to count, without anything after "?" or "#"; null = don't count (the app, booking pages and private links). */
export function countedUrl(url: string): string | null {
  try {
    const u = new URL(url)
    const path = u.pathname.replace(/\/$/, '')
    return PUBLIC.test(path || '/') ? u.origin + u.pathname : null
  } catch { return null }
}
