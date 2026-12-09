// Disclosure widget behaviour for the site and organization switchers: a
// button that toggles a panel. Deliberately not role="menu": the panel can
// hold forms and nested buttons, which a menu must not. Keyboard contract:
// Escape closes the panel and returns focus to the button; a click outside
// or focus leaving the widget closes it without stealing focus.
export interface Disclosure {
  open(): void;
  close(restoreFocus?: boolean): void;
  isOpen(): boolean;
}

export function createDisclosure(button: HTMLElement, panel: HTMLElement, container: HTMLElement): Disclosure {
  const isOpen = () => !panel.hidden;

  function open(): void {
    panel.hidden = false;
    button.setAttribute('aria-expanded', 'true');
  }

  function close(restoreFocus = false): void {
    panel.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (restoreFocus) button.focus();
  }

  button.addEventListener('click', () => (isOpen() ? close() : open()));

  container.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Escape' && isOpen()) {
      e.preventDefault();
      close(true);
    }
  });

  container.addEventListener('focusout', (e: FocusEvent) => {
    const next = e.relatedTarget as Node | null;
    if (isOpen() && next && !container.contains(next)) close();
  });

  document.addEventListener('click', (e: MouseEvent) => {
    if (isOpen() && !container.contains(e.target as Node)) close();
  });

  return { open, close, isOpen };
}
