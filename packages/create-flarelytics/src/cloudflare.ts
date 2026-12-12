/**
 * Checks that an API token can do what the worker uses it for: run SQL against
 * Analytics Engine in the given account. This exercises the exact permission
 * (Account > Account Analytics > Read) and works for both user and
 * account-owned tokens, which a /tokens/verify call does not.
 */
export async function checkAnalyticsEngineAccess(
  token: string,
  accountId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true } | { ok: false; error: string }> {
  let response: Response;
  try {
    response = await fetchImpl(`https://api.cloudflare.com/client/v4/accounts/${accountId}/analytics_engine/sql`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: 'SHOW TABLES',
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    return { ok: false, error: `Could not reach the Cloudflare API: ${(err as Error).message}` };
  }
  if (response.ok) return { ok: true };

  const body = await response.text().catch(() => '');
  let message = body.trim().slice(0, 300);
  try {
    const parsed = JSON.parse(body) as { errors?: Array<{ message?: string }> };
    message = parsed.errors?.map((e) => e.message).filter(Boolean).join('; ') || message;
  } catch {
    // Not JSON: keep the raw text.
  }
  return { ok: false, error: `HTTP ${response.status}${message ? `: ${message}` : ''}` };
}
