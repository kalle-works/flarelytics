/**
 * What must happen however the process ends: an error exit, Ctrl-C, SIGTERM
 * or a closed terminal (SIGHUP).
 *
 * The CLI never shows a spinner or prompt while wrangler runs, so a Ctrl-C
 * during a wrangler call arrives here as a real SIGINT. (A clack spinner
 * puts stdin in raw mode, which turns Ctrl-C into a keypress that clack
 * answers with process.exit(0), bypassing the signal handlers.)
 *
 * On a signal: running wrangler process trees get SIGTERM and up to 3 s to
 * exit, then the process exits with 128 + the signal number. A second signal
 * exits at once.
 *
 * At exit, whatever the cause, in this order:
 *  1. A generated API key that may already be on the worker is printed. It
 *     comes first, so a failing cleanup cannot swallow it. Wrangler stores
 *     --secrets-file secrets before it finishes the deploy, so a deploy that
 *     fails or is interrupted after the upload started may have set it.
 *  2. Wrangler process trees still running are signalled (synchronously; an
 *     exit listener cannot wait), so none outlives the CLI reading a deleted
 *     secrets file.
 *  3. Temporary secrets directories are deleted.
 *  4. An exit with code 0 in the middle of a deploy becomes code 1.
 */
import { rmSync } from 'node:fs';
import { type ChildControl, childControl } from './children.js';

export type Signal = 'SIGINT' | 'SIGTERM' | 'SIGHUP';
const SIGNAL_EXIT_CODES: Record<Signal, number> = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };

export interface GuardedProcess {
  on(event: 'exit', listener: (code: number) => void): unknown;
  on(event: Signal, listener: () => void): unknown;
  exit(code: number): void;
  exitCode?: number | string | null;
}

export interface ExitGuardOptions {
  proc?: GuardedProcess;
  write?: (text: string) => void;
  children?: ChildControl;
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
  private pending: PendingKey | undefined;
  private signalled = false;
  private readonly proc: GuardedProcess;
  private readonly write: (text: string) => void;
  private readonly children: ChildControl;
  private readonly remove: (dir: string) => void;

  constructor(options: ExitGuardOptions = {}) {
    this.proc = options.proc ?? process;
    this.write = options.write ?? ((text) => process.stderr.write(text));
    this.children = options.children ?? childControl;
    this.remove = options.remove ?? ((dir) => rmSync(dir, { recursive: true, force: true }));
  }

  install(): this {
    this.proc.on('exit', (code) => this.onExit(code));
    for (const signal of Object.keys(SIGNAL_EXIT_CODES) as Signal[]) {
      this.proc.on(signal, () => void this.onSignal(signal));
    }
    return this;
  }

  /** A signal arrived and the process is on its way out: nothing else should print or prompt. */
  get exiting(): boolean {
    return this.signalled;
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
    if (this.signalled) {
      this.proc.exit(SIGNAL_EXIT_CODES[signal]);
      return;
    }
    this.signalled = true;
    try {
      await this.children.terminate();
    } catch {
      // Exiting anyway.
    }
    this.proc.exit(SIGNAL_EXIT_CODES[signal]);
  }

  /** Exposed for tests; installed as the 'exit' listener. */
  onExit(code: number): void {
    const midDeploy = this.pending !== undefined || this.secretDirs.size > 0 || this.children.count() > 0;
    if (this.pending) {
      const { key, file, phase } = this.pending;
      const what =
        phase === 'deployed'
          ? 'The worker was deployed with a new API key, but setup stopped before showing it.'
          : 'Setup stopped after the deploy started uploading a new API key, so it may already be set on the worker.';
      try {
        this.write(
          `\n${what}\nQUERY_API_KEY: ${key}\n` +
            `It is also saved in ${file}. Run create-flarelytics in the same directory again to finish and see it once more.\n`,
        );
      } catch {
        // Nothing more can be done about a broken stderr.
      }
      this.pending = undefined;
    }
    try {
      this.children.kill();
    } catch {
      // Best effort at exit.
    }
    for (const dir of this.secretDirs) {
      try {
        this.remove(dir);
      } catch {
        // Best effort at exit.
      }
    }
    this.secretDirs.clear();
    if (midDeploy && code === 0) this.proc.exitCode = 1;
  }
}
