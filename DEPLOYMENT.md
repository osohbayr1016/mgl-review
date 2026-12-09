# P7 deployment and operations runbook — standalone staging only

## Release boundary
This is a tested local modular monolith, not a public production release. Do not expose local account-token authentication on the Internet. ERP deployment is deferred. Browser E2E, real Revit/2 GiB tests, dependency audit, container build, OS-level renderer sandbox, and final security review remain release gates.

## Local run
Use Python 3.11+ and Node 20+. Install `requirements-runtime.txt` for the application or `requirements.txt` for benchmarks. `PyMuPDF` is benchmark-only; review licensing before distribution. Generate a local account configuration with `python scripts/init_local.py`, keep it private, and set `MGL_REVIEW_ACCOUNTS` to its absolute path. Set `MGL_REVIEW_DATA` to a dedicated private directory. Run a single process:

```sh
python -m uvicorn review.app:factory --factory --host 127.0.0.1 --port 8080 --workers 1 --ws-max-size 4096 --no-proxy-headers --no-access-log
```

Do not use multiple server workers: the renderer pool, login rate limits, disk reservations and presence are process-local. Restrict local data and configuration to the service account. On Linux the reusable PDF children have a 1.5 GiB address-space limit, 256 MiB per-file output limit, cumulative 600 CPU-second soft limit, core dumps disabled, 90-second task wall timeout, max two concurrent workers, twelve queued requests and a five-second queue wait. Children recycle after 64 successful tasks, on errors or timeout. Child environment excludes application secrets. These are containment measures, **not** a security sandbox: the worker shares the API's OS identity and filesystem/network permissions; before public deployment use isolated unprivileged workers with restricted filesystem and egress, and independently audit native libraries. Windows lacks the POSIX resource limits. Cold worker start and recycling add latency. Cached tile HTTP requests bypass workers.

`MGL_REVIEW_STORAGE_BYTES` defaults to 20 GiB. Admission checks conservatively reserve maximum writer output, verify free disk space and enforce actual upload length. The database, derived assets and temporary outputs count toward disk usage; reservations are deliberately conservative and do not constitute a hard filesystem quota. Configure a dedicated volume with real disk quotas in production. Current storage accounting scans files on cache misses; benchmark at large cache sizes. A configurable per-employee quota now applies to original PDFs and attachments, including in-flight reservations; derived cache files count toward the global budget only. Automatic online eviction and resumable uploads remain pending. Under pressure stop accepting new work and expand the private volume; do not delete source drawings or database rows manually. Failed workers can leave temporary assets; remove only verified unreferenced temporary files during maintenance.

## Container staging recipe (not executed in this environment)
Build the included Dockerfile on a workstation with Docker. Provision a dedicated volume writable by UID/GID 10001 and a read-only local accounts file readable by that UID. Keep mount paths private. For a local-only test:

```sh
docker build -t mgl-review:staging .
docker run --rm --name mgl-review -p 127.0.0.1:8080:8080 \
  --read-only --tmpfs /tmp:rw,noexec,nosuid,size=128m \
  --cap-drop ALL --security-opt no-new-privileges \
  --memory=4g --cpus=4 --pids-limit=128 \
  --mount type=bind,src=/absolute/private-data,dst=/data \
  --mount type=bind,src=/absolute/accounts.local.json,dst=/config/accounts.json,readonly \
  -e MGL_REVIEW_ACCOUNTS=/config/accounts.json mgl-review:staging
```

No public deployment before actual TLS/ERP auth and security gates. In ERP staging only, configure the HTTPS origin and bridge settings as specified in ERP_BRIDGE.md. Do not put secrets in images, logs, source control, or query strings beyond the protocol-required one-time exchange. Disable reverse proxy access logging for SSO callback query strings. Keep WebSocket message size and upstream body/time limits; configure proxy headers only from a trusted proxy. Restrict public origin host and use TLS. Do not expose the container directly in ERP mode. Login rate limit is process-local and per peer IP; add gateway rate limiting before any public rollout. Shared-office NAT may need a different policy.

## Health and monitoring
`GET /healthz` is a minimal SQLite connectivity probe; it does not guarantee renderer readiness or disk capacity. `GET /api/ops` requires a local reviewer session and provides process-local render starts/completions/failures/busy counts, elapsed task time, storage usage and live connections. Monitor 429/507/503, p95 latency, process memory, worker restarts, disk free space and pending notifications externally. No central monitoring or alerts configured. Keep access logs free of document names, tokens and correction content.

## Backup and recovery — offline
Stop the server and ERP notification runner first; ensure no external writer modifies the data directory. Use a separate encrypted backup volume, with restricted access, adequate free space and retention. No automatic schedule is installed. An optional GnuPG encrypted snapshot workflow is available below. Backups include the SQLite snapshot, referenced originals, revision manifests and derived assets, and attachments; session rows are cleared. Credentials/configuration are not included. Checksums detect accidental corruption, not malicious substitution. Protect the manifest with trusted backup storage.

```sh
python -m review.backup create /path/to/private-data /path/to/backup-new --offline
python -m review.backup verify /path/to/backup-new
python -m review.backup restore /path/to/backup-new /path/to/restored-new --offline
```

Restore always uses a new directory, verifies SHA-256 plus SQLite integrity and rewrites absolute asset paths. Never restore over running data. Point `MGL_REVIEW_DATA` to the restored path, sign in again and verify document, tile, attachment, review history and notification functionality. Retain the original data directory until sign-off. Repeat restore drills and establish RPO/RTO with the business owner; no recovery SLA verified yet.

## Release acceptance gates
- [x] Local API permissions, state transitions, worker timeout and overload, malformed PDF rejection, backup round-trip and tamper detection.
- [x] Local 100-client event delivery benchmark; no loss observed in five rounds.
- [ ] Chromium end-to-end on a permitted host and keyboard/screen reader audit; complete Mongolian localization.
- [ ] Real Revit corpus and PDF fidelity, 2 GiB upload/render and peak memory; sustained mixed viewer + collaboration workload.
- [ ] Actual container build, dependency vulnerability audit and secure OS-level renderer sandbox; verify filesystem-level quotas and automatic online cache eviction; application-level employee quotas and offline eviction are implemented.
- [ ] Automated encrypted offsite backup and recovery drill; monitoring/alerts and external penetration review.
- [ ] ERP auth/project permissions and notification contract deployed and verified separately; no live ERP changes in this checkpoint.

## P7 additional operator controls (latest checkpoint)

- `MGL_REVIEW_USER_STORAGE_BYTES`: defaults to 5 GiB per identity. The quota is reconstructed from committed revision/attachment records and reserves concurrent uploads; missing referenced files fail closed. Does not replace OS/volume quotas. Limits are process-local; do not run multiple API processes. Unknown-length uploads reserve the maximum allowed size, which can reject an otherwise small upload near quota. No deletion of immutable source/evidence is exposed.
- Login failure accounting is atomic; the throttle remains per source IP in memory. Local factory restricts HTTP Host to `localhost` or `127.0.0.1` (not a substitute for binding loopback). WebSocket admission caps: 128/document, 8/identity, 512/server. Slow writes are timed out after 5 seconds. Keep transport-level message size limit enabled.
- `compose.yaml` is a local-only staging recipe with a read-only root filesystem, dropped capabilities, no-new-privileges, bounded memory/CPU/PIDs, private volume and loopback port. Set `MGL_REVIEW_ACCOUNTS_HOST` to an absolute private account configuration readable by UID 10001, then `docker compose up --build`. It has not been built or executed here. Do not expose it on the Internet.

### Reclaim generated cache space safely

```sh
python -m review.maintenance /path/to/data --keep-bytes 1073741824
# Stop API and all writers before actually applying:
python -m review.maintenance /path/to/data --keep-bytes 1073741824 --apply --offline
```

The command only selects recognizable derived PNGs from published lazy-rendered revisions, skips symlinks, retains initial page preview tiles, original PDFs, manifests, text indexes, attachments and database. Selection is oldest modification time, not LRU. Dry run is default. Regeneration was tested byte-for-byte for a synthetic fixture. The target refers to eligible derived cache only, not total data size. Never run deletion concurrently with the API or renderer.

### Encrypted offsite backup workflow

Requires GnuPG on the operator host (not in the runtime image). Generate/maintain an encryption key separately and pin the complete recipient fingerprint after verifying it through a trusted channel. Keep the private key offsite, backed up securely, with a tested unlock procedure. The backup host only needs the public key. Example after stopping all writers:

```sh
python -m review.backup create /path/to/data /private/snapshot-new --offline
python -m review.encrypted_backup seal /private/snapshot-new /offsite-staging/snapshot.gpg --recipient YOUR_FULL_KEY_FINGERPRINT
# On authorized recovery host with the private key:
python -m review.encrypted_backup unseal /offsite-staging/snapshot.gpg /private/recovered-snapshot
python -m review.backup restore /private/recovered-snapshot /private/restored-data --offline
```

Encryption streams a verified tar snapshot through GPG; recovery stages files privately and rejects unsafe entries, over-budget extraction, ciphertext errors and manifest mismatches before publishing. GPG encryption does not authenticate the sender; keep trusted offsite storage and independent integrity controls. The source snapshot remains plaintext and must be protected; use an encrypted volume and approved disposal policy. Transfer the encrypted output to authorized offsite storage and schedule the offline backup with an approved maintenance window. No automatic upload, scheduler, or retention policy has been installed. Restore drills and operational RPO/RTO still require real infrastructure.
