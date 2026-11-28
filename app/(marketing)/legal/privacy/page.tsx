import type { Metadata } from 'next'
import { LegalPage } from '@/components/marketing/LegalPage'

export const metadata: Metadata = { title: 'Privacy policy', alternates: { canonical: '/legal/privacy' } }

export default function PrivacyPage() {
  return (
    <LegalPage title="Privacy policy" updated="28 November 2026">
      <p>This policy explains how Mettle Technologies LLC (“we”, “us”), the company behind SnipForce, handles personal information when you visit our website or use the SnipForce service.</p>
      <h2>Two kinds of data</h2>
      <p><strong>Account data</strong> is information about you as our customer: your name, email, business details, billing information and how you use the product. We are responsible for this data.</p>
      <p><strong>Business data</strong> is the information you and your team enter into SnipForce about your own clients, staff, appointments and sales. You control this data; we process it on your behalf only to provide the service.</p>
      <h2>What we collect</h2>
      <ul>
        <li>Details you give us when you sign up, request a demo or contact support.</li>
        <li>Billing details, which are collected and stored by our payment processor, Stripe. We never see or store your full card number.</li>
        <li>Basic usage information, such as when you last signed in, to operate and improve the service.</li>
      </ul>
      <h2>How we use it</h2>
      <ul>
        <li>To provide, secure and support SnipForce.</li>
        <li>To bill your subscription and send service emails such as receipts and password resets.</li>
        <li>To reply to your enquiries and support requests.</li>
      </ul>
      <p>We do not sell personal information, and we do not use your business data to market to your clients.</p>
      <h2>Service providers</h2>
      <p>We use trusted providers to run SnipForce, including Supabase (database and authentication), Vercel (hosting), Stripe (payments) and Resend (email). They process data only on our instructions.</p>
      <h2>Security and isolation</h2>
      <p>Each business’s data is separated at the database level, connections are encrypted, and access within a business is controlled by roles you assign.</p>
      <h2>Retention and your choices</h2>
      <p>You can export your business data at any time. If you close your account, we delete or anonymise your data within a reasonable period unless we must keep it to meet legal obligations. You can ask us to access, correct or delete your account data by emailing <a href="mailto:hello@mettletechnologies.com">hello@mettletechnologies.com</a>.</p>
      <h2>Contact</h2>
      <p>Mettle Technologies LLC, 971 US Highway 202N, Ste N, Branchburg, NJ 08876, United States — <a href="mailto:hello@mettletechnologies.com">hello@mettletechnologies.com</a>.</p>
    </LegalPage>
  )
}
