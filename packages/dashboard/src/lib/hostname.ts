// Reduces whatever a person types into the "add site" field to the bare
// hostname the worker stores: "https://www.Example.com:8080/path?x=1" and
// "example.com" both become "example.com".
export function normalizeHostname(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .replace(/^www\./, '')
    .replace(/[/?#].*$/, '')
    .replace(/:\d+$/, '');
}
