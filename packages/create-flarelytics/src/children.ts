/**
 * The wrangler processes the CLI is waiting on. `npm exec` starts wrangler,
 * which may start more processes, so stopping one means stopping its whole
 * tree: on POSIX the child is spawned as the leader of its own process group
 * and the group is signalled; on Windows `taskkill /T` walks the tree.
 */
import { type ChildProcess, type SpawnOptions, spawn, spawnSync } from 'node:child_process';

/** Children spawned with `detached` on POSIX, so their pid is a process group id. */
const running = new Map<ChildProcess, { group: boolean }>();

export interface KillTreeSystem {
  platform: NodeJS.Platform;
  /** process.kill */
  kill: (pid: number, signal: NodeJS.Signals) => void;
  /** Runs taskkill synchronously (Windows). */
  taskkill: (pid: number) => void;
}

const system: KillTreeSystem = {
  platform: process.platform,
  kill: (pid, signal) => process.kill(pid, signal),
  taskkill: (pid) => {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  },
};

/** Stops a child and everything it started. Synchronous, so it also works in an 'exit' listener. */
export function killTree(child: ChildProcess, group: boolean, sys: KillTreeSystem = system): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (sys.platform === 'win32') sys.taskkill(child.pid);
    else if (group) sys.kill(-child.pid, 'SIGTERM');
    else child.kill('SIGTERM');
  } catch {
    // Already gone.
  }
}

/**
 * Spawns a child the exit guard can stop. Non-interactive children get their
 * own process group on POSIX, which also keeps a terminal Ctrl-C from
 * reaching them directly: the guard decides when they stop.
 */
export function spawnTracked(
  command: string,
  args: string[],
  options: SpawnOptions & { interactive?: boolean },
): ChildProcess {
  const { interactive, ...spawnOptions } = options;
  // An interactive child shares the terminal and must stay in the foreground group.
  const group = !interactive && process.platform !== 'win32';
  const child = spawn(command, args, { ...spawnOptions, detached: group, windowsHide: true });
  running.set(child, { group });
  const forget = () => running.delete(child);
  child.once('exit', forget);
  child.once('error', forget);
  return child;
}

export function runningChildren(): number {
  return running.size;
}

/** Signals every running child tree; does not wait. */
export function killChildren(): void {
  for (const [child, { group }] of running) killTree(child, group);
}

/** Signals every running child tree and waits until they exit, at most `timeoutMs`. */
export async function terminateChildren(timeoutMs = 3_000): Promise<void> {
  const children = [...running.keys()];
  if (children.length === 0) return;
  const exited = children.map(
    (child) =>
      new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) return resolve();
        child.once('exit', () => resolve());
      }),
  );
  killChildren();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  await Promise.race([Promise.all(exited), timeout]);
  clearTimeout(timer);
}

/** What the exit guard needs from this module; tests substitute it. */
export interface ChildControl {
  count(): number;
  kill(): void;
  terminate(): Promise<void>;
}

export const childControl: ChildControl = {
  count: runningChildren,
  kill: killChildren,
  terminate: () => terminateChildren(),
};
