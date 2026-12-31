import type { Metadata } from 'next'
import { LegalPage } from '@/components/marketing/LegalPage'

export const metadata: Metadata = { title: 'Privacy policy', alternates: { canonical: '/legal/privacy' } }

export default function PrivacyPage() {
  return (
    <LegalPage title="Privacy policy" updated="31 December 2026">
      <p>This policy explains how Mettle Technologies LLC (“we”, “us”), the company behind SnipForce, handles personal information when you visit our website or use the SnipForce service.</p>
      <h2>Two kinds of data</h2>
      <p><strong>Account data</strong> is information about you as our customer: your name, email, business details, billing information and how you use the product. We are responsible for this data.</p>
      <p><strong>Business data</strong> is the information you and your team enter into SnipForce about your own clients, staff, appointments and sales. You control this data; we process it on your behalf only to provide the service.</p>
      <p>Some businesses use SnipForce for consultation and consent forms, which can include <strong>health information</strong> such as allergies or medical conditions. The business decides what to ask and why, and is responsible for having a lawful reason to ask. We store the answers for that business, show them only to the team members it allows, and never put them in emails.</p>
      <h2>What we collect</h2>
      <ul>
        <li>Details you give us when you sign up, request a demo or contact support.</li>
        <li>Counts of visits to our public website: the page, the country, and the type of device and browser. We don’t use advertising cookies, and we don’t count visits to booking pages or private links.</li>
        <li>Basic usage information, such as when you last signed in, to operate and improve the service.</li>
      </ul>
      <h2>How we use it</h2>
      <ul>
        <li>To provide, secure and support SnipForce.</li>
        <li>To bill your subscription and send service emails such as receipts and password resets.</li>
        <li>To reply to your enquiries and support requests.</li>
      </ul>
      <p>We do not sell personal information, and we do not use your business data for our own marketing. If a business uses SnipForce to email offers to its clients, it decides who to email and is responsible for having permission. Every such email has an unsubscribe link, and we don’t send that business’s offers to anyone who has used it.</p>
      <h2>Service providers</h2>
      <p>We use trusted providers to run SnipForce. They process data only on our instructions:</p>
      <ul>
        <li>Supabase — database, sign-in and file storage</li>
        <li>Vercel — hosting and website visit counts</li>
        <li>Resend — email</li>
        <li>Twilio — SMS and WhatsApp reminders, only for businesses that use them. It receives the client’s phone number and the reminder.</li>
        <li>Stripe — card payments for bookings, only for businesses that use them. You pay on Stripe’s own page. We never see or store your card number, only the card brand and its last four digits. Stripe also uses payment data itself to prevent fraud.</li>
        <li>Apple, Google, Mozilla and Microsoft — phone notifications, only if you switch them on in a salon’s client app. The content is encrypted on the way to your phone.</li>
        <li>Anthropic — only when a team member asks for a written summary of their business insights. It receives those findings, not client records.</li>
      </ul>
      <h2>International transfers</h2>
      <p>We are based in the United States and our providers may process data in other countries, so personal information may be handled outside the country where you or your clients live. Contact us if you need details of the safeguards that apply to your business.</p>
      <h2>If you are in the UK or the European Economic Area</h2>
      <p>For account data we are the controller. We use it to perform our contract with you, to meet legal obligations, and for our legitimate interest in keeping SnipForce secure and improving it. For business data, your business is the controller and we are the processor.</p>
      <p>You can ask us to access, correct, delete, restrict or transfer your personal information, or object to how we use it, and you can complain to your local data protection authority.</p>
      <p>If you are a client of a salon that uses SnipForce, please contact the salon first. We help them answer your request.</p>
      <h2>Cookies</h2>
      <p>We use only the cookies needed to keep you signed in, including to a salon’s client app, and, on booking pages, to remember the language you picked. Your browser also stores display preferences, such as your calendar view.</p>
      <h2>Security and isolation</h2>
      <p>Each business’s data is separated at the database level, connections are encrypted, and access within a business is controlled by roles you assign.</p>
      <h2>Retention and your choices</h2>
      <p>You can export your business data at any time. If you close your account, we delete or anonymise your data within a reasonable period unless we must keep it to meet legal obligations. You can ask us to access, correct or delete your account data by emailing <a href="mailto:hello@snip-force.com">hello@snip-force.com</a>.</p>
      <h2>Contact</h2>
      <p>Mettle Technologies LLC, 971 US Highway 202N, Ste N, Branchburg, NJ 08876, United States — <a href="mailto:hello@snip-force.com">hello@snip-force.com</a>.</p>
    </LegalPage>
  )
}
