import type { Metadata } from 'next'
import '@fontsource-variable/inter'
import '@fontsource-variable/manrope'
import './globals.css'
import { Toaster } from '@/components/ui/sonner'


const SITE = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, '') || 'https://snip-force.com'
const DESCRIPTION =
  'SnipForce is salon and spa software for appointments, walk-ins, point of sale, staff, clients, memberships and reporting — across one location or many.'

export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  title: {
    default: 'SnipForce — Salon & Spa Software for Appointments, POS and Staff',
    template: '%s | SnipForce',
  },
  description: DESCRIPTION,
  applicationName: 'SnipForce',
  authors: [{ name: 'Mettle Technologies' }],
  creator: 'Mettle Technologies',
  publisher: 'Mettle Technologies',
  robots: { index: true, follow: true },
  openGraph: {
    type: 'website',
    locale: 'en_US',
    url: SITE,
    siteName: 'SnipForce',
    title: 'SnipForce — Salon & Spa Software',
    description: DESCRIPTION,
    images: [{ url: '/og-image.png', width: 1200, height: 630, alt: 'SnipForce salon software' }],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'SnipForce — Salon & Spa Software',
    description: DESCRIPTION,
    images: ['/og-image.png'],
  },
  icons: {
    // Google search shows the favicon: it needs a square icon in a multiple of 48px
    icon: [
      { url: '/favicon.ico', sizes: 'any' },
      { url: '/favicon-16x16.png', type: 'image/png', sizes: '16x16' },
      { url: '/favicon-32x32.png', type: 'image/png', sizes: '32x32' },
      { url: '/favicon-48x48.png', type: 'image/png', sizes: '48x48' },
      { url: '/favicon-96x96.png', type: 'image/png', sizes: '96x96' },
      { url: '/icon-192.png', type: 'image/png', sizes: '192x192' },
    ],
    apple: [{ url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
    shortcut: '/favicon.ico',
  },
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="font-sans antialiased min-h-screen bg-background">
        {children}
        <Toaster richColors position="top-right" />
      </body>
    </html>
  )
}
