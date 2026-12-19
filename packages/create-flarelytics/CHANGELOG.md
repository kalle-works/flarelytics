# Changelog

## 0.1.0 (2026-12-19)


### Features

* **create-flarelytics:** deploy the dashboard as static assets of the worker ([ae0ca9d](https://github.com/kalle-works/flarelytics/commit/ae0ca9d0b968146e15639744c415364c87e0f0e2))
* **create-flarelytics:** deploy the real worker and make setup.sh a wrapper around the CLI ([4fe5f2b](https://github.com/kalle-works/flarelytics/commit/4fe5f2b265359b8ee5ca6518b61d3db18410df46))
* **create-flarelytics:** deploy the real worker instead of a hand-maintained fork ([11ae298](https://github.com/kalle-works/flarelytics/commit/11ae298a12859e49c2049fb6271c5c5be99daa43))
* **create-flarelytics:** serve the dashboard from the same worker on one URL ([eec24b8](https://github.com/kalle-works/flarelytics/commit/eec24b894d1525f2e577e59810aa7c16a394372e))
* **create-flarelytics:** warn when an updated project still sets DASHBOARD_URL or COOKIE_DOMAIN ([1f758f7](https://github.com/kalle-works/flarelytics/commit/1f758f7357c03fdcf45befabc1113a6d08baf69e))
* **query:** per-site article path prefix for top-pages-stories ([505d4f9](https://github.com/kalle-works/flarelytics/commit/505d4f9ef86e4e17aded42e1f0aa37955afbe7c1))


### Bug Fixes

* **cli:** sync template queries with the worker's reserved-event and sampling fixes ([7487653](https://github.com/kalle-works/flarelytics/commit/74876534428cdb28ec3b9fd9ccf22884e869d74a))
* **create-flarelytics:** keep a new API key through any exit and run wrangler from a private, workspace-free scope ([e723ed1](https://github.com/kalle-works/flarelytics/commit/e723ed10ec228ad1cb9313ed403470250672c56b))
* **create-flarelytics:** keep the API key, the right config and the workers.dev URL through every deploy path ([f502109](https://github.com/kalle-works/flarelytics/commit/f5021097d381df57d0b7c6b5ce972f29cda3a362))
* **create-flarelytics:** make Ctrl-C during a deploy a real signal that stops wrangler's whole tree ([fe439c7](https://github.com/kalle-works/flarelytics/commit/fe439c757e78b6436a32cbfdf6dfd5e0ff50eb58))
* **deps:** clear critical and high advisories and upgrade the toolchain ([19c0b86](https://github.com/kalle-works/flarelytics/commit/19c0b86cddba3211a4ff0e159c8f728b14a47e9a))
* **deps:** upgrade vitest to 5 across workspaces ([28ac786](https://github.com/kalle-works/flarelytics/commit/28ac7868fcdbcf9e380ccd319355cd99ed3d1ee3))
* **worker:** origin union, bare-host site ownership, payload validation and sampling-correct queries ([fa3f35c](https://github.com/kalle-works/flarelytics/commit/fa3f35cf01f36a0562941ea8d590a7063e029fb6))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @flarelytics/tracker bumped from * to 0.2.1
    * @flarelytics/worker bumped from * to 0.3.0
