import crypto from 'node:crypto'

/** Web push (RFC 8291 encryption, RFC 8292 sender key) without a library. */
export type PushTarget = { endpoint: string; p256dh: string; auth: string }

const hkdf = (key: Buffer, salt: Buffer, info: Buffer | string, len: number) => Buffer.from(crypto.hkdfSync('sha256', key, salt, info, len))

export function encryptPush(payload: string, to: Pick<PushTarget, 'p256dh' | 'auth'>, fixed?: { salt: Buffer; privateKey: Buffer }): Buffer {
  const phoneKey = Buffer.from(to.p256dh, 'base64url'), secret = Buffer.from(to.auth, 'base64url')
  const ours = crypto.createECDH('prime256v1')
  if (fixed) ours.setPrivateKey(fixed.privateKey); else ours.generateKeys()
  const salt = fixed?.salt ?? crypto.randomBytes(16), publicKey = ours.getPublicKey()
  const ikm = hkdf(ours.computeSecret(phoneKey), secret, Buffer.concat([Buffer.from('WebPush: info\0'), phoneKey, publicKey]), 32)
  const cipher = crypto.createCipheriv('aes-128-gcm', hkdf(ikm, salt, 'Content-Encoding: aes128gcm\0', 16), hkdf(ikm, salt, 'Content-Encoding: nonce\0', 12))
  const size = Buffer.alloc(5); size.writeUInt32BE(4096); size[4] = publicKey.length
  return Buffer.concat([salt, size, publicKey, cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()])
}

/** Proves to the push service who is sending. Valid for 12 hours, for that one service. */
export function vapidHeader(endpoint: string, publicKey: string, privateKey: string, subject: string, now = Date.now()): string {
  const pub = Buffer.from(publicKey, 'base64url')
  const key = crypto.createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33, 65).toString('base64url'), d: privateKey } })
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const body = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })}`
  return `vapid t=${body}.${crypto.sign('sha256', Buffer.from(body), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}, k=${publicKey}`
}

export function pushConfig(): { publicKey: string; privateKey: string } | null {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim(), privateKey = process.env.VAPID_PRIVATE_KEY?.trim()
  return publicKey && privateKey && Buffer.from(publicKey, 'base64url').length === 65 && Buffer.from(privateKey, 'base64url').length === 32 ? { publicKey, privateKey } : null
}

/** `gone`: the phone no longer accepts notifications from us. */
export async function sendPush(to: PushTarget, message: { title: string; body: string; url: string; icon?: string; tag?: string }, subject: string): Promise<{ ok: boolean; gone: boolean }> {
  const cfg = pushConfig()
  if (!cfg) return { ok: false, gone: false }
  try {
    const res = await fetch(to.endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: { Authorization: vapidHeader(to.endpoint, cfg.publicKey, cfg.privateKey, subject), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '43200', Urgency: 'high' },
      body: new Uint8Array(encryptPush(JSON.stringify(message), to)),
    })
    return { ok: res.ok, gone: res.status === 404 || res.status === 410 }
  } catch { return { ok: false, gone: false } }
}
