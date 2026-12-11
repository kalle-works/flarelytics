/**
 * Look up an element that the page markup is known to contain and return it
 * with its concrete type. Throws if it is missing, so a renamed id fails loudly
 * at the lookup instead of as a null dereference further down.
 */
export function byId<T extends Element = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as unknown as T;
}
