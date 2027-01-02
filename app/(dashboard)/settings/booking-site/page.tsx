'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { useUserContext } from '@/components/RoleContext'
import BookingSiteBuilder from '@/components/booking-site/Builder'

/** Booking website builder (owner only, like the other booking settings). */
export default function BookingSitePage() {
  const { role, ownerId } = useUserContext()
  const router = useRouter()
  useEffect(() => { if (role !== 'owner') router.replace('/dashboard') }, [role, router])
  if (role !== 'owner' || !ownerId) return null
  return <BookingSiteBuilder ownerId={ownerId} />
}
