import { describe, it, expect, vi } from 'vitest';
import { verifyEs256, base64urlEncode, utf8ToBytes } from './crypto';
import { verifyIdToken, generatePkce, generateState, generateNonce } from './oidc';

// ─── verifyEs256 (pure Web Crypto, no network) ───────────────────────────────
describe('verifyEs256', () => {
  async function makeKeyAndJwk() {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
    const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey) as { kty?: string; crv?: string; x?: string; y?: string };
    return { priv: pair.privateKey, jwk };
  }

  async function sign(priv: CryptoKey, data: string): Promise<Uint8Array> {
    return new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, priv, utf8ToBytes(data)));
  }

  it('verifies a valid P-256 signature', async () => {
    const { priv, jwk } = await makeKeyAndJwk();
    const sig = await sign(priv, 'hello.world');
    expect(await verifyEs256(jwk, 'hello.world', sig)).toBe(true);
  });

  it('rejects a tampered payload', async () => {
    const { priv, jwk } = await makeKeyAndJwk();
    const sig = await sign(priv, 'hello.world');
    expect(await verifyEs256(jwk, 'hello.WORLD', sig)).toBe(false);
  });

  it('rejects a non-EC / wrong-curve key', async () => {
    const { priv, jwk } = await makeKeyAndJwk();
    const sig = await sign(priv, 'hello.world');
    expect(await verifyEs256({ ...jwk, crv: 'P-384' }, 'hello.world', sig)).toBe(false);
    expect(await verifyEs256({ kty: 'RSA' }, 'hello.world', sig)).toBe(false);
  });
});

// ─── verifyIdToken pre-fetch guards (alg confusion, malformed) ────────────────
// These run before any JWKS network call, so they need no mocking. They cover
// the highest-risk verification bypass: alg:none / alg swap.
describe('verifyIdToken guards', () => {
  function jwt(header: object, payload: object): string {
    const h = base64urlEncode(utf8ToBytes(JSON.stringify(header)));
    const p = base64urlEncode(utf8ToBytes(JSON.stringify(payload)));
    return `${h}.${p}.AAAA`;
  }
  const opts = { issuer: 'https://id.palvelureppu.fi', clientId: 'flarelytics' };

  it('rejects a token that is not three parts', async () => {
    await expect(verifyIdToken({ idToken: 'not.a.valid.jwt.x', ...opts })).rejects.toThrow();
    await expect(verifyIdToken({ idToken: 'onlyonepart', ...opts })).rejects.toThrow();
  });

  it('rejects alg:none (downgrade attack)', async () => {
    const token = jwt({ alg: 'none' }, { sub: 'x' });
    await expect(verifyIdToken({ idToken: token, ...opts })).rejects.toThrow(/ES256/);
  });

  it('rejects a non-ES256 alg (HS256 confusion)', async () => {
    const token = jwt({ alg: 'HS256', kid: 'k' }, { sub: 'x' });
    await expect(verifyIdToken({ idToken: token, ...opts })).rejects.toThrow(/ES256/);
  });

  it('rejects a token with a non-JSON header', async () => {
    await expect(verifyIdToken({ idToken: 'bm90anNvbg.bm90anNvbg.AAAA', ...opts })).rejects.toThrow();
  });
});

// ─── verifyIdToken against a real ES256 key (WebCrypto) ─────────────────────
// The provider's discovery document and JWKS are served by a fetch mock. Each
// test uses its own issuer URL because discovery/JWKS responses are cached
// in module memory per URL.
describe('verifyIdToken claims and signing key', () => {
  const CLIENT_ID = 'flarelytics';
  let issuerSeq = 0;

  interface SigningKey { kid: string; priv: CryptoKey; jwk: Record<string, unknown> }

  async function makeSigningKey(kid: string): Promise<SigningKey> {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
    const pub = await crypto.subtle.exportKey('jwk', pair.publicKey) as JsonWebKey;
    return { kid, priv: pair.privateKey, jwk: { kty: pub.kty, crv: pub.crv, x: pub.x, y: pub.y, kid, use: 'sig', alg: 'ES256' } };
  }

  async function signToken(key: SigningKey, payload: Record<string, unknown>, { withKid = true } = {}): Promise<string> {
    const header = withKid ? { alg: 'ES256', typ: 'JWT', kid: key.kid } : { alg: 'ES256', typ: 'JWT' };
    const h = base64urlEncode(utf8ToBytes(JSON.stringify(header)));
    const p = base64urlEncode(utf8ToBytes(JSON.stringify(payload)));
    // WebCrypto ECDSA emits the raw 64-byte r||s form JWS uses.
    const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key.priv, utf8ToBytes(`${h}.${p}`)));
    return `${h}.${p}.${base64urlEncode(sig)}`;
  }

  /**
   * Serve discovery + JWKS for a fresh issuer. `jwksResponses` is consumed in
   * order, one per JWKS fetch (the last one repeats).
   */
  function provider(jwksResponses: SigningKey[][]) {
    const issuer = `https://idp-${++issuerSeq}.test`;
    const jwksUri = `${issuer}/jwks`;
    const jwksInits: RequestInit[] = [];
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === `${issuer}/.well-known/openid-configuration`) {
        return Response.json({ authorization_endpoint: `${issuer}/auth`, token_endpoint: `${issuer}/token`, jwks_uri: jwksUri });
      }
      if (url === jwksUri) {
        const keys = jwksResponses[Math.min(jwksInits.length, jwksResponses.length - 1)];
        jwksInits.push(init ?? {});
        return Response.json({ keys: keys.map((k) => k.jwk) });
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    return { issuer, jwksInits, restore: () => fetchMock.mockRestore() };
  }

  function claims(issuer: string, over: Record<string, unknown> = {}): Record<string, unknown> {
    const now = Math.floor(Date.now() / 1000);
    return { iss: issuer, aud: CLIENT_ID, sub: 'user-1', exp: now + 300, iat: now, nonce: 'n-1', ...over };
  }

  it('accepts a token signed by the provider key with matching iss, aud, exp and nonce', async () => {
    const key = await makeSigningKey('k1');
    const idp = provider([[key]]);
    try {
      const token = await signToken(key, claims(idp.issuer));
      const verified = await verifyIdToken({ idToken: token, issuer: idp.issuer, clientId: CLIENT_ID, expectedNonce: 'n-1' });
      expect(verified.sub).toBe('user-1');
    } finally { idp.restore(); }
  });

  // Each case changes exactly one claim from the accepted token above.
  const rejected: Array<[string, (issuer: string) => Record<string, unknown>]> = [
    ['another issuer', () => ({ iss: 'https://evil.test' })],
    ['another audience', () => ({ aud: 'some-other-client' })],
    ['an expired token', () => ({ exp: Math.floor(Date.now() / 1000) - 120 })],
    ['a nonce from another login', () => ({ nonce: 'n-other' })],
  ];
  for (const [label, override] of rejected) {
    it(`rejects ${label}`, async () => {
      const key = await makeSigningKey('k1');
      const idp = provider([[key]]);
      try {
        const token = await signToken(key, claims(idp.issuer, override(idp.issuer)));
        await expect(verifyIdToken({ idToken: token, issuer: idp.issuer, clientId: CLIENT_ID, expectedNonce: 'n-1' })).rejects.toThrow();
      } finally { idp.restore(); }
    });
  }

  it('refetches the JWKS past the cache when the token names a key the cached copy lacks (rotation)', async () => {
    const oldKey = await makeSigningKey('old');
    const newKey = await makeSigningKey('new');
    const idp = provider([[oldKey], [oldKey, newKey]]);
    try {
      // Warm the JWKS cache with the pre-rotation key set.
      await verifyIdToken({ idToken: await signToken(oldKey, claims(idp.issuer)), issuer: idp.issuer, clientId: CLIENT_ID, expectedNonce: 'n-1' });
      const verified = await verifyIdToken({ idToken: await signToken(newKey, claims(idp.issuer)), issuer: idp.issuer, clientId: CLIENT_ID, expectedNonce: 'n-1' });
      expect(verified.sub).toBe('user-1');
      expect(idp.jwksInits).toHaveLength(2);
      expect((idp.jwksInits[1] as { cache?: string }).cache).toBe('no-store');
    } finally { idp.restore(); }
  });

  it('accepts a token without a kid when the JWKS holds exactly one EC signing key', async () => {
    const key = await makeSigningKey('only');
    const idp = provider([[key]]);
    try {
      const token = await signToken(key, claims(idp.issuer), { withKid: false });
      const verified = await verifyIdToken({ idToken: token, issuer: idp.issuer, clientId: CLIENT_ID, expectedNonce: 'n-1' });
      expect(verified.sub).toBe('user-1');
    } finally { idp.restore(); }
  });

  it('rejects a token without a kid when the JWKS holds two EC signing keys (no guessing)', async () => {
    const signer = await makeSigningKey('a');
    const other = await makeSigningKey('b');
    // The signer's key is listed second, so picking the first EC key would fail on the signature, not on the kid rule.
    const idp = provider([[other, signer]]);
    try {
      const token = await signToken(signer, claims(idp.issuer), { withKid: false });
      await expect(verifyIdToken({ idToken: token, issuer: idp.issuer, clientId: CLIENT_ID, expectedNonce: 'n-1' })).rejects.toThrow(/no kid/);
    } finally { idp.restore(); }
  });

  it('rejects a token whose kid is still missing after the refetch, even though another EC key exists', async () => {
    const published = await makeSigningKey('published');
    const unknown = await makeSigningKey('unknown');
    const idp = provider([[published]]);
    try {
      const token = await signToken(unknown, claims(idp.issuer));
      await expect(verifyIdToken({ idToken: token, issuer: idp.issuer, clientId: CLIENT_ID, expectedNonce: 'n-1' })).rejects.toThrow(/kid/);
      expect(idp.jwksInits).toHaveLength(2);
    } finally { idp.restore(); }
  });
});

// ─── PKCE / state / nonce generation ─────────────────────────────────────────
describe('PKCE + state + nonce', () => {
  it('generatePkce produces a verifier and S256 challenge', async () => {
    const { verifier, challenge } = await generatePkce();
    expect(verifier.length).toBeGreaterThan(20);
    expect(challenge.length).toBeGreaterThan(20);
    expect(verifier).not.toBe(challenge);
  });

  it('state and nonce are random and distinct', () => {
    expect(generateState()).not.toBe(generateState());
    expect(generateNonce()).not.toBe(generateNonce());
  });
});
