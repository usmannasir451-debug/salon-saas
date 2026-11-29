import type { Metadata } from 'next'
import { LegalPage } from '@/components/marketing/LegalPage'

export const metadata: Metadata = { title: 'Terms of service', alternates: { canonical: '/legal/terms' } }

export default function TermsPage() {
  return (
    <LegalPage title="Terms of service" updated="28 November 2026">
      <p>These terms govern your use of SnipForce, provided by Mettle Technologies LLC (“we”, “us”). By creating an account you agree to them on behalf of yourself and your business.</p>
      <h2>Your account</h2>
      <ul>
        <li>You must provide accurate information and keep your login details secure.</li>
        <li>You are responsible for activity under your account, including your team members’ logins.</li>
        <li>You must have the right to enter any client or staff information you store in SnipForce.</li>
      </ul>
      <h2>Free trial and subscriptions</h2>
      <ul>
        <li>New accounts include a 7-day free trial. A valid payment card is required to start it. You will not be charged during the trial; your subscription begins automatically when it ends unless you cancel beforehand in Plan &amp; billing. Each business may use one free trial.</li>
        <li>Paid plans are billed in advance for the period you choose (monthly, six-monthly or annually) and renew automatically until cancelled.</li>
        <li>You can change or cancel your plan at any time from your billing page. Cancellation takes effect at the end of the current billing period; we do not provide refunds for partial periods unless required by law.</li>
        <li>If a payment fails, we will retry and notify you. Access may be paused if payment is not received.</li>
        <li>We may change prices with at least 30 days’ notice. Changes apply from your next renewal.</li>
      </ul>
      <h2>Acceptable use</h2>
      <p>Do not misuse the service: no attempts to access other customers’ data, disrupt the service, send spam, or use SnipForce for anything unlawful.</p>
      <h2>Your data</h2>
      <p>You own the business data you put into SnipForce. You can export it at any time. Our handling of personal information is described in our <a href="/legal/privacy">privacy policy</a>.</p>
      <h2>Availability and support</h2>
      <p>We work to keep SnipForce available and secure, and provide support by email and through the in-app help centre. The service is provided “as is”, and we do not guarantee it will be uninterrupted or error-free.</p>
      <h2>Liability</h2>
      <p>To the extent permitted by law, our total liability for any claim relating to the service is limited to the amount you paid us in the 12 months before the claim. We are not liable for indirect or consequential losses.</p>
      <h2>Changes and contact</h2>
      <p>We may update these terms and will notify you of material changes. Questions: <a href="mailto:hello@snip-force.com">hello@snip-force.com</a>.</p>
    </LegalPage>
  )
}
