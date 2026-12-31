import { formatInvoiceNo } from '@/lib/checkout/sale'
import { money, receiptDate, receiptHasTax, receiptPayments, receiptTotals, taxNumberLine, type Paper, type Receipt } from '@/lib/receipt'

/** SnipForce mark in one colour (prints cleanly on thermal paper). */
function Mark({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
      <rect width="100" height="100" rx="24" fill="currentColor" />
      <path d="M70 21H45a12.5 12.5 0 0 0 0 25h25z" fill="#fff" />
      <path d="M30 54h25a12.5 12.5 0 0 1 0 25H30z" fill="#fff" />
    </svg>
  )
}

const Row = ({ label, value, strong, small }: { label: string; value: string; strong?: boolean; small?: boolean }) => (
  <div className={`flex justify-between gap-3 ${strong ? 'font-semibold' : ''} ${small ? 'text-[0.92em]' : ''}`}>
    <span className="min-w-0">{label}</span><span className="shrink-0 tabular-nums">{value}</span>
  </div>
)

/**
 * The receipt, laid out for a 58 mm or 80 mm thermal roll (black on white, no greys that fade on thermal paper),
 * or as an A4 invoice. The same component is used on screen, for printing, for reprints and on the client's link.
 */
/** duplicate: a reprint (from Orders) — marked so it can't be mistaken for a new sale. */
export function ReceiptView({ r, paper = '80', showLogo = true, duplicate = false }: { r: Receipt; paper?: Paper; showLogo?: boolean; duplicate?: boolean }) {
  if (paper === 'a4') return <A4Invoice r={r} showLogo={showLogo} duplicate={duplicate} />
  const w = paper === '58' ? 'w-[48mm] text-[10px]' : 'w-[72mm] text-[11.5px]'
  const hr = <div className="my-[2mm] border-t border-dashed border-black" />
  const footer = r.settings?.footer
  return (
    <div className={`sf-receipt mx-auto ${w} bg-white leading-[1.35] text-black`} style={{ fontVariantNumeric: 'tabular-nums' }}>
      <div className="text-center">
        {showLogo && r.salon.logo_url && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={r.salon.logo_url} alt="" className="mx-auto mb-[1.5mm] max-h-[16mm] max-w-[40mm] object-contain grayscale" />
        )}
        <p className="text-[1.25em] font-semibold leading-tight">{r.salon.name}</p>
        {r.salon.branch && <p>{r.salon.branch}</p>}
        {r.salon.address && <p>{r.salon.address}</p>}
        {r.salon.phone && <p>{r.salon.phone}</p>}
        {taxNumberLine(r) && <p>{taxNumberLine(r)}</p>}
      </div>
      {duplicate && <p className="mt-[1.5mm] border border-black py-[0.5mm] text-center font-semibold tracking-wide">DUPLICATE COPY</p>}
      {hr}
      <Row label={r.kind === 'refund' ? 'Refund' : 'Receipt'} value={formatInvoiceNo(r.invoice_no)} strong />
      <Row label="Date" value={receiptDate(r)} />
      {r.client.name && <Row label="Client" value={r.client.name} />}
      {r.client.phone && <Row label="Phone" value={r.client.phone} />}
      {r.staff && <Row label="Staff" value={r.staff} />}
      {r.lines.length > 0 && hr}
      {r.lines.map((l, i) => (
        <div key={i} className="mb-[0.8mm]">
          <Row label={l.name} value={l.amount == null ? 'Included' : money(r, l.amount)} />
          {(l.qty > 1 && l.unit != null) && <p className="pl-[2mm] text-[0.92em]">{l.qty} × {money(r, l.unit)}</p>}
        </div>
      ))}
      {hr}
      {receiptTotals(r).map((t) => <Row key={t.label} {...t} />)}
      {hr}
      <p className="font-semibold">Paid</p>
      {receiptPayments(r).map((p) => <Row key={p.label} {...p} />)}
      {r.status === 'refunded' && (
        <>
          {hr}
          <p className="text-center font-semibold">Refunded{r.refund ? ` · ${formatInvoiceNo(r.refund.invoice_no)}` : ''}</p>
        </>
      )}
      {r.cards_sold.length > 0 && <p className="mt-[2mm] text-center text-[0.92em]">Gift card balances can be used on any visit. Keep the code safe; it works like cash.</p>}
      {footer && <p className="mt-[3mm] whitespace-pre-line text-center">{footer}</p>}
      <p className="mt-[3mm] flex items-center justify-center gap-[1.5mm] text-[0.85em]"><Mark size={paper === '58' ? 9 : 10} /> Powered by SnipForce</p>
    </div>
  )
}

function A4Invoice({ r, showLogo, duplicate }: { r: Receipt; showLogo: boolean; duplicate: boolean }) {
  return (
    <div className="sf-receipt mx-auto w-[180mm] bg-white text-[10.5pt] leading-snug text-black" style={{ fontVariantNumeric: 'tabular-nums' }}>
      <div className="flex items-start justify-between gap-8">
        <div>
          {showLogo && r.salon.logo_url && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={r.salon.logo_url} alt="" className="mb-3 max-h-16 max-w-[60mm] object-contain" />
          )}
          <p className="text-[16pt] font-semibold leading-tight">{r.salon.name}</p>
          {r.salon.branch && <p>{r.salon.branch}</p>}
          {r.salon.address && <p className="whitespace-pre-line">{r.salon.address}</p>}
          {r.salon.phone && <p>{r.salon.phone}</p>}
          {r.salon.email && <p>{r.salon.email}</p>}
          {taxNumberLine(r) && <p>{taxNumberLine(r)}</p>}
        </div>
        <div className="text-right">
          <p className="text-[18pt] font-semibold">{r.kind === 'refund' ? 'Refund' : r.tax_number && receiptHasTax(r) ? 'Tax invoice' : 'Invoice'}</p>
          {duplicate && <p className="font-semibold tracking-wide">Duplicate copy</p>}
          <p className="font-semibold">{formatInvoiceNo(r.invoice_no)}</p>
          <p>{receiptDate(r)}</p>
          {r.status === 'refunded' && <p className="mt-1 font-semibold">Refunded{r.refund ? ` (${formatInvoiceNo(r.refund.invoice_no)})` : ''}</p>}
        </div>
      </div>
      <div className="mt-8 grid grid-cols-2 gap-8">
        <div>
          <p className="text-[9pt] text-[#444]">Billed to</p>
          <p className="font-semibold">{r.client.name || 'Walk-in client'}</p>
          {r.client.phone && <p>{r.client.phone}</p>}
        </div>
        {r.staff && <div><p className="text-[9pt] text-[#444]">Served by</p><p className="font-semibold">{r.staff}</p></div>}
      </div>
      <table className="mt-8 w-full border-collapse">
        <thead>
          <tr className="border-b-2 border-black text-left">
            <th className="py-2 font-semibold">Item</th><th className="py-2 text-right font-semibold">Qty</th>
            <th className="py-2 text-right font-semibold">Price</th><th className="py-2 text-right font-semibold">Amount</th>
          </tr>
        </thead>
        <tbody>
          {r.lines.map((l, i) => (
            <tr key={i} className="border-b border-[#ccc]">
              <td className="py-2">{l.name}</td><td className="py-2 text-right">{l.qty}</td>
              <td className="py-2 text-right">{l.unit == null ? '' : money(r, l.unit)}</td>
              <td className="py-2 text-right">{l.amount == null ? 'Included' : money(r, l.amount)}</td>
            </tr>
          ))}
          {r.cards_sold.map((c) => (
            <tr key={c.code} className="border-b border-[#ccc]"><td className="py-2">Gift card {c.code}</td><td className="py-2 text-right">1</td>
              <td className="py-2 text-right">{money(r, c.amount)}</td><td className="py-2 text-right">{money(r, c.amount)}</td></tr>
          ))}
        </tbody>
      </table>
      <div className="mt-6 ml-auto w-[80mm] space-y-1">
        {receiptTotals(r).filter((t) => !t.label.startsWith('Gift card ')).map((t) => <Row key={t.label} {...t} />)}
        <div className="my-2 border-t border-black" />
        <p className="font-semibold">Payment</p>
        {receiptPayments(r).map((p) => <Row key={p.label} {...p} />)}
      </div>
      {r.settings?.footer && <p className="mt-12 text-center">{r.settings.footer}</p>}
      <p className="mt-8 flex items-center justify-center gap-1.5 text-[8.5pt] text-[#444]"><Mark size={11} /> Powered by SnipForce</p>
    </div>
  )
}
