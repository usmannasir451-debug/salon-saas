'use client'

import { CheckoutScreen } from '@/components/checkout/CheckoutScreen'

// The checkout itself lives in a component so the Queue can open the same checkout in a window.
export default function WalkInPage() {
  return <CheckoutScreen />
}
