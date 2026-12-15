# Project commands

Run these commands from this directory.

```powershell
npm ci
npm run check
npm test
npm run build
npm run test:host
npm run test:platform
npm run release:prepare -- --tag v0.1.0
npm run evaluate:model -- --connection <connection-id> --count 20
npm run evaluate:rescore -- <evaluation-report.json>
```

`npm run evaluate:model` runs `scripts/evaluate-model.mjs` against a running Engine with Tavola installed. It requires `--connection <connection-id>`. It uses the public Tavola package routes and the Engine health endpoint only.

`npm run evaluate:rescore` reads a raw-v1 evaluation report, derives the new metric fields with the core semantic effect table, and writes the report and summary in place without new model calls. Keep raw-v1 input files byte-identical. The rescored output must keep the raw-v1 values except for rescore metadata.

Read the model evaluation section in `README.md` for the exact options, environment variables, report fields, excluded data, and access rules. Loopback URLs need no credentials. For non-loopback URLs, the CLI reads `TAVOLA_ENGINE_USERNAME` and `TAVOLA_ENGINE_PASSWORD` from the environment only. The CLI sends the CSRF header and never stores the credentials.

Evaluation files:

- `scripts/eval-prompts.mjs`: 20 stable scripted prompts with an ID, a category, and a probe mode.
- `scripts/lib/evaluate.mjs`: pure argument parsing, report building, aggregation, and Markdown summaries.
- `scripts/lib/rescore.mjs`: raw-v1 report rescoring with the core semantic effect table.
- `scripts/evaluate-model.mjs`: Engine requests, probe jobs, cancellation, and report writes.
- `scripts/evaluate-rescore.mjs`: CLI wrapper for in-place rescoring.
- `tests/evaluate.test.mjs`: tests for argument parsing, aggregation, rescoring, reasoning token display, and prose exclusion.

## Platform proof

`npm run test:platform` needs `TAVOLA_ENGINE_DIR` set to a built Engine checkout at commit `c5a55b0e430a8a80b68fce284edc54a90cfdc7ac`. Do not change the Engine checkout. The README lists the Engine preparation commands and the optional environment overrides.

The platform proof uses these parts:

- `scripts/platform/support.mjs`: test certificates, local HTTPS catalog server, CONNECT proxy, Engine process control, and API helpers.
- `scripts/platform/browser-proof.mjs`: Playwright proof through the installed Chrome or Edge browser.
- `scripts/platform/eval-engine.mjs`: isolated Engine for the evaluation CLI. It installs Tavola, creates one saved Connection, and stops when `STOP` exists in the work directory.
- `scripts/platform/github-release-probe.mjs`: GitHub Release URL checks against the isolated Engine build.
- `scripts/platform/secrets-scan.mjs`: in-memory secret scan for the platform evidence directory and repository files.
- `scripts/platform/run-platform.mjs`: steps, results JSON, and summary.

The proof now covers the mirrored official update path with a pinned historical catalog and a release asset interception check. The release interception check is not a post-publication check.

Release helpers:

- `scripts/lib/release.mjs`: release configuration defaults, argument parsing, and checksum lines.
- `scripts/lib/output-guard.mjs`: safe output directory guard for build and release helpers. It refuses repository paths, non-empty unmarked directories, files, and links.
- `scripts/release-prepare.mjs`: builds in a temporary directory and writes `release/catalog.json`, the ZIP, and `SHA256SUMS`. The `--out` option or `TAVOLA_RELEASE_OUT` sets another output directory.
- `scripts/platform/post-publish-check.mjs`: isolated Engine check against the real published GitHub URLs. It uses no proxy or certificate interception.

Keep the platform proof free of private paths, private addresses, credentials, and personal Engine data.

## Source areas

- `src/core/`: pure schemas, validators, prompt builders, result classification, the in-memory proof scene fixture, reference shape classification, and the semantic effect table. No I/O and no Node imports.
- `src/server/`: activation, privileged routes below `/api/tavola`, document access, the model adapter, and probe jobs.
- `src/client/`: the `marinara-capability-tavola` custom element, API client, pure UI helpers, and campaign and probe views. React comes from the host module namespace.
- `scripts/`: deterministic bundle, ZIP, catalog, icon, and boundary check tools.
- `tests/`: Node test runner suites for pure code, client logic, build output, and the fake host facade.
- `assets/`: local package icons.

## Client behavior

- The client calls routes below `/api/tavola` with `credentials: "same-origin"` and the Engine CSRF header.
- It reads props from `capabilityProps` and the `marinara-capability-props` event. It uses the host `lang` and `dir` values.
- It stores the active campaign ID, each probe draft, and each active probe job ID in session storage.
- It polls a probe job about once per second. Polling stops when the page is hidden or the element disconnects, and it resumes when the page becomes visible. It retries transient errors with bounded backoff. Real-device validation is pending.
- Controls have labels, visible focus, and 44 CSS pixel touch targets. One polite live region announces probe results.
- The build replaces React imports with host shims. The client bundle does not include React.
- Auth failures show a sign-in and admin grant message. Displayed error text is bounded.
- The probe makes no campaign changes. Do not describe it as a turn ledger.
- Probe `mode` is `opening` by default. The `turn` mode adds the in-memory proof scene from `src/core/proof-scene.ts` to the prompt and validator context only. Do not persist that fixture or create documents for it.
- Keep semantic issue effects in `src/core/semantic-effects.ts` as the single source of truth. The validator, probe metrics, report summaries, and rescoring must use that table. Do not call a response with semantic violations strict compliant.

## Rules

- Change generated files only through `npm run build` or `npm run release:prepare`. Do not edit `dist` or `release` files by hand.
- Build and release tests must use `--out` with temporary directories. They must not change `dist` or `release` in the working tree.
- Keep the mirrored catalog semantics documented: the catalog is a snapshot and official package updates appear only after the catalog branch is regenerated.
- Do not import Engine source paths. Use the host facades and local structural types in `src/server/host-types.ts`.
- Keep the Capability API minor in one place: `CAPABILITY_API_MINOR` in `src/manifest-meta.mjs`. Raise it only when the code uses a newer host member. Do not use the 1.848 host character or persona pickers in Milestone 1.
- Public files must not contain private documentation, credentials, or Engine data.
- The catalog base URL must use HTTPS.
