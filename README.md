# Tavola

Tavola is a package for Marinara Engine. It adds a Home tab for model-led tabletop campaigns.

This repository contains the package source, build scripts, and tests. The build writes the manifest, the server bundle, the client bundle, the versioned ZIP, and the catalog file.

## Current scope

Tavola is in Milestone 1, the platform proof. The Home tab provides:

- a campaign list, a new campaign form, and an editable campaign view.
- revision-checked saves with a visible conflict notice.
- Narrator connection selection through the Engine connection picker.
- one model probe that shows validated beats, recap, choices, changes, and metrics.

The probe makes no campaign changes. It is a proof and not a durable turn record. The UI keeps the active campaign ID, the typed probe action, and each active probe job ID in session storage. A reload restores the open campaign. Polling stops while the page is hidden, resumes when the page becomes visible, and retries transient errors with bounded backoff. Real-device validation of a phone sleep and a reload is pending and not covered by `npm run test:platform`.

The probe start route accepts an optional `mode`: `opening` (the default) or `turn`. The opening mode uses an empty world. The turn mode includes a fixed in-memory proof scene in the prompt and validates references to its short record IDs. The proof scene has two NPCs, one active quest, one pressure, two facts, and a scene. It is not stored in campaign documents. Pressure creation is valid only in opening mode.

The response contract refers to existing records by their short IDs, to records created in the same response with `new:npc:0`, `new:quest:0`, or `new:pressure:0`, and to the player with the token `player` in a fact `about` value or in scene `present`. Unknown fields are rejected, and the prompt lists the exact allowed fields for each operation.

Maps, travel, tactical combat, quests, dice rolls, branching, and the full turn engine are not part of this milestone.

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
npm run release:prepare -- --tag v0.1.0
npm run evaluate:model -- --connection <connection-id> --count 20
npm run evaluate:rescore -- <evaluation-report.json>
```

- `npm run check` runs Prettier check, TypeScript strict check, and the source boundary check.
- `npm test` runs the pure core tests, the client logic tests, and the build output tests. It uses no network and no Engine. The build tests write to temporary directories and do not change `dist` or `release`.
- `npm run build` creates `dist/package`, `dist/tavola-<version>.zip`, and `dist/catalog.json`.
- `npm run catalog` writes `dist/catalog.json` again from the existing build output.
- `npm run test:host` runs the server routes against a fake host facade. It covers revision checks, validation, probe jobs, cancellation, and a scripted language model.
- `npm run test:platform` runs the stock-Engine HTTPS-catalog installation and persistence proof. See "Stock-Engine platform proof" below.
- `npm run release:prepare` writes the GitHub Release ZIP, catalog file, and checksums to `release`. See "Release preparation" below.
- `npm run evaluate:model` runs the scripted model evaluation against a running Engine with Tavola installed. See "Model evaluation" below.
- `npm run evaluate:rescore` derives the new metric fields and summary from a saved raw-v1 evaluation report without new model calls. It writes the report and summary in place.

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

The mirrored catalog is a snapshot. Official package updates appear in it only after the catalog branch is regenerated. To refresh the snapshot, run `npm run release:prepare -- --tag v0.1.0 --mirror <official catalog URL>`, publish the new `release/catalog.json` to the catalog branch, and wait for the raw cache window. To restore the official catalog in an Engine, remove `MARINARA_AGENT_CATALOG_URL` and restart the Engine.

Set the build output directory with `--out <dir>` or `TAVOLA_BUILD_OUT`. The default is `dist`. The build tests use this option with temporary directories. The build refuses a non-empty output directory that has no staging marker from an earlier build. The default `dist` directory is the only output directory inside the repository that the build accepts. The build tests use temporary directories and do not change `dist` or `release`.

```powershell
npm run build -- --out C:\temp\tavola-build
```

Set the catalog provenance URL with `--catalog-url`. It accepts an `https://` URL only. When omitted, the provenance URL is `<base-url>/catalog.json`.

```powershell
npm run build -- --base-url https://github.com/owner/repo/releases/download/v0.1.0 --catalog-url https://raw.githubusercontent.com/owner/repo/catalog/catalog.json
```

The build output is deterministic. The same source and options give byte-identical files and hashes.

## Release preparation

`npm run release:prepare` builds the release assets for a public GitHub Release and a raw GitHub catalog branch.

```powershell
npm run release:prepare -- --tag v0.1.0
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

A GitHub Release asset URL cannot serve `catalog.json` because GitHub sends `application/octet-stream`. Publish `catalog.json` on the raw catalog branch and keep the ZIP on the GitHub Release. The README section "GitHub Release URLs" gives the Engine rules.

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

The custom catalog replaces the official catalog while the variable is set. To return to the official catalog, remove `MARINARA_AGENT_CATALOG_URL` and restart Marinara Engine. For Engine 2.5.3 the official catalog URL is `https://raw.githubusercontent.com/Pasta-Devs/Marinara-Agents/main/catalog/v2/catalog.json`.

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

The script creates a fresh work directory under the OS temporary directory, builds Tavola into fresh directories under that work directory, starts the isolated Engine with a fresh `DATA_DIR`, and stops all processes when the run ends. It does not change the working tree `dist` directory. It fails when any step fails, when the Engine checkout status changes, when the cleanup checks fail, or when a secret scan finds a per-run credential or model key in the platform evidence directory or in repository files.

The script records these steps with timings in `platform-results.json`:

1. The custom catalog lists Tavola with the built artifact URL and hash. Every mirrored official entry equals the official source entry.
2. Tavola installs through the Engine install API, asks for a restart, becomes active and ready, serves its client bundle, and opens its privileged routes.
3. A real browser opens Home, dismisses the first-run tutorial, selects the Tavola tab, creates two campaigns, and saves an edit. Each screenshot scrolls its target into view and checks that the Tavola host and target are visible and not covered.
4. A stale UI save shows the conflict notice and keeps the newer campaign data.
5. A full page reload restores the campaign detail view and keeps the campaigns and revisions. An Engine restart also keeps the campaigns and revisions in the API and in the UI.
6. A same-host non-loopback access check uses this machine's LAN address, not a separate remote device. An unsigned request gets an access response with no campaign data. A browser signed in through `/login` from the same LAN address gets the campaigns.
7. One small official package installs an older version from a historical official catalog, then updates to the current mirror with the same catalog URL. The step checks `updates/pending`, applies the update through the install API, and checks that an older catalog entry is not offered as a downgrade. The historical catalog URL comes from `TAVOLA_PLATFORM_OFFICIAL_HISTORY_CATALOG_URL`.
8. Uninstall removes the Tavola routes and keeps the Campaign documents. Reinstall and restart restore access to the same campaigns and revisions.
9. Optional model probe. See "Optional model probe" below.
10. A GitHub Release URL check covers the catalog URL, the ZIP URL, redirect rules, content types, size caps, and derived sidecar URLs. See "GitHub Release URLs" below.
11. A release asset interception check serves the release-prepared catalog and ZIP at the exact planned GitHub URLs, including a 302 to a local release-assets host path with `application/octet-stream`. It forwards `TAVOLA_RELEASE_OWNER`, `TAVOLA_RELEASE_REPO`, and `TAVOLA_RELEASE_BRANCH` when set. This is an interception proof only. The post-publication check against the real GitHub URLs stays pending until publication.
12. A secret scan of the platform evidence directory and repository files checks for the per-run Basic Auth credentials and the model key.

The script writes `platform-results.json`, `platform-summary.md`, and PNG screenshots to the evidence directory. The results file contains the Engine commit, version, Capability API, Tavola version, archive sha256, platform-built ZIP sha256, the working tree `dist` hash check, step results and timings, the installed official package id and version, and model identifiers when the model probe runs. It does not contain credentials, prompt text, or model prose.

### Environment overrides

| Variable                                       | Required | Default                                     | Effect                                                                                                                |
| ---------------------------------------------- | -------- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `TAVOLA_ENGINE_DIR`                            | yes      | none                                        | Path to the built Engine checkout at the pinned commit.                                                               |
| `TAVOLA_PLATFORM_WORK_DIR`                     | no       | `<temp>/tavola-platform-<timestamp>`        | Fresh work directory for the Engine data directory, certificates, logs, and mirror file.                              |
| `TAVOLA_PLATFORM_EVIDENCE_DIR`                 | no       | `<work>/evidence`                           | Directory for `platform-results.json`, `platform-summary.md`, and screenshots.                                        |
| `TAVOLA_PLATFORM_BROWSER_CHANNEL`              | no       | tries `chrome` then `msedge`                | Installed browser channel or path to a browser executable.                                                            |
| `TAVOLA_PLATFORM_OFFICIAL_PACKAGE`             | no       | `3d-avatars`                                | Official package id for the mirrored update check.                                                                    |
| `TAVOLA_PLATFORM_OFFICIAL_HISTORY_CATALOG_URL` | no       | Pinned official catalog commit `7ccb3747`   | Historical official catalog URL for the update check.                                                                 |
| `TAVOLA_PLATFORM_MODEL_BASE_URL`               | no       | none                                        | Base URL for the optional saved Connection.                                                                           |
| `TAVOLA_PLATFORM_MODEL_API_KEY`                | no       | none                                        | API key for the optional saved Connection. The script never writes it to evidence or logs.                            |
| `TAVOLA_PLATFORM_MODEL_NAME`                   | no       | first model from `/models`                  | Public model name for the optional saved Connection.                                                                  |
| `TAVOLA_PLATFORM_MODEL_TIMEOUT_MS`             | no       | `600000`                                    | Maximum wait for the optional probe job. Two calls at the output cap can take several minutes on slower local models. |
| `OPENSSL_PATH`                                 | no       | Git for Windows path or `openssl` on `PATH` | OpenSSL binary for the test certificate authority.                                                                    |

### Why the proof uses a test CA and an environment proxy

The Engine refuses catalog and artifact hosts that resolve to loopback, private, link-local, or CGNAT addresses. It also refuses a hostname that resolves to no address. This blocks a catalog served from a local address.

The script keeps TLS verification enabled. It removes `NODE_TLS_REJECT_UNAUTHORIZED` and TLS-weakening `NODE_OPTIONS` flags from the isolated Engine environment. It audits the environment before it starts the Engine and records the result. It deletes the test CA private key after it signs the server certificate. It does these steps:

1. It generates a throwaway test CA and a server certificate for `example.com` with OpenSSL. It passes the CA to the isolated Engine through `NODE_EXTRA_CA_CERTS`.
2. It serves the built catalog and ZIP from a local Node HTTPS server.
3. It starts a local HTTP CONNECT proxy. The proxy sends `example.com:443` to the local HTTPS server. It tunnels all other hosts to their real destinations, so mirrored official artifacts come from their real upstream URLs.
4. It starts the Engine with `NODE_USE_ENV_PROXY=1`, `HTTPS_PROXY` set to the local proxy, and `NO_PROXY` set for loopback and the optional model host. `example.com` resolves to public addresses, so the Engine accepts the host before it hands the connection to the proxy.

The proxy and test certificate exist only for the proof. For a real installation, use a public HTTPS host. Unset `MARINARA_AGENT_CATALOG_URL` and restart Marinara Engine to return to the official catalog.

### Same-host non-loopback access check in the proof

The isolated Engine binds to `0.0.0.0` and uses Basic Auth with random per-run credentials. The script generates the credentials in memory, passes them to the isolated Engine process only, and removes them from the captured log. It does not set an admin secret. The script sends one unsigned request and one signed-in browser request to this machine's LAN address on the same host. This check does not use a separate remote device. A real physical-device model probe through the owner's remote path is pending and not run by `npm run test:platform`. Findings from the final proof run are in `platform-summary.md`.

### Optional model probe

When `TAVOLA_PLATFORM_MODEL_BASE_URL` and `TAVOLA_PLATFORM_MODEL_API_KEY` are set, the script creates a saved OpenAI-compatible Connection through the Engine Connections API. If `TAVOLA_PLATFORM_MODEL_NAME` is unset, the script reads the first model ID from `/models`. The script sets `PROVIDER_LOCAL_URLS_ENABLED=true` in the isolated Engine environment when the optional model probe runs. It selects the Connection through the Tavola host picker, sends one probe from the UI, and saves a screenshot. A probe can make a first pass and one repair call. Each call can use up to the 8192-token output cap, so a probe can take several minutes on slower local models. The script waits for `TAVOLA_PLATFORM_MODEL_TIMEOUT_MS` (default 600000 ms). On timeout, the script cancels the job through the cancel route and records the elapsed time, the last job status, and the last metrics. Step 9 passes only when the job status is `succeeded`, the result has at least one validated beat, the UI shows validated beats, and the campaign revision and data are identical before and after the probe. A bounded model error fails step 9. The step also sends one probe with a missing connection and requires the bounded `connection_unavailable` or `connection_missing` error. That check makes no model call. The results file keeps metrics and counts only.

### Capacity, output limits, and provider gaps

The probe requests `maxTokens` 8192, or the model's lower `maxOutputTokens` when the model reports one. A Connection whose context window cannot hold the prompt and output cap fails with `capacity`. The Engine merges saved Connection parameters before the provider call (`resolveCapabilityChatOptions`). A saved Connection can raise max tokens above Tavola's request when its own switched-on Max Tokens setting is larger. A saved reasoning setting can also add thinking headroom. The language model facade does not return the final sent max tokens, so `outputLimit` in metrics is Tavola's requested cap and can be lower than the value the provider receives.

Known provider gap: the Engine Gemini provider throws when Gemini stops with `MAX_TOKENS` and returns no content. The connection facade exposes only an error message, not a finish reason. Tavola therefore reports this case as `provider_error`, not `capacity`, and it does not match the message text. When a provider reports a refusal-like finish reason, such as `content_filter`, `refusal`, or `SAFETY`, Tavola fails the probe with `provider_declined` and does not attempt a repair.

### GitHub Release URLs

At the pinned Engine commit, a catalog URL on GitHub Releases is refused. Releases redirect to `release-assets.githubusercontent.com`, which sends `Content-Type: application/octet-stream`. The catalog reader accepts only `application/json`, `text/plain`, or a missing `Content-Type`.

A package ZIP on GitHub Releases is accepted. The artifact download follows HTTPS redirects up to the Engine limit, accepts `application/octet-stream`, and enforces the response size cap. The catalog URL does not rewrite artifact URLs for a host outside the official raw host.

Use `raw.githubusercontent.com` for `catalog.json` on a branch, tag, or commit. That host sends `text/plain` without a redirect. Keep the ZIP on the GitHub Release. The `notes.json`, `store.json`, and `docs.json` sidecars are optional. The script records the source lines for these rules in `platform-results.json`. The harness computes `documentationSidecarUrl` and `isOfficialCatalogUrl` locally from the Engine source rules. The Engine does not return these two values. The results file records them under `localDerivation`.

## Model evaluation

`npm run evaluate:model` drives a running Engine with Tavola installed. It uses the public Tavola package routes only. It does not call the model directly.

```powershell
npm run evaluate:model -- --connection <connection-id> --count 20
```

The command creates one campaign with the title `Tavola evaluation <timestamp>` and sets its Narrator connection to the given connection ID. With `--campaign <id>`, it reuses that campaign and sets the same connection. It runs the scripted prompts in order. Each prompt starts a probe job, and the command polls the job each second.

### Options

| Option                   | Default                 | Effect                                                                                                                        |
| ------------------------ | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `--connection <id>`      | required                | Saved Narrator connection ID.                                                                                                 |
| `--count <n>`            | `20`                    | Number of scripted prompts to run. The maximum is 20.                                                                         |
| `--engine-url <url>`     | `http://127.0.0.1:7860` | Engine base URL. The environment value `TAVOLA_ENGINE_URL` sets the default.                                                  |
| `--out <dir>`            | `./reports`             | Directory for `evaluation-report.json` and `evaluation-summary.md`. The environment value `TAVOLA_EVAL_OUT` sets the default. |
| `--campaign <id>`        | none                    | Reuse an existing campaign.                                                                                                   |
| `--reasoning-effort <v>` | unset                   | `none`, `low`, `medium`, or `high`. Sent with each probe start request.                                                       |
| `--label <text>`         | none                    | Non-secret note stored in the report header.                                                                                  |
| `--probe-timeout <sec>`  | `300`                   | Maximum wait for one probe. After this time, the command cancels the job and records a timeout.                               |
| `--allow-insecure-http`  | off                     | Allow Basic credentials over a non-loopback `http://` Engine URL.                                                             |
| `--help`                 | none                    | Show usage.                                                                                                                   |

The Engine default port is `7860`.

### Access

Loopback Engine URLs need no credentials. For a non-loopback Engine, set `TAVOLA_ENGINE_USERNAME` and `TAVOLA_ENGINE_PASSWORD` in the environment. The command sends them as HTTP Basic Auth and sends the Engine CSRF header `x-marinara-csrf: 1`. It never prints, logs, or stores the credentials. The Engine URL must not contain credentials, a query, a fragment, or a path. The command refuses to send Basic credentials to a non-loopback `http://` URL unless `--allow-insecure-http` is given. Use `https://` for a non-loopback Engine.

### Report content

`evaluation-report.json` contains these fields:

- Header: timestamp, Engine version and commit when `/api/health` returns them, Tavola version, campaign ID, connection ID, model public name, provider implementation name, label, reasoning effort, requested count, completed count, and rescore metadata when the report was rescored.
- Per prompt: prompt ID, category, mode, status, error code, latency, finish reason, prompt, output, and reasoning tokens, `reasoningTokenSource`, context limit, output limit, unknown context limit flag, `jsonParsedFirstPass`, `schemaValidFirstPass`, `strictCompliantFirstPass`, repair attempted, repair succeeded, `finalUsable`, `strictCompliantFinal`, `semanticViolationCount`, `rejectedItemCount`, `rejectedItemCountByKind`, `droppedFieldCount`, bounded semantic error entries as `path`, `code`, `refShape`, `effect`, and `itemKind`, capacity failure flag, and counts for beats by kind, choices, change operations by kind, scene presence, and check presence.
- Aggregate: status counts, rates and counts for `jsonParsedFirstPass`, `schemaValidFirstPass`, `strictCompliantFirstPass`, `finalUsable`, and `strictCompliantFinal`, repair attempts and successes, responses with semantic violations and total semantic violations, rejected items total and by kind, dropped fields, top semantic violation codes, semantic violations by path, `refShape`, effect, and `itemKind`, capacity failures, format failures, provider errors, timeouts, latency minimum, median, p90, and maximum, reasoning token source counts, and prompt, output, and reasoning token statistics.

The metric names have these meanings:

- `jsonParsedFirstPass`: the first response parsed as a JSON object.
- `schemaValidFirstPass`: the first response passed structural schema validation. This replaces the old `firstPassCompliant` name.
- `strictCompliantFirstPass`: the first response parsed, was schema valid, and had zero semantic violations.
- `finalUsable`: a validated response was returned.
- `strictCompliantFinal`: the returned response had zero semantic violations.

The report keeps `null` for the first-pass booleans when no first completion was received, such as a timeout, a cancel, or an early provider error. The summary counts these values as unavailable and leaves them out of the denominator.

`provider_declined` failures are counted with provider errors. A response with every beat rejected by semantic validation fails with `semantic_invalid`, and `finalUsable` is false.

A response with semantic violations is not strict compliant. Each semantic entry carries an `effect` from the core semantic effect table. `item_rejected` with an `itemKind` means that item is absent from the returned response. `field_dropped` means the field is absent while the containing item remains. `response_failed` means the response failed. `diagnostic_only` records an issue without a returned value change. The `refShape` value classifies the shape of an offending reference value only. It is one of `new_ref_in_range`, `new_ref_out_of_range`, `fixture_id`, `id_like_unknown`, `player_keyword`, `name_like`, `empty`, or `other`. The report never stores the value.

`reasoningTokenSource` is `facade_usage` when the host usage reports reasoning tokens, else `unavailable`. When it is `unavailable`, the summary states that reasoning tokens are not reported through the host facade and that output tokens include reasoning when the provider counts it. Per-prompt rows show `unavail.` for a missing reasoning token count.

The Markdown summary contains the same aggregate data, a metric legend, a semantic violations table by path, `refShape`, effect, and `itemKind`, compact per-prompt rows, and the previous report aggregate when it overwrote an earlier report. A rescored report states that it was rescored from raw-v1 without new model calls.

`evaluate:rescore` reads an older raw-v1 report and derives the new fields from its recorded per-probe values with the core effect table. It marks values as derived or unavailable when the old data cannot provide them. For example, an old report did not record a separate JSON parse flag, so `jsonParsedFirstPass` is unavailable when old `firstPassCompliant` was false.

The report omits prompt text, model prose, credentials, Engine base URLs, and headers.

The command exits with code 0 when all requested probes finish and the report is written. Model failures and semantic violations are report data, not CLI failures. Setup failures exit with a non-zero code. These failures include an unreachable Engine, an access refusal, a missing connection, and an invalid campaign. Ctrl+C cancels the active job and exits with code 130.

## Package baseline

- Package id: `tavola`
- Manifest schema version: 2
- Capability API: 1.341
- Engine range: `2.5.3` to below `4.0.0`
- Built against: Marinara Engine `2.5.3`, commit `c5a55b0e430a8a80b68fce284edc54a90cfdc7ac`
- Home slot: `home-browser-tab`, element `marinara-capability-tavola`

The Capability API minor is one constant in `src/manifest-meta.mjs`.

## Capability API requirement

Tavola requires Capability API 1.341 or newer. This value is the lowest minor that supports every host interface that Milestone 1 uses:

- `api.runtime.logger` (1.1) and `api.runtime.persistence.documents` (1.4).
- The language model facade, with `resolveForRequest` and `fitContext`, and `api.registerPrivilegedRoutes` (1.6).
- The optional `reasoningEffort` completion option and usage fields arrived in Capability API 1.6. The 1.341 minimum is newer than 1.6, so every supported Engine has these fields. The Engine forwards `reasoningEffort` when the connection and model support it.
- The `home-browser-tab` slot and the `homeBrowserTab` contribution with `iconPaths` (1.8).
- The client host module namespace `__MARINARA_HOST__` for `react`, `react/jsx-runtime`, and `react-dom/client` (1.341).

The client checks `capabilityProps.ui.pickConnection` before it uses the shared connection picker. An Engine without this method shows a message that the picker needs a newer Engine. The Milestone 1 client does not use the host character or persona pickers from 1.848. A later release raises the Capability API minor when it adopts those pickers.
