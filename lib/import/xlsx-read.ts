/**
 * Read the first sheet of an .xlsx file into rows of text. No dependencies: unzips with the
 * browser's (and Node's) DecompressionStream, then reads the sheet XML. Handles shared strings,
 * inline strings, numbers, booleans and Excel date cells (returned as yyyy-mm-dd).
 */

type Entry = { name: string; method: number; compSize: number; offset: number }

function readEntries(buf: Uint8Array): Entry[] {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break }
  if (eocd < 0) throw new Error('NOT_XLSX')
  const count = dv.getUint16(eocd + 10, true)
  let p = dv.getUint32(eocd + 16, true)
  const out: Entry[] = []
  const dec = new TextDecoder()
  for (let k = 0; k < count; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('NOT_XLSX')
    const method = dv.getUint16(p + 10, true)
    const compSize = dv.getUint32(p + 20, true)
    const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commentLen = dv.getUint16(p + 32, true)
    const local = dv.getUint32(p + 42, true)
    const name = dec.decode(buf.subarray(p + 46, p + 46 + nameLen))
    const lNameLen = dv.getUint16(local + 26, true), lExtraLen = dv.getUint16(local + 28, true)
    out.push({ name, method, compSize, offset: local + 30 + lNameLen + lExtraLen })
    p += 46 + nameLen + extraLen + commentLen
  }
  return out
}

async function entryText(buf: Uint8Array, e: Entry): Promise<string> {
  const data = buf.subarray(e.offset, e.offset + e.compSize)
  if (e.method === 0) return new TextDecoder().decode(data)
  if (e.method !== 8) throw new Error('NOT_XLSX')
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  return new TextDecoder().decode(await new Response(stream).arrayBuffer())
}

const unescape = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d))).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/&amp;/g, '&')
const textOf = (xml: string) => unescape([...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join(''))

function colIndex(ref: string) {
  let n = 0
  for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

/** Excel serial day → yyyy-mm-dd (1900 date system). */
export function excelDate(serial: number) {
  const d = new Date(Date.UTC(1899, 11, 30) + Math.round(serial) * 86400000)
  return d.toISOString().slice(0, 10)
}

export async function readXlsx(input: ArrayBuffer): Promise<string[][]> {
  const buf = new Uint8Array(input)
  const entries = readEntries(buf)
  const find = (n: string) => entries.find((e) => e.name === n)
  const wb = find('xl/workbook.xml'), rels = find('xl/_rels/workbook.xml.rels')
  let sheetPath = 'xl/worksheets/sheet1.xml'
  if (wb && rels) {
    const wbXml = await entryText(buf, wb), relXml = await entryText(buf, rels)
    const rid = /<sheet\b[^>]*r:id="([^"]+)"/.exec(wbXml)?.[1]
    const target = rid ? new RegExp(`<Relationship\\b[^>]*Id="${rid}"[^>]*Target="([^"]+)"`).exec(relXml)?.[1]
      ?? new RegExp(`<Relationship\\b[^>]*Target="([^"]+)"[^>]*Id="${rid}"`).exec(relXml)?.[1] : undefined
    if (target) sheetPath = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`
  }
  const sheet = find(sheetPath) ?? entries.find((e) => /^xl\/worksheets\/[^/]+\.xml$/.test(e.name))
  if (!sheet) throw new Error('NOT_XLSX')
  const ss = find('xl/sharedStrings.xml')
  const shared = ss ? [...(await entryText(buf, ss)).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1])) : []
  // which cell styles are dates (built-in date formats 14–22, 45–47, or custom formats with d/m/y)
  const styles = find('xl/styles.xml')
  const dateStyles = new Set<number>()
  if (styles) {
    const sx = await entryText(buf, styles)
    const custom = new Map([...sx.matchAll(/<numFmt\b[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g)].map((m) => [Number(m[1]), m[2]]))
    const xfs = /<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/.exec(sx)?.[1] ?? ''
    ;[...xfs.matchAll(/<xf\b[^>]*?numFmtId="(\d+)"/g)].forEach((m, i) => {
      const id = Number(m[1]); const code = custom.get(id) ?? ''
      if ((id >= 14 && id <= 22) || (id >= 45 && id <= 47) || (/[dmy]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]/g, '')) && !/[h]/i.test(code))) dateStyles.add(i)
    })
  }
  const xml = await entryText(buf, sheet)
  const rows: string[][] = []
  for (const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row: string[] = []
    for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1], inner = cm[2] ?? ''
      const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1]
      const t = /\bt="(\w+)"/.exec(attrs)?.[1]
      const s = Number(/\bs="(\d+)"/.exec(attrs)?.[1] ?? -1)
      const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1]
      let val = ''
      if (t === 's') val = shared[Number(v)] ?? ''
      else if (t === 'inlineStr') val = textOf(inner)
      else if (t === 'b') val = v === '1' ? 'yes' : 'no'
      else if (t === 'str' || t === 'e') val = unescape(v ?? '')
      else if (v != null) val = dateStyles.has(s) && /^\d+(\.\d+)?$/.test(v) ? excelDate(Number(v)) : v
      const idx = ref ? colIndex(ref) : row.length
      while (row.length < idx) row.push('')
      row[idx] = val
    }
    rows.push(row)
  }
  return rows
}
