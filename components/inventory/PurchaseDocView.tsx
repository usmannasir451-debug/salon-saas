import { docMoney, PO_STATUS, type PurchaseDoc } from '@/lib/purchase-orders'

const qty = (n: number | null | undefined) => {
  const v = Number(n ?? 0)
  return Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000)
}

/**
 * A purchase order or goods received note as a printable A4 document.
 * The same component is used on screen, in the print view and on the supplier's private link.
 */
export function PurchaseDocView({ doc, showStatus = true }: { doc: PurchaseDoc; showStatus?: boolean }) {
  const money = docMoney(doc)
  const isPO = doc.kind === 'po'
  const logo = doc.salon.logo && /^https:\/\//.test(doc.salon.logo) ? doc.salon.logo : null
  return (
    <article className="mx-auto w-full max-w-[794px] bg-white p-8 text-[13px] leading-snug text-[#16152b] print:max-w-none print:p-0">
      <header className="flex flex-wrap items-start justify-between gap-6 border-b border-[#e6e5ef] pb-5">
        <div className="min-w-0">
          {logo
            ? <img src={logo} alt={doc.salon.name} className="mb-2 max-h-12 max-w-[180px] object-contain" />
            : <p className="text-lg font-bold">{doc.salon.name}</p>}
          {logo && <p className="font-semibold">{doc.salon.name}</p>}
          {doc.salon.location && <p className="text-[#55546d]">{doc.salon.location}</p>}
          {doc.salon.address && <p className="whitespace-pre-line text-[#55546d]">{doc.salon.address}</p>}
          <p className="text-[#55546d]">{[doc.salon.phone, doc.salon.email].filter(Boolean).join(' · ')}</p>
        </div>
        <div className="text-right">
          <p className="text-[11px] font-semibold tracking-[0.08em] text-[#6c6b86] uppercase">{isPO ? 'Purchase order' : 'Goods received note'}</p>
          <p className="text-2xl font-bold tracking-tight">{doc.number}</p>
          {isPO && showStatus && <span className={`mt-1 inline-block rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold print:hidden ${PO_STATUS[doc.status].tint}`}>{PO_STATUS[doc.status].label}</span>}
        </div>
      </header>

      <section className="grid gap-5 border-b border-[#e6e5ef] py-5 sm:grid-cols-2">
        <div>
          <p className="mb-1 text-[11px] font-semibold tracking-[0.08em] text-[#6c6b86] uppercase">{isPO ? 'Supplier' : 'Received from'}</p>
          <p className="font-semibold">{doc.supplier.name}</p>
          {doc.supplier.contact && <p>{doc.supplier.contact}</p>}
          {doc.supplier.address && <p className="whitespace-pre-line text-[#55546d]">{doc.supplier.address}</p>}
          <p className="text-[#55546d]">{[doc.supplier.phone, doc.supplier.email].filter(Boolean).join(' · ')}</p>
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 sm:justify-self-end">
          {isPO ? (
            <>
              <dt className="text-[#6c6b86]">Order date</dt><dd>{doc.order_date}</dd>
              {doc.expected_on && <><dt className="text-[#6c6b86]">Needed by</dt><dd>{doc.expected_on}</dd></>}
            </>
          ) : (
            <>
              <dt className="text-[#6c6b86]">Received</dt><dd>{doc.date}</dd>
              {doc.po_number && <><dt className="text-[#6c6b86]">Order</dt><dd>{doc.po_number}</dd></>}
              {doc.reference && <><dt className="text-[#6c6b86]">Supplier ref.</dt><dd>{doc.reference}</dd></>}
            </>
          )}
        </dl>
      </section>

      <table className="mt-4 w-full border-collapse">
        <thead>
          <tr className="border-b border-[#16152b] text-left text-[11.5px] text-[#55546d]">
            <th className="py-2 pr-2 font-semibold">Product</th>
            {isPO
              ? <><th className="py-2 px-2 text-right font-semibold">Quantity</th><th className="py-2 px-2 text-right font-semibold">Unit price</th></>
              : <><th className="py-2 px-2 text-right font-semibold">Ordered</th><th className="py-2 px-2 text-right font-semibold">Received</th><th className="py-2 px-2 text-right font-semibold">Unit cost</th><th className="hidden py-2 px-2 text-right font-semibold sm:table-cell print:table-cell">Expiry</th></>}
            <th className="py-2 pl-2 text-right font-semibold">Amount</th>
          </tr>
        </thead>
        <tbody>
          {doc.kind === 'po' && doc.lines.map((l, i) => (
            <tr key={i} className="border-b border-[#efeef5] align-top">
              <td className="py-2 pr-2">{l.name}{doc.status !== 'draft' && doc.status !== 'sent' && Number(l.received) > 0 && <span className="block text-[11.5px] text-[#6c6b86] print:hidden">{qty(l.received)} received</span>}</td>
              <td className="py-2 px-2 text-right tabular-nums">{qty(l.quantity)}{l.unit ? ` ${l.unit}` : ''}</td>
              <td className="py-2 px-2 text-right tabular-nums">{money(l.unit_cost)}</td>
              <td className="py-2 pl-2 text-right font-medium tabular-nums">{money(l.total)}</td>
            </tr>
          ))}
          {doc.kind === 'grn' && doc.lines.map((l, i) => {
            const changed = l.ordered_cost != null && Math.abs(Number(l.ordered_cost) - Number(l.unit_cost)) > 0.00005
            const short = l.ordered != null && Number(l.quantity) < Number(l.ordered) && Number(l.received_total ?? 0) < Number(l.ordered)
            return (
              <tr key={i} className="border-b border-[#efeef5] align-top">
                <td className="py-2 pr-2">{l.name}</td>
                <td className="py-2 px-2 text-right tabular-nums text-[#55546d]">{l.ordered != null ? `${qty(l.ordered)}${l.unit ? ` ${l.unit}` : ''}` : '—'}</td>
                <td className="py-2 px-2 text-right tabular-nums">{qty(l.quantity)}{l.unit ? ` ${l.unit}` : ''}{short && <span className="block text-[11px] text-[#9a4a12]">part delivery</span>}</td>
                <td className="py-2 px-2 text-right tabular-nums">{money(l.unit_cost)}{changed && <span className="block text-[11px] text-[#9a4a12]">ordered at {money(Number(l.ordered_cost))}</span>}</td>
                <td className="hidden py-2 px-2 text-right sm:table-cell print:table-cell">{l.expiry_date ?? '—'}</td>
                <td className="py-2 pl-2 text-right font-medium tabular-nums">{money(l.total)}</td>
              </tr>
            )
          })}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={isPO ? 3 : 5} className="pt-3 pr-2 text-right font-semibold">{isPO ? 'Order total' : 'Total received'}</td>
            <td className="pt-3 pl-2 text-right text-base font-bold tabular-nums">{money(doc.total)}</td>
          </tr>
        </tfoot>
      </table>

      {doc.notes && <p className="mt-6 rounded-lg bg-[#f6f5fb] p-3 text-[#45445a] print:bg-transparent print:p-0"><span className="font-semibold text-[#16152b]">Note: </span>{doc.notes}</p>}
      {doc.kind === 'po' && doc.status === 'cancelled' && <p className="mt-4 font-semibold text-[#9b1c1c]">This order was cancelled{doc.close_reason ? `: ${doc.close_reason}` : '.'}</p>}
      {doc.kind === 'po' && doc.status === 'completed' && doc.close_reason && <p className="mt-4 text-[#55546d]">Closed: {doc.close_reason}</p>}
      <p className="mt-10 text-[11px] text-[#8b8aa3]">{isPO ? 'Please quote the order number on your invoice and delivery note.' : 'Quantities and costs as checked in on arrival.'}</p>
    </article>
  )
}
