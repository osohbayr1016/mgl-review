# MGL Review — agent and developer instructions

**Last checkpoint:** 2026-12-08, Refined Quality Build. Read this file, PROJECT_SPEC.md, ROADMAP.md, ARCHITECTURE.md and BENCHMARK.md before editing. ERP_BRIDGE.md describes a deferred integration contract. The project is a working standalone local pilot, not a deployed production release.

## Goal and principles
Build an independent, commercially viable engineering PDF review platform combining Bluebeam's review workflow and Figma-like speed and collaboration. Target large Revit drawing sets, instant navigation to assigned corrections, exact drawing fidelity and minimal employee effort. Do not recreate unrelated Bluebeam functionality. Favor a simple modular monolith, benchmark-driven optimization, tested implementation and backward compatibility over premature infrastructure or rewrites. Actual ERP integration and deployment are explicitly deferred by the owner; continue standalone code improvements.

## Start here
1. Inspect current branch, source and tests. If GitHub only contains a README, import this complete source snapshot first; do not start over. Earlier GitHub write operations returned 403. No source commit was confirmed as of this checkpoint.
2. Use README.md to run locally with Python 3.11+ and Node 20+. Run `python -m unittest discover -s tests -v`, `node --test tests/*.test.mjs`, and `node --input-type=module --check < web/workspace.js`.
3. Read the latest checkpoint in ROADMAP.md; use PROJECT_SPEC.md as the acceptance contract. The earlier roadmap entries are historical and may describe superseded limitations. Do not mistake estimated completion for coverage or a tested release.
4. Next high-value work: isolated, bounded native PDF rendering with cache/disk quotas, timeouts, cancellation and backpressure; real authorized Revit rendering-fidelity corpus and browser engine comparison; workstation Chromium smoke and two-user tests; persistent measurement calibration and synchronized high-detail comparison. Then complete production gates. Fix actual regressions before adding features.

## Code map
- `engine/tiles.py`: PDFium indexing, preview-first publication, lazy detail tiles, raster LRU and source integrity; `engine/export.py`: vector-preserving PDF annotation export; `engine/benchmark.py`: synthetic native comparison.
- `review/app.py`: local HTTP routes and sessions; `review/service.py`: document/issue/evidence authorization and lifecycle; `review/workflow.py`: versioned approval transitions; `review/store.py`: SQLite and audit/outbox; `review/live.py`: journal, replay and WebSockets; `review/erp.py`: optional adapter and delivery.
- `web/workspace.*`, `web/geometry.mjs`, `web/live.mjs`: actual viewer, canonical geometry and live client. `web/index.html`/`viewer.js` are the older rendering lab.
- `tests/`: automated unit/integration regressions. `scripts/`: local setup, browser smoke and benchmark runners. `benchmarks/`: raw synthetic benchmark outputs. `.github/workflows/ci.yml`: CI recipe (not remotely verified).

## Required engineering discipline
- Never modify original PDFs; store immutable revisions and canonical page coordinates. Respect CropBox, rotation, page size and drawing geometry. Never report uncalibrated pixels as real distances.
- Authorize every document/asset/read/write/socket request and server-side transition; no self-approval. Enforce expected versions, atomic audit/outbox and idempotent notification retries.
- Preserve fast first visibility; measure total work, first sharp viewport, cache misses, memory and network separately. Report regressions honestly. Avoid claim of zero defects or fastest worldwide without evidence.
- Never expose this local pilot to the internet. No credentials, generated accounts, private PDFs, private ERP implementation or sensitive metadata in this public repo. Do not modify ERP unless separately authorized. Check dependencies and PDF engine licensing before distribution.
- Before each commit run focused and regression tests, inspect changes, update ROADMAP.md and BENCHMARK.md with actual commands/results and outstanding limitations; update architecture if decisions change. Record the commit SHA and next actionable milestone. Do not mark untested features complete or substitute mocks for production verification.

## Latest continuation: P7 hardening
Read the newest ROADMAP.md entry and DEPLOYMENT.md first. This snapshot adds worker pool isolation, bounded resource admission, auth/request hardening, offline verified backup/restore, ops endpoints and a container staging recipe. The last local result is 35/35 tests; browser navigation remains blocked; container was not built. Benchmark raw results in benchmarks/isolation-p7.json and benchmarks/live-p7.json. Preserve these controls while improving performance. No production release or remote commit, no ERP changes. Prior checkpoints above are historical. Prioritize real host browser and container tests, OS sandbox, disk quotas, real Revit/2 GiB fidelity, localization/accessibility and operational automation.

## Latest continuation — P7 release candidate
Read the final P7 checkpoint at the end of ROADMAP.md and DEPLOYMENT.md. The latest source tree adds identity storage quotas, atomic login throttling, WebSocket limits, offline cache maintenance, encrypted snapshot tooling and hardened Compose staging. Do not revert these to the earlier checkpoint. 42 automated tests passed; P7 is not production-certified. Start by running CI/browser/Compose on a permitted host, then real Revit fidelity and 2 GiB stress tests, OS-level native sandbox, automatic eviction, localization/accessibility, encrypted offsite operations and production review. No actual ERP or GitHub changes in this pass.

## Latest continuation — workflow speed build
Use `mgl-review-workflow-optimized.zip` as latest local source checkpoint. Read the final workflow sections of ROADMAP.md, BENCHMARK.md and ARCHITECTURE.md. Preserve the new exact-revision bootstrap/snapshot path, delta reconciliation and replay cursor; keep server-authoritative approval transitions. Run all 46 automated tests and the updated browser smoke test on a supported workstation. Next priority is real browser and Revit corpus profiling, not another architecture rewrite. Previous P7 production gates and deferred ERP integration still apply.
