/**
 * What must happen however the process ends: an error exit, Ctrl-C, SIGTERM
 * or a closed terminal (SIGHUP).
 *
 *  1. Anything drawing on the terminal (the spinner) stops first, so it
 *     cannot erase what is printed next.
 *  2. On a signal, running wrangler processes are stopped before the secrets
 *     file they may be reading is deleted.
 *  3. A generated API key that may already be on the worker is printed. It
 *     comes before any cleanup, so a failing cleanup cannot swallow it.
 *     Wrangler stores --secrets-file secrets before it sets up triggers, so a
 *     deploy that fails or is interrupted after the upload started may have
 *     set QUERY_API_KEY, and a re-run keeps it.
 *  4. Temporary secrets directories are deleted.
 */
import { rmSync } from 'node:fs';

type Signal = 'SIGINT' | 'SIGTERM' | 'SIGHUP';
const SIGNAL_EXIT_CODES: Record<Signal, number> = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };

export interface GuardedProcess {
  on(event: 'exit', listener: () => void): unknown;
  on(event: Signal, listener: () => void): unknown;
  exit(code: number): void;
}

export interface ExitGuardOptions {
  proc?: GuardedProcess;
  write?: (text: string) => void;
  /** Stops child processes; awaited (bounded) on a signal before exiting. */
  terminateChildren?: () => Promise<void>;
  remove?: (dir: string) => void;
}

interface PendingKey {
  key: string;
  /** Where the key is also saved, for a re-run to show again. */
  file: string;
  /** uploading: the deploy carrying it started. deployed: wrangler reported success. */
  phase: 'uploading' | 'deployed';
}

export class ExitGuard {
  private readonly secretDirs = new Set<string>();
  private readonly stopHooks: Array<() => void> = [];
  private pending: PendingKey | undefined;
  private exiting = false;
  private readonly proc: GuardedProcess;
  private readonly write: (text: string) => void;
  private readonly terminateChildren: () => Promise<void>;
  private readonly remove: (dir: string) => void;

  constructor(options: ExitGuardOptions = {}) {
    this.proc = options.proc ?? process;
    this.write = options.write ?? ((text) => process.stderr.write(text));
    this.terminateChildren = options.terminateChildren ?? (async () => {});
    this.remove = options.remove ?? ((dir) => rmSync(dir, { recursive: true, force: true }));
  }

  install(): this {
    this.proc.on('exit', () => this.onExit());
    for (const signal of Object.keys(SIGNAL_EXIT_CODES) as Signal[]) {
      this.proc.on(signal, () => void this.onSignal(signal));
    }
    return this;
  }

  /** Runs synchronously before anything is printed at exit, e.g. stopping a spinner. */
  addStopHook(hook: () => void): void {
    this.stopHooks.push(hook);
  }

  trackSecretsDir(dir: string): void {
    this.secretDirs.add(dir);
  }

  releaseSecretsDir(dir: string): void {
    this.remove(dir);
    this.secretDirs.delete(dir);
  }

  /** The deploy that uploads this new QUERY_API_KEY is starting; the key is also saved in `file`. */
  holdApiKey(key: string, file: string): void {
    this.pending = { key, file, phase: 'uploading' };
  }

  /** Wrangler reported the deploy as done. */
  keyDeployed(): void {
    if (this.pending) this.pending.phase = 'deployed';
  }

  /** The key has been printed to the user. */
  apiKeyShown(): void {
    this.pending = undefined;
  }

  /** Exposed for tests; installed as the signal listener. */
  async onSignal(signal: Signal): Promise<void> {
    if (this.exiting) {
      // A second signal while stopping children: leave now.
      this.proc.exit(SIGNAL_EXIT_CODES[signal]);
      return;
    }
    this.exiting = true;
    this.runStopHooks();
    try {
      await this.terminateChildren();
    } catch {
      // Exiting anyway.
    }
    this.proc.exit(SIGNAL_EXIT_CODES[signal]);
  }

  private runStopHooks(): void {
    for (const hook of this.stopHooks) {
      try {
        hook();
      } catch {
        // A hook must not stop the key from being printed.
      }
    }
  }

  private onExit(): void {
    this.runStopHooks();
    if (this.pending) {
      const { key, file, phase } = this.pending;
      const what =
        phase === 'deployed'
          ? 'The worker was deployed with a new API key, but setup stopped before showing it.'
          : 'Setup stopped after the deploy started uploading a new API key, so it may already be set on the worker.';
      this.write(
        `\n${what}\nQUERY_API_KEY: ${key}\n` +
          `It is also saved in ${file}. Run create-flarelytics in the same directory again to finish and see it once more.\n`,
      );
      this.pending = undefined;
    }
    for (const dir of this.secretDirs) {
      try {
        this.remove(dir);
      } catch {
        // Best effort at exit.
      }
    }
    this.secretDirs.clear();
  }
}
