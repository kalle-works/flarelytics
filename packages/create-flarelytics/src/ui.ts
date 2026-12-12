/**
 * Everything the CLI shows or asks. The only module that imports clack.
 *
 * There is deliberately no spinner or any other widget that stays active
 * while work runs. clack's spinner puts stdin in raw mode, which turns Ctrl-C
 * into a keypress that clack answers with process.exit(0): the exit guard's
 * signal handler never runs, wrangler is orphaned and the exit code is 0.
 * Prompts are awaited to completion before any wrangler process starts.
 */
import * as p from '@clack/prompts';

export const CANCEL: unique symbol = Symbol('cancel');
export type Cancel = typeof CANCEL;

export interface Choice<T extends string> {
  value: T;
  label: string;
  hint?: string;
}

export interface Ui {
  intro(text: string): void;
  outro(text: string): void;
  cancel(text: string): void;
  note(body: string, title: string): void;
  info(text: string): void;
  /** Progress line for work in flight, printed once (no animation). */
  step(text: string): void;
  success(text: string): void;
  warn(text: string): void;
  error(text: string): void;
  text(options: {
    message: string;
    placeholder?: string;
    defaultValue?: string;
    validate?: (value: string | undefined) => string | undefined;
  }): Promise<string | Cancel>;
  password(options: { message: string; validate?: (value: string | undefined) => string | undefined }): Promise<string | Cancel>;
  select<T extends string>(options: { message: string; options: Choice<T>[] }): Promise<T | Cancel>;
  confirm(options: { message: string; initialValue: boolean }): Promise<boolean | Cancel>;
}

const orCancel = <T>(value: T | symbol): T | Cancel => (p.isCancel(value) ? CANCEL : (value as T));

export const clackUi: Ui = {
  intro: (text) => p.intro(text),
  outro: (text) => p.outro(text),
  cancel: (text) => p.cancel(text),
  note: (body, title) => p.note(body, title),
  info: (text) => p.log.info(text),
  step: (text) => p.log.step(text),
  success: (text) => p.log.success(text),
  warn: (text) => p.log.warn(text),
  error: (text) => p.log.error(text),
  text: async (options) => orCancel<string>(await p.text(options)),
  password: async (options) => orCancel<string>(await p.password(options)),
  select: async <T extends string>(options: { message: string; options: Choice<T>[] }) =>
    orCancel<T>((await p.select({ message: options.message, options: options.options as never })) as T | symbol),
  confirm: async (options) => orCancel<boolean>(await p.confirm(options)),
};
