import { describe, it, expect, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { killTree, runningChildren, spawnTracked, terminateChildren } from '../src/children.js';
import { ExitGuard } from '../src/exit-guard.js';
import { runSpec } from '../src/wrangler.js';

const posix = process.platform !== 'win32';
const strays: number[] = [];

/** Starts a tracked node process running `code`; resolves with it once it printed its first line. */
async function startNode(code: string) {
  const child = spawnTracked(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'ignore'] });
  const firstLine = await new Promise<string>((resolve) => child.stdout!.once('data', (d) => resolve(String(d).trim())));
  return { child, firstLine };
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function waitUntilDead(pid: number, ms = 2_000) {
  const until = Date.now() + ms;
  while (alive(pid) && Date.now() < until) await new Promise((r) => setTimeout(r, 25));
  return !alive(pid);
}

afterEach(async () => {
  for (const pid of strays.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Gone.
    }
  }
  // Each test starts with no tracked children.
  const until = Date.now() + 2_000;
  while (runningChildren() > 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 25));
});

const SPAWN_GRANDCHILD = (detached: boolean) => `
  const { spawn } = require('node:child_process');
  const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'inherit', 'ignore'], detached: ${detached} });
  console.log(g.pid);
  setInterval(() => {}, 1000);
`;

describe('wrangler child processes', () => {
  // npm exec starts wrangler, which can start more: all of them must stop.
  it.runIf(posix)('stops the whole process tree, not just npm', async () => {
    const { child, firstLine } = await startNode(SPAWN_GRANDCHILD(false));
    const grandchild = Number(firstLine);
    strays.push(grandchild);

    await terminateChildren();

    expect(child.signalCode).toBe('SIGTERM');
    expect(await waitUntilDead(grandchild)).toBe(true);
  });

  // A process that left its pipes open elsewhere has still exited; waiting
  // for 'close' would sit out the whole timeout.
  it.runIf(posix)('waits for the process to exit, not for its output pipes to close', async () => {
    const { child, firstLine } = await startNode(SPAWN_GRANDCHILD(true));
    strays.push(Number(firstLine));

    const started = Date.now();
    await terminateChildren(5_000);

    expect(child.signalCode).toBe('SIGTERM');
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  // On a signal the CLI must still exit if wrangler ignores SIGTERM.
  it('gives up waiting after the timeout', async () => {
    const { child } = await startNode('process.on("SIGTERM", () => {}); console.log("up"); setInterval(() => {}, 1000)');
    strays.push(child.pid!);
    const started = Date.now();
    await terminateChildren(200);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(child.exitCode).toBeNull();
  });

  it('kills the tree with taskkill on Windows', () => {
    const calls: string[] = [];
    const child = Object.assign(new EventEmitter(), { pid: 42, exitCode: null, signalCode: null, kill: () => calls.push('kill') });
    killTree(child as unknown as ChildProcess, false, {
      platform: 'win32',
      kill: () => calls.push('process.kill'),
      taskkill: (pid) => calls.push(`taskkill ${pid}`),
    });
    expect(calls).toEqual(['taskkill 42']);
  });

  // runWrangler goes through runSpec: what it starts is what the guard stops.
  it('registers every wrangler run with the exit guard until it exits', async () => {
    const result = runSpec({
      command: process.execPath,
      args: ['-e', 'setTimeout(() => console.log("done"), 200)'],
      cwd: process.cwd(),
      env: process.env,
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(runningChildren()).toBe(1);
    expect((await result).stdout.trim()).toBe('done');
    expect(runningChildren()).toBe(0);
  });

  // The guard installed by the CLI uses this module unless told otherwise.
  it('is stopped by a default exit guard on a signal', async () => {
    const { child } = await startNode('console.log("up"); setInterval(() => {}, 1000)');
    const exits: number[] = [];
    const guard = new ExitGuard({ proc: { on: () => undefined, exit: (code) => void exits.push(code) }, write: () => {} });

    await guard.onSignal('SIGTERM');

    expect(child.signalCode).toBe('SIGTERM');
    expect(exits).toEqual([143]);
  });
});
