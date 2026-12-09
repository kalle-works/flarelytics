/**
 * Test support: a real P-256 key pair and ES256 token signing, so OIDC tests
 * exercise the actual signature verification. Imported only by tests.
 */
import { base64urlEncode, utf8ToBytes } from './crypto';

export interface SigningKey { kid: string; priv: CryptoKey; jwk: Record<string, unknown> }

export async function makeSigningKey(kid: string): Promise<SigningKey> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
  const pub = await crypto.subtle.exportKey('jwk', pair.publicKey) as JsonWebKey;
  return { kid, priv: pair.privateKey, jwk: { kty: pub.kty, crv: pub.crv, x: pub.x, y: pub.y, kid, use: 'sig', alg: 'ES256' } };
}

export async function signToken(key: SigningKey, payload: Record<string, unknown>, { withKid = true } = {}): Promise<string> {
  const header = withKid ? { alg: 'ES256', typ: 'JWT', kid: key.kid } : { alg: 'ES256', typ: 'JWT' };
  const h = base64urlEncode(utf8ToBytes(JSON.stringify(header)));
  const p = base64urlEncode(utf8ToBytes(JSON.stringify(payload)));
  // WebCrypto ECDSA emits the raw 64-byte r||s form JWS uses.
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key.priv, utf8ToBytes(`${h}.${p}`)));
  return `${h}.${p}.${base64urlEncode(sig)}`;
}
