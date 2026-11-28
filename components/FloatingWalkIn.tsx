'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Zap } from 'lucide-react'
import { useUserContext } from '@/components/RoleContext'

/** Quick checkout button for phones and tablets (desktop uses the "New" menu in the top bar). */
export default function FloatingWalkIn() {
  const { role, permissions } = useUserContext()
  const pathname = usePathname()

  const canSeeWalkIn =
    ['owner', 'regional_manager', 'manager', 'receptionist', 'cashier'].includes(role) ||
    (permissions && permissions.includes('walkin'))

  if (!canSeeWalkIn || pathname.startsWith('/walkin')) return null

  return (
    <Link
      href="/walkin"
      className="fixed right-4 bottom-5 z-40 flex items-center gap-2 rounded-full bg-[#b4246e] px-4 py-3 text-sm font-semibold text-white shadow-[0_10px_30px_-8px_rgb(180_36_110/0.6)] transition hover:bg-[#9e1f60] active:scale-95 lg:hidden"
      title="New checkout"
    >
      <Zap className="size-4" />
      <span className="hidden sm:inline">Checkout</span>
    </Link>
  )
}
