// Value patterns the worker accepts for `filter[key]=value` and for
// `event_name` (FILTER_PATTERN in packages/worker/src/queries/v0.ts and the
// event_name check in packages/worker/src/index.ts). The worker silently
// ignores a filter value that fails its pattern, so the dashboard must not
// offer one: a chip for it would claim a filter that is not applied.
const FILTER_PATTERN: Record<string, RegExp> = {
  country: /^[A-Z]{2}$/,
  device: /^(mobile|tablet|desktop)$/,
  browser: /^[a-zA-Z0-9 ]{1,30}$/,
  os: /^[a-zA-Z0-9 ]{1,20}$/,
  referrer: /^[a-zA-Z0-9.\-]{1,100}$/,
  page: /^\/[a-zA-Z0-9.\-_/]*$/,
  utm_source: /^[a-zA-Z0-9.\-_]{1,50}$/,
  utm_campaign: /^[a-zA-Z0-9.\-_ ]{1,100}$/,
};

const EVENT_NAME_PATTERN = /^[a-zA-Z0-9_\-]+$/;

export function isValidFilterValue(key: string, value: string): boolean {
  const pattern = FILTER_PATTERN[key];
  return !!pattern && pattern.test(value);
}

export function isValidEventName(name: string): boolean {
  return EVENT_NAME_PATTERN.test(name);
}
