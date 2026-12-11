import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExitGuard } from '../src/exit-guard.js';

/** A process stand-in whose exit() runs the 'exit' listeners synchronously, as Node does. */
function fakeProcess() {
  const emitter = new EventEmitter();
  const exits: number[] = [];
  return {
    exits,
    emit: (event: string) => emitter.emit(event),
    proc: {
      on: (event: string, listener: () => void) => emitter.on(event, listener),
      exit: (code: number) => {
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
  it('deletes a tracked secrets file when the terminal closes mid-deploy', () => {
    const fake = fakeProcess();
    const guard = new ExitGuard(fake.proc, () => {}).install();
    const dir = secretsDir();
    guard.trackSecretsDir(dir);

    fake.emit('SIGHUP');

    expect(existsSync(dir)).toBe(false);
    expect(fake.exits).toEqual([129]);
  });

  // The key may already be stored on the worker, and a re-run keeps it.
  it('prints a held API key on any exit before it was shown', () => {
    const fake = fakeProcess();
    let output = '';
    const guard = new ExitGuard(fake.proc, (text) => (output += text)).install();
    guard.holdApiKey('abc123');

    fake.emit('SIGINT');

    expect(output).toContain('QUERY_API_KEY: abc123');
    expect(fake.exits).toEqual([130]);
  });

  it('does not repeat a key that was already shown', () => {
    const fake = fakeProcess();
    let output = '';
    const guard = new ExitGuard(fake.proc, (text) => (output += text)).install();
    guard.holdApiKey('abc123');
    guard.apiKeyShown();

    fake.emit('exit');

    expect(output).toBe('');
  });
});
