# Project commands

Run these commands from this directory.

```powershell
npm ci
npm run check
npm test
npm run build
npm run test:host
npm run test:platform
npm run release:prepare -- --tag v0.3.0-beta.6
```

- `npm run check` runs the Prettier check, the TypeScript check, and the source boundary check.
- `npm test` runs the pure core tests, the client logic tests, and the build output tests. It uses no network and no Engine.
- `npm run build` writes `dist/package`, `dist/tavola-<version>.zip`, and `dist/catalog.json`.
- `npm run test:host` runs the server routes against the fake host facade.
- `npm run test:platform` runs the stock-Engine browser proof. It needs a built Engine checkout at commit `c5a55b0e430a8a80b68fce284edc54a90cfdc7ac` in `TAVOLA_ENGINE_DIR`. Read `CONTRIBUTING.md` for the Engine preparation commands and the environment overrides.
- `npm run release:prepare` writes the release ZIP, catalog file, and checksums to `release`. Read `CONTRIBUTING.md` for the release steps.

## Platform proof

The platform proof has eight steps: `catalog`, `install`, `setup`, `story`, `history`, `backup`, `responsive`, and `secrets_scan`. The flow modules are below `scripts/platform/flows/`. The runner writes `platform-results.json`, `platform-summary.md`, and screenshots to the evidence directory. `scripts/platform/post-publish-check.mjs` checks the published GitHub catalog and release URL with an isolated Engine. The `setup` flow covers Guided Propose and Refine, Confirm into Edit setup, the pre-opening Records model picker with its Same as Narrator default and saved selection, Pitch review, stale proposal and New pitch, and Save without starting. The `story` flow uses the scripted provider for Pitch, Plan, Guided, Decision, Narrator, and Records calls. It covers the approved Story pitch, Planning the story and Writing the story phases, Say and Do, Ideas, Leads and Quests, public and GM Facts, the Story plan spoiler, the Records Connection picker, a Records failure, a decided check with Roll, a second check with Back off, a correction, and GM notes. The `history` flow covers a typed Story pitch, regeneration of an act with a check, versions, save points, and the History GM data block with prompt character and provider token metrics. It also checks the collapsed raw model output section for each call. The regenerated act makes no Plan, Replan, or decision call. The `backup` flow covers format 10 export and import and refusal of format 9 and 0.3.0-beta.2 format 4. The source version is 0.3.0-beta.6 with save version 10 shared by Campaign, Progress, Turn, world snapshot, rules, check rules, and backup format 10 only.

Keep the platform proof free of private paths, private addresses, credentials, and personal Engine data.

## Source areas

- `src/core/`: pure schemas, validators, prompt builders, rules, and history helpers. No I/O and no Node imports.
- `src/server/`: activation, privileged routes below `/api/tavola`, document access, history and head moves, and the model adapter.
- `src/client/`: the `marinara-capability-tavola` custom element, API client, pure UI helpers, and view modules below `src/client/views/`. React comes from the host module namespace.
- `scripts/`: deterministic build, ZIP, catalog, icon, release, and platform tools.
- `tests/`: Node test runner suites for pure code, client logic, build output, and the fake host facade.
- `assets/`: local package icons.

## Architecture invariants

- The client calls routes below `/api/tavola` with `credentials: "same-origin"` and the Engine CSRF header. It reads host props from `capabilityProps` and the `marinara-capability-props` event.
- Campaign, Progress, and immutable Turn are the durable document types. Code owns IDs, random keys, dice results, clocks, world-move selection, and plan thread/pressure IDs. The model proposes checks, plans, the Story pitch, and narration. Code validates them.
- Save version 10 is shared by Campaign schema, Progress schema, Turn schema, world snapshot schema, rules version, check rules version, and backup format. Backup format 10 is the only accepted backup format. Pressure records keep the nullable `recordsDormantAct` marker so only Records-set dormancy wakes automatically. Older campaigns show as unsupported and older backups are refused with no migration.
- `src/core/save-version.ts` is the only source of the save version. A version bump is one edit there plus docs and changelog.
- Setup jobs are separate bounded in-memory jobs. They write no durable documents and never lock Turn admission.
- Backup import checks structure, schemas, IDs, parent links, node correspondence, save points, historical thread operations, non-empty committed pitch, and bounds. It trusts stored mechanics. Export runs a structural self-check.
- Normal routes hide GM state. The plans route and `?gm=1` return hidden data to the GM notes view. Error text is bounded and never echoes stored content.
- Every model call uses one system message. The fixed child-safety rule is the last line of that message.
- Keep same-request replay, request mismatch, one job per campaign, and head-conflict checks. Keep crash and partial-write recovery.
- Do not import Engine source paths. Use the host facades and local structural types in `src/server/host-types.ts`.
- Keep the Capability API minor in `src/manifest-meta.mjs`. The package requires Engine 2.5.3 or a compatible later 2.x or 3.x release.
- Change generated files only through `npm run build` or `npm run release:prepare`. Do not edit `dist` or `release` files by hand.
- Build and release tests use `--out` with temporary directories. They must not change `dist` or `release`.
- The catalog base URL must use HTTPS. The catalog is a snapshot and official package updates appear only after the catalog branch is regenerated.
- Public files must not contain private documentation, credentials, Engine data, or local paths.
