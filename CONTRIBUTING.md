# Contributing to Tavola

This file covers development, verification, and release preparation for Tavola.

For installation and play instructions, see [README.md](README.md).

The repository contains the package source, build scripts, and tests. The build writes the manifest, the server bundle, the client bundle, the versioned ZIP, and the catalog file.

## Requirements

- Node.js 24
- npm 11

## Commands

Run these commands from this directory.

```powershell
npm ci
npm run check
npm test
npm run build
npm run test:host
npm run test:platform
npm run release:prepare -- --tag v0.3.0-beta.10
```

- `npm run check` runs Prettier check, TypeScript strict check, and the source boundary check.
- `npm test` runs the pure core tests, the client logic tests, and the build output tests. It uses no network and no Engine. The build tests write to temporary directories and do not change `dist` or `release`.
- `npm run build` creates `dist/package`, `dist/tavola-<version>.zip`, and `dist/catalog.json`.
- `npm run catalog` writes `dist/catalog.json` again from the existing build output.
- `npm run test:host` runs the server routes against a fake host facade. It covers revision checks, validation, request replay, head conflicts, redaction, backup import, and cleanup faults.
- `npm run test:platform` runs the stock-Engine browser proof. See "Stock-Engine platform proof" below.
- `npm run release:prepare` writes the GitHub Release ZIP, catalog file, and checksums to `release`. See "Release preparation" below.

## Build options

Set the catalog base URL with `--base-url` or `TAVOLA_CATALOG_BASE_URL`.

```powershell
npm run build -- --base-url https://example.com/tavola
```

The base URL must use `https://`. The build rejects `http://`.

To keep the entries of another catalog, pass an official `catalog.json` file or HTTPS URL with `--mirror` or `TAVOLA_CATALOG_MIRROR`.

```powershell
npm run build -- --base-url https://example.com/tavola --mirror official-catalog.json
```

The mirror build copies each other entry without changes to its URL, hash, or size. It adds the Tavola entry or replaces the Tavola entry in place.

The mirrored catalog is a snapshot. Official package updates appear in it only after the catalog branch is regenerated. To refresh the snapshot, run `npm run release:prepare -- --tag v0.3.0-beta.10 --mirror <official catalog URL>`, publish the new `release/catalog.json` to the catalog branch, and wait for the raw cache window. To restore the official catalog in an Engine, remove `MARINARA_AGENT_CATALOG_URL` and restart the Engine.

Set the build output directory with `--out <dir>` or `TAVOLA_BUILD_OUT`. The default is `dist`. The build tests use this option with temporary directories. The build refuses a non-empty output directory that has no staging marker from an earlier build. The default `dist` directory is the only output directory inside the repository that the build accepts.

```powershell
npm run build -- --out C:\temp\tavola-build
```

Set the catalog provenance URL with `--catalog-url`. It accepts an `https://` URL only. When omitted, the provenance URL is `<base-url>/catalog.json`.

```powershell
npm run build -- --base-url https://github.com/owner/repo/releases/download/v0.3.0-beta.10 --catalog-url https://raw.githubusercontent.com/owner/repo/catalog/catalog.json
```

The build output is deterministic. The same source and options give byte-identical files and hashes.

## Release preparation

`npm run release:prepare` builds the release assets for a public GitHub Release and a raw GitHub catalog branch.

```powershell
npm run release:prepare -- --tag v0.3.0-beta.10
```

The command builds in a temporary directory and writes these files to `release`:

- `tavola-<version>.zip`: the release asset ZIP.
- `catalog.json`: the custom catalog. The Tavola artifact URL is `https://github.com/<owner>/<repo>/releases/download/v<version>/tavola-<version>.zip`. The provenance URL is `https://raw.githubusercontent.com/<owner>/<repo>/<branch>/catalog.json`. Mirrored official entries stay unchanged.
- `SHA256SUMS`: the SHA-256 checksums for `catalog.json` and the ZIP.

Options and environment overrides:

| Option                   | Environment                                      | Default                      | Effect                                           |
| ------------------------ | ------------------------------------------------ | ---------------------------- | ------------------------------------------------ |
| `--tag <tag>`            | `TAVOLA_RELEASE_TAG`                             | `v<package version>`         | Release tag. It must equal `v<package version>`. |
| `--mirror <url or file>` | `TAVOLA_RELEASE_MIRROR`, `TAVOLA_CATALOG_MIRROR` | Current official catalog URL | Official catalog to mirror.                      |
| `--owner <owner>`        | `TAVOLA_RELEASE_OWNER`                           | `jambrink`                   | GitHub owner.                                    |
| `--repo <repo>`          | `TAVOLA_RELEASE_REPO`                            | `marinara-tavola`            | GitHub repository.                               |
| `--branch <branch>`      | `TAVOLA_RELEASE_BRANCH`                          | `catalog`                    | Branch for the raw catalog file.                 |
| `--out <dir>`            | `TAVOLA_RELEASE_OUT`                             | `release`                    | Release output directory.                        |

The command output is deterministic for the same source and mirror content. `SHA256SUMS` lists `catalog.json` first and the ZIP second. `release` is in `.gitignore`. Do not upload `catalog.json` as a release asset.

`release:prepare` refuses a non-empty output directory without its staging marker. It refuses the repository root, a parent of the repository root, `dist`, and other repository paths. When the script first uses a non-default output directory, it writes a `.tavola-staging-dir` marker in that directory.

A GitHub Release asset URL cannot serve `catalog.json` because GitHub sends `application/octet-stream`. Publish `catalog.json` on the raw catalog branch and keep the ZIP on the GitHub Release. Use `raw.githubusercontent.com` for the catalog file. Keep the ZIP on the GitHub Release.

After publication, verify the real GitHub URLs with an isolated Engine:

```powershell
$env:TAVOLA_ENGINE_DIR = "C:\path\to\engine"
node scripts/platform/post-publish-check.mjs
```

The script uses no certificate or proxy interception. It checks the public catalog and release asset URLs, installs Tavola from the published catalog, restarts the Engine, and checks activation. It accepts `--tag`, `--owner`, `--repo`, `--branch`, and `--out`. Environment values `TAVOLA_RELEASE_OWNER`, `TAVOLA_RELEASE_REPO`, `TAVOLA_RELEASE_BRANCH`, and `TAVOLA_RELEASE_TAG` also override the defaults.

## Install from a custom catalog

1. Serve the files in `dist` over HTTPS. Put `catalog.json` at the root of the served base URL. Put `tavola-<version>.zip` beside it.
2. Set `MARINARA_AGENT_CATALOG_URL` to the full HTTPS URL of `catalog.json`.
3. Restart Marinara Engine. The Engine reads the variable only at start.
4. Install Tavola from the package catalog and restart Marinara Engine when it asks.
5. Open Home and select Tavola.

The custom catalog replaces the official catalog while the variable is set. To return to the official catalog, remove `MARINARA_AGENT_CATALOG_URL` and restart Marinara Engine.

## Stock-Engine platform proof

`npm run test:platform` starts a real stock Engine checkout, installs this package from a custom HTTPS catalog, and checks persistence through the Engine APIs and the real Home UI.

### Prepare the Engine checkout

Use a separate checkout of Marinara Engine at the baseline commit. Do not change its files. Run these commands from the Engine directory:

```powershell
git clone https://github.com/Pasta-Devs/Marinara-Engine.git engine
git -C engine checkout c5a55b0e430a8a80b68fce284edc54a90cfdc7ac
cd engine
corepack pnpm install --frozen-lockfile
corepack pnpm build
```

The script does not build the Engine. It fails when the Engine `HEAD` differs from `c5a55b0e430a8a80b68fce284edc54a90cfdc7ac`.

The script also needs OpenSSL for the throwaway test certificate authority and an installed Chrome or Edge browser. Git for Windows includes OpenSSL at `C:/Program Files/Git/usr/bin/openssl.exe`. Set `OPENSSL_PATH` to use another OpenSSL binary. The script does not download a browser.

### Run the proof

From this directory, set `TAVOLA_ENGINE_DIR` to the built Engine checkout and run the command:

```powershell
$env:TAVOLA_ENGINE_DIR = "C:\path\to\engine"
npm run test:platform
```

The script creates a fresh work directory under the OS temporary directory, builds Tavola into fresh directories under that work directory, starts the isolated Engine with a fresh `DATA_DIR`, and stops all processes when the run ends. It does not change the working tree `dist` directory. It fails when any step fails, when the Engine checkout status changes, when the cleanup checks fail, or when the secret scan finds a per-run credential or scripted provider key in the platform evidence directory or in repository files.

The proof has ten steps:

1. `catalog`: the local HTTPS catalog lists Tavola with the built artifact URL, hash, and byte length.
2. `install`: Tavola installs through the Engine install API, becomes active and ready, serves its bundles and routes, and keeps its documents across uninstall and reinstall.
3. `setup`: the browser runs Guided Propose, character selection, question answers, Refine, and Confirm into Edit setup.

   - Confirm saves no campaign and makes no model call.
   - The flow checks the pre-opening Planning and Records model defaults. It selects a separate Records Connection and checks that create, save, and reload keep it.
   - It checks that the setup Debug checkbox is on by default, saves with the campaign, and stays on after reload.
   - Continue to pitch saves a draft and shows the exact rendered pitch with its warning.
   - A field edit marks the proposal stale. New pitch with feedback replaces it. The setup Pitch history block shows both pitch versions with the rewrite notes and raw output. Save without starting saves the exact pitch and edited fields as a ready draft.
   - The flow also checks the default content boundaries, a stale save conflict, Reload latest, and one page reload with the saved fields and Story pitch.

4. `story`: a scripted provider answers Pitch, Plan, Guided, Decision, Narrator, and Records calls by marker.

   - Manual Start with an empty Story pitch saves a draft, runs Pitch, and approves the exact pitch before the opening.
   - The browser checks **Planning the story** with Cancel shown, then the delayed **Writing the story** phase. It then reloads and replays the opening after an Engine restart.
   - It also runs Say and Do turns, phase labels, collapsed fill-only Ideas, Leads and Quests, world time, the Carrying list, and the World character traits line. It checks the quoted Say line and that a Say act has no Do action label. It checks closed scene fact visibility in public and GM Facts.
   - It checks the collapsed Story plan spoiler, the Planning default in Settings, and the Records Connection picker and clear state. It also checks one Records failure with working links.
   - It runs a risky check with Roll by keyboard, a desperate check with Back off and its cost, a forced hard check with Roll only, an easy instant check with the job roll and Ideas, the act admission text, and a no-model correction. It checks the d20 target lines, the natural note, the d20 roll line, and the absence of a partial success band and cost rows. It also checks GM notes with the unknown NPC known-name control.
   - It checks an expected call kind for every scripted provider call.

5. `history`: the browser starts a campaign with a typed Story pitch and checks that no Pitch call runs. History regenerates an act with a check. The new version has new prose and makes no Plan, Replan, or Check decision call. The browser moves to a previous version, loads a save point, and checks the History check d20 target line and the History GM data block while GM notes are on. The block shows timing, the Story plan call, Narrator, Check decision, and Records status, with prompt characters, prompt token budgets, prompt cuts, and provider prompt tokens shown separately for each available model. Each call shows raw model output in a collapsed section. The block never shows pre-rolled dice. GM notes on the story campaign show its Pitch history row.
6. `backup`: the browser exports a format 14 backup, refuses a format 13 backup and a format 4 backup from 0.3.0-beta.2 with the older-version message, imports the valid backup through Campaigns, checks the remapped campaign, world time, pitch history, character traits, the cleared Planning connection, and the missing connection state, and plays one Act with Check decision, Narrator, and Records calls.
7. `beta9`: a scripted Records reply sets a promise due time and NPC `knows` entries. The World tab shows the Due line. People shows both knows lists with GM notes on. No-model corrections change the due day and part and the `npc:1` knows list with no provider call. After a reload, the World tab shows the corrected Due line and People shows the corrected knows list.
8. `finite_story`: a scripted two-chapter story runs to its story end. The chapter Replan opens chapter 2. The chapter cards mark chapter 2 as the story end. The World tab shows the story-end line. Play shows **Story complete** and the new-story prompt. The next act runs the Story Plan with the `story` call, a `new_story` direction, and a fresh main thread. The story counters move to story 2 at chapter 3. The old quest stays active. The unreferenced resolved pressure is removed, and the new story pressure is created. The World tab shows `Story 2 · Chapter 1 of 2`.
9. `responsive`: one Play screen runs at 390 CSS px and at 200% host text size. It checks overflow, labels, removed Try controls, keyboard fill from collapsed Ideas, and keyboard operation.
10. `secrets_scan`: the final scan checks the platform evidence directory and repository files for the per-run credentials and the scripted provider key.

The script writes `platform-results.json`, `platform-summary.md`, and PNG screenshots to the evidence directory. The results file contains the Engine commit, version, Capability API, Tavola version, artifact hashes and sizes, step results and timings, cleanup results, and the secrets scan result. It does not contain credentials, prompt text, or model prose.

### Evidence location

The evidence directory defaults to `<work>/evidence` in the platform work directory. Set `TAVOLA_PLATFORM_EVIDENCE_DIR` to write the results and screenshots to another directory.

The flow modules are `scripts/platform/flows/install.mjs`, `setup.mjs`, `story.mjs`, `history.mjs`, `backup.mjs`, `due-knows.mjs`, `story-end.mjs`, `responsive.mjs`, and `shared.mjs`. The runner is `scripts/platform/run-platform.mjs`. `scripts/platform/support.mjs` holds the certificate, catalog, proxy, Engine process, and API helpers. `scripts/platform/browser-proof.mjs` holds the Playwright helpers. `scripts/platform/scripted-provider.mjs` is the deterministic loopback OpenAI-compatible provider.

The runner gives the isolated Engine a port from the registered range, so no local outbound socket takes it during the Engine start. It waits for the health route and fails fast with the Engine log tail when the Engine exits first.

### Environment overrides

| Variable                          | Required | Default                                     | Effect                                                                         |
| --------------------------------- | -------- | ------------------------------------------- | ------------------------------------------------------------------------------ |
| `TAVOLA_ENGINE_DIR`               | yes      | none                                        | Path to the built Engine checkout at the pinned commit.                        |
| `TAVOLA_PLATFORM_WORK_DIR`        | no       | `<temp>/tavola-platform-<timestamp>`        | Fresh work directory for the Engine data directory, certificates, and logs.    |
| `TAVOLA_PLATFORM_EVIDENCE_DIR`    | no       | `<work>/evidence`                           | Directory for `platform-results.json`, `platform-summary.md`, and screenshots. |
| `TAVOLA_PLATFORM_BROWSER_CHANNEL` | no       | tries Chrome then Edge                      | Installed browser channel or path to a browser executable.                     |
| `OPENSSL_PATH`                    | no       | Git for Windows path or `openssl` on `PATH` | OpenSSL binary for the test certificate authority.                             |

### Why the proof uses a test CA and an environment proxy

The Engine refuses catalog and artifact hosts that resolve to loopback, private, link-local, or CGNAT addresses. It also refuses a hostname that resolves to no address. This blocks a catalog served from a local address.

The script keeps TLS verification enabled. It removes `NODE_TLS_REJECT_UNAUTHORIZED` and TLS-weakening `NODE_OPTIONS` flags from the isolated Engine environment. It audits the environment before it starts the Engine and records the result. It deletes the test CA private key after it signs the server certificate. It does these steps:

1. It generates a throwaway test CA and a server certificate for `example.com` with OpenSSL. It passes the CA to the isolated Engine through `NODE_EXTRA_CA_CERTS`.
2. It serves the built catalog and ZIP from a local Node HTTPS server.
3. It starts a local HTTP CONNECT proxy. The proxy sends `example.com:443` to the local HTTPS server. It tunnels all other hosts to their real destinations.
4. It starts the Engine with `NODE_USE_ENV_PROXY=1`, `HTTPS_PROXY` set to the local proxy, and `NO_PROXY` set for loopback. `example.com` resolves to public addresses, so the Engine accepts the host before it hands the connection to the proxy.

The proxy and test certificate exist only for the proof. For a real installation, use a public HTTPS host. Unset `MARINARA_AGENT_CATALOG_URL` and restart Marinara Engine to return to the official catalog.

## Package baseline

- Package id: `tavola`
- Package version: `0.3.0-beta.10`
- Manifest schema version: 2
- Capability API: 1.341
- Engine range: `2.5.3` to below `4.0.0`
- Built against: Marinara Engine `2.5.3`, commit `c5a55b0e430a8a80b68fce284edc54a90cfdc7ac`
- Home slot: `home-browser-tab`, element `marinara-capability-tavola`

The Capability API minor is one constant in `src/manifest-meta.mjs`.

## Capability API requirement

Tavola requires Capability API 1.341 or newer. This value covers the host interfaces that Tavola uses:

- `api.runtime.logger` (1.1) and `api.runtime.persistence.documents` (1.4).
- The language model facade, with `resolveForRequest` and `fitContext`, and `api.registerPrivilegedRoutes` (1.6).
- Language model usage fields arrived in Capability API 1.6. The 1.341 minimum is newer than 1.6, so every supported Engine has these fields.
- The `home-browser-tab` slot and the `homeBrowserTab` contribution with `iconPaths` (1.8).
- The client host module namespace `__MARINARA_HOST__` for `react`, `react/jsx-runtime`, and `react-dom/client` (1.341).

The client checks `capabilityProps.ui.pickConnection` before it uses the shared connection picker. An Engine without this method shows a message that the picker needs a newer Engine. Tavola does not use the host character or persona pickers.

## Public rules

- Do not edit generated `dist` or `release` files by hand. Use the build or release commands.
- Build and release tests must use `--out` with temporary directories.
- Do not import Engine source paths. Use the host facades and local structural types in `src/server/host-types.ts`.
- Keep generated output deterministic for the same source and options.
- Keep the catalog base URL on HTTPS.
- Do not put private documentation, credentials, private paths, private addresses, or Engine data in public files.
- Do not add a router, state library, or component catalog to the client.
