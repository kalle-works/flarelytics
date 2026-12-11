import { describe, it, expect } from 'vitest';
import { createKvNamespace, listSecrets, whoami, type CommandRunner } from '../src/wrangler.js';

const reply = (code: number, stdout: string, stderr = ''): CommandRunner => async () => ({ code, stdout, stderr });
const ACCOUNT = 'abcdef0123456789abcdef0123456789';

describe('wrangler output parsing', () => {
  it('takes the KV namespace id from the binding snippet, not the account id printed before it', async () => {
    const out = `Resource location: remote\nAccount ${ACCOUNT}\n[[kv_namespaces]]\nbinding = "x"\nid = "0123456789abcdef0123456789abcdef"\n`;
    expect(await createKvNamespace(reply(0, out), ACCOUNT, 'x')).toBe('0123456789abcdef0123456789abcdef');
  });

  it('reads accounts from whoami --json despite npm notices around it', async () => {
    const out = `npm warn exec something\n{"loggedIn":true,"email":"a@b.c","accounts":[{"id":"${ACCOUNT}","name":"Mine","type":"standard"}]}\n`;
    expect(await whoami(reply(0, out))).toEqual({ email: 'a@b.c', accounts: [{ id: ACCOUNT, name: 'Mine' }] });
  });

  it('treats a failed whoami as logged out', async () => {
    expect(await whoami(reply(1, '', 'Not logged in'))).toBeNull();
  });

  it('distinguishes a missing worker from a failed secret listing', async () => {
    expect(await listSecrets(reply(1, '', 'Worker "x" not found.'), ACCOUNT, 'x')).toBeNull();
    await expect(listSecrets(reply(1, '', 'Authentication error [code: 10000]'), ACCOUNT, 'x')).rejects.toThrow(
      /Listing secrets/,
    );
  });
});
