// Excel (.xlsx) and PDF downloads of a report. Both are built from the exact result shown
// on screen (same rows, same filters), so the files always match what the user sees.
import { branchLabel, fmtDateTime, isNumeric, makeFormatter, periodLabel, type ColType, type ReportResult } from '@/lib/reports/format'

export type ExportMeta = { salonName: string; locale?: string; filtersText?: string[] }

const slug = (s: string) => s.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
export const exportFileName = (r: ReportResult, ext: string) => `${slug(r.title)}-${r.from}-to-${r.to}.${ext}`

function headerLines(r: ReportResult, meta: ExportMeta) {
  return [
    `Period: ${periodLabel(r)}`,
    `Branches: ${branchLabel(r)}`,
    ...(meta.filtersText ?? []),
    `Generated: ${fmtDateTime(r.generated_at, r.timezone)} (${r.timezone})`,
  ]
}

// ─── Excel ────────────────────────────────────────────────────────────────────
const XL_FORMAT: Partial<Record<ColType, string>> = { money: '#,##0.00', num: '#,##0.##', int: '#,##0', pct: '0.0%' }

function xlCell(v: unknown, type: ColType, fmt: ReturnType<typeof makeFormatter>, bold = false) {
  if (v === null || v === undefined || v === '') return null
  if (isNumeric(type)) {
    const n = Number(v)
    if (!Number.isFinite(n)) return null
    return { value: type === 'pct' ? n / 100 : n, type: Number, format: XL_FORMAT[type], fontWeight: bold ? 'bold' as const : undefined }
  }
  return { value: fmt(v, type), type: String, fontWeight: bold ? 'bold' as const : undefined }
}

export async function downloadXlsx(r: ReportResult, meta: ExportMeta) {
  const { default: writeXlsxFile } = await import('write-excel-file/browser')
  const fmt = makeFormatter(r, meta.locale)
  const cur = r.currency
  const width = Math.max(r.columns.length, 2)
  const pad = (cells: unknown[]) => [...cells, ...Array(Math.max(0, width - cells.length)).fill(null)]
  const rows: unknown[][] = []
  rows.push(pad([{ value: r.title, type: String, fontWeight: 'bold', fontSize: 14 }]))
  rows.push(pad([{ value: meta.salonName, type: String }]))
  for (const l of headerLines(r, meta)) rows.push(pad([{ value: l, type: String, color: '#555555' }]))
  rows.push(pad([]))
  if (r.summary.length) {
    rows.push(pad([{ value: 'Summary', type: String, fontWeight: 'bold' }]))
    for (const k of r.summary) {
      rows.push(pad([{ value: k.type === 'money' ? `${k.label} (${cur})` : k.label, type: String }, xlCell(k.value, k.type, fmt, true)]))
    }
    rows.push(pad([]))
  }
  rows.push(r.columns.map((c) => ({
    value: c.type === 'money' ? `${c.label} (${cur})` : c.label, type: String, fontWeight: 'bold',
    backgroundColor: '#EEEDF8', align: isNumeric(c.type) ? 'right' : 'left', borderStyle: 'thin', borderColor: '#D5D3EA',
  })).concat(Array(width - r.columns.length).fill(null)))
  for (const row of r.rows) {
    rows.push(pad(r.columns.map((c) => xlCell(row[c.key], c.type, fmt, !!row._strong))))
  }
  if (!r.rows.length) rows.push(pad([{ value: 'No records for this period.', type: String, fontStyle: 'italic' }]))
  if (r.notes.length) {
    rows.push(pad([]))
    for (const n of r.notes) rows.push(pad([{ value: n, type: String, fontStyle: 'italic', color: '#555555' }]))
  }
  const columns = r.columns.map((c) => {
    const longest = Math.max(c.label.length + (c.type === 'money' ? cur.length + 3 : 0),
      ...r.rows.slice(0, 300).map((row) => fmt(row[c.key], c.type).length))
    return { width: Math.min(Math.max(longest + 2, 10), 48) }
  })
  if (columns.length < 2) columns.push({ width: 18 })
  columns[0] = { width: Math.max(columns[0].width, 26) }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await writeXlsxFile(rows as any, { columns, sheet: r.title.slice(0, 31).replace(/[\\/?*[\]:]/g, ' '), fontFamily: 'Calibri', fontSize: 11 } as any)
    .toFile(exportFileName(r, 'xlsx'))
}

// ─── PDF ──────────────────────────────────────────────────────────────────────
// The built-in PDF fonts only cover Western characters; anything else is replaced so the file stays readable.
const pdfSafe = (s: string) => s.replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/\u00A0|\u202F/g, ' ')
  .replace(/[^\u0020-\u007E\u00A0-\u00FF\u2013\u2014\u2022\u2026\u20AC]/g, '?')

export async function downloadPdf(r: ReportResult, meta: ExportMeta) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const fmt = makeFormatter(r, meta.locale)
  // money in PDFs is written as plain numbers, with the currency in the column heading (symbols like ₨ or ₹ are not in the PDF fonts)
  const cell = (v: unknown, t: ColType) => pdfSafe(t === 'money'
    ? (v === null || v === undefined || v === '' ? '—' : Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }))
    : fmt(v, t))
  const landscape = r.columns.length > 6
  const doc = new jsPDF({ orientation: landscape ? 'landscape' : 'portrait', unit: 'mm', format: 'a4' })
  const W = doc.internal.pageSize.getWidth(), M = 14
  const brand: [number, number, number] = [60, 53, 145]

  doc.setFont('helvetica', 'bold'); doc.setFontSize(16); doc.setTextColor(30, 30, 40)
  doc.text(pdfSafe(r.title), M, 18)
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(90, 90, 105)
  doc.text(pdfSafe(meta.salonName), M, 24)
  let y = 30
  doc.setFontSize(9)
  for (const l of headerLines(r, meta)) { doc.text(pdfSafe(l), M, y); y += 4.5 }
  doc.text(`Amounts in ${r.currency}`, W - M, 24, { align: 'right' })
  y += 2

  if (r.summary.length) {
    const perRow = landscape ? 4 : 3
    const body: string[][] = []
    for (let i = 0; i < r.summary.length; i += perRow) {
      const chunk = r.summary.slice(i, i + perRow)
      body.push(chunk.map((k) => pdfSafe(k.label)).concat(Array(perRow - chunk.length).fill('')))
      body.push(chunk.map((k) => cell(k.value, k.type)).concat(Array(perRow - chunk.length).fill('')))
    }
    autoTable(doc, {
      startY: y, body, theme: 'plain', margin: { left: M, right: M },
      styles: { fontSize: 9, cellPadding: { top: 1.2, bottom: 1.2, left: 2, right: 2 } },
      didParseCell: (d) => {
        const valueRow = d.row.index % 2 === 1
        d.cell.styles.fontStyle = valueRow ? 'bold' : 'normal'
        d.cell.styles.fontSize = valueRow ? 12 : 8
        d.cell.styles.textColor = valueRow ? [30, 30, 40] : [110, 110, 125]
        d.cell.styles.fillColor = [246, 245, 251]
      },
    })
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 6
  }

  const colStyles: Record<number, { halign: 'right' }> = {}
  r.columns.forEach((c, i) => { if (isNumeric(c.type)) colStyles[i] = { halign: 'right' } })
  autoTable(doc, {
    startY: y, margin: { left: M, right: M, bottom: 16 },
    head: [r.columns.map((c) => pdfSafe(c.type === 'money' ? `${c.label} (${r.currency})` : c.label))],
    body: r.rows.length ? r.rows.map((row) => r.columns.map((c) => cell(row[c.key], c.type))) : [[{ content: 'No records for this period.', colSpan: r.columns.length }]],
    theme: 'striped',
    styles: { fontSize: r.columns.length > 10 ? 7 : 8.5, cellPadding: 1.8, overflow: 'linebreak' },
    headStyles: { fillColor: brand, textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 247, 252] },
    columnStyles: colStyles,
    didParseCell: (d) => {
      if (d.section === 'head' && colStyles[d.column.index]) d.cell.styles.halign = 'right'
      if (d.section === 'body' && r.rows[d.row.index]?._strong) d.cell.styles.fontStyle = 'bold'
    },
  })
  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 6

  if (r.notes.length) {
    doc.setFontSize(8); doc.setTextColor(100, 100, 115)
    for (const n of r.notes) {
      const lines = doc.splitTextToSize(pdfSafe(n), W - 2 * M) as string[]
      if (y + lines.length * 4 > doc.internal.pageSize.getHeight() - 16) { doc.addPage(); y = 18 }
      doc.text(lines, M, y); y += lines.length * 4 + 1
    }
  }

  const pages = doc.getNumberOfPages()
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i); doc.setFontSize(8); doc.setTextColor(140, 140, 150)
    const h = doc.internal.pageSize.getHeight()
    doc.text(pdfSafe(`${meta.salonName}  |  ${r.title}  |  ${periodLabel(r)}`), M, h - 8)
    doc.text(`Page ${i} of ${pages}`, W - M, h - 8, { align: 'right' })
  }
  doc.save(exportFileName(r, 'pdf'))
}
