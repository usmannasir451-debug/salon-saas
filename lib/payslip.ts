// Payslip PDF, built from payroll_payslip (the database's own figures for one person and one pay period).
import { formatMoney } from '@/lib/region'
import { deductionRows, earningsRows, hm, PAY_TYPE_LABEL, periodLabel, type PayItem } from '@/lib/ap'

export type PayslipData = {
  item: PayItem
  run: { status: string; frequency: string; branch: string | null; source: string }
  staff: { name: string; designation: string | null; phone: string | null; joining_date: string | null } | null
  salon: { name: string; currency: string }
  adjustments: { kind: string; amount: number; note: string; date: string }[]
  commission: { lines: number; services: number; products: number; clawbacks: number }
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
export const payslipFileName = (d: PayslipData) => `payslip-${slug(d.item.staff_name)}-${d.item.period_start}.pdf`

/** one payslip per page; several payslips go in one file */
export async function downloadPayslips(slips: PayslipData[], fileName?: string) {
  if (!slips.length) return
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  slips.forEach((d, n) => {
    if (n > 0) doc.addPage()
    const i = d.item, cur = d.salon.currency
    const m = (v: number) => formatMoney(Number(v) || 0, cur)
    doc.setFont('helvetica', 'bold'); doc.setFontSize(16); doc.text(d.salon.name || 'Payslip', 14, 18)
    doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(90)
    doc.text(`Payslip · ${periodLabel(i.period_start, i.period_end)}${d.run.branch ? ` · ${d.run.branch}` : ''}`, 14, 25)
    doc.setTextColor(0)
    autoTable(doc, {
      startY: 31, theme: 'plain', styles: { fontSize: 10, cellPadding: 1.2 }, columnStyles: { 0: { textColor: 100, cellWidth: 40 } },
      body: [
        ['Name', i.staff_name], ...(d.staff?.designation ? [['Role', d.staff.designation]] : []),
        ['Pay type', `${PAY_TYPE_LABEL[i.pay_type]}${i.pay_type !== 'commission' && Number(i.base_rate) ? ` · ${m(i.base_rate)}${i.pay_type === 'hourly' ? ' an hour' : i.pay_type === 'daily' ? ' a day' : ' a month'}` : ''}`],
        ['Period', `${i.period_start} to ${i.period_end}`],
        ['Status', i.status === 'paid' ? `Paid${i.paid_on ? ` on ${i.paid_on}` : ''}${i.paid_method ? ` · ${i.paid_method}` : ''}${i.paid_reference ? ` · ref ${i.paid_reference}` : ''}` : i.status === 'approved' ? 'Approved, not paid yet' : 'Draft — not final'],
      ],
    })
    const earn = earningsRows(i), ded = deductionRows(i)
    let y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 5
    autoTable(doc, {
      startY: y, head: [['Earnings', 'Amount']], body: [...earn.map((r) => [r.label, m(r.amount)]), [{ content: 'Total earnings', styles: { fontStyle: 'bold' } }, { content: m(i.earnings), styles: { fontStyle: 'bold' } }]],
      styles: { fontSize: 10 }, headStyles: { fillColor: [27, 26, 63] }, columnStyles: { 1: { halign: 'right' } },
    })
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 4
    if (ded.length) {
      autoTable(doc, {
        startY: y, head: [['Deductions', 'Amount']], body: [...ded.map((r) => [r.label, m(-r.amount)])],
        styles: { fontSize: 10 }, headStyles: { fillColor: [120, 120, 130] }, columnStyles: { 1: { halign: 'right' } },
      })
      y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 4
    }
    const tipsIn = !!(i.detail as { tips_in_pay?: boolean })?.tips_in_pay
    autoTable(doc, {
      startY: y, body: [[{ content: 'Net pay', styles: { fontStyle: 'bold', fontSize: 12 } }, { content: m(i.net_pay), styles: { fontStyle: 'bold', fontSize: 12, halign: 'right' } }],
        ...(Number(i.tips) ? [[tipsIn ? 'Includes tips' : 'Tips (paid separately at the till)', m(i.tips)]] : [])],
      theme: 'plain', styles: { fontSize: 10 }, columnStyles: { 1: { halign: 'right' } },
    })
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 4
    const att: string[][] = []
    if (i.basis_days !== null && i.pay_type !== 'commission') att.push(['Working days', `${i.worked_days ?? 0} worked of ${i.employed_days ?? i.basis_days}${i.employed_days !== null && i.employed_days !== i.basis_days ? ` (joined in the period; ${i.basis_days} in the period)` : ''}`])
    if (Number(i.worked_minutes)) att.push(['Hours clocked', hm(i.worked_minutes)])
    if (Number(i.overtime_minutes)) att.push(['Overtime', hm(i.overtime_minutes)])
    if (Number(i.absent_days)) att.push(['Absent', `${i.absent_days} day(s)`])
    if (Number(i.leave_paid_days) || Number(i.leave_unpaid_days)) att.push(['Leave', `${i.leave_paid_days ?? 0} paid, ${i.leave_unpaid_days ?? 0} unpaid`])
    if (Number(i.late_days)) att.push(['Late', `${i.late_days} day(s), ${hm(i.late_minutes)}`])
    if (Number(i.service_revenue) || Number(i.product_revenue)) att.push(['Sales (after discounts)', `${m(Number(i.service_revenue) + Number(i.product_revenue))} — ${d.commission.lines} sale line(s)`])
    for (const a of d.adjustments) att.push([`${a.kind[0].toUpperCase()}${a.kind.slice(1)} · ${a.date}`, `${m(a.amount)} — ${a.note}`])
    if (att.length) autoTable(doc, { startY: y, head: [['Details', '']], body: att, styles: { fontSize: 9 }, headStyles: { fillColor: [235, 235, 240], textColor: 30 }, columnStyles: { 0: { cellWidth: 55 } } })
    doc.setFontSize(8); doc.setTextColor(130)
    doc.text(`Generated ${new Date().toLocaleString('en-GB')}`, 14, 287)
    doc.setTextColor(0)
  })
  doc.save(fileName ?? payslipFileName(slips[0]))
}
