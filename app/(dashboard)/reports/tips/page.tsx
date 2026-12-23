import { redirect } from 'next/navigation'

// The Tips report now lives in Reports.
export default function Page() {
  redirect('/reports?r=tips_by_staff')
}
