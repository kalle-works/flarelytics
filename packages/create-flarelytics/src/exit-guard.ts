/**
 * What must happen however the process ends, including Ctrl-C, a closed
 * terminal (SIGHUP) or an error exit:
 *  - a temporary secrets file is deleted, synchronously;
 *  - a generated API key that may already be stored on the worker is shown.
 *    Wrangler stores --secrets-file secrets before it sets up triggers, so a
 *    deploy that fails afterwards (no workers.dev subdomain, a route conflict)
 *    has still set QUERY_API_KEY, and a re-run keeps it. Without this the key
 *    would be lost.
 */
import { rmSync } from 'node:fs';

type Signal = 'SIGINT' | 'SIGTERM' | 'SIGHUP';
const SIGNAL_EXIT_CODES: Record<Signal, number> = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };

export interface GuardedProcess {
  on(event: 'exit', listener: () => void): unknown;
  on(event: Signal, listener: () => void): unknown;
  exit(code: number): void;
}

export class ExitGuard {
  private readonly secretDirs = new Set<string>();
  private pendingApiKey: string | undefined;

  constructor(
    private readonly proc: GuardedProcess = process,
    private readonly write: (text: string) => void = (text) => process.stderr.write(text),
  ) {}

  install(): this {
    this.proc.on('exit', () => this.onExit());
    for (const [signal, code] of Object.entries(SIGNAL_EXIT_CODES) as Array<[Signal, number]>) {
      this.proc.on(signal, () => this.proc.exit(code));
    }
    return this;
  }

  trackSecretsDir(dir: string): void {
    this.secretDirs.add(dir);
  }

  releaseSecretsDir(dir: string): void {
    rmSync(dir, { recursive: true, force: true });
    this.secretDirs.delete(dir);
  }

  /** Called before a deploy that uploads this newly generated QUERY_API_KEY. */
  holdApiKey(key: string): void {
    this.pendingApiKey = key;
  }

  /** Called once the key has been printed to the user. */
  apiKeyShown(): void {
    this.pendingApiKey = undefined;
  }

  private onExit(): void {
    for (const dir of this.secretDirs) rmSync(dir, { recursive: true, force: true });
    this.secretDirs.clear();
    if (this.pendingApiKey) {
      this.write(
        '\n' +
          'Setup stopped after the deploy started, so the new API key may already be set on the worker.\n' +
          `QUERY_API_KEY: ${this.pendingApiKey}\n` +
          'Save it now: it is not stored anywhere else, and re-running keeps it.\n',
      );
      this.pendingApiKey = undefined;
    }
  }
}
