import { randomBytes } from 'node:crypto';

/** Secrets the CLI generates itself. CF_API_TOKEN and CF_ACCOUNT_ID come from the user. */
export const GENERATED_SECRETS = ['QUERY_API_KEY', 'VISITOR_SALT', 'SESSION_SECRET'] as const;
export type GeneratedSecret = (typeof GENERATED_SECRETS)[number];

/** Byte length per secret: the API key is typed by people, the rest are 256-bit keys. */
const SECRET_BYTES: Record<GeneratedSecret, number> = {
  QUERY_API_KEY: 16,
  VISITOR_SALT: 32,
  SESSION_SECRET: 32,
};

/** Fresh random values, hex encoded, one independent draw per secret. */
export function generateSecrets(): Record<GeneratedSecret, string> {
  return Object.fromEntries(
    GENERATED_SECRETS.map((name) => [name, randomBytes(SECRET_BYTES[name]).toString('hex')]),
  ) as Record<GeneratedSecret, string>;
}
