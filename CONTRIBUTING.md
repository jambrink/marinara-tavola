# Contributing to Tavola

This file describes development, verification, release preparation, and model evaluation for Tavola.

For installation and play instructions, see [README.md](README.md).

The repository contains the package source, build scripts, and tests. The build writes the manifest, the server bundle, the client bundle, the versioned ZIP, and the catalog file.

## Current scope

Tavola 0.2.1 is the Milestone 3 Checkpoint 1 release. It keeps the complete campaign loop and adds hidden GM state, a new check panel, setup help, and waiting text. The Home tab provides:

- a campaign list with an honest state label, the latest recap, the last activity time, and Resume setup or Continue. The states are Draft, Active, Turn in progress, Stored data is not valid, and Newer version, read only. It also has an Import campaign form with a native JSON file input, local size and JSON checks, bounded errors, and a message that the imported campaign needs a Narrator connection.
- a campaign setup screen for a new or draft campaign. It shows all text fields, the Engine connection picker, revision-checked saves with a visible conflict notice, and Start campaign. Each field has one line of help. Most fields have a collapsed Example, and the content field uses placeholder text for its example. The field labels are Campaign title, Premise, Tone, Writing directions (optional), Character name, Character description, and Content ratings / boundaries. A field shows "n / max" above 80% of its limit. A field over its limit shows an error and blocks Save and Start. The screen never truncates text. Setup shows the Narrator model name and the Records line.
- a Play screen. It shows the stored beats of the head Turn in order, the action text for act turns, the recap, persistent notices, and choices as buttons. A choice button fills the composer for review and does not send. The composer sends Say, Do, and Try actions. A correction turn shows Records corrected, the recap, no beats, and the server summary when it sends one. A head Turn with a pending check shows the panel "The GM calls for a roll", "Your action" from the offering Turn, the tier when the offer has one, the stake, and one row per band with the labels Success, Success, but…, and Miss, whole percentages, and the cost or miss text. The panel shows Roll and Back off. It blocks ordinary actions until the player resolves the check. A Roll turn shows the revealed dice, total, and band with the new labels. A Back off turn shows withdrawal narration without dice or band. Normal Play views show no world move line, triggered consequence, pressure clock, or cause log. The screen shows "Writing the story…", real elapsed time, the Narrator model name, and the 20 s and 90 s waiting hints. The 90 s hint names Cancel only while Cancel is shown. Cancel shows while the job runs, and Finishing shows while the job commits. Failure, cancel, and interruption keep the composer text and offer Retry with a fresh request ID.
- a Campaign view with Play, People, Quests, World, and Facts tabs. People, Quests, World, and Facts show the public head Turn snapshot. The World tab shows the scene. A GM notes toggle replaces Show plans. It is off by default and stays on for the session per campaign. With GM notes on, the World tab shows pressures with clocks and plans, pending move text, the head move, the cause log, carried events, and pending check thresholds and linked pressure. People shows NPC want and next action. Quest Linked pressure fields and the pressure correction section render only while GM notes are on. With GM notes off, the World tab shows "Turn on GM notes to correct pressures." Each record has a Correct disclosure with native fields, an explicit Save correction button, and no model call. A head conflict marks the draft stale and requires the user to re-open Correct for the new head.
- a History tab with the current path, one selected Turn, versions of the selected Turn, Regenerate, Previous version, Branch from here, other branches, and save points. It sends `?gm=1` for the selected Turn only while GM notes are on and shows the returned GM block then. Regenerate opens a confirmation panel and starts a new version of the target Turn from its parent. It copies the stored check offer, hidden result, world move outcome, and clock effect. A different model check or moveAck becomes an ignore notice. Previous version moves the head to another version of the head Turn. Branch from here and save-point load are Progress-only head moves. Save points can be added, loaded, renamed, and removed. Add, rename, and remove check the Campaign revision. Regenerate refuses a Turn whose check was revealed on any branch. Old branches stay indexed. History shows a bounded list of old branch tips and says when more are hidden.
- a Settings tab with revision-checked Campaign field editing for all seven text fields, the host Connection picker, the Narrator model name and Records line, Save fields, Save connection, Discard actions, and Export backup. The field labels, help, examples, limit counter, and over-limit error match setup. Save fields sends only changed text fields. Save connection sends only a changed `narratorConnectionId`. On a conflict either save refreshes the campaign and revision, keeps the local field text and pending connection selection, shows the current saved values, and shows a conflict notice. Saving again uses the new revision. Pending field text and connection selection stay in Play across tab switches until a successful save or Discard. Export downloads `tavola-<slug>-<yyyy-mm-dd>.json`. A campaign with no Narrator connection shows a Play notice, an Open Settings button, and disabled model actions.

The client creates an opening, act, Roll, Back off, or Regenerate request ID before the POST and stores it with the job ID in session storage. A reload rejoins a live job or replays the same request ID. The stored request ID is discarded after a terminal result. The composer text and correction drafts stay in session storage per campaign. Polling stops while the page is hidden, resumes when the page becomes visible, and retries transient errors with bounded backoff.

The Model proof panel is removed from normal Play. The probe routes remain for `npm run evaluate:model`. The probe start route accepts an optional `mode`: `opening` (the default) or `turn`. The opening mode uses an empty world. The turn mode includes a fixed in-memory proof scene in the prompt and validates references to its short record IDs. The proof scene has two NPCs, one active quest, one pressure, two facts, and a scene. It is not stored in campaign documents. Pressure creation is valid only in opening mode.

The response contract refers to existing records by their short IDs, to records created in the same response with `new:npc:0`, `new:quest:0`, or `new:pressure:0`, and to the player with the token `player` in a fact `about` value or in scene `present`. Unknown non-protected fields are dropped with a notice, and an operation that tries to set a protected field is rejected. The prompt lists the exact allowed fields for each operation.

The turn routes accept Say, Do, and Try actions. Try needs one valid top-level check. If a response has no valid check, the server makes one repair call. A second failure commits no Turn. While a head Turn has a pending check, Say, Do, and Try return 409 `check_pending`. The Roll route (`POST /campaigns/:id/roll`) reveals the stored result once. The Back off route (`POST /campaigns/:id/back-off`) clears the check without revealing the result. Public Turn and snapshot views show the public check view with a tier when the offer has one, stake, cost and miss text, and whole percentages. They do not show the check mechanics, linked pressure, stored dice, total, or band before Roll.

The Play screen shows dice and Roll or Back off results for the current head Turn. The History routes expose `GET /campaigns/:id/history`, `POST /campaigns/:id/regenerate`, `POST /campaigns/:id/head`, and the save-point routes. Regenerate returns a 202 job or a 200 committed replay with the Turn ID. Head move mode is `version`, `branch`, or `save_point`. Save points use `POST /campaigns/:id/save-points`, `PATCH /campaigns/:id/save-points/:savePointId`, and `POST /campaigns/:id/save-points/:savePointId/remove`. Backup export uses `GET /campaigns/:id/backup`. Hidden import uses `POST /campaigns/import` with a 128 MiB body limit. Backup format is 2 and import accepts format 1 and format 2. The backup file keeps hidden GM state such as pressures, plans, pre-rolled checks, dice, and world moves and contains no credentials. Campaign schema is 3. The connections route `GET /connections/:connectionId` returns the model name and availability. It returns unavailable for unknown and reserved Engine IDs. The plans route returns the head GM notes. Normal routes hide GM state, and `GET /campaigns/:id/turns/:turnId?gm=1` returns the per-Turn GM block. Interrupted-import cleanup faults and write-boundary failures are covered by host tests. Maps, travel, tactical combat, and display settings are not part of this release. Try actions and beat display remain until 0.3.0.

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
npm run release:prepare -- --tag v0.2.1
npm run evaluate:model -- --connection <connection-id> --count 20
npm run evaluate:rescore -- <evaluation-report.json>
```

- `npm run check` runs Prettier check, TypeScript strict check, and the source boundary check.
- `npm test` runs the pure core tests, the client logic tests, and the build output tests. It uses no network and no Engine. The build tests write to temporary directories and do not change `dist` or `release`.
- `npm run build` creates `dist/package`, `dist/tavola-<version>.zip`, and `dist/catalog.json`.
- `npm run catalog` writes `dist/catalog.json` again from the existing build output.
- `npm run test:host` runs the server routes against a fake host facade. It covers revision checks, validation, probe jobs, cancellation, and a scripted language model. The growth test writes its measurements to the file given by `TAVOLA_GROWTH_OUT`. It writes the growth fixture backup to the file given by `TAVOLA_GROWTH_BACKUP_OUT`. It writes no files when these variables are unset. These output paths must be outside the repository. The test refuses a path inside the repository by lexical path and by the real path of the nearest existing ancestor.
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

The mirrored catalog is a snapshot. Official package updates appear in it only after the catalog branch is regenerated. To refresh the snapshot, run `npm run release:prepare -- --tag v0.2.1 --mirror <official catalog URL>`, publish the new `release/catalog.json` to the catalog branch, and wait for the raw cache window. To restore the official catalog in an Engine, remove `MARINARA_AGENT_CATALOG_URL` and restart the Engine.

Set the build output directory with `--out <dir>` or `TAVOLA_BUILD_OUT`. The default is `dist`. The build tests use this option with temporary directories. The build refuses a non-empty output directory that has no staging marker from an earlier build. The default `dist` directory is the only output directory inside the repository that the build accepts. The build tests use temporary directories and do not change `dist` or `release`.

```powershell
npm run build -- --out C:\temp\tavola-build
```

Set the catalog provenance URL with `--catalog-url`. It accepts an `https://` URL only. When omitted, the provenance URL is `<base-url>/catalog.json`.

```powershell
npm run build -- --base-url https://github.com/owner/repo/releases/download/v0.2.1 --catalog-url https://raw.githubusercontent.com/owner/repo/catalog/catalog.json
```

The build output is deterministic. The same source and options give byte-identical files and hashes.

## Release preparation

`npm run release:prepare` builds the release assets for a public GitHub Release and a raw GitHub catalog branch.

```powershell
npm run release:prepare -- --tag v0.2.1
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

A GitHub Release asset URL cannot serve `catalog.json` because GitHub sends `application/octet-stream`. Publish `catalog.json` on the raw catalog branch and keep the ZIP on the GitHub Release. The section "GitHub Release URLs" gives the Engine rules.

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

The script creates a fresh work directory under the OS temporary directory, builds Tavola into fresh directories under that work directory, starts the isolated Engine with a fresh `DATA_DIR`, and stops all processes when the run ends. It does not change the working tree `dist` directory. It fails when any step fails, when the Engine checkout status changes, when the cleanup checks fail, or when a secret scan finds a per-run credential or scripted provider key in the platform evidence directory or in repository files.

The script records these steps with timings in `platform-results.json`:

1. The custom catalog lists Tavola with the built artifact URL and hash. Every mirrored official entry equals the official source entry.
2. Tavola installs through the Engine install API, asks for a restart, becomes active and ready, serves its client bundle, and opens its privileged routes.
3. A real browser opens Home, dismisses the first-run tutorial, selects the Tavola tab, creates two campaigns through Setup, and saves an edit. Each screenshot scrolls its target into view and checks that the Tavola host and target are visible and not covered.
4. A stale UI save shows the conflict notice and keeps the newer campaign data. Reload latest restores the newer fields in Setup.
5. A full page reload restores the Setup view and keeps the campaigns and revisions. An Engine restart also keeps the campaigns and revisions in the API and in the UI.
6. A same-host non-loopback access check uses this machine's LAN address, not a separate remote device. An unsigned request gets an access response with no campaign data. A browser signed in through `/login` from the same LAN address gets the campaigns.
7. One small official package installs an older version from a historical official catalog, then updates to the current mirror with the same catalog URL. The step checks `updates/pending`, applies the update through the install API, and checks that an older catalog entry is not offered as a downgrade. The historical catalog URL comes from `TAVOLA_PLATFORM_OFFICIAL_HISTORY_CATALOG_URL`.
8. Uninstall removes the Tavola routes and keeps the Campaign documents. Reinstall and restart restore access to the same campaigns and revisions.
9. The M1 upgrade step removes the installed current package, downloads the published 0.1.0 artifact from its GitHub Release URL, verifies its pinned SHA-256 and byte count, and installs it through the local catalog and Engine install API. The step creates an M1 Campaign and sets its real saved scripted-provider Connection through the 0.1.0 routes, checks that `updates/pending` offers the 0.1.0 to current upgrade and no downgrade, installs the tested current artifact through the install API, checks lazy schema version 3 migration and no-write reads, performs the first Connection-only mutation, and commits an opening on the migrated campaign. See "M1 Campaign upgrade" below.
10. The required scripted opening provider proof. It creates campaigns through Setup, starts openings through the real host provider facade, reloads and rejoins, checks the committed Turn and world snapshot through the API, replays the request before and after an Engine restart, and checks cancellation, failure, and screenshots. See "Scripted opening provider" below.
11. The scripted turns proof. It opens a scripted campaign through the UI, checks that a choice fills the composer without sending, commits two Acts (Say then Do) and checks the stored Turns and snapshots, checks GM notes and response redaction, saves a UI correction with no model call, checks request replay, mismatch, and head conflict before and after an Engine restart, reloads the page, and captures desktop and 390px screenshots of Play after each Act, People with GM notes and correction open, World, Facts, and Campaigns. See "Scripted turns, corrections, and replay" below.
12. The scripted checks proof continues the scripted turns campaign. It sends a Try action through Play, checks the new pre-roll check panel and hidden result, checks pending-check blocking, copies the pending check in a no-model UI correction, rolls the stored result from the correction head, checks reload and restart replay, and resolves a second Try offer with Back off. It captures desktop and 390px screenshots of the check views and GM-notes-off screenshots of Setup, Play with a pending check, World, and People with a correction open with no visible GM state. See "Scripted checks, Roll, and Back off" below.
13. The scripted world moves proof uses a fresh scripted campaign. It checks an unrequested code-selected move, deferred and shown acknowledgements, a full-clock trigger and carried consequence, no-model correction copies, restart replay, navigation purity, and screenshots. See "Scripted world moves" below.
14. The scripted history proof uses a fresh scripted campaign. It checks a Try turn with a stored check and shown world move, a no-model correction, a named save point, regeneration with copied check and move facts, Previous version, Branch, a fresh Act on the branch, save-point load and rename, Roll on the regenerated sibling, the revealed-check refusal, restart replay, navigation purity, and screenshots. See "Scripted history, versions, branches, and save points" below.
15. The scripted backup proof reuses the history campaign. It exports through the Settings tab download and checks the raw envelope, refuses a tampered backup through the Campaigns import form without writes, checks HTTP 413 for one raw import body just over 128 MiB, imports the downloaded file through the Campaigns form, and checks the imported no-Connection state, deterministic post-import regeneration, the global revealed-check refusal, and a same-request-ID replay. It re-exports the imported campaign through Settings for canonical equality with the first export after ID mapping, imports that re-export through the raw route for second-generation raw equality and a one-campaign document count increase, and checks a Settings field save sends only the changed tone with expectedRevision before the Connection save. See "Scripted backup export and hidden import" below.
16. A GitHub Release URL check covers the catalog URL, the ZIP URL, redirect rules, content types, size caps, and derived sidecar URLs. See "GitHub Release URLs" below.
17. A release asset interception check serves the release-prepared catalog and ZIP at the exact planned GitHub URLs, including a 302 to a local release-assets host path with `application/octet-stream`. It forwards `TAVOLA_RELEASE_OWNER`, `TAVOLA_RELEASE_REPO`, and `TAVOLA_RELEASE_BRANCH` when set. This is an interception proof only. The published v0.1.0 release and catalog passed their separate post-publish check. This run tests an unpublished local build, so no post-publish check applies to it.
18. The browser width restriction and 200% host text size check uses the real Home UI at a 390 CSS px browser width, not a physical phone. It covers Campaigns with the Import campaign form, Setup, Play, People, Quests, World, Facts, History, and the full Settings form, including the open Correct forms on People, World, and Facts and a deterministic long unbroken fact text record. It records horizontal overflow, label, button, and error visibility, 44x44 CSS px targets, visible keyboard focus at 390 px and at 200% host text size, keyboard operation, focused-textarea scrolling at 390x600, local draft behavior, and the 200% host text size from the host persisted font size value. See "Browser width restriction and 200% host text size" below.
19. A secret scan of the platform evidence directory and repository files checks for the per-run Basic Auth credentials and the scripted provider key.

The script writes `platform-results.json`, `platform-summary.md`, the downloaded backup evidence file, and PNG screenshots to the evidence directory. The results file contains the Engine commit, version, Capability API, Tavola version, archive sha256, platform-built ZIP sha256, the working tree `dist` hash check, step results and timings, the installed official package id and version, the M1 upgrade assertions, scripted provider call counts and scenario results, and the scripted turns, correction, replay, check, world move, history, and backup assertions. It does not contain credentials, prompt text, or model prose.

### Environment overrides

| Variable                                       | Required | Default                                     | Effect                                                                                   |
| ---------------------------------------------- | -------- | ------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `TAVOLA_ENGINE_DIR`                            | yes      | none                                        | Path to the built Engine checkout at the pinned commit.                                  |
| `TAVOLA_PLATFORM_WORK_DIR`                     | no       | `<temp>/tavola-platform-<timestamp>`        | Fresh work directory for the Engine data directory, certificates, logs, and mirror file. |
| `TAVOLA_PLATFORM_EVIDENCE_DIR`                 | no       | `<work>/evidence`                           | Directory for `platform-results.json`, `platform-summary.md`, and screenshots.           |
| `TAVOLA_PLATFORM_BROWSER_CHANNEL`              | no       | tries `chrome` then `msedge`                | Installed browser channel or path to a browser executable.                               |
| `TAVOLA_PLATFORM_OFFICIAL_PACKAGE`             | no       | `3d-avatars`                                | Official package id for the mirrored update check.                                       |
| `TAVOLA_PLATFORM_OFFICIAL_HISTORY_CATALOG_URL` | no       | Pinned official catalog commit `7ccb3747`   | Historical official catalog URL for the update check.                                    |
| `OPENSSL_PATH`                                 | no       | Git for Windows path or `openssl` on `PATH` | OpenSSL binary for the test certificate authority.                                       |

### Why the proof uses a test CA and an environment proxy

The Engine refuses catalog and artifact hosts that resolve to loopback, private, link-local, or CGNAT addresses. It also refuses a hostname that resolves to no address. This blocks a catalog served from a local address.

The script keeps TLS verification enabled. It removes `NODE_TLS_REJECT_UNAUTHORIZED` and TLS-weakening `NODE_OPTIONS` flags from the isolated Engine environment. It audits the environment before it starts the Engine and records the result. It deletes the test CA private key after it signs the server certificate. It does these steps:

1. It generates a throwaway test CA and a server certificate for `example.com` with OpenSSL. It passes the CA to the isolated Engine through `NODE_EXTRA_CA_CERTS`.
2. It serves the built catalog and ZIP from a local Node HTTPS server.
3. It starts a local HTTP CONNECT proxy. The proxy sends `example.com:443` to the local HTTPS server. It tunnels all other hosts to their real destinations, so mirrored official artifacts come from their real upstream URLs.
4. It starts the Engine with `NODE_USE_ENV_PROXY=1`, `HTTPS_PROXY` set to the local proxy, and `NO_PROXY` set for loopback and this machine's LAN address. `example.com` resolves to public addresses, so the Engine accepts the host before it hands the connection to the proxy.

The proxy and test certificate exist only for the proof. For a real installation, use a public HTTPS host. Unset `MARINARA_AGENT_CATALOG_URL` and restart Marinara Engine to return to the official catalog.

### Same-host non-loopback access check in the proof

The isolated Engine binds to `0.0.0.0` and uses Basic Auth with random per-run credentials. The script generates the credentials in memory, passes them to the isolated Engine process only, and removes them from the captured log. It does not set an admin secret. The script sends one unsigned request and one signed-in browser request to this machine's LAN address on the same host. This check does not use a separate remote device. A real physical-device model probe through the owner's remote path is pending and not run by `npm run test:platform`. Findings from the final proof run are in `platform-summary.md`.

### M1 Campaign upgrade

Step 9 downloads the published `tavola-0.1.0.zip` artifact from its GitHub Release URL into the platform work directory. It verifies the pinned SHA-256 `aef3eb3e7043765c05e8dc22bb8a0ab2fca7fb158c9787a971821d7efd58ddab` and the pinned byte count 36545 before it uses the artifact. It reads the manifest from inside the verified ZIP and builds the historical catalog entry from that manifest. It does not read repository `release/` files. `release/` is ignored by Git and is not required by the platform proof. Step 9 removes the installed current package first because the Engine refuses an older catalog version over a newer installed version. Uninstall keeps campaign documents. Step 9 then serves the historical Tavola entry from the local HTTPS catalog with the artifact URL on the local test host, installs it through the Engine install API, restarts the Engine, and checks that the active client bundle matches the released manifest.

The step creates a Campaign through the released 0.1.0 route with Campaign schema version 1, sets its Narrator Connection to a real saved scripted-provider Connection through the 0.1.0 PATCH route, and records the id, revision, `createdAt`, and connection id. It then serves the current build catalog and installs the current build through the same Engine install API.

The repository version is 0.2.1. The installed 0.1.0 artifact is older than the current build, so `updates/pending` offers the 0.2.1 update. The harness checks that `updates/pending` lists exactly one Tavola entry with installed version 0.1.0, offered version 0.2.1, and the current artifact SHA-256, and that no pending entry offers a version older than or equal to its installed version. The harness installs the tested current artifact through the normal Engine install API and verifies the active client bundle matches the current build manifest.

After the update, repeated list and detail reads must return the campaign as `draft` with the same id and revision, schema version 3 view fields with empty `writingDirections`, `contentBoundaries`, `openingPlan`, and null `recordsConnectionId` defaults, the same `narratorConnectionId` and `createdAt`, and no `seed` key in any response. The stored document must still have schema version 1, so reads do not write. The first mutation is a Connection-only PATCH with `expectedRevision`; it must bump the revision, keep the M1 fields and `createdAt`, set the new real saved Connection, and persist schema version 3 with a 32-hex-character seed on disk. An opening started on the migrated campaign with the scripted `[tavola-scripted:opening]` marker must commit one root Turn with the same campaign id.

### Scripted opening provider

Step 10 is required. It uses no external credentials and no external network model calls. `scripts/platform/scripted-provider.mjs` serves `POST /v1/chat/completions` and `GET /v1/models` on loopback with Node `http` only. It selects a canned response from a public marker in the campaign premise that the Engine sends in the prompt:

- `[tavola-scripted:opening]`: one valid opening JSON object with a recoverable defect. It has three NPCs, a main quest with a local pressure reference, three pressures, facts, a scene, and an invalid optional beat expression that becomes a notice.
- `[tavola-scripted:delay]`: the same valid opening JSON after a delay, so the proof can reload mid-run and cancel a running opening.
- `[tavola-scripted:invalid]`: two invalid JSON shapes, so the single repair runs and the opening fails.

The provider counts calls and detects a client disconnect during a delayed response. The harness starts the provider, creates one real saved Engine Connection through the Connections API with provider `custom`, a loopback `/v1` base URL, a per-run dummy API key that it never writes to evidence or logs, model `tavola-scripted`, max context 32768, and `treatAsLocalEndpoint: true`. The isolated Engine has `PROVIDER_LOCAL_URLS_ENABLED=true`, and `NO_PROXY` includes loopback. Tavola uses the real host provider facade; the harness does not mock inside the Engine.

The proof step does these checks through the real browser UI and the Tavola API:

- It creates a campaign through Setup with every text field filled, selects the scripted Connection with the host picker, and starts the campaign. The picker marks the selection and Start saves the campaign and starts the opening.
- It sees the running state and elapsed time, reloads the page mid-run, and rejoins the running job.
- It applies a Settings PATCH during the running opening and requires success. After the commit it requires one Progress node, an active campaign, the head Turn, and a campaign revision that the commit did not change.
- The head Turn `stateAfter` is a public snapshot. It has NPCs `npc:1` to `npc:3` with names and statuses, one main active quest, facts, the scene, and story point 1. It does not include pressures, pressure links, plan fields, moves, the cause log, or carried events. The Turn view does not include hidden fields: it has no `want`, `nextAction`, `goal`, `nextMove`, `consequence`, `rngKey`, `counters`, `operations`, or `seed`. The stored Turn document keeps the full snapshot, including a 32-hex-character `rngKey`, three pressures with `{segments: 4, filled: 0}` clocks, cadence `3, 4, 5`, signs, the quest pressure link, and plan fields. Turn notices include the recovered expression defect.
- It re-posts the same request ID and requires HTTP 200 with the committed status and the same turn ID, with no new provider call. It restarts the Engine and repeats the replay with the same result. After the restart and a page reload, the Play view shows the same beats and Campaigns shows the Active state and the same recap.
- A second campaign uses a delayed response and clicks Cancel. The opening is cancelled, the provider sees the disconnect, no Turn or Progress node is written, and Setup keeps the text and the Connection. Retry and Change connection are visible.
- A third campaign uses the invalid-then-invalid marker. Two provider calls occur, the opening fails, no Turn or Progress node is written, and Setup keeps the text and the Connection. Retry and Change connection are visible.
- It captures unobscured desktop and 390px screenshots of Campaigns, Setup, and the committed Play view. Each screenshot uses the same visibility and hit-test check helper as the other browser steps.

The opening scenario also serves the opening on the migrated M1 Campaign in step 9. The scripted opening step itself uses the delay and invalid scenarios and checks that its provider call counts match the expected scenario calls.

### Scripted turns, corrections, and replay

Step 11 uses a second campaign with the same saved scripted Connection. The provider picks a canned response from the last scripted marker in the prompt, so a marker in the composer action text selects the Act response even when recent turns repeat an earlier marker.

- Act 1 (Say): a choice button fills the composer and sends nothing. The Act 1 response updates `npc:1` and `quest:1`, creates `npc:4` and `quest:2` with `new:npc:0` references and a `pressure:1` link, adds `fact:3`, and changes the scene. It also has recoverable mistakes that become persisted notices: an invalid beat expression, an unknown optional reference, an unknown update target, and a pressure create that is rejected outside the opening. Rejected operations are absent and do not consume counters. Story point 2, parent the opening Turn, and a new `rngKey` equal to the Progress node `versionKey`.
- Act 2 (Do): closes `fact:1` and moves `quest:2` from offered to active. Story point 3, parent Act 1.
- The People view hides plans until GM notes are on. Normal list, detail, turn, and job responses contain no plan, pressure, move, key, counter, or operation fields. A UI correction edits an NPC summary and a plan want field while GM notes are on, saves with no provider call, inherits the Act 2 `rngKey` and story point, has `model` null, changes only the edited fields, and moves the head.
- Replaying Act 1's request ID returns the committed Turn with no provider call. Different action text with the same ID returns 409 `request_mismatch`. A stale `expectedHeadRequestId` returns 409 `head_conflict`. The same replay after an Engine restart returns the same Turn with no provider call.
- After the restart and a page reload, Play shows the correction Turn, the Campaign tabs show the corrected data, and Campaigns shows Active with the Act 2 recap.
- The proof records that Turn-document list calls are not directly observable in the pinned Engine and are covered by host tests. Screenshots cover desktop and 390px Play after Act 1, Play after Act 2, People with GM notes and correction open, World, Facts, and Campaigns.

### Scripted checks, Roll, and Back off

Step 12 continues the same campaign and the same scripted Connection through the real Home UI. The Try action text carries an action marker. The Roll and Back off prompts carry no check marker in the stake. Their current user prompt ends with the exact Roll or Back off resolution instruction, and the provider selects the matching canned narration from that instruction. The action markers are:

- `[tavola-scripted:try-roll]`: the first Try action. The provider returns canned Try prose and one fixed offer from `SCRIPTED_TRY_ROLL_OFFERS`. The harness chooses the first offer that the deterministic rules roll as a Miss for the real check id. The model response sets no result field.
- `[tavola-scripted:try-back-off]`: the second Try action. The provider returns canned Try prose with a fixed 2d6 check offer.

The provider records short structured prompt signals for each call: parsed roll summary lines, revealed dice lines, check ids, delivered move ids, and triggered consequences. It does not store prompt text.

The proof checks these items:

- Play sends a Try action with action kind `try`. The stored Turn keeps the pending check id, offer, and hidden dice, total, and band. The raw stored result matches the deterministic rules calculation from the campaign seed and the Turn key.
- Before Roll, the UI shows the panel title "The GM calls for a roll", "Your action" from the offering Turn, the tier when the offer has one, the stake, and the three band labels with whole percentages and the cost or miss text. The percentages match the public check view. Normal list, detail, turn, and job responses contain no check mechanics, linked pressure, dice, total, band, or result keys. With GM notes off, screenshots of Setup, Play with a pending check, World, and People with a correction open show no GM state in the visible page text: no pressure name, goal, consequence, or move text, no `pressure:N` value, and no check threshold.
- Composer Send, action text, and action radios are disabled. Ordinary Say, Do, and Try API requests return HTTP 409 `check_pending` with the pending check id. These requests cause no provider call or write.
- A UI correction edits the `npc:2` summary with no provider call. The raw correction keeps `stateAfter.pendingCheck` equal to the offering pending check. Public correction views keep only the redacted offer and whole percentages, and the check panel keeps "Your action" from the offering Turn.
- The correction is the head. The Roll control is activated by keyboard. The Roll Turn reveals the stored dice, total, and Miss band and clears `pendingCheck`. Only the linked pressure advances by one clock segment. The cause log entry names the story point, pressure id, check id, and `check_miss` cause. The full-clock trigger waits for the host tests because opening clocks start empty.
- The Roll result survives reload. A same-ID Roll replay after an Engine restart returns the same Turn with no provider call and no new Progress node. The next provider prompt includes the revealed Roll summary.
- A second Try offer commits a distinct check id and hidden result. Its public view shows the 2d6 whole percentages. Back off through Home clears `pendingCheck` and shows the withdrawal narration and the Backed off panel. No dice, total, or band rows appear.
- Normal and raw views, plans, jobs, the raw stored Back off Turn, and the Back off provider prompt contain no abandoned result. The raw offering and correction Turns still keep the hidden results. Reload and a same-ID Back off replay after an Engine restart keep the same Turn.
- Screenshots cover the desktop pending check, the desktop Roll reveal, the desktop Back off, and 390px pending check and Roll views. The 390px checks report no horizontal overflow.

### Scripted world moves

Step 13 uses a fresh campaign and the same saved scripted Connection. The provider reads the delivered move id from the prompt and returns the `moveAck` from the current action marker. It also records move ids and triggered consequences as short structured prompt signals. The action markers are:

- `[tavola-scripted:world-nudge]`: accepts a `pressure:1` sign update as a nudge, resolves `pressure:2`, makes `pressure:3` dormant, and returns no move acknowledgement. The harness sends it only in Turns with no delivered move.
- `[tavola-scripted:world-defer]`: returns a deferred acknowledgement for the delivered move id.
- `[tavola-scripted:world-show]`: returns a shown acknowledgement for the delivered move id.
- `[tavola-scripted:world-trigger]`: returns a shown acknowledgement and reactivates `pressure:3` in the trigger Turn.

The proof checks these items:

- Act 1 accepts the pressure updates. `pressure:1` becomes eligible for the next Turn, `pressure:2` is resolved, and `pressure:3` is dormant.
- Act 2 receives a code-selected move with no move request. The raw Turn move and pending move equal the core selection recomputed from the seed, parent key, and rules version. The public head snapshot and Turn move hide the pending text.
- Act 3 delivers the same deferred move a second time and acknowledges shown. Pressure `pressure:1` advances from 0/4 to 1/4 with the exact `move_shown` cause entry and clears the pending move.
- Act 4 nudges `pressure:1` in a no-move Turn because a Turn cannot nudge the pressure of its own delivered move. Act 5 shows the next move and advances the clock to 2/4.
- Acts 6 and 7 repeat the no-move nudge and shown move to 3/4. Act 8 nudges again. Act 9 fills the clock to 4/4, sets status `triggered`, reactivates `pressure:3`, and carries the stored `pressure_triggered` consequence. The normal Play view hides the move line and the triggered consequence.
- A no-model UI correction BEFORE Act 10 copies pendingMove, clocks, causes, and the carried event byte-for-byte. Act 10 is the next model Turn. It selects `pressure:3`, defers it, carries the stored consequence in its provider prompt, and clears the carried event from its snapshot.
- A second no-model UI correction copies the non-null pending move, clocks, causes, and empty carry byte-for-byte.
- Replaying Act 3 with the same request ID after an Engine restart returns the same Turn with no provider call, no new Progress node, no new cause entry, and identical raw bytes.
- Visiting Play, People, Quests, World, Facts, Campaigns, reopening, and reloading sends no Tavola POST and changes no raw Progress or head Turn bytes.
- With GM notes off, World shows the scene and the hint "Turn on GM notes to correct pressures." and no pressure clocks, causes, or move text. GM notes on shows the pressures, clocks, causes newest first, and pending move text from one GET plans request. The narrow World view reports no horizontal overflow.
- Screenshots cover the desktop World world-move view, the 390px World world-move view, and the desktop Play view after the trigger Turn, which hides the move line and triggered consequence.

### Scripted history, versions, branches, and save points

Step 14 uses a fresh campaign and the same saved scripted Connection. The Act nudges `pressure:1`, so the next Try Turn delivers a code-selected move and offers a canned check. The provider returns the selected 1d check offer and a shown acknowledgement for the move. The proof adds a no-model UI correction and a named save point at that correction head.

The History UI regenerates the old Try target. The provider holds the regeneration call while the harness checks raw Progress. Raw Progress shows the parent head and the inflight regenerate target and guard. The committed sibling has the same parent, story point, action, rules version, `rngKey`, Progress `versionKey`, raw pending check, Turn move, clocks, cause log, and carried events as the target. The clock and cause effect equals the target effect once and is not doubled. The regeneration provider prompt carries the copied check offer and the copied world-move outcome. The provider returns a different 2d6 check and a conflicting `moveAck`. The sibling stores the ignore notices `regenerate_check_ignored` and `regenerate_move_ack_ignored` and keeps the copied check and move. The old target and its correction remain indexed and readable, and the correction is a branch tip.

Previous version moves the head to the old target. Branch from here on the parent Act moves the head to the parent. Both make no provider call. They change only `headTurnId` in raw Progress. The nodes stay byte-identical. They create or change no Turn document. A new ordinary Act on the branch gets a fresh Turn ID, `rngKey`, and `versionKey`. Save-point load returns to the correction head with the same head-only assertions. Save-point rename changes the Campaign revision and keeps the Progress revision.

Roll on the regenerated sibling reveals dice, total, and band equal to the original target stored values. A regenerate call on the old target from the other branch returns 409 `regenerate_revealed` and changes no Progress. Replay of the earlier regenerate request after an Engine restart returns 200 `committed` with the same Turn ID. The head does not move, provider calls do not change, and raw Progress bytes stay identical. History and Play navigation and reload send no Tavola POST and keep raw Progress and the head Turn bytes unchanged.

The proof captures three screenshots. The History wide screenshot uses a 1440px wide viewport and extends the viewport height for the capture so the full History view with its path, selected Turn, versions, and save points is visible. The History 390px view reports no horizontal overflow. The regenerate confirmation panel has a wide screenshot at 1440x900.

### Scripted backup export and hidden import

Step 15 reuses the history campaign and the same saved scripted Connection. The backup routes are `GET /api/tavola/campaigns/:id/backup` and `POST /api/tavola/campaigns/import`. The import route registers a 128 MiB body limit.

The proof checks these items:

- The real Settings tab exports a backup with a download event. The suggested file name is `tavola-<slug>-<yyyy-mm-dd>.json`, and the downloaded file is saved in the evidence directory. The raw envelope has format `tavola-campaign-backup`, format version 2, the source seed, a null Narrator connection id, and no `inflight`, `interrupted`, or `turnLost` fields. The Progress node count and Turn count equal the source raw Progress, and the nodes and Turns equal the source raw documents. The file contains no connection id, provider API key, or prompt text.
- A tampered copy of the downloaded backup changes one stored die consistently. It is submitted through the real Campaigns import form. The server returns HTTP 400 `invalid_backup` with a `backup.check_roll` issue. The UI shows the bounded `import-error`, keeps the form open and the selected file, and raw Tavola document counts and contents do not change.
- One raw import POST with a declared body of 128 MiB plus 1024 bytes returns HTTP 413 and writes no Tavola document. The body is generated in memory in the harness.
- The downloaded backup imports through the Campaigns form with HTTP 201 and `import-success`, and the campaign list shows the new campaign. Raw documents show a new campaign id, lifecycle `ready`, a null Narrator connection id, remapped save points, Progress nodes mapped one to one with identical request ids, request hashes, version keys, and story points, and every Turn body identical to its source except id, parentId, and campaignId. No source turn id appears in the imported documents.
- The imported campaign opens with `play-no-connection` and disabled Send, History Regenerate, Roll, and Back off. A raw model turn POST returns HTTP 400 `connection_missing` and writes nothing. Selecting the scripted Connection in Settings and saving it stores the connection id.
- Regenerating the imported copy of the revealed regeneration target returns HTTP 409 `regenerate_revealed` and writes nothing.
- Regenerating the imported fresh-key branch Act through History commits a sibling with the mapped parent, the source story point, key, and version key, no copied check, and the same move outcome and snapshot as the source Act. The key is preserved through import and is not derived from the new Turn id. The regeneration uses the existing scripted `historyFresh` canned response through the normal marker selection.
- Replaying a source Act request ID on the imported campaign returns the imported Turn with no new write and no provider call.

Interrupted-import cleanup faults and write-boundary failures are covered by host tests. The step captures three supplementary screenshots: Settings after export, Campaigns after import, and imported Play without a connection.

### Browser width restriction and 200% host text size

Step 18 checks the plain Home UI in a 390 CSS px wide browser window. This is a browser width restriction, not a physical phone. Physical keyboard, touch, sleep and resume, and remote-path behavior stay pending for a real phone.

At 390x844 CSS px the step checks Campaigns with the Import campaign form open, Setup, Play with the composer, choices, and Say, Do, and Try controls, the People, Quests, World, and Facts tabs, History, and the full Settings form. On People, World, and Facts it opens a Correct disclosure and form and includes its textareas, selects, inputs, and Save control in the overflow, visibility, 44 CSS px target, and focus checks. It records document and host scroll widths, the smallest label, button, and error boxes, and the smallest interactive target size. Native radio inputs count through their label hit area.

The focus walk presses Tab through the Tavola controls. It assigns each control a unique in-page identity, so controls with the same label or test ID do not collide. It measures each control while focused and compares the outline and box-shadow with the unfocused style of the same control. A visited control passes only when it matches `:focus-visible` and its focused outline or box-shadow differs from the unfocused style. The walk must visit every expected Tab stop. Non-checked radios in a native radio group are not Tab stops and are listed as exceptions. Any expected Tab stop that the walk does not visit is listed as skipped.

It activates buttons with Enter or Space and types text on Play and Settings. It selects an invalid JSON file in the import form with `setInputFiles`, submits it with the keyboard, and checks that the bounded error appears while the form and selected file stay in place.

It submits a UI correction on the Facts tab that sets one fact text to a deterministic 144-character value with no spaces. At 390 px and again at 200% host text size it checks that the fact heading stays within the viewport width, that the heading does not scroll inside its own box, that the document scroll width equals the window inner width, and that the overflow check reports no offenders.

At 390x600 CSS px it focuses the Play composer textarea and the Settings content ratings / boundaries textarea. It checks that each focused textarea scrolls into the viewport and that a long value scrolls inside the textarea with the caret at the end.

It types a composer draft and an unsaved Settings tone change, reloads the page, and checks the stored behavior. The composer draft and action kind come back from session storage. Pending Settings field edits are in memory only and reset to the saved campaign value after a reload.

The step measures 200% host text size with a Chromium persistent context. It removes the profile directory before launch and again after the context closes, so a reused work directory starts from a fresh profile. The profile sets `webkit.webprefs.default_font_size` to 32 and `webkit.webprefs.default_fixed_font_size` to 26. A blank page in that profile measures a `font-size: medium` element at 32 px, which proves the Chromium profile default-font preference is active in that profile. Home overrides that preference with its own root font size, so the preference alone leaves the computed Home root font size at 17 px. The effective 200% host text size comes from directly writing the host persisted `marinara-engine-ui` localStorage entry through a context init script. The init script parses the isolated profile localStorage keys `marinara-engine-ui` and `marinara-engine-ui:host` and sets `state.fontSize = 34` on each present JSON object that has a `state` object. The `marinara-engine-ui` stored JSON `state.fontSize` number changes from 17 to 34, which is 200% of the default 17. The step does not use the host Settings UI and does not use browser default-font zoom. The write depends on the host storage key name and shape (`marinara-engine-ui` JSON with a top-level `state` object and `state.fontSize`) at Engine commit `c5a55b0e430a8a80b68fce284edc54a90cfdc7ac`. The step asserts that the computed root font size is 34 px, and that the computed root, heading, and paragraph font sizes and the Play screen button and textarea font sizes are at least 1.9 times the baseline, to detect host storage drift. It repeats the overflow, visibility, 44 CSS px target, and focus-walk checks on Campaigns with the Import form, Setup, Play, People, Quests, World, Facts with open Correct forms on People, World, and Facts, History, Settings, and the long unbroken fact text case. Sizes set in `px` in the Home CSS do not scale. It does not use device scale factor, a CSS transform, or page zoom.

The step saves `final-390-campaigns-import.png`, `final-390-play.png` with the full composer and at least part of the choices in view, `final-390-history.png`, `final-390-settings.png`, `final-390-zoom200-campaigns.png`, `final-390-zoom200-play.png` with the full composer and at least part of the choices in view, and `final-390-zoom200-settings.png`. It writes the raw measurements to `platform-results.json` and `platform-summary.md`. Host Engine chrome outside the Tavola element is out of scope and recorded as an observation only.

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
| `--retain-raw <dir>`     | none                    | Directory for raw first and repair model responses. See "Raw retention" below.                                                |
| `--campaign <id>`        | none                    | Reuse an existing campaign.                                                                                                   |
| `--reasoning-effort <v>` | unset                   | `none`, `low`, `medium`, or `high`. Sent with each probe start request.                                                       |
| `--label <text>`         | none                    | Non-secret note stored in the report header.                                                                                  |
| `--probe-timeout <sec>`  | `300`                   | Maximum wait for one probe. After this time, the command cancels the job and records a timeout.                               |
| `--allow-insecure-http`  | off                     | Allow Basic credentials over a non-loopback `http://` Engine URL.                                                             |
| `--help`                 | none                    | Show usage.                                                                                                                   |

The Engine default port is `7860`.

### Raw retention

`--retain-raw <dir>` keeps the raw first model response and, when a repair call runs, the raw repair response in the directory given by the option. The default report stays aggregate and prose-free.

The command resolves the given path to an absolute path. It refuses a filesystem root. It refuses a path inside or equal to the repository directory or the `--out` report directory. It also refuses a path that is an ancestor of the repository directory or of the `--out` report directory. It repeats the same checks on the real paths after it resolves links and Windows short names. On Windows it refuses UNC and device paths such as `\\server\share`, `\\?\UNC\...`, `\\?\...`, and `\\.\...`. It refuses a symbolic link or junction at the raw directory path. It creates the directory when it is missing and refuses a path that exists and is not a directory. On POSIX systems it creates the raw directory with mode `0o700` and the raw text and index files with mode `0o600`. It does not change the mode of a directory that already exists. On Windows the files use the inherited directory ACLs. It writes only these files:

- `probe-<NN>-first.txt`: the raw first response for probe number `NN`.
- `probe-<NN>-repair.txt`: the raw repair response when a repair call ran.
- `index.json`: one entry per probe with the probe index, sanitized prompt ID, mode, file names, byte lengths, and `truncated.first` and `truncated.repair` flags. Each raw response is limited to 64 Ki characters. The `truncated` flag is true when the response was longer. The command updates `index.json` atomically. It writes a temporary file `.index-<pid>-<random>.tmp` in the raw directory with mode `0o600`, then renames it onto `index.json`. When Windows refuses the rename for a short time, the command tries again up to three times. Before the rename it checks `index.json` with `lstat`. It refuses to replace `index.json` when it is a symbolic link or a file that this run did not create.

The command refuses to overwrite an existing target file. Use an empty directory or a new directory for each run. An interrupted run can leave probe files that `index.json` does not list (partial-run orphans) and a stray temporary index file. It never writes credentials, Authorization headers, Engine username or password, prompt text, or provider error bodies to the raw directory or the report. Raw retention needs a Tavola package that returns the privileged-route-only `rawResponses` field on the Engine privileged routes (Engine loopback or authenticated/admin access). The probe job routes return that field. The generic `/jobs/:jobId` route does not return it, also for probe jobs. When the installed package does not return that field, the command prints one warning. It writes no probe files, and `index.json` records null file names.

### Access

Loopback Engine URLs need no credentials. For a non-loopback Engine, set `TAVOLA_ENGINE_USERNAME` and `TAVOLA_ENGINE_PASSWORD` in the environment. The command sends them as HTTP Basic Auth and sends the Engine CSRF header `x-marinara-csrf: 1`. It never prints, logs, or stores the credentials. The Engine URL must not contain credentials, a query, a fragment, or a path. The command refuses to send Basic credentials to a non-loopback `http://` URL unless `--allow-insecure-http` is given. Use `https://` for a non-loopback Engine.

### Report content

`evaluation-report.json` contains these fields:

- Header: timestamp, Engine version and commit when `/api/health` returns them, Tavola version, campaign ID, connection ID, model public name, provider implementation name, label, reasoning effort, `rawRetentionEnabled` only when `--retain-raw` is set, requested count, completed count, and rescore metadata when the report was rescored.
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

The report omits prompt text, model prose, credentials, Engine base URLs, and headers. With `--retain-raw`, the report records only `rawRetentionEnabled: true`. It never records the raw directory path or the raw response text. Raw responses stay only in the raw directory.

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
