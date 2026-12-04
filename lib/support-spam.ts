/**
 * Spam check for emails sent to the support inbox. Pure, so it is unit-tested.
 * Conservative: real customers are never flagged by content, only by failed sender checks.
 */
const PHISHING = /unread (message|mention|chat)|microsoft teams|teammates are trying to reach|high-priority chat|verify your (account|email|identity)|password (will )?expir|reset your password|mailbox (is )?(full|quota)|storage (is )?full|shared (a|an) (file|document)|docusign|voicemail|invoice attached|account (has been |will be )?(suspended|locked|deactivated)|unusual sign-?in|confirm your (account|payment)|wallet|crypto|seo (services|ranking)|guest post|backlinks?/i
const LINK = /https?:\/\/|www\./i

export type SpamInput = { subject: string; text: string; html?: string | null; headers?: Record<string, string>; knownSender: boolean }

export function spamReason(m: SpamInput): string | null {
  const auth = (m.headers?.['authentication-results'] ?? '').toLowerCase()
  if (/\bdmarc=fail\b/.test(auth) || /\bspf=fail\b/.test(auth)) return 'failed sender checks'
  if (/^\s*yes/i.test(m.headers?.['x-spam-flag'] ?? '')) return 'marked as spam by the mail server'
  if (m.knownSender) return null
  const body = `${m.subject}\n${m.text}\n${m.html ?? ''}`
  if (LINK.test(body) && PHISHING.test(body)) return 'unknown sender, link and phishing wording'
  return null
}
