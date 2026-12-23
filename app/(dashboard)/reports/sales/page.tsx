import { redirect } from 'next/navigation'

// The Sales report now lives in Reports.
export default function Page() {
  redirect('/reports?r=sales_summary')
}
