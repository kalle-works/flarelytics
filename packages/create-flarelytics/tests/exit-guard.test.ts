import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExitGuard } from '../src/exit-guard.js';

/** A process stand-in whose exit() runs the 'exit' listeners synchronously, as Node does. */
function fakeProcess(log: string[] = []) {
  const emitter = new EventEmitter();
  const exits: number[] = [];
  return {
    exits,
    emit: (event: string) => emitter.emit(event),
    proc: {
      on: (event: string, listener: () => void) => emitter.on(event, listener),
      exit: (code: number) => {
        log.push(`exit ${code}`);
        exits.push(code);
        emitter.emit('exit');
      },
    },
  };
}

function secretsDir() {
  const dir = mkdtempSync(join(tmpdir(), 'guard-'));
  writeFileSync(join(dir, 'secrets.json'), '{"QUERY_API_KEY":"k"}');
  return dir;
}

describe('ExitGuard', () => {
  // Wrangler may still be reading the secrets file: it is stopped first, then
  // the file is deleted, then the process exits with the signal's code.
  it('on a closed terminal, stops wrangler before deleting the secrets file', async () => {
    const log: string[] = [];
    const fake = fakeProcess(log);
    const dir = secretsDir();
    const guard = new ExitGuard({
      proc: fake.proc,
      write: () => {},
      terminateChildren: async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        log.push(`children stopped, secrets file present: ${existsSync(dir)}`);
      },
    }).install();
    guard.trackSecretsDir(dir);

    await guard.onSignal('SIGHUP');

    expect(log).toEqual(['children stopped, secrets file present: true', 'exit 129']);
    expect(existsSync(dir)).toBe(false);
  });

  // clack's spinner redraws on its own exit listener and erased the key lines.
  it('stops the spinner before printing a held key', () => {
    const log: string[] = [];
    const fake = fakeProcess();
    const guard = new ExitGuard({ proc: fake.proc, write: (text) => log.push(text) }).install();
    guard.addStopHook(() => log.push('spinner stopped'));
    guard.holdApiKey('abc123', '/p/pending-api-key');

    fake.emit('exit');

    expect(log[0]).toBe('spinner stopped');
    expect(log[1]).toContain('QUERY_API_KEY: abc123');
  });

  it('prints the key even when stopping the spinner or deleting the secrets file fails', () => {
    let output = '';
    const fake = fakeProcess();
    const guard = new ExitGuard({
      proc: fake.proc,
      write: (text) => (output += text),
      remove: () => {
        throw new Error('EBUSY');
      },
    }).install();
    guard.addStopHook(() => {
      throw new Error('spinner gone');
    });
    guard.trackSecretsDir('/nonexistent');
    guard.holdApiKey('abc123', '/p/pending-api-key');

    expect(() => fake.emit('exit')).not.toThrow();
    expect(output).toContain('QUERY_API_KEY: abc123');
  });

  // The message must match what happened to the key: maybe stored (upload
  // started) or certainly stored (wrangler reported success), and where the
  // re-run finds it.
  it('says whether the key may be or is set on the worker, and where it is saved', () => {
    const outputFor = (deployed: boolean) => {
      let output = '';
      const fake = fakeProcess();
      const guard = new ExitGuard({ proc: fake.proc, write: (text) => (output += text) }).install();
      guard.holdApiKey('abc123', '/p/pending-api-key');
      if (deployed) guard.keyDeployed();
      fake.emit('exit');
      return output;
    };
    expect(outputFor(false)).toMatch(/may already be set/);
    expect(outputFor(true)).toMatch(/was deployed with a new API key/);
    expect(outputFor(true)).not.toMatch(/may already be set/);
    for (const deployed of [false, true]) expect(outputFor(deployed)).toContain('/p/pending-api-key');
  });

  it('does not repeat a key that was already shown', () => {
    const fake = fakeProcess();
    let output = '';
    const guard = new ExitGuard({ proc: fake.proc, write: (text) => (output += text) }).install();
    guard.holdApiKey('abc123', '/p/pending-api-key');
    guard.apiKeyShown();

    fake.emit('exit');

    expect(output).toBe('');
  });
});
