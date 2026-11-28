import type { Metadata } from 'next'
import Link from 'next/link'
import { Mail, LifeBuoy, CalendarCheck } from 'lucide-react'
import { LeadForm } from '@/components/marketing/LeadForm'

export const metadata: Metadata = {
  title: 'Contact us',
  description: 'Get in touch with the SnipForce team for sales, support or partnerships.',
  alternates: { canonical: '/contact' },
}

export default function ContactPage() {
  return (
    <section className="bg-gradient-to-b from-sf-soft to-white">
      <div className="sf-container grid gap-12 py-16 lg:grid-cols-[1fr_1.3fr] lg:py-20">
        <div>
          <p className="sf-eyebrow">Contact</p>
          <h1 className="mt-3 font-display text-4xl font-extrabold tracking-tight text-sf-ink sm:text-5xl">We’re here to help</h1>
          <p className="mt-5 text-lg leading-8 text-sf-muted">Send us a message and we’ll reply within one business day.</p>
          <ul className="mt-10 space-y-6">
            <li className="flex gap-4"><Mail className="mt-1 h-5 w-5 text-sf-blue" /><div><p className="font-semibold text-sf-ink">Email</p><a href="mailto:hello@mettletechnologies.com" className="text-sf-muted hover:text-sf-ink">hello@mettletechnologies.com</a></div></li>
            <li className="flex gap-4"><LifeBuoy className="mt-1 h-5 w-5 text-sf-blue" /><div><p className="font-semibold text-sf-ink">Already a customer?</p><p className="text-sf-muted">Open <strong>Help & support</strong> inside SnipForce to raise a request and track replies.</p></div></li>
            <li className="flex gap-4"><CalendarCheck className="mt-1 h-5 w-5 text-sf-blue" /><div><p className="font-semibold text-sf-ink">See it live</p><p className="text-sf-muted"><Link href="/demo" className="font-semibold text-sf-blue hover:underline">Book a 30-minute demo</Link> tailored to your business.</p></div></li>
          </ul>
          <div className="mt-10 border-t border-sf-line pt-6 text-sm leading-6 text-sf-muted">
            <p className="font-semibold text-sf-ink">Mettle Technologies LLC</p>
            <p>971 US Highway 202N, Ste N<br />Branchburg, NJ 08876, United States</p>
          </div>
        </div>
        <LeadForm kind="contact" />
      </div>
    </section>
  )
}
