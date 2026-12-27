import type { Metadata } from 'next'
import { LeadForm } from '@/components/marketing/LeadForm'
import { CheckList } from '@/components/marketing/Blocks'

export const metadata: Metadata = {
  title: 'Book a demo',
  description: 'See SnipForce in a 30-minute walkthrough tailored to your salon or spa.',
  alternates: { canonical: '/demo' },
}

export default function DemoPage() {
  return (
    <section className="bg-gradient-to-b from-sf-soft to-white">
      <div className="sf-container grid gap-12 py-16 lg:grid-cols-[1fr_1.3fr] lg:py-20">
        <div>
          <p className="sf-eyebrow">Book a demo</p>
          <h1 className="mt-3 font-display text-4xl font-extrabold tracking-tight text-sf-ink sm:text-5xl">See SnipForce with your own business in mind</h1>
          <p className="mt-5 text-lg leading-8 text-sf-muted">A 30-minute video call with our team. Tell us how you work today and we’ll show you exactly how SnipForce would fit.</p>
          <h2 className="mt-10 font-display text-lg font-bold text-sf-ink">What we’ll cover</h2>
          <CheckList className="mt-4" items={[
            'Booking, check-in and checkout for your services',
            'How walk-ins, memberships and loyalty work at your desk',
            'Staff roles, commission and payroll',
            'Reports and multi-location setup',
            'Setting up your services, team and locations',
          ]} />
          <p className="mt-8 text-sm text-sf-muted">After the demo we agree a plan that fits your business and set up your account with you. Questions first? <a href="/contact" className="font-semibold text-sf-blue hover:underline">Contact us</a>.</p>
        </div>
        <LeadForm kind="demo" />
      </div>
    </section>
  )
}
