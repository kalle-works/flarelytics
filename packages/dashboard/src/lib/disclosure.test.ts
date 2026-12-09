import { describe, it, expect, beforeEach } from 'vitest';
import { createDisclosure } from './disclosure';

function mount() {
  document.body.innerHTML =
    '<div id="outside"><button id="elsewhere">x</button></div>' +
    '<div id="root"><button id="btn" aria-expanded="false">Sites</button>' +
    '<div id="panel" hidden><button id="item">a.com</button></div></div>';
  const button = document.getElementById('btn')!;
  const panel = document.getElementById('panel')!;
  const root = document.getElementById('root')!;
  return { button, panel, root, disclosure: createDisclosure(button, panel, root) };
}

describe('createDisclosure', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('toggles the panel and aria-expanded from the button', () => {
    const { button, panel } = mount();
    button.click();
    expect(panel.hidden).toBe(false);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    button.click();
    expect(panel.hidden).toBe(true);
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });

  it('closes on Escape from inside the panel and returns focus to the button', () => {
    const { button, panel } = mount();
    button.click();
    const item = document.getElementById('item')!;
    item.focus();
    item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(panel.hidden).toBe(true);
    expect(document.activeElement).toBe(button);
  });

  it('closes on an outside click but not on a click inside the widget', () => {
    const { button, panel } = mount();
    button.click();
    document.getElementById('item')!.click();
    expect(panel.hidden).toBe(false);
    document.getElementById('elsewhere')!.click();
    expect(panel.hidden).toBe(true);
  });
});
