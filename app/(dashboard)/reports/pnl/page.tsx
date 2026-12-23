import { redirect } from 'next/navigation'

// Profit & loss now lives in Reports.
export default function Page() {
  redirect('/reports?r=pnl')
}
