'use client'

// M-6: last-resort boundary for errors in the root layout itself. It replaces the whole
// document, so it renders its own <html>/<body> and uses plain styles only.
import { useEffect } from 'react'

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error(error) }, [error])

  return (
    <html lang="en">
      <body style={{ margin: 0, fontFamily: 'system-ui, sans-serif', background: '#f9fafb' }}>
        <main style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
          <div style={{ maxWidth: 420, textAlign: 'center' }}>
            <h1 style={{ fontSize: 20, fontWeight: 600, color: '#111827', margin: 0 }}>Something went wrong</h1>
            <p style={{ fontSize: 14, color: '#4b5563', marginTop: 8 }}>SnipForce couldn’t load. Please try again.</p>
            <button onClick={reset}
              style={{ marginTop: 20, padding: '8px 16px', borderRadius: 6, border: 0, background: '#4f46e5', color: '#fff', fontSize: 14, cursor: 'pointer' }}>
              Try again
            </button>
            {error.digest && <p style={{ fontSize: 12, color: '#9ca3af', marginTop: 16 }}>Reference: {error.digest}</p>}
          </div>
        </main>
      </body>
    </html>
  )
}
