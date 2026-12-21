# MGL Review — developer continuation

Start with [AGENTS.md](AGENTS.md) and [PROJECT_SPEC.md](PROJECT_SPEC.md), then the latest entry in [ROADMAP.md](ROADMAP.md). [ARCHITECTURE.md](ARCHITECTURE.md) explains the current local pilot versus the target deployment, [BENCHMARK.md](BENCHMARK.md) records actual measurements, and [ERP_BRIDGE.md](ERP_BRIDGE.md) records the deferred integration contract. The complete source tree accompanies these files. The sections below are historical setup and implementation notes; use the latest section when they differ.


## Production app (`cloud/` + `web/`) — quick start

Production is the Cloudflare app in `cloud/` (API Worker, D1, R2, live-room Worker) with the browser viewer in `web/`. PDFs are rendered on each member's computer; there is no server-side renderer. Read the first section of [ARCHITECTURE.md](ARCHITECTURE.md) for the current design and [DEPLOYMENT.md](DEPLOYMENT.md) for releases. With Node 24:

```sh
cd cloud
npm ci
npm test                          # API and Worker tests
node --test ../tests/*.test.mjs   # viewer module tests
npm run build                     # writes cloud/dist and checks PDF.js patches
node browser-prepare-smoke.mjs    # Edge end-to-end: prepare, open, zoom, local copy
```

The Python `engine/` and `review/` packages below are the earlier local FastAPI pilot and are not used in production.

---

# MGL Review — P0/P1 local starter

This is a working native rendering experiment and a static viewer lab, not the production V1. GitHub read works, but write access was blocked by the GitHub app (403). See ROADMAP.md for continuation checkpoint and ARCHITECTURE.md for ERP integration findings. Python 3.11+ recommended.

```sh
python -m pip install -r requirements.txt
python -m unittest discover -s tests -v
python -m engine.benchmark
python -m engine.tiles /path/to/drawing.pdf web/assets --pages 3
python -m http.server 8080 --bind 127.0.0.1 --directory web
```
Open http://127.0.0.1:8080. The lab requests only visible/nearby tile assets. Output folder must not exist (choose new folder or move old assets). Default first three pages prepared; choose --pages explicitly. Do not expose this server publicly or use sensitive documents on shared hosts: no auth. MuPDF is benchmark-only; examine its licensing before commercial use. Do not commit private drawings or generated tiles.

The local `review` package implements versioned approval transitions and transactional SQLite audit/outbox persistence, with automated tests. It is not yet an HTTP API or a deployed ERP integration.

## Local P0–P3 pilot (not a production deployment)

Python 3.11+ and Node.js 20+ recommended. From the repository root:

```sh
python -m pip install -r requirements.txt
python scripts/init_local.py
# Linux/macOS:
export MGL_REVIEW_ACCOUNTS=accounts.local.json
python -m uvicorn review.app:factory --factory --host 127.0.0.1 --port 8080
```

On Windows PowerShell use `$env:MGL_REVIEW_ACCOUNTS = "accounts.local.json"` instead of export. Open `http://127.0.0.1:8080`. Read the generated account IDs and tokens from `accounts.local.json`. Sign in as the local reviewer, upload a PDF with the architect selected as a project member, draw a markup, assign it, sign out and sign in as architect. Open Inbox, start work, upload a changed revision or attach supporting evidence, submit, then sign in as reviewer to approve or reject. The original remains unchanged. Local data is stored in `local-data/` (ignored by Git).

Tests:

```sh
python -m unittest discover -s tests -v
node --test tests/geometry.test.mjs
node --input-type=module --check < web/workspace.js
# Optional browser smoke test on an environment that permits loopback Chromium:
python -m pip install playwright
python scripts/browser_smoke.py
```

Set `CHROMIUM_PATH` if Chromium is not installed at `/usr/bin/chromium`. Browser smoke execution was blocked by environment policy (`ERR_BLOCKED_BY_ADMINISTRATOR`); not counted as passing. The local auth, SQLite, FastAPI and plain JS workspace are pilot implementations, not the requested Cloudflare/React production architecture. Do not expose this service externally: native PDF parsing needs process isolation, stronger authentication, storage quotas, TLS and deployment hardening. Private PDF files and generated accounts must never be committed to the public repo.

## P4/P5 continuation

The local pilot now also implements ERP adapter and real-time WebSocket collaboration, plus versioned reviewer markup editing. Use two browser profiles to sign in as different local users, open the same document, watch live assignment/comment/status updates and choose a collaborator from the Follow selector. Drafts are recovered within the same browser tab; offline queued submissions are not implemented. ERP mode is a separate staging configuration, see `ERP_BRIDGE.md`; actual ERP integration remains pending.

```sh
python -m unittest discover -s tests -v
node --test tests/*.test.mjs
python scripts/benchmark_live.py --clients 100 --rounds 5
```

Local pilot remains single-process; do not use multiple Uvicorn workers for presence. Latest verification: 16 Python tests + 6 JS tests pass, 500/500 local WebSocket event deliveries. Browser navigation policy blocks smoke test here. GitHub write still 403. This checkpoint is not a production release.

## Latest: standalone performance and quality checkpoint

This version uses preview-first PDF preparation and authenticated on-demand detail tiles. It retains the local FastAPI/SQLite/JavaScript architecture deliberately to avoid unnecessary infrastructure. Existing eager revisions remain readable. Running instructions above still apply. For the latest validation:

```sh
python -m unittest discover -s tests -v
node --test tests/*.test.mjs
node --input-type=module --check < web/workspace.js
python scripts/benchmark_quality.py
python scripts/benchmark_live.py --clients 100 --rounds 5 --output benchmarks/live-quality.json
```

18 backend and 7 JavaScript tests passed locally. CI workflow added but not executed remotely. See the last section of ROADMAP.md for the exact next milestone. No production ERP changes or deployment. Do not expose this pilot publicly.

## Refined quality build (P6)

- Full-page 320 px sheet previews and authorized 1200 px revision comparison previews. Select matching page numbers; comparison is visual only, not automated change detection.
- Preview-first rendering with lazy 4x/8x detail levels for newly uploaded PDFs, adaptive decoded page cache (24 MiB RGB pixel budget, plus transient overhead). Existing revisions keep their old level manifests; re-upload a new revision for sharper levels.
- Select **Set scale**, drag over a known dimension, enter its real length in mm, then select **Measure** and drag a distance. Calibration is per revision/sheet and session only. Uncalibrated page units are not real construction distances.
- **Export review** downloads original vector content plus visible correction shapes/short IDs and PDF popup notes containing Unicode instructions and assignee/status. Export limit is 100 MiB due to in-memory pypdf processing. Export is not a secure redaction or digital-signature preserving operation. Compare with original before official issuance.
- Local login uses revocable random eight-hour sessions; prior static login cookies no longer work. Actual ERP configuration remains deferred.

Run `python -m unittest discover -s tests -v`, `node --test tests/*.test.mjs`, `node --input-type=module --check < web/workspace.js`. CI now includes Playwright Chromium smoke test; not run remotely. Browser test is still blocked locally by policy. The code is a standalone single-process pilot, not a public production deployment.

## Latest P7 hardening build
Read [DEPLOYMENT.md](DEPLOYMENT.md) for secure local run, non-root container staging recipe, health/metrics and offline backup/restore. Native PDF processing now uses reusable isolated children. Use one server process and `--ws-max-size 4096 --no-proxy-headers --no-access-log`; keep local-token auth loopback-only. Install `requirements-runtime.txt` for application-only use. `python -m unittest discover -s tests -v` (27 tests), `node --test tests/*.test.mjs` (8 tests), JS syntax check, and `python scripts/benchmark_isolation.py` verify the local checkpoint. Browser and container gates remain outstanding. See latest ROADMAP.md. No remote commit or live ERP deployment.

## Latest P7 release-candidate controls
Optional `MGL_REVIEW_USER_STORAGE_BYTES` (5 GiB default) limits original/evidence uploads per identity. `python -m review.maintenance DATA --keep-bytes N` previews reclaimable generated cache; apply only with `--apply --offline` after stopping writers. `python -m review.encrypted_backup --help` exposes GnuPG snapshot encryption and recovery (operator host, optional dependency). See DEPLOYMENT.md for safe commands and local-only Compose configuration. Browser/Docker/real-Revit/security release gates remain open. Latest tests: 34 Python + 8 JavaScript passed.

### Workflow speed build
Use My work to see actionable corrections across permitted drawings (employees: assigned open/in-progress/revision requested; reviewers: pending approval). Next task opens the highest-priority other actionable correction. Upload & submit explicitly uploads a corrected PDF and requests approval in one user flow; Compare correction opens the original and submitted revision previews. Run `python -m scripts.benchmark_workflow` to reproduce the incremental reconciliation benchmark. Browser smoke is configured but not verified in the restricted environment.
