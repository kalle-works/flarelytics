# Changelog

## [0.3.0](https://github.com/kalle-works/flarelytics/compare/worker-v0.2.0...worker-v0.3.0) (2026-12-19)


### Features

* **auth:** API-key dashboard login for self-hosted deployments without OIDC ([42edefa](https://github.com/kalle-works/flarelytics/commit/42edefa8d23797bfb5de20515734822c851f54c2))
* **auth:** API-key dashboard sign-in for self-hosters and a per-site article prefix ([f0d4906](https://github.com/kalle-works/flarelytics/commit/f0d49069ba845df513205a185099ba24521718c3))
* **auth:** let API-key sessions add and remove sites from the dashboard ([12f6b99](https://github.com/kalle-works/flarelytics/commit/12f6b99c67c48674a0e5228566385fdc33a8bf0c))
* **create-flarelytics:** deploy the real worker and make setup.sh a wrapper around the CLI ([4fe5f2b](https://github.com/kalle-works/flarelytics/commit/4fe5f2b265359b8ee5ca6518b61d3db18410df46))
* **create-flarelytics:** serve the dashboard from the same worker on one URL ([eec24b8](https://github.com/kalle-works/flarelytics/commit/eec24b894d1525f2e577e59810aa7c16a394372e))
* **query:** per-site article path prefix for top-pages-stories ([505d4f9](https://github.com/kalle-works/flarelytics/commit/505d4f9ef86e4e17aded42e1f0aa37955afbe7c1))
* **worker:** add a one-time migration for www. site ownership in KV ([65e59eb](https://github.com/kalle-works/flarelytics/commit/65e59eb260439bdb0bd9baaeb35d37d087c0bf81))
* **worker:** add same-origin dashboard mode for a worker that serves the dashboard ([890aaff](https://github.com/kalle-works/flarelytics/commit/890aaff3ebdf86b1847d8a040d72eb70a7545a80))
* **worker:** make wrangler.toml.example deployable and test it against Env ([f74f0e6](https://github.com/kalle-works/flarelytics/commit/f74f0e66d264f8803de3b9727d55c30490deb72b))


### Bug Fixes

* **admin:** always drop the KV copy of an origin on DELETE, 409 only while env lists it ([c34991c](https://github.com/kalle-works/flarelytics/commit/c34991cea688d9da99309f8d74136b8c85a43251))
* **admin:** keep site settings on X-API-Key DELETE unless it removed the last origin of an unowned site ([b23788f](https://github.com/kalle-works/flarelytics/commit/b23788f6d75e2922fde36b61d7fd5f8c90d7443b))
* **admin:** remove allowlisted sites completely and keep settings with their owner ([4a46b0a](https://github.com/kalle-works/flarelytics/commit/4a46b0ae40011e2bea3a9ae393505310190e706c))
* **allowed-origins:** refuse to overwrite a corrupt allowed_origins value ([4b52ccf](https://github.com/kalle-works/flarelytics/commit/4b52ccfeebd3d5e0320ee513d805ea0d51baee30))
* **auth:** cap key-login input, log failures, require DASHBOARD_URL ([13a9cc8](https://github.com/kalle-works/flarelytics/commit/13a9cc8db7f4e77c7a2fdc676759158429d05a95))
* **auth:** grant ADMIN_EMAILS superadmin only for a provider-verified email ([162a005](https://github.com/kalle-works/flarelytics/commit/162a005c8e6922a22c6881aec19ebd33d90d7bd9))
* **auth:** require an http(s) DASHBOARD_URL and reject over-long configured keys ([f4d3546](https://github.com/kalle-works/flarelytics/commit/f4d35461df05c87e5d34c9c57d05534c99047a70))
* **auth:** require site ownership for /query access and deny split bare/www ownership ([2810084](https://github.com/kalle-works/flarelytics/commit/281008455c639df553a76a09b4fccb6ea3909597))
* **auth:** trust the localhost dashboard origin only for a localhost DASHBOARD_URL ([0c74484](https://github.com/kalle-works/flarelytics/commit/0c74484a69f3510f0052cf7045a20227b77a7789))
* **deps:** clear critical and high advisories and upgrade the toolchain ([19c0b86](https://github.com/kalle-works/flarelytics/commit/19c0b86cddba3211a4ff0e159c8f728b14a47e9a))
* **deps:** upgrade vitest to 5 across workspaces ([28ac786](https://github.com/kalle-works/flarelytics/commit/28ac7868fcdbcf9e380ccd319355cd99ed3d1ee3))
* **loop:** count www., mobile and link-shim social referrers as social inbound ([73f829b](https://github.com/kalle-works/flarelytics/commit/73f829b79224ecd3a277dc29a2687a8b39909908))
* **oidc:** refetch the JWKS once on an unknown kid instead of trying any EC key ([8fe76da](https://github.com/kalle-works/flarelytics/commit/8fe76daaae106c5ddb10ccb72e7c75ad8d8de520))
* **public-stats:** normalize ?site= to the bare hostname like /query ([19b44c8](https://github.com/kalle-works/flarelytics/commit/19b44c8418576a60cc9716912b826a05b5ac20d6))
* **queries:** exclude every reserved event from custom-event counts ([cf665c5](https://github.com/kalle-works/flarelytics/commit/cf665c5ace3ba7719cfbbdac0128638483e32d88))
* **queries:** return 0 instead of NaN from weighted averages over zero rows ([ac7250a](https://github.com/kalle-works/flarelytics/commit/ac7250a7e77ceecc7f848abf5a3a890f0bb00eee))
* **queries:** weight timing, bounce and revenue aggregates by the sample interval ([21b08dc](https://github.com/kalle-works/flarelytics/commit/21b08dca9fa03b1dc8964b61e0bd92b38f42e963))
* **query:** answer 503 when the stored article_prefix can't be read, and don't cache it ([fbf5208](https://github.com/kalle-works/flarelytics/commit/fbf52087b687ec102e3e3856ebf1e2020787a32f))
* **query:** authorize and query the same normalized site string ([e1482a4](https://github.com/kalle-works/flarelytics/commit/e1482a41c16ad70f9aa1f2a620a729ff8339f77e))
* **query:** drop the 180d period and explain the ~90-day retention on a bad period ([a65f790](https://github.com/kalle-works/flarelytics/commit/a65f7900a673d68e83b1e3625749c97ccd78c290))
* **query:** fall back to the site's stored article_prefix in top-pages-stories ([b9efec5](https://github.com/kalle-works/flarelytics/commit/b9efec5495374a54461127145fd6a562fc6d918a))
* **setup:** accept underscores in Analytics Engine dataset names ([513d8d3](https://github.com/kalle-works/flarelytics/commit/513d8d39014c5481debb0e423c3d3838a657f9bf))
* **setup:** create the KV namespace under the title the re-run lookup searches for ([19e6eb7](https://github.com/kalle-works/flarelytics/commit/19e6eb7bc9999f8bb7e0f90d8b3a5447e01873d3))
* **sites:** accept site ownership proof only at the apex TXT record ([f66bf43](https://github.com/kalle-works/flarelytics/commit/f66bf43e7e4a8ddb420aa41ac4a0789357b4d5b8))
* **sites:** complete pending claims started under the www. form ([2f10b5d](https://github.com/kalle-works/flarelytics/commit/2f10b5dccc848c4857d2867a523487d6862ce4f3))
* **sites:** grant both /track origins whenever an owned site is (re)confirmed ([242c7b8](https://github.com/kalle-works/flarelytics/commit/242c7b8a62a341ffe340b863e2e1f2acee2be1ae))
* **sites:** grant site access only through bare owner keys and list entries ([1e4626a](https://github.com/kalle-works/flarelytics/commit/1e4626a39361d2b092ed0cf3d7652e458f0d6280))
* **sites:** keep settings when a concurrent verify by the same org wins ([1fec04f](https://github.com/kalle-works/flarelytics/commit/1fec04f433f8cd0f442648acf865ba2bc7b03fb5))
* **sites:** list only owned sites in GET /admin/sites and /api/auth/me ([b967222](https://github.com/kalle-works/flarelytics/commit/b967222abd061f95fa8c0d7a7c40162bc319e270))
* **sites:** release every owner key the removing org holds, regardless of siteOwner ([370ce38](https://github.com/kalle-works/flarelytics/commit/370ce38e279a24accffeb5575cf16255dc7e8195))
* **sites:** validate the origin list before removeSite writes anything ([8033bca](https://github.com/kalle-works/flarelytics/commit/8033bcad95fe69aec7621961e09a675fe9bcc844))
* **track:** accept only string, number and boolean prop values ([0c7f5ed](https://github.com/kalle-works/flarelytics/commit/0c7f5ed66dac20e01df300bdcc8ed33e021f33fa))
* **track:** validate /track payload shape, resolve bot-hit site like human events, log failed v1 writes ([7c115b4](https://github.com/kalle-works/flarelytics/commit/7c115b4656dc86d8635ab39c9bac5c4000bb2887))
* **worker:** build /config event types from RESERVED_EVENTS ([c222927](https://github.com/kalle-works/flarelytics/commit/c2229275d4d95f88e926d4790c56f73eb6700c1d))
* **worker:** fail tsc when an Env binding is missing from REQUIRED_BINDINGS ([c9a869e](https://github.com/kalle-works/flarelytics/commit/c9a869e108b8575a839315ffa92958bfb1bdfb52))
* **worker:** lowercase hostnames in bareHostname ([dba048b](https://github.com/kalle-works/flarelytics/commit/dba048bc0a343c2b5beade0a585cdb6d14e1c24f))
* **worker:** make setup.sh fail loudly, re-run safely and reject bad input ([a552bba](https://github.com/kalle-works/flarelytics/commit/a552bbab1eb85d536c3bced086ede726465fe9f2))
* **worker:** make setup.sh work end to end against the new example ([f8491c5](https://github.com/kalle-works/flarelytics/commit/f8491c5acb6059aa382dfde199f2a354b195d2b2))
* **worker:** origin union, bare-host site ownership, payload validation and sampling-correct queries ([fa3f35c](https://github.com/kalle-works/flarelytics/commit/fa3f35cf01f36a0562941ea8d590a7063e029fb6))
* **worker:** return { error, hint? } JSON from every auth endpoint error ([2b461ce](https://github.com/kalle-works/flarelytics/commit/2b461ce2b58428e0ffbe96bdc9388c9e8d96f729))
* **worker:** trust the worker's own origin in same-origin mode only over https or loopback ([9c473f9](https://github.com/kalle-works/flarelytics/commit/9c473f9ed21898a95db54236d251f79d8af872f8))
* **worker:** union env and KV /track origins, key sites by bare hostname, route /admin/sites strictly ([5fb3315](https://github.com/kalle-works/flarelytics/commit/5fb33152f194b3c26abefc49eb877f1eddaa6a3a))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @flarelytics/tracker bumped from * to 0.2.1
