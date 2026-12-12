/**
 * The worker this build talks to: an http(s) origin, or "same-origin" for a
 * dashboard the worker serves itself. Set from PUBLIC_API_BASE by the
 * integration in astro.config.mjs.
 */
declare const __FLARELYTICS_WORKER__: string;
