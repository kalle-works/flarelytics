/**
 * Child processes the CLI is waiting on (wrangler runs). On SIGTERM/SIGHUP
 * they are stopped before the secrets file they may be reading is deleted.
 */
import type { ChildProcess } from 'node:child_process';

const running = new Set<ChildProcess>();

export function trackChild(child: ChildProcess): void {
  running.add(child);
  child.once('close', () => running.delete(child));
}

/** Sends SIGTERM to every running child and waits until they exit, at most `timeoutMs`. */
export async function terminateChildren(timeoutMs = 3_000): Promise<void> {
  const children = [...running];
  if (children.length === 0) return;
  const exited = children.map(
    (child) =>
      new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) return resolve();
        child.once('close', () => resolve());
        child.kill('SIGTERM');
      }),
  );
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  await Promise.race([Promise.all(exited), timeout]);
  clearTimeout(timer);
}
