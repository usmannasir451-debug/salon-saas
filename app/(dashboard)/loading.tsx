import { PageLoader } from '@/components/brand/BrandLoader'

/** Shown while a dashboard page's code loads (only if that takes longer than a moment). */
export default function Loading() {
  return <PageLoader className="min-h-[70vh]" />
}
