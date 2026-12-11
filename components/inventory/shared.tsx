import { ArrowDownToLine, ArrowLeftRight, ClipboardCheck, Minus, Trash, Undo2, Wallet, Zap } from 'lucide-react'

export const PRESET_CATEGORIES = [
  { value: 'hair_products', label: 'Hair products' },
  { value: 'skin_products', label: 'Skin products' },
  { value: 'tools', label: 'Tools' },
  { value: 'equipment', label: 'Equipment' },
  { value: 'consumables', label: 'Consumables' },
]
export const UNITS = ['pcs', 'bottle', 'tube', 'ml', 'g', 'kg', 'L', 'box', 'pack', 'pair', 'set']

export const KIND_META: Record<string, { label: string; icon: React.ElementType; tint: string }> = {
  received: { label: 'Received', icon: ArrowDownToLine, tint: 'bg-[#d3eedb] text-[#14532f]' },
  used: { label: 'Used', icon: Minus, tint: 'bg-[#e0daf8] text-[#3c3591]' },
  service: { label: 'Used in service', icon: Zap, tint: 'bg-[#e0daf8] text-[#3c3591]' },
  sold: { label: 'Sold', icon: Wallet, tint: 'bg-[#d6e5f9] text-[#1f3d6b]' },
  damaged: { label: 'Damaged / expired', icon: Trash, tint: 'bg-[#fde2e2] text-[#b42318]' },
  count: { label: 'Stock count', icon: ClipboardCheck, tint: 'bg-[#f5ebbd] text-[#5c4500]' },
  transfer_out: { label: 'Sent to another location', icon: ArrowLeftRight, tint: 'bg-[#e7e6ef] text-[#3f3d63]' },
  transfer_in: { label: 'Arrived from another location', icon: ArrowLeftRight, tint: 'bg-[#e7e6ef] text-[#3f3d63]' },
  returned: { label: 'Returned to supplier', icon: Undo2, tint: 'bg-[#fce1cf] text-[#9a4a12]' },
}

export const selectCls = 'h-9 w-full rounded-[10px] border border-input bg-card px-2.5 text-sm shadow-[0_1px_2px_rgb(23_22_58/0.04)] outline-none focus-visible:ring-4 focus-visible:ring-[#6a5fc9]/15'

export type BranchLite = { id: string; name: string }

/** Location select used inside dialogs when the page is showing "All locations". */
export function LocationSelect({ id, value, onChange, branches, label = 'Location' }: {
  id: string; value: string; onChange: (v: string) => void; branches: BranchLite[]; label?: string
}) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="text-sm font-medium leading-none">{label}</label>
      <select id={id} className={selectCls} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Choose a location…</option>
        {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
      </select>
    </div>
  )
}
