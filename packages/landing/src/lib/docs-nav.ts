// The docs pages in reading order. Drives the docs index, the sidebar and the
// previous/next links, so adding or renaming a page happens here only.
export interface DocPage {
  href: string;
  label: string;
  /** Source file under src/pages/docs, for the "Edit this page" link. */
  file: string;
  desc: string;
}

export const DOCS: DocPage[] = [
  {
    href: '/docs/getting-started',
    label: 'Getting Started',
    file: 'getting-started.astro',
    desc: 'Deploy the worker with the setup CLI, add the tracking script, verify it, and deploy the dashboard.',
  },
  {
    href: '/docs/api',
    label: 'API Reference',
    file: 'api.astro',
    desc: 'POST /track, GET /query with all 43 query names, parameters, and curl examples.',
  },
  {
    href: '/docs/events',
    label: 'Events & Schema',
    file: 'events.astro',
    desc: 'Built-in events, custom tracking with flarelytics.track(), and the Analytics Engine schema.',
  },
  {
    href: '/docs/email-reports',
    label: 'Email Reports',
    file: 'email-reports.astro',
    desc: 'Weekly analytics digests: setup, recipient management, cron triggers, and test emails.',
  },
  {
    href: '/docs/playground/',
    label: 'Playground',
    file: 'playground.astro',
    desc: 'Interactive API explorer: enter your worker URL and API key, run any query, and inspect results.',
  },
];
