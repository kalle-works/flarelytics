# @flarelytics/tracker

Client-side tracker for [Flarelytics](https://flarelytics.dev), cookie-free web analytics that runs on your own Cloudflare Worker. It is under 2 KB gzipped and has no dependencies.

You need a deployed Flarelytics worker. See the [docs](https://flarelytics.dev) for setup.

## Install

```bash
npm install @flarelytics/tracker
```

```ts
import { init, track } from '@flarelytics/tracker'

init('https://analytics.example.workers.dev')

track('signup', { props: { plan: 'pro' }, value: 49 })
```

`init` sends a pageview right away, then tracks outbound link clicks, time on page and (unless you disable it) SPA route changes. A second call to `init` does nothing.

## API

### `init(endpoint, options?)`

`endpoint` is the origin of your worker. A trailing slash is removed.

| Option | Default | Effect |
|---|---|---|
| `scrollDepth` | `false` | Send `scroll_depth` events at 25, 50, 75 and 100%. |
| `emitCanonical` | `false` | Add a normalized `canonical_url` to pageview events. It comes from `<link rel="canonical">`, or from the page URL if there is none. |
| `allowLocalhost` | `false` | Send events from `localhost`, `127.0.0.1`, `[::1]` and `file:` pages. |
| `noSpa` | `false` | Turn off automatic pageviews on `history.pushState`, `history.replaceState` and `popstate`. |

### `track(name, options?)`

Sends a custom event.

| Option | Effect |
|---|---|
| `props` | Object of string values attached to the event. |
| `value` | Number, stored as revenue or conversion value. |
| `path` | Page path to report. Defaults to the current `location.pathname`. |

`track` does nothing until `init` has been called.

## Script tag

For a plain site you do not need npm. The worker serves a ready-made script at `/tracker.js`:

```html
<script defer data-endpoint="https://analytics.example.workers.dev" src="https://analytics.example.workers.dev/tracker.js"></script>
```

`data-endpoint` can be left out when the script is loaded from the worker's own `/tracker.js`, because the worker fills in its own origin. Attributes:

| Attribute | Same as option |
|---|---|
| `data-endpoint` | the `endpoint` argument |
| `data-scroll-depth` | `scrollDepth` |
| `data-emit-canonical` | `emitCanonical` |
| `data-allow-localhost` | `allowLocalhost` |
| `data-no-spa` | `noSpa` |

Everything except `data-endpoint` is a flag: the attribute turns it on and any value is ignored (`data-emit-canonical="true"` still works). However it is loaded, the tracker sets `window.flarelytics` with `init` and `track`.

## Behaviour

- Localhost: nothing is sent from `localhost`, `127.0.0.1`, `[::1]` or `file:` pages unless `allowLocalhost` is set.
- SPA navigation: when the path changes through `pushState`, `replaceState` or `popstate`, the tracker reports the time spent on the previous route and sends a new pageview. Changes to only the query string or hash are ignored.
- Outbound links: clicks and middle-clicks on `http:` and `https:` links to another site are sent with the destination host and path. The query string and fragment are dropped. `mailto:`, `tel:` and other non-web links are never sent. Subdomains of the current site count as internal, except for shared hosting suffixes such as `pages.dev`, `github.io` and `co.uk`, where each tenant is its own site.
- Time on page: reported per visible period, when the tab is hidden or the page is left.

## License

MIT
