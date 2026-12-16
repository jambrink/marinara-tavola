# Project commands

Run these commands from this directory.

```powershell
npm ci
npm run check
npm test
npm run build
npm run test:host
npm run test:platform
npm run release:prepare -- --tag v0.2.0
npm run evaluate:model -- --connection <connection-id> --count 20
npm run evaluate:rescore -- <evaluation-report.json>
```

`npm run evaluate:model` runs `scripts/evaluate-model.mjs` against a running Engine with Tavola installed. It requires `--connection <connection-id>`. It uses the public Tavola package routes and the Engine health endpoint only.

`npm run evaluate:rescore` reads a raw-v1 evaluation report, derives the new metric fields with the core semantic effect table, and writes the report and summary in place without new model calls. Keep raw-v1 input files byte-identical. The rescored output must keep the raw-v1 values except for rescore metadata.

Read the model evaluation section in `CONTRIBUTING.md` for the exact options, environment variables, report fields, excluded data, and access rules. Loopback URLs need no credentials. For non-loopback URLs, the CLI reads `TAVOLA_ENGINE_USERNAME` and `TAVOLA_ENGINE_PASSWORD` from the environment only. The CLI sends the CSRF header and never stores the credentials.

Evaluation files:

- `scripts/eval-prompts.mjs`: 20 stable scripted prompts with an ID, a category, and a probe mode.
- `scripts/lib/evaluate.mjs`: pure argument parsing, report building, aggregation, and Markdown summaries.
- `scripts/lib/rescore.mjs`: raw-v1 report rescoring with the core semantic effect table.
- `scripts/evaluate-model.mjs`: Engine requests, probe jobs, cancellation, and report writes.
- `scripts/evaluate-rescore.mjs`: CLI wrapper for in-place rescoring.
- `tests/evaluate.test.mjs`: tests for argument parsing, aggregation, rescoring, reasoning token display, and prose exclusion.

## Platform proof

`npm run test:platform` needs `TAVOLA_ENGINE_DIR` set to a built Engine checkout at commit `c5a55b0e430a8a80b68fce284edc54a90cfdc7ac`. Do not change the Engine checkout. `CONTRIBUTING.md` lists the Engine preparation commands and the optional environment overrides.

The platform proof uses these parts:

- `scripts/platform/support.mjs`: test certificates, local HTTPS catalog server, CONNECT proxy, Engine process control, and API helpers.
- `scripts/platform/browser-proof.mjs`: Playwright proof through the installed Chrome or Edge browser.
- `scripts/platform/scripted-provider.mjs`: deterministic loopback OpenAI-compatible scripted provider for the opening, act, check, world move, history, and backup proofs. It records short structured prompt signals for check, move id, triggered consequence, and copied regeneration fact lines. It can hold the history regeneration call while the harness checks raw Progress.
- `scripts/platform/m1-fixture.mjs`: downloads and verifies the published M1 0.1.0 artifact for the platform proof.
- `scripts/platform/eval-engine.mjs`: isolated Engine for the evaluation CLI. It installs Tavola, creates one saved Connection, and stops when `STOP` exists in the work directory.
- `scripts/platform/github-release-probe.mjs`: GitHub Release URL checks against the isolated Engine build.
- `scripts/platform/secrets-scan.mjs`: in-memory secret scan for the platform evidence directory and repository files.
- `scripts/platform/run-platform.mjs`: steps, results JSON, and summary.

The proof covers the mirrored official update path with a pinned historical catalog, the published M1 0.1.0 artifact upgrade path with lazy v2 Campaign migration, a release asset interception check, the required scripted opening provider proof through a real saved Engine Connection, the scripted turns, correction, and replay proof, the scripted checks, Roll, and Back off proof, the scripted world moves proof, the scripted history, versions, branches, and save points proof, and the scripted backup export and hidden import proof. The M1 upgrade proof removes the installed current package first because the Engine refuses a downgrade to the historical artifact. It downloads `tavola-0.1.0.zip` from its GitHub Release URL, verifies the pinned SHA-256 and byte count, installs it through the local catalog, creates an M1 Campaign and Connection through the 0.1.0 routes, checks that `updates/pending` offers the 0.1.0 to current upgrade with no downgrade, installs the current build through the same install API, checks no-write reads and schema version 2 view defaults, performs the first mutation, and commits an opening on the migrated campaign. It does not read repository `release/` files. The scripted opening proof covers Setup, reload rejoin, the committed opening Turn and public snapshot, replay before and after an Engine restart, cancel, failure, and desktop and 390px screenshots. The scripted turns proof covers a choice fill without send, two Acts with stored snapshot checks and persisted notices, Show plans and response redaction, a UI correction without a model call, request replay, mismatch, and head conflict before and after an Engine restart, reload persistence, and desktop and 390px screenshots of Play after each Act, People with plans and correction open, World, Facts, and Campaigns. The scripted checks proof covers a Try offer through Play with exact band fractions, approximate percentages, thresholds, stakes, and linked pressure, raw hidden result storage with redacted normal responses, pending-check blocking for Say, Do, and Try, a no-model UI correction that copies the pending check byte-for-byte, Roll from the correction head that reveals the stored Miss result and advances the linked pressure once, reload persistence, same-ID Roll and Back off replay after Engine restarts, a second distinct Try offer resolved by Back off with no result leak in raw or public views or the provider prompt, and desktop and 390px screenshots of the check views. The scripted world moves proof uses a fresh campaign. It covers an unrequested code-selected move that matches the deterministic core selection, public hiding of pending move text, a deferred delivery followed by a shown acknowledgement with exact clock and cause entries, a full-clock trigger with its carried consequence in the next provider prompt and cleared from that Turn snapshot, no-model UI correction copies of pending move, clocks, causes, and carried events, same-ID replay after an Engine restart, navigation and reload with no Tavola POST and no raw state change, Show plans revealing the pending move text, and desktop and 390px world move screenshots. The scripted history proof uses a fresh campaign. It covers a Try Turn with a stored check and shown world move, a no-model correction, a named save point, History regeneration with raw head rewind during a held provider call, copied check, move, key, and clock effect equality, copied regeneration facts in the provider prompt, conflicting model check and moveAck ignore notices, old target and correction retention, Previous version and Branch head-only moves, a fresh Act key on the branch, save-point load and rename revisions, Roll on the sibling with the stored result, the global `regenerate_revealed` refusal, same-ID regenerate replay after an Engine restart, navigation purity, and three screenshots. The provider selects the Roll and Back off narrations from the exact current resolution instruction. It selects other canned responses from the last scripted marker in the prompt. A history Try marker with a regeneration facts section selects the conflicting regeneration response. For the first Try offer and the history Try offer, the harness chooses a fixed canned offer that the deterministic rules roll as a Miss for the real check id. Turn-document list calls are covered by host tests because the pinned Engine does not expose document list call logs. The scripted backup proof reuses the history campaign. It exports through the Settings tab download and checks the raw envelope against source documents, including format version 1, the seed, a null connection id, absence of inflight, interrupted, and turnLost fields, matching node and turn counts, and no connection id or prompt text in the file. It checks a tampered backup through the Campaigns import form returns a bounded error, keeps the form and file selection, and writes no Tavola document. It checks one raw import POST just over the 128 MiB route limit returns HTTP 413 and writes nothing. It imports the downloaded file through the Campaigns form and checks raw identity after remap, remapped save points, and no source turn ids. It checks the imported no-Connection Play state and refused model turn, re-exports the imported campaign through Settings for canonical equality with the first export after ID mapping, imports that re-export through the raw route for second-generation raw equality and a one-campaign document count increase, saves one Settings field with only tone and expectedRevision in the PATCH, selects the Connection in Settings, checks the global revealed-check refusal survives import, regenerates the imported fresh-key branch Act through History for copied key, check policy, and move outcome, and checks a same-request-ID source replay returns the imported Turn with no write. Interrupted-import cleanup faults are covered by host tests. The release interception check is not a post-publication check.

Release helpers:

- `scripts/lib/release.mjs`: release configuration defaults, argument parsing, and checksum lines.
- `scripts/lib/output-guard.mjs`: safe output directory guard for build and release helpers. It refuses repository paths, non-empty unmarked directories, files, and links.
- `scripts/release-prepare.mjs`: builds in a temporary directory and writes `release/catalog.json`, the ZIP, and `SHA256SUMS`. The `--out` option or `TAVOLA_RELEASE_OUT` sets another output directory.
- `scripts/platform/post-publish-check.mjs`: isolated Engine check against the real published GitHub URLs. It uses no proxy or certificate interception.

Keep the platform proof free of private paths, private addresses, credentials, and personal Engine data.

## Source areas

- `src/core/`: pure schemas, validators, prompt builders, result classification, the in-memory proof scene fixture, reference shape classification, history and regeneration copy helpers, and the semantic effect table. No I/O and no Node imports.
- `src/server/`: activation, privileged routes below `/api/tavola`, document access, history and head-move views, the model adapter, and probe jobs.
- `src/client/`: the `marinara-capability-tavola` custom element, API client, pure UI helpers, and the Campaigns, Setup, Play, Campaign, and History screen views. React comes from the host module namespace.
- `scripts/`: deterministic bundle, ZIP, catalog, icon, and boundary check tools.
- `tests/`: Node test runner suites for pure code, client logic, build output, and the fake host facade.
- `assets/`: local package icons.

## Client behavior

- The client calls routes below `/api/tavola` with `credentials: "same-origin"` and the Engine CSRF header.
- It reads props from `capabilityProps` and the `marinara-capability-props` event. It uses the host `lang` and `dir` values. It uses the host Connection picker for the Narrator Connection.
- The screens are Campaigns, Setup, Play, the Campaign view, History, and Settings. They are separate modules below `src/client/views/`. Follow the Play screen tabs Play, People, Quests, World, Facts, History, and Settings with local state. Do not add a router, state library, or component catalog.
- Campaigns shows the title, honest state label, latest recap, and last activity time, plus Resume setup or Continue. It has loading, empty, and auth or network error states. It has an Import campaign form with a native JSON file input, local file size and JSON checks, and a bounded import error. A failed import keeps the selected file open. The imported campaign needs a Narrator connection in Setup or Settings before play. Do not add deletion controls.
- Setup edits all campaign text fields with the core limits. Save uses a revision-checked PATCH and keeps local input on a conflict. Start campaign needs a Connection, saves pending edits first, then POSTs the opening. Draft text and the selected Connection stay in session storage.
- Play shows the head Turn beats in order, the action line for act turns, the recap, persistent notices, and choices as fill-only buttons. A choice fills the composer and never sends. A Try choice fills the composer with Try. A correction Turn shows Records corrected, the recap, and no beats.
- A head Turn with a pending check shows a pre-roll panel. The panel shows the formula, thresholds, exact probability fractions with approximate percentages, stake, cost, miss, and optional linked pressure. It shows Roll and Back off as the only resolution actions. Ordinary Say/Do/Try submission is blocked while the check is pending. A Roll Turn shows its revealed dice, total, and band. A Back off Turn shows withdrawal narration and no dice or band. A head Turn world move shows text only for shown and offscreen outcomes. Changed and superseded moves show only their outcome and pressure name. Deferred and missing moves show only their delivery state. A pressure that triggered in the head Turn shows its consequence, except on a correction head.
- The composer has Say, Do, and Try radios, labeled text, and Send. It keeps text across failure, cancel, and interruption. Retry uses a fresh request ID. A head conflict explains that the story moved, refreshes the head, and keeps the draft. A running job is rejoined. A request mismatch discards the stored ID and asks for a resend.
- The Campaign view builds People, Quests, World, and Facts from the head Turn public snapshot. World shows pressure clocks and status, a triggered consequence, a pending move notice without its text, and the last ten clock causes newest first. Show plans is hidden by default, calls only the plans route, discards plans when the head Turn changes, and can reveal pending move text. Correction forms use native fields, save only changed fields with an explicit Save, and send no model call. Drafts are keyed by head Turn and record. A network retry of the same payload reuses the request ID. A head conflict marks the draft stale and requires re-open against the new head.
- History shows the current path from Progress, one selected Turn body, versions of the selected Turn, Regenerate, Previous version, Branch from here, other branches, and save points. Regenerate opens a confirmation panel that says later Turns stay on the old branch. Previous version is offered only for another version of the head Turn. Other versions of current-path Turns offer Branch to this version. Branch from here and save-point load are disabled while a job runs and call only the head route. Save points can be added, loaded, renamed, and removed. Add, rename, and remove check the Campaign revision. Regenerate progress, failure Retry with a fresh request ID, cancellation, interruption, head conflict, and turn-lost states stay in the History view. Old branches and corrections stay in History. History shows a bounded list of old branch tips and says when more are hidden.
- The Settings tab edits all campaign text fields with the core limits, edits the Narrator connection, and has Export backup. Save fields sends a revision-checked PATCH of only changed text fields. Save connection sends a revision-checked PATCH of `narratorConnectionId` only. On a conflict either save refreshes the campaign and revision, keeps the local field text and pending connection selection, shows the current saved values, and shows a conflict notice. Saving again uses the new revision. Pending field text and connection selection stay in Play across tab switches until a successful save or Discard. Export backup downloads a JSON file named `tavola-<slug>-<yyyy-mm-dd>.json`. Export errors show the lost turn count for `backup_incomplete` and the size limit for `backup_too_large`.
- An active campaign with no Narrator connection shows a Play notice with a button that opens Settings. Send, Roll, Back off, and History Regenerate are disabled client-side until a connection is set. The server stays authoritative.
- Play shows real elapsed time from the job, Cancel only while running, and Finishing while committing. Failure, cancel, and interruption keep the setup or composer and offer Retry with a fresh request ID. The opening failure flow also offers Change connection. Show the turn-lost notice when `progress.turnLost` is set.
- The client creates an opening, act, Roll, Back off, or Regenerate request ID before the POST with `crypto.randomUUID` when available, otherwise with a version 4 UUID built from `crypto.getRandomValues`. It stores the request ID, job ID, and action identity in session storage. A reload rejoins a stored or inflight job. If the job is gone, re-POST the same request ID to get the replay result when the stored request and action are known. Discard the stored request ID after a terminal result. Roll, Back off, and Regenerate use their own routes and payloads. Regenerate retry keeps the same target Turn and uses a fresh request ID.
- Polling runs about once per second. Polling stops when the page is hidden or the element disconnects, and it resumes when the page becomes visible. It retries transient errors with bounded backoff.
- Controls have labels, visible focus, and 44 CSS pixel touch targets. One polite live region announces status changes.
- The build replaces React imports with host shims. The client bundle does not include React.
- Auth failures show a sign-in and admin grant message. Displayed error text is bounded.
- The Model proof panel is removed from normal Play. The probe routes and `scripts/evaluate-model.mjs` must keep working. Do not describe a probe as a turn ledger.
- Probe `mode` is `opening` by default. The `turn` mode adds the in-memory proof scene from `src/core/proof-scene.ts` to the prompt and validator context only. Do not persist that fixture or create documents for it.
- Keep semantic issue effects in `src/core/semantic-effects.ts` as the single source of truth. The validator, probe metrics, report summaries, and rescoring must use that table. Do not call a response with semantic violations strict compliant.

## Rules

- Change generated files only through `npm run build` or `npm run release:prepare`. Do not edit `dist` or `release` files by hand.
- Build and release tests must use `--out` with temporary directories. They must not change `dist` or `release` in the working tree.
- Keep the mirrored catalog semantics documented: the catalog is a snapshot and official package updates appear only after the catalog branch is regenerated.
- Do not import Engine source paths. Use the host facades and local structural types in `src/server/host-types.ts`.
- Keep the Capability API minor in one place: `CAPABILITY_API_MINOR` in `src/manifest-meta.mjs`. Raise it only when the code uses a newer host member. Do not use the 1.848 host character or persona pickers in this release.
- Public files must not contain private documentation, credentials, or Engine data.
- The catalog base URL must use HTTPS.
