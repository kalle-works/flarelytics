import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { terminateChildren, trackChild } from '../src/children.js';

const spawnNode = (code: string) => {
  const child = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'ignore'] });
  // Resolves once the child is running its code (and any SIGTERM handler is set).
  const ready = new Promise<void>((resolve) => child.stdout.once('data', () => resolve()));
  return { child, ready };
};

describe('terminateChildren', () => {
  it('stops a running wrangler process and waits until it has exited', async () => {
    const { child, ready } = spawnNode('console.log("up"); setInterval(() => {}, 1000)');
    trackChild(child);
    await ready;

    await terminateChildren();

    expect(child.signalCode).toBe('SIGTERM');
  });

  // On a signal the CLI must still exit if wrangler ignores SIGTERM.
  it('gives up waiting after the timeout', async () => {
    const { child, ready } = spawnNode('process.on("SIGTERM", () => {}); console.log("up"); setInterval(() => {}, 1000)');
    trackChild(child);
    await ready;
    try {
      const started = Date.now();
      await terminateChildren(200);
      expect(Date.now() - started).toBeLessThan(2_000);
      expect(child.exitCode).toBeNull();
    } finally {
      child.kill('SIGKILL');
    }
  });
});
