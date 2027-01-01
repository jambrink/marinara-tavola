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
npm run test:platform:fast
npm run release:prepare -- --tag v0.4.3
```

- `npm run check` runs Prettier check, TypeScript strict check, and the source boundary check.
- `npm test` runs the pure core tests, the client logic tests, and the build output tests. It uses no network and no Engine. The build tests write to temporary directories and do not change `dist` or `release`.
- `npm run build` creates `dist/package`, `dist/tavola-<version>.zip`, and `dist/catalog.json`.
- `npm run catalog` writes `dist/catalog.json` again from the existing build output.
- `npm run test:host` runs the server routes against a fake host facade. It covers revision checks, validation, request replay, head conflicts, named lines and bookmarks, redaction, backup import, and cleanup faults.
- `npm run test:platform` runs the full stock-Engine browser proof. See "Stock-Engine platform proof" below.
- `npm run test:platform:fast` runs the fast tier of the same proof for routine checkpoints. See "Proof tiers" below.
- `npm run release:prepare` writes the GitHub Release ZIP, catalog file, and checksums to `release`. See "Release preparation" below.

## Codebase reference

### Limits, ID patterns, and shared values

Bounds use different units by layer:

- Code points: field text validators use `codePointLength` or `codePointsAtMost` (`src/core/canonical.ts`). Examples are `checkString` (`src/core/turn.ts`, `src/core/world.ts`), `checkText` (`src/core/correction.ts`), and `validateCheckOffer` (`src/core/check.ts`).
- New field bounds: use `codePointsAtMost` for a new field text bound in core. `utf16Length` from `src/core/canonical.ts` is defined for UTF-16 units but currently has no callers. Existing UTF-16 checks read `.length` directly.
- Direct `.length` reads: a few checks still read `.length`, such as `pendingMove.text` (`src/core/world.ts`) and `makeNotice` slices (`src/core/notices.ts`). Check the local code before you assume a unit.
- UTF-16 prompt metrics and caps: `promptCharactersOf` and `largestPromptCharacters` sum `.length`, and tests check system text `.length` against `PROMPT_SYSTEM_CAPS`.
- UTF-16 client input caps: client `maxLength` attributes count UTF-16 units. An astral character takes two units, so browser `maxLength` stops input before a code-point limit on those characters. Client setup counters in `campaignFieldLimitState` count code points.
- UTF-16 route action text: `validateActBody` (`src/server/turns.ts`) checks `trimmed.length > PROBE_LIMITS.actionTextMax` on trimmed text.
- Code-point Turn action text: `request.action.text` in `src/core/turn.ts` uses `checkString`, so text inside the route limit also fits.
- UTF-16 canonical JSON budgets: `canonicalJsonLength` returns `.length`. Turn and pitch-history paths and the helpers in `src/core/budget.ts` use it. `validateWorldSnapshot` (`src/core/world.ts`) instead reads `tryCanonicalJson(snapshot).value.length` directly against `RULES.budgets.snapshotCharacters`.
- Tokens: `fitPromptBySteps` compares `estimatePromptTokens` against `maxTokens` (`promptTokenBudget` or a caller value).
- Counts: `RULES.caps` and item maxima count records or items. Dice bounds count dice and sides, and Replan gaps count acts or story points.
- Bytes: HTTP body caps and `BACKUP_MAX_BYTES` count UTF-8 bytes through `jsonByteLength` (`src/server/http.ts`).

Limit tables and their owners:

| Source                                              | Exports                                                                                                                                                 | Bounds                                                                                                                                                                                        |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/core/limits.ts`                                | `PROBE_LIMITS`, `NPC_TEXT_LIMITS`, `QUEST_TEXT_LIMITS`, `NPC_TEXT_FIELDS`, `QUEST_TEXT_FIELDS`                                                          | Text code-point limits and field lists from `Object.keys`. NPC and quest maps read `PROBE_LIMITS`.                                                                                            |
| `src/core/limits.ts`                                | `PITCH_LIMITS`, `PITCH_HISTORY_LIMITS`, `RAW_OUTPUT_LIMITS`, `PROTECTED_FIELDS`                                                                         | Pitch code points and history JSON bound, raw output bounds, and protected names.                                                                                                             |
| `src/core/campaign.ts`, `src/core/setup.ts`         | `CAMPAIGN_LIMITS`, `GUIDED_LIMITS`                                                                                                                      | Setup and Guided text and count bounds. `src/core/setup.ts` re-exports `PITCH_LIMITS`.                                                                                                        |
| `src/core/art.ts`                                   | `ART_LIMITS`, `ART_MIMES`, `ART_REQUEST_COST_COPY`                                                                                                      | Owner link, owner id, Art direction, asset count, assignment count, canonical JSON size, `placeKey` length, dimension, and picker page bounds, and allowed PNG/JPEG/WebP MIME values.         |
| `src/core/check.ts`, `src/core/traits.ts`           | `CHECK_LIMITS`, `CHECK_TIER_TABLE`, `TRAIT_LIMITS`                                                                                                      | Dice bounds, offer `textCodePointsMax`, tier rows, and trait bounds.                                                                                                                          |
| `src/core/notices.ts`, `src/core/progress.ts`       | `NOTICE_LIMITS`, `PROGRESS_LIMITS`                                                                                                                      | Notice count and UTF-16 slice bounds, Turn ID list counts, and line count (32) and name (80) caps.                                                                                            |
| `src/core/backup.ts`, `src/core/rules.ts`           | `BACKUP_MAX_BYTES`, `BACKUP_ERROR_LIMIT`, `BACKUP_LOST_TURN_IDS_MAX`, `RULES`                                                                           | Backup byte and count bounds, and `RULES` caps, budgets, and gaps.                                                                                                                            |
| `src/core/prompt-base.ts`                           | `PROMPT_SYSTEM_CAPS`, `PROMPT_CUT_LIMITS`, `MAX_OUTPUT_TOKENS`, `PLAN_MAX_OUTPUT_TOKENS`, `PLAN_LARGE_MAX_OUTPUT_TOKENS`, `UNKNOWN_PROMPT_TOKEN_BUDGET` | UTF-16 system caps and token budgets. Callers render a constant system message and cut user state.                                                                                            |
| `src/core/prompt-shared.ts`                         | `REPAIR_PACKET_LIMITS`                                                                                                                                  | Repair packet bounds in UTF-16 units.                                                                                                                                                         |
| `src/server/service.ts`, `src/server/setup-jobs.ts` | `CAMPAIGN_BODY_MAX_BYTES`, `OPENING_BODY_MAX_BYTES`, `TURN_BODY_MAX_BYTES`, `CORRECTION_BODY_MAX_BYTES`, `SETUP_BODY_MAX_BYTES`                         | Request JSON byte caps. `CAMPAIGN_BODY_MAX_BYTES` (270,336 bytes) is derived from 6 JSON-escape bytes per code point over all Campaign text limits plus 70 max-length owner ids and headroom. |

ID patterns and sources:

- `src/core/limits.ts` holds record and reference patterns: `RECORD_ID_PATTERN`, `NPC_ID_PATTERN`, `QUEST_ID_PATTERN`, `PRESSURE_ID_PATTERN`, `FACT_ID_PATTERN`, `MOVE_ID_PATTERN`, `THREAD_ID_PATTERN`, `LOCAL_REF_PATTERN`, and `LOCAL_REF_PATTERNS`.
- The same file holds key and bare ID values: `SAFE_REQUEST_ID_PATTERN`, `SHA256_HEX_PATTERN`, `RNG_KEY_PATTERN`, `BARE_NUMERIC_ID_MAX` (999,999), `BARE_NUMERIC_THREAD_ID_PATTERN`, and `bareNumericId`.
- `src/core/ids.ts` holds document prefixes, `CAMPAIGN_ID_PATTERN`, `isValidTurnId`, `isValidCampaignDocumentId`, and `isValidLineId` for named line UUIDs. `src/core/art.ts` holds `ART_ASSET_ID_PATTERN` and `isValidArtAssetId` for art asset UUIDs, and `isValidOwnerRef` for `{kind:"character"|"persona",id}` links.
- `src/core/check.ts` holds `CHECK_ID_PATTERN` and `checkIdFor`. `src/server/identity.ts` re-exports `SAFE_REQUEST_ID_PATTERN` as `REQUEST_ID_PATTERN`.

Shared code and values:

- Wire codes live in `src/core/codes.ts` (`NOTICE_CODES`, `FAILURE_CODES`, `ROUTE_ERROR_CODES`, and public and internal lists). Wire values must stay stable. Use these constants in `src/` instead of string literals. `tests/client.test.mjs` checks emitters, labels, and bare literals.
- Status transitions live in `src/core/transitions.ts` (`QUEST_STATUS_TRANSITIONS`, `PRESSURE_STATUS_TRANSITIONS`, `isAllowedQuestTransition`, `isAllowedPressureTransition`). Predicates include `isOpenQuestStatus`, `isClosedQuestStatus`, and `isLivePressureStatus`, which treats `triggered` as live.
- Status and kind lists live in `src/core/limits.ts` (`QUEST_STATUSES`, `PRESSURE_STATUSES`, `FACT_KINDS`, `ACT_ACTION_KINDS`), `src/core/check.ts` (`CHECK_TIERS`, `CHECK_BANDS`), and `src/core/arcs.ts` (`TURN_DIRECTION_KINDS`).
- Tests pin limits: `tests/act.test.mjs` pins NPC and quest maps and lists, and `tests/m3-prompts.test.mjs` pins `PROMPT_SYSTEM_CAPS`. Update pins when you change a pinned limit.

### How a record field flows

This flow follows an NPC or quest text field from a Records reply to the correction form. Other records use their own tables along the same stages.

1. Parse: `validateRecordsResponse` (`src/core/response.ts`) bounds fields through `NPC_TEXT_LIMITS` and `QUEST_TEXT_LIMITS`. Overlong text uses `truncateModelText`: it prefers the last sentence end at or under the limit, then a word boundary with an ellipsis, and adds a notice.
2. Reduce: `reduceSnapshotResponse` (`src/core/reducer.ts`) applies `response.changes` and returns `snapshot` and `operations`. `TurnPipeline` (`src/server/turns.ts`) saves `operations` as `turn.operations`.
3. Validate Turn: `validateTurnDocument` (`src/core/turn.ts`) checks `turn.operations` text in code points and references through `checkOps`. It also validates `stateAfter` with `validateWorldSnapshot`.
4. Validate world: `validateWorldSnapshot` (`src/core/world.ts`) checks text bounds, ID patterns, `RULES.caps`, `pendingCheck`, and the canonical JSON budget in `RULES.budgets`.
5. Correct: `validateCorrectionEdits` and `canonicalizeCorrectionEdits` (`src/core/correction.ts`) share `parseEdits` and `checkText` with `codePointsAtMost`. `KIND_FIELDS` lists editable keys, and `CORRECTION_PROTECTED_FIELDS` blocks code-owned keys.
6. Serve views: `turnView` (`src/server/views.ts`) returns `publicSnapshotView` and `publicCorrectionView` without GM fields. `plansView` returns GM fields such as `want` and `knows` for the plans route only. A Turn request with `?gm=1` uses `turnGmView` (`src/server/views.ts`) instead.
7. Build descriptors: `correctionFields` (`src/client/pure.ts`) builds descriptors from `NPC_CORRECTION_FIELDS`, `QUEST_CORRECTION_FIELDS`, `PRESSURE_CORRECTION_FIELDS`, `FACT_CORRECTION_FIELDS`, and `SCENE_CORRECTION_FIELDS`. Pressure, fact, and scene text `maxLength` values use `PROBE_LIMITS` where applicable.
8. Render form: `CampaignView` (`src/client/views/campaign.tsx`) renders record tabs from `headTurn.stateAfter`. `CorrectionForm` renders `correctionFields(kind, { showPlans })` with `maxLength={descriptor.maxLength}`.

Keep these invariants along the flow:

- NPC `learned` is an operation input, not a snapshot field. The reducer folds `learned` into `knows` and keeps `learned` in `turn.operations`.
- `canonicalizeCorrectionEdits` checks structure only, and `validateCorrectionEdits` also checks record existence and transitions against a snapshot. `applyCorrection` validates the result with `validateWorldSnapshot`.
- Descriptor `field` names match `CorrectionEdit` keys, not always snapshot keys. Examples are `giver` to `giverId`, `involved` to `involvedIds`, and `dueDay` plus `duePart` to `due`.
- Fields with `plan: true` appear only when `showPlans` is true. `buildCorrectionEdit` skips them through the filtered `correctionFields`. `useCorrectionOrchestration` (`src/client/views/use-correction-orchestration.ts`) owns draft, save, and conflict state for Records and the point-of-use drawer. Both paths share session drafts, same-request replay, and head-conflict behavior. The hook applies `withoutPlanFields` to stale drafts when the head changes or GM notes turn off, not to live drafts.
- Two exports share the name `CampaignView`. The type in `src/core/campaign.ts` omits `seed`, `pitchHistory`, and `art`, and returns only `npcLinks` entries in `introducedNpcIds`. `campaignView` gets an empty `npcLinks` object by default. The component in `src/client/views/campaign.tsx` renders record tabs and correction forms.

### Add or change a prompt rule

`src/core/prompt.ts` holds `NARRATOR_SYSTEM_TEMPLATE`, `DECISION_SYSTEM_TEXT`, and `RECORDS_SYSTEM_TEXT`. `src/core/prompt-m3.ts` holds the Plan, Replan, chapter Replan, Story Plan, Pitch, and Guided system texts plus shared line constants. Check each prompt array before you edit a constant, because some prompts keep inline copies.

Classifiers and tests match prompt openings and markers:

- `callKindOf` in `tests/fake-host.mjs` uses `system.startsWith` on opening phrases. `classifyCall` in `scripts/platform/scripted-provider.mjs` uses `system.includes` on the same openings. Both classify the speaker system opening (`You attribute quoted dialogue to speakers.`) first, before any prose or scenario detection, so story prose in a speaker user message never reroutes the call.
- `scenarioFor` in `scripts/platform/scripted-provider.mjs` also matches `"\nNEW STORY\n"` and `"You begin the next chapter"`. Its `isOpeningNarratorPrompt` and `promptSignals` match user headers, markers, and the repair marker.
- Host tests filter calls with `content.startsWith` (`tests/turns-host.test.mjs`, `tests/history-host.test.mjs`, `tests/opening-host.test.mjs`, `tests/m3-flow-host.test.mjs`, `tests/m3-setup-host.test.mjs`). `scripts/platform/flows/backup.mjs` pins prompt openings for its no-prompt-in-backup check.

Caps, safety rule, and pins:

- `PROMPT_SYSTEM_CAPS` (`src/core/prompt-base.ts`) holds the UTF-16 system caps. Current `fitPromptBySteps` callers render a constant system message and mutate only user-state content. The generic function has no system-message guard.
- Only a Narrator core prompt over budget fails with `prompt_capacity` (`runNarratorStep` in `src/server/turns.ts`).
- A Plan-family fit failure records `capacity` instead. The opening Plan fails its job with `capacity`. Replan, chapter Replan, and Story Plan record `capacity` in `planCall.failureCode` on the Turn and continue play.
- Decision and Records fit failures also record `capacity` on the Turn and continue with their fallbacks. Fit results carry `prompt_capacity` in `code`, and callers map `!fitted.ok` to these outcomes.
- `CHILD_SAFETY_RULE` (`src/core/prompt-base.ts`) ends every system message and every `buildRepairMessage` text. Plan-family system texts contain it once as the last line.
- `tests/m3-prompts.test.mjs` pins `PROMPT_SYSTEM_CAPS`, exact `.length` values for seven system texts (Narrator, Decision, Records, Plan, Replan, chapter Replan, and Story Plan), `STORY_PLAN_SYSTEM_BLOCK.length`, and the fixed `new_story` direction length. Pitch and Guided have cap checks instead of exact-length pins. The speaker system text keeps its own cap constant (`SPEAKER_LABEL_LIMITS.systemCapUtf16`, deliberately outside `PROMPT_SYSTEM_CAPS`) and its exact-length and safety-ending pin lives in `tests/m3-prompts.test.mjs` beside the cap test.
- `tests/core.test.mjs` pins `DECISION_SYSTEM_TEXT.length` and checks caps and safety endings. Rule lines and direction strings appear in `tests/core.test.mjs`, `tests/m3-prompts.test.mjs`, and `tests/m3-flow-host.test.mjs`.

Steps:

1. Edit the rule text in `src/core/prompt.ts` or `src/core/prompt-m3.ts`.
2. Update each prompt array that needs the change, including inline copies of a shared line.
3. Keep `CHILD_SAFETY_RULE` as the last line of every system message.
4. When you build a system text from parts, strip any base safety line and append `CHILD_SAFETY_RULE` once.
5. If you change a system opening phrase, update `callKindOf`, `classifyCall`, host test `startsWith` filters, and `backup.mjs` samples.
6. If you change `NEW STORY` or chapter Replan markers, update `scenarioFor` in `scripts/platform/scripted-provider.mjs`.
7. If you change user headers or markers, update `isOpeningNarratorPrompt`, `scenarioFor`, and `promptSignals`.
8. If you change a system text length on purpose, update the exact `.length` pins in `tests/m3-prompts.test.mjs`. `tests/core.test.mjs` pins only `DECISION_SYSTEM_TEXT.length`.
9. If you change a system cap on purpose, update `PROMPT_SYSTEM_CAPS` and its `deepEqual` pin in `tests/m3-prompts.test.mjs`.
10. Update rule and direction assertions in `tests/core.test.mjs`, `tests/m3-prompts.test.mjs`, and `tests/m3-flow-host.test.mjs`.

`npm test` and `npm run test:platform` use pure code or scripted model doubles. They prove that code and flows agree with a prompt, not that a real model follows new wording. Before you ship prompt wording changes, test them in a real-model lab.

### Test file map

`package.json` lists test files explicitly. `npm test` runs `scripts.test` and `npm run test:host` runs `scripts["test:host"]` through `node --test`. A new `*.test.mjs` file runs only after you add its path to the matching script in `package.json`.

- Core and rules (`npm test`, in `tests/`): `core.test.mjs`, `world.test.mjs`, `act.test.mjs`, `check.test.mjs`, `moves.test.mjs`, `history.test.mjs`, `backup.test.mjs`, `m3-direction.test.mjs`, `m3-records-reducer.test.mjs`, `m3-prompts.test.mjs`, `speaker-labels.test.mjs`, `settings.test.mjs`, `tavola-settings.test.mjs`, and `art-auto.test.mjs`.
- Client and build (`npm test`, in `tests/`): `reader.test.mjs`, `story-lines.test.mjs`, `cp5-read-return.test.mjs`, `cp6-look-motion-hints.test.mjs`, `cp7-art.test.mjs`, `cp8-art-generation.test.mjs`, `art-auto-client.test.mjs`, `art-auto-controller.test.mjs`, `art-auto-root.test.mjs`, `client.test.mjs`, and `build.test.mjs`.
- Host routes (`npm run test:host`, in `tests/`): `host.test.mjs`, `opening-host.test.mjs`, `turns-host.test.mjs`, `history-host.test.mjs`, `backup-host.test.mjs`, `redaction-host.test.mjs`, `reader-host.test.mjs`, `m3-flow-host.test.mjs`, `m3-setup-host.test.mjs`, `turn-feedback-host.test.mjs`, `speaker-labels-host.test.mjs`, `settings-host.test.mjs`, `tavola-settings-host.test.mjs`, `story-lines-host.test.mjs`, `art-auto-host.test.mjs`, `art-auto-reserve-host.test.mjs`, `art-host.test.mjs`, and `art-generation-host.test.mjs`. All run against `tests/fake-host.mjs`. `scripts/lib/png-fixture.mjs` writes small deterministic PNG files with Node `zlib` for media and browser image tests.
- Shared host helpers (never in `package.json`): `tests/fake-host.mjs` (`callKindOf`, `narratorCalls`, `decisionCalls`) and `tests/host-kit.mjs` (`createHost`).
- Shared pure helpers (never in `package.json`): `tests/core-helpers.mjs` and `tests/hash.mjs` (`sha256`).
- Platform proof (`npm run test:platform`): `scripts/platform/run-platform.mjs` runs steps from `scripts/platform/flows/`. See [Stock-Engine platform proof](#stock-engine-platform-proof) for flow filenames, support modules, and setup.
- Automatic painting modules: `src/core/art-auto.ts` owns the document, claims, and reserve-mode rules. `src/client/art/auto-plan.ts`, `auto-controller.ts`, `auto-root.ts`, and `auto-deps.ts` own planning, the serialized runner, campaign-root wiring, and API dependencies. `auto-settings.tsx` and `auto-status.tsx` own the settings and status views. `src/server/service.ts` owns the art-auto GET/PUT routes, and `src/server/art-jobs.ts` owns automatic reservation claims. Their tests are listed above.

### Tavola settings and model defaults

One Tavola-wide settings document (`tavola-settings`, id `tavola:settings`) holds the default connection ids for the five model roles (Narrator, Planning, Records, Speaker labels, Image), `storeRawModelOutput` (Debug), `paintAutomatically`, and `portraits`. It is a singleton in the document store with compare-and-set writes, separate from every campaign document. The built-in defaults keep automatic painting On and Portraits at `one`. Each campaign keeps its own automatic-painting switch in a separate art-auto document.

- Routes: `GET /api/tavola/settings` returns the stored document or the built-in defaults (`src/core/settings.ts` `DEFAULT_TAVOLA_SETTINGS`) with a null revision, writing nothing. `PUT /api/tavola/settings` replaces the whole shape under `expectedRevision` and answers 409 with the current revision on a stale write. Settings writes touch no campaign document and make no model call.
- Automatic painting routes: `GET /api/tavola/campaigns/:id/art-auto` reads the per-campaign document under the campaign queue without model calls or automatic work. `PUT /api/tavola/campaigns/:id/art-auto` accepts `{expectedRevision, paintAutomatically, stopped}` under CAS. It preserves the server-owned claims. `stopped: null` resumes painting. Imports create this document Off with no claims, and backups never carry it.
- Null meanings stay today's: Planning and Records null mean Same as Narrator, Speaker null means Off, Image null means no image connection. Narrator null means no default is set.
- The Tavola settings screen (`src/client/views/tavola-settings.tsx`) opens from the Campaigns screen and from the play Menu. It renders one connection row per role plus Debug, Portraits, and Automatic painting. Save, Discard, loading, saving, conflict, and failure states keep every edit. A load failure offers Retry. A conflict offers Reload latest and warns that reloading replaces unsaved edits.
- Defaults copy at creation only. A genuinely new Setup draft (no campaign, no stored draft) fills untouched rows when the settings read settles. Untouched rows say "From Tavola settings" until a manual pick or the first save. Existing stored drafts and saved campaigns never re-derive from later default changes, and Campaign Settings edits only its own campaign.
- Setup offers Save as Tavola default on every role with a missing default and a concrete connection, including Image. Checked choices write the global settings through one CAS PUT after the campaign save succeeds. A settings conflict or failure never loses campaign edits. A zero-campaign-change Save still runs a pending defaults write, so checkbox-only saves and retries work.
- Setup gains a Speaker labels row: with a Speaker default the draft starts there; with none the player can choose a connection or turn labels Off. Only a completed lookup with `available: false` blocks starting in the Narrator, Planning, or Records row. A lookup error leaves Start available and offers Revalidate, which runs the lookup again even for the same connection id. Planning and Records can return to Same as Narrator and Speaker labels can stay Off. There is never a silent substitute model.
- When the settings read fails, Setup stays usable with manual choices and says "Tavola settings could not be loaded. Choose models for this campaign, or Retry." Retry fills only untouched rows, including Image and Debug. It preserves manual choices and explicit nulls made during the outage. An explicit Speaker Off survives a current draft reload and a failed save. Only a legacy draft with no Speaker key inherits the campaign's Speaker value.
- Import counts as creation for models. Backups still carry no connection ids (a backup carrying one is refused), and import fills the five empty fields from the current defaults while preserving the campaign's own Debug value. An unreadable settings document leaves the fields empty instead of guessing. Import never creates or updates the settings document, and backups never carry it. Import creates the separate art-auto document Off with no claims.

### Add a Turn invariant

Choose the validator that owns the rule scope, and do not copy rules between validators.

- `validateCheckOffer` (`src/core/check.ts`) owns stored offer rules for one offer: `CHECK_OFFER_KEYS` allowlist, dice bounds, and tier match. It also checks `baseTier` and `edge` shift, text caps, `backOff` pairing, and `pressureId` syntax. Pause versus instant follows `baseTier`, not the shifted tier. An instant `baseTier` must store `backOff: "allowed"` with no `onBackOff`. A paused `baseTier` keeps `backOff: "none"` on a forced offer.
- Stored Turn and pending-check callers pass `allowLocalPressure: false` to `validateCheckOffer`, so `new:pressure:` refs fail there.
- `validateCheckDecision` (`src/core/decision.ts`) owns model Check decision JSON, not stored offers, and builds offers with `offerForCheckTier`. Both `offerForCheckTier` and `isInstantOffer` in `src/core/check.ts` read `baseTier` for instant versus pause and `onBackOff` pairing. Target and odds come from the shifted tier.
- `validateTurnDocument` (`src/core/turn.ts`) owns whole-Turn rules and links among `kind`, `request`, `response`, and `operations` (`checkOps`). It also links `roll`, `backOff`, `direction`, `move`, and chapter fields against `stateAfter`. An offering act with an instant-base offer stores `roll` and keeps `stateAfter.pendingCheck` null. A `roll` Turn rejects an instant-base offer with `check.instant_roll`.
- `validateWorldSnapshot` (`src/core/world.ts`) owns snapshot record bounds and `RULES.caps`. `validatePendingCheck` (`src/core/check.ts`) owns pending-check IDs and result fields and rejects an instant-base offer with `pendingCheck.instant_offer`. `validateCorrectionEdits` (`src/core/correction.ts`) owns correction allowlists and edit rules. Do not duplicate these in `validateTurnDocument`.
- `validateProgressDocument` (`src/core/progress.ts`) owns `lines` and `activeLineId` schema rules: at most `PROGRESS_LIMITS.linesMax` (32) lines, UUID line ids, non-blank names up to 80 code points, Turn refs indexed in `nodes`, `forkTurnId` on `tipTurnId`'s ancestor chain or equal to it, and `activeLineId` null or a stored line id. Pure line plans (`planExplicitHeadMoveLine`, `planNamedLineCreate`, `linesAfterCommittedTurn`) and line name helpers live in the same file. Bookmark part validation and the three part-preserving merge helpers live in `src/core/annotations.ts`.

`parentSnapshot` limits:

- `validateTurnDocument` reads `options.parentSnapshot` for four checks. They check `due` record state in parent, story-copy pressure removal against parent, parent `storyEnded` for a `"story"` trigger, and `world_resolves` chapter card `choice` closing the parent live main thread.
- Callers that omit `parentSnapshot` skip those four checks. The store create path (`TavolaDocumentStore.createTurn`) and correction pre-write omit it. Publication in `TurnPipeline` passes it. `validateBackupEnvelope` passes a parent `stateAfter` only when that parent Turn was already validated and is present in `validatedTurnsById`. Otherwise it omits `parentSnapshot`. Backup also checks the `world_resolves` card choice parent main link in its own parent-link pass.

Backup and regeneration coverage:

- The backup validator `validateBackupEnvelope` (`src/core/backup.ts`) runs `readCampaign`, `validateProgressDocument`, and `validateTurnDocument` on each Turn. It then checks cross-document rules that no single-Turn validator owns.
- Cross-document rules cover node correspondence and order, parent links, story points, `rngKey`, and `requestHash`. The `requestHash` must equal `sha256(canonicalJson(request))`.
- Backup also checks regeneration targets and historical rules. A regeneration target must be an earlier non-correction sibling of the same kind and parent.
- For act Turns it must keep the target action and `planOutputExhaustedAct`. All regenerated Turns must keep `rngKey`, and no earlier node may reveal the target check. Export and import both call `validateBackupEnvelope` through `BackupManager` (`src/server/backup.ts`).
- Regeneration copies come from `src/core/regenerate.ts`. `RegenerationPolicy` is defined in `src/core/regenerate.ts` and constructed in `src/server/turns.ts`. The Turn validator checks local statuses, and backup checks target links on import.

Steps:

1. Put a self-contained offer rule in `validateCheckOffer` (`src/core/check.ts`).
2. If you add a stored offer field, update `CheckOffer`, `CHECK_OFFER_KEYS`, and `cloneCheckOffer` together.
3. If the model supplies the field, update `validateCheckDecision` and `offerForCheckTier` in `src/core/decision.ts`.
4. Put a cross-field Turn rule in `validateTurnDocument` or a field helper in `src/core/turn.ts`.
5. Put a snapshot field bound in `validateWorldSnapshot` instead of `validateTurnDocument`.
6. Guard a parent-dependent rule for a non-null `options.parentSnapshot`.
7. Pass `parentSnapshot` at every call site that must enforce that rule.
8. Add a cross-Turn, target equality, or hash rule to `validateBackupEnvelope` in `src/core/backup.ts`.
9. If a rule changes copied data, update `RegenerationPolicy` in `src/core/regenerate.ts` and its construction in `src/server/turns.ts` together.
10. Add unit and backup tests in the matching files from the test file map.
11. If a rule affects regeneration routes or backup import, add cases in `tests/history-host.test.mjs` and `tests/backup-host.test.mjs`.
12. Add any new test file path to the matching script in `package.json`.

### Conclusion pacing and close invariants

Timing and direction rules live in `src/core/rules.ts`, `src/core/arcs.ts`, and `src/core/reducer.ts`. Hold derivation and prompt wiring live in `src/server/turns.ts`.

- **Fresh acts and priority.** Only `act` turns advance `plan.actCount`. Roll, Back off, and correction turns do not. Every direction except `pressure_trigger` needs an eligible fresh act. An eligible fresh act has `kind === "act"`, no check offer (paused or instant), and no delivered world move. Priority order stays `pressure_trigger`, `aftermath`, `closing`, `world_resolves`, `new_story`, `due`, `main_beat`, then `push`.
- **Approach.** `mainBeatDue` returns `"conclusion"` at main stage `turned` when `mainConclusionDue` is true or `actCount - stageAct >= mainConclusionBeatActs` (10). `selectTurnDirection` offers it only on the push path. The push path needs `parentIdleActs >= idleActsBeforePush - 1`, `holdAfterWin !== true`, no ancestor move delivered, and no pending move offer. The reducer sets `stage` to `"finale"`, `stageAct` and `conclusionDeliveredAct` to the approach act, and `mainConclusionDue` to false. `conclusionDeliveredAct` means the approach start act.
- **Arrival.** `closingDirectionDue` needs main stage `finale`, `conclusionDeliveredAct > 0`, `closingDirectionAct === 0`, and `actCount - conclusionDeliveredAct >= closingDirectionActs` (2). The narrow non-durable `arrivalHold` skips arrival only while `actCount - conclusionDeliveredAct <= arrivalHoldUntilActs` (3). In `turns.ts`, `arrivalHold` is `successRoll || questResolved` from the same hold ancestor as `holdAfterWin`. Thread progress (`advanced`) and player main closes set `holdAfterWin` but never `arrivalHold`. From approach act N+4, `arrivalHold` never holds arrival. The approach still uses combined `holdAfterWin`. The reducer sets `closingDirectionAct` to the arrival act and `finaleIdleActs` to 0.
- **`world_resolves` limit.** `worldResolvesDue(plan, actCount, rules)` needs `closingDirectionAct !== 0` and `finaleIdleActs >= 4` or `actCount - closingDirectionAct >= finaleLimitActs` (12). `selectTurnDirection` calls it inside the `eligibleFreshAct` block after `pressure_trigger`, `aftermath`, and `closing`. It returns null when `mainVacant` is true or main stage is not `finale`. `world_resolves` thus runs on the first eligible fresh act meeting either condition. A higher-priority direction or an already closed main prevents it. Ineligible fresh acts still increment `actCount` in the reducer. Check offers and delivered moves count toward the 12 and defer selection. No hold blocks `world_resolves`. `finaleIdleActs` resets only on recorded main-thread progress, main close, or chapter end. Records failure, check offers, Rolls, Back offs, and delivered moves leave it unchanged.
- **Pushes.** `selectPushThread` skips the main thread while `main.stage === "finale"`. A finale-only plan yields no ordinary push. Side threads can still push.
- **`startsFinale` reducer rule.** In `reducer.ts`, `startsFinale` needs three things. The direction is `main_beat` with beat `"conclusion"`, its `threadId` equals `currentMainId`, and `mainStageBeforeRecords` is `"turned"`. An explicit main `closedThreads` close or a same-turn terminal linked-quest close then applies as a finale player close. It sets `pendingChapterEnd` and `closeHow` from `mainCloseHow`. It never sets `mainConclusionDue`. The main leaves `plan.threads` before the direction effect, so that effect finds no thread and changes nothing. `ignoreMainClose` (Back off or a paused check left pending) removes the close first. In that case `mainConclusionDue` is not set either. At `open`, close stays ignored. At `turned` without `startsFinale`, explicit close stays ignored and sets `mainConclusionDue`. Terminal-only closes at `open` or `turned` without `startsFinale` do not close the main.
- **Records `finaleStarting`.** `turns.ts` passes non-durable `finaleStarting: true` in `RecordsPromptInput` only for the conclusion approach direction from stage `turned`. `prompt.ts` labels the main thread `(finale)` in Records. It also appends `RECORDS_FINALE_HOW_SENTENCE` to `RECORDS_CLOSED_THREAD_LINE`. Regeneration derives direction and `finaleStarting` from the same parent again.
- **`world_resolves` player choice (rev 3).** In `reducer.ts`, `worldResolvesPlayerChoice` needs all of these. The direction is `world_resolves` for the current main. `closedRaw` still holds that main id after close protections (`!ignoreMainClose`). `finaleChoiceFromResponse` returns non-null text (trimmed `finaleHow` cut to `closeHowMax`, never recap). The player branch skips `worldResolvesClosed`, so no `NOTICE_CODES.worldResolves` notice is added and `mainClosedByPlayer` stays true. Both `world_resolves` branches end the chapter on the same turn. After reduction, `chapterEnd` is non-null, `pendingChapterEnd` is null, `closeHow` is null, and `mainVacant` is true. No `aftermath` follows on the next act.
  - Non-durable `ReduceSnapshotSuccess.chapterChoice` carries the cut `finaleHow` for the player branch and null for the world branch. `turns.ts` carries it through `RecordsStepResult` and `ModelJobResult` to `buildChapterCard`. `buildChapterCard` uses `result.chapterChoice ?? (parentPlan.pendingChapterEnd !== null ? parentPlan.closeHow : null)`. Nothing new is stored in `stateAfter.plan`.
  - A terminal-only close, an explicit close without `finaleHow`, or no close on `world_resolves` is a world close (`choice` null and `world_resolves` notice present).
  - On the final chapter both branches make `storyEnded(plan)` true on that turn. `narratorStoryEndLineFor` emits the single `STORY END` line on that `world_resolves` turn. The next eligible fresh act runs the Story Plan (`trigger` `"story"`) with `new_story`, not `aftermath`.
- **Turn and backup validation of new closes.** `validateTurnDocument` in `src/core/turn.ts` owns the cross-field `world_resolves` card rule (error code `chapterCard.choice_world_resolves`). When `direction.kind === "world_resolves"` and `chapterCard.choice !== null`, it requires:
  - `kind === "act"`, `chapterEnd !== null`, `snapshot.plan.mainVacant` true, `pendingChapterEnd` null, and `closeHow` null.
  - `operations.threads.closed` containing `direction.threadId` (the main id recorded closed on this Turn; the world close records the same id, so this alone does not distinguish the branches).
  - Non-blank `choice` within `PROBE_LIMITS.closeHowMax` and no `world_resolves` notice in `notices`.
  - When `options.parentSnapshot` is non-null, parent live main id equal to `direction.threadId`.

  `checkChapterCard` and the snapshot checks still enforce card shape and chapter and story counters. `validateBackupEnvelope` runs `validateTurnDocument` on every Turn. Its own cross-document pass also checks a non-null `world_resolves` choice against the parent main id (`backup.chapter_card`). Neither validator restricts main closes by parent thread `stage`. Thus `startsFinale` closes and existing synthetic parent states pass. The stored Turn keeps no separate `finaleHow`; the card `choice` carries the cut text. These checks are the stored evidence of the player branch, an accepted trust boundary rather than independent proof of an explicit close.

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

The mirrored catalog is a snapshot. Official package updates appear in it only after the catalog branch is regenerated. To refresh the snapshot, run `npm run release:prepare -- --tag v0.4.3 --mirror <official catalog URL>`, publish the new `release/catalog.json` to the catalog branch, and wait for the raw cache window. To restore the official catalog in an Engine, remove `MARINARA_AGENT_CATALOG_URL` and restart the Engine.

Set the build output directory with `--out <dir>` or `TAVOLA_BUILD_OUT`. The default is `dist`. The build tests use this option with temporary directories. The build refuses a non-empty output directory that has no staging marker from an earlier build. The default `dist` directory is the only output directory inside the repository that the build accepts.

```powershell
npm run build -- --out C:\temp\tavola-build
```

Set the catalog provenance URL with `--catalog-url`. It accepts an `https://` URL only. When omitted, the provenance URL is `<base-url>/catalog.json`.

```powershell
npm run build -- --base-url https://github.com/owner/repo/releases/download/v0.4.3 --catalog-url https://raw.githubusercontent.com/owner/repo/catalog/catalog.json
```

The build output is deterministic. The same source and options give byte-identical files and hashes.

## Release preparation

`npm run release:prepare` builds the release assets for a public GitHub Release and a raw GitHub catalog branch.

```powershell
npm run release:prepare -- --tag v0.4.3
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

### Proof tiers

The proof runs in two tiers. The `--tier` flag selects the tier. The `TAVOLA_PLATFORM_TIER` environment variable also selects it. The flag wins. No flag means the full tier.

- Full tier (`npm run test:platform`): every registered step except the fast-only smokes. Use it before a release. Also use it when a change touches install, host APIs, or layout across flows. The target wall time is 8 to 10 minutes.
- Fast tier (`npm run test:platform:fast`): the real catalog, install, and Engine startup, the three compact smokes, and the secret scan. Use it for routine checkpoints. The target wall time is 3 to 4 minutes. This includes build, catalog, install, startup, and the scan.

### Parallel lanes (full tier)

The full tier runs its steps in three isolated lanes by default. A parent process partitions the step list and spawns one runner child per lane. It merges the lane results into canonical step order. Each lane is a separate process with its own Engine, data directory, work directory, and evidence subdirectory. It also has its own browser, scripted provider, catalog server, credentials, and port sub-range. The Engine checkout is read-only. All lanes share it. Engine ports come from disjoint sub-ranges of the registered range (20000-39000). Two lanes never probe the same port. The catalog server, its proxy, and the scripted provider bind ephemeral ports.

The parent writes `platform-results.json`, `platform-summary.md`, and `platform-artifacts.json` at the top of the evidence directory. Lane artifacts sit in `lane-0/`, `lane-1/`, and `lane-2/` subdirectories. The summary reports each lane status and duration. Each step records its lane id. The merge fails when a required step is missing, a step appears in two lanes, or a lane did not complete. Per-lane secrets scan records sit under each lane entry; the parent adds one canonical secrets scan over the merged evidence.

Lane assignment balances step durations. Every flow uses unique names for its global Engine resources, so any step can run after any other step on one Engine. The connection picker search matches across all account groups, so a flow finds its own connection row even when another flow created an image connection earlier on the same Engine.

The fast tier stays serial. Focused `TAVOLA_PLATFORM_STEPS` runs also stay serial. Set `TAVOLA_PLATFORM_NO_PARALLEL=1` to force a serial full run. Set `TAVOLA_PLATFORM_LANE_COUNT` to change the lane count.

The fast smokes are fast-only steps. The full tier does not run them by default. The deeper flows already cover their behavior. An explicit `TAVOLA_PLATFORM_STEPS` selection can name them in either tier.

- `fast_smoke`: one campaign created through Setup with an explicit connection. It runs a scripted opening, one Say act, and one Do act. It resolves one pending check through the UI Roll. It adds one no-model correction, one History view, and one real backup round trip. No artificial phase delays occur.
- `fast_layout`: a seeded fixture campaign at desktop, 390x700, and 200% host text. It checks whole-root overflow and keyboard drawer focus. It also checks the phone bar under real wheel input. One staged reveal runs with zero model calls on the reveal.
- `fast_reader`: a seeded fixture campaign in a clean browser context. It checks an unread Welcome back with no spoilers. It also checks one Find jump with target visibility and focus, one draft reload, and one real storage-event sync.

Step selection differs per tier. In the full tier, `TAVOLA_PLATFORM_STEPS` selects exactly the named steps plus their prerequisites. In the fast tier, `TAVOLA_PLATFORM_STEPS` adds optional modules to the base fast scope. A routine checkpoint that touches one area still proves the compact core. For example, when a change touches hints:

```powershell
$env:TAVOLA_ENGINE_DIR = "C:\path\to\engine"
$env:TAVOLA_PLATFORM_STEPS = "cp6_hints"
npm run test:platform:fast
```

This runs `catalog`, `install`, `fast_smoke`, `fast_layout`, `fast_reader`, `cp6_hints`, and `secrets_scan`. Prerequisite resolution deduplicates the shared `catalog` and `install` preparation. Unknown ids fail clearly. Optional fault and arc matrices stay full-tier scope.

The runner records the tier in `platform-results.json`, `platform-summary.md`, and `platform-artifacts.json`.

### Prepare the Engine checkout

Use a separate checkout of Marinara Engine at the baseline commit. Do not change its files. Run these commands from the Engine directory:

```powershell
git clone https://github.com/Pasta-Devs/Marinara-Engine.git engine
git -C engine checkout 1d64edd2b2a1d78143671fb9532148bdf0076de1
cd engine
corepack pnpm install --frozen-lockfile
corepack pnpm build
```

The script does not build the Engine. It fails when the Engine `HEAD` differs from `1d64edd2b2a1d78143671fb9532148bdf0076de1`.

The script also needs OpenSSL for the throwaway test certificate authority and an installed Chrome or Edge browser. Git for Windows includes OpenSSL at `C:/Program Files/Git/usr/bin/openssl.exe`. Set `OPENSSL_PATH` to use another OpenSSL binary. The script does not download a browser.

### Run the proof

From this directory, set `TAVOLA_ENGINE_DIR` to the built Engine checkout and run the command:

```powershell
$env:TAVOLA_ENGINE_DIR = "C:\path\to\engine"
npm run test:platform
```

For a routine checkpoint, run the fast tier instead:

```powershell
$env:TAVOLA_ENGINE_DIR = "C:\path\to\engine"
npm run test:platform:fast
```

The script creates a fresh work directory under the OS temporary directory, builds Tavola into fresh directories under that work directory, starts the isolated Engine with a fresh `DATA_DIR`, and stops all processes when the run ends. It does not change the working tree `dist` directory. It fails when any step fails, when the Engine checkout status changes, when the cleanup checks fail, or when the secret scan finds a per-run credential or scripted provider key in the platform evidence directory or in repository files.

The full tier runs in three isolated lanes by default (see "Parallel lanes" above). Set `TAVOLA_PLATFORM_NO_PARALLEL=1` to run it serially in one process.

The full tier proof has 21 steps:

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
   - It also runs Say and Do turns, phase labels, collapsed fill-only Ideas, Leads and Quests, world time, the Carrying list, and the World character traits line. It checks the quoted Say line and that a Say act has no Do action label. On a paused Say check it checks both `Your action: <text>` on the card and the quoted Say line above the prose. It checks closed scene fact visibility in public and GM Facts.
   - It checks the collapsed Story plan spoiler, the Planning default in Settings, and the Records Connection picker and clear state. It also checks one Records failure with working links.
   - It runs a risky check with Roll by keyboard, a desperate check with Back off and its cost, a forced hard check with Roll only, an easy instant check with the job roll and Ideas, the act admission text, and a no-model correction. It checks the d20 target lines, the natural note, the d20 roll line, and the absence of a partial success band and cost rows. It also checks GM notes with the unknown NPC known-name control.
   - It checks the turn notes row below the composer: thumb set, switch, and clear by mouse and keyboard, add, edit, and cancel with the draft retained, a confirmed save that moves no focus or scroll, plain-text multiline note rendering with no HTML parsing, reload persistence, confirmed deletion that keeps the rating, and zero provider calls for every note operation.
   - It also runs a separate Speaker Proof campaign for book-style speaker name lines and quote-word correction. The scripted provider classifies the speaker system opening first, returns deterministic valid label lines, and holds and releases speaker replies through provider control instead of fixed sleeps. The segment covers Off by default with zero label calls on a quoted opening, the Settings Speaker labels connection picker with its staged Off selection and separate Save speaker connection command, a held label reply while the Turn commits and plain prose shows, known-name lines with a visible You after release and no reload, click, focus, scroll, or live-region change, exactly one provider call across server and client ensure and polling, an older History Turn ensure with a stale-response guard, per-quote keyboard correction through silent quote-word links and the Who said this dialog with persistence and zero model calls, no visible Not sure or Not spoken name line, Off hiding stored labels and stopping calls, a persisted invalid reply that needs a manual Retry speaker labels command and does not retry on reload, and an unsupported quote layout that shows a note with no Retry.
   - It checks an expected call kind for every scripted provider call.

5. `history`: the browser starts a campaign with a typed Story pitch and checks that no Pitch call runs. History regenerates an act with a check. The new version has new prose and makes no Plan, Replan, or Check decision call. The browser moves to a previous version, loads a save point, and checks the History check d20 target line and the History GM data block while GM notes are on. The block shows timing, the Story plan call, Narrator, Check decision, and Records status, with prompt characters, estimated prompt token limits per attempt, prompt cuts, and provider prompt tokens shown separately for each available model. Each call shows raw model output in a collapsed section. The block never shows pre-rolled dice. GM notes on an independent imported fixture campaign show its stored Pitch history row. The flow also checks the turn notes row after the selected turn body and before Versions: it annotates the exact selected Turn id, the Versions head-move control reaches the original inactive version because it has no path entry in that graph, that version keeps its own rating and note while the sibling stays empty, and every note operation and head move makes no provider call.
6. `backup`: the browser exports a format 16 backup, refuses a format 15 backup and a format 4 backup from 0.3.0-beta.2 with the older-version message, imports the valid backup through Campaigns, checks the remapped campaign, world time, pitch history, character traits, stored `lines` and `activeLineId`, the cleared Planning connection, and the missing connection state, and plays one Act with Check decision, Narrator, and Records calls. It then runs the portable-backup proof: exports a story + art ZIP through Settings (route-handler bytes match the downloaded file), imports it through Campaigns (request bytes match the file) and sees the restored place painting display in Play, and refuses corrupt and missing-art ZIPs with no partial import and no provider calls.
7. `beta9`: a scripted Records reply sets a promise due time and NPC `knows` entries on a Say act whose scripted prose also voices the Say words. The flow covers the Say hide rule on that existing turn. Play omits `turn-say` and History omits `history-turn-say` with GM notes off and on. With GM notes off, the separate quoted Say line and `history-gm-hidden-say` do not render, and this fixture's deliberately non-verbatim exact `action.text` stays out of the selected turn body. With GM notes on, `history-gm-hidden-say` inside `history-turn-gm` has exact `textContent` `Your words (hidden above the prose): <original>`. No `sayCovered` key appears in Turn detail, normal view, or GM view. Those display checks and GM toggles make no provider calls, and GM notes return to off before the knows checks. Reusing this turn avoids adding a turn job to `JobManager`, whose `DEFAULT_MAX_JOBS` cap is 64 for a 10-minute TTL. The World tab shows the Due line. People shows both knows lists with GM notes on. No-model corrections change the due day and part and the `npc:1` knows list with no provider call. After a reload, the World tab shows the corrected Due line and People shows the corrected knows list.
8. `finite_story`: a scripted two-chapter story runs to its story end. The chapter Replan opens chapter 2. The chapter cards mark chapter 2 as the story end. The World tab shows the story-end line. Play shows **Story complete** and the new-story prompt. When Play returns from the World tab with a chapter-end card on the live page, the flow clicks **Turn the page** to reveal the composer locally. The next act runs the Story Plan with the `story` call, a `new_story` direction, and a fresh main thread. The story counters move to story 2 at chapter 3. The old quest stays active. The unreferenced resolved pressure is removed, and the new story pressure is created. The World tab shows `Story 2 · Chapter 1 of 2`.
9. `reader_return`: the browser checks monotonic device-local read state per campaign and durable line, page-bottom latest read marks, and no unmarking on scroll back. Find lazy-loads earlier chapters over public reader pages and searches only read recaps and reached public projections, with exact scope and omitted-range notes while an older window remains unloaded. Results open the selected Turn inside its chapter scroller viewport or open the person panel with Back query restore, with zero model calls, including delayed cross-chapter target loads. Escape on the Find input clears a non-empty query first without reaching a host window keydown listener. Leaving during a held Narrator write and committing while away shows Welcome back with **New turn**, no unread recap, person, location, or fact, and read-only anchor context. While the latest Turn is unread, masthead, dock Here & Now text and `aria-label`, and opened Here & Now from both masthead and dock controls show last-read material and never the unread location or person, and the rail Due line stays hidden for an unread Turn's due record until the Turn is read. Story so far and Find stay locked until the player reads the Turn; as a deliberate tightening of the no-spoiler rule, full Story so far drawer and rail (including Places, locked row metadata, and rail Due line) never expose unread location, person, fact, or due strings until the Turn is read. The flow also covers quiet reopen from Story so far, dismissal across reload, close scroll compensation, Escape outside Tavola's host leaving Welcome back open, corrupt device storage recovery, pagehide draft flush, reload and browser-restart draft persistence with **Continue draft**, fresh-line read seeding at a read branch point (`Latest turn` label and unlocked read recap before scrolling), per-line draft isolation at a shared head, explicit clear scope, draft survival across stacked no-model corrections with corrected location projection in Story so far, Find, and Welcome back on base Turn ids, cross-tab stale storage writes not regressing in-memory read rows on real `storage` events, draft survival through reader refresh faults, and Retry versus Check again request identity and model-call counts. At 390x700 phone size it checks Find, unread masthead/dock/Here & Now no-spoiler rules, locked unread recaps, and computed geometry and screenshot evidence that the Welcome back action row and read action sit above the dock fade (`cp5-phone-welcome-back-geometry.json`). It runs in a dedicated browser context created with `serviceWorkers: "block"` so Playwright route interception sees job and reader GETs rather than the Engine service worker. It restarts the isolated Engine first to clear the in-memory job retention map, and holds or overrides scripted Narrator, Decision, and Records replies through `scripted-provider.mjs` control methods without fixed sleeps.
10. `roll_bands`: imports four deterministic current-save-version backup fixtures (one per check band: `critical_success`, `success`, `miss`, `critical_miss`) through the real backup import API, then executes exactly four real Roll paths. Each fixture campaign holds an opening Turn and one Act Turn whose pending check result was computed offline from a fixed seed and pre-selected rngKey, so the dice outcome for each band is deterministic. The server owns each Roll result: it copies the pending check result into the Roll Turn exactly as in live play. The browser then verifies the four computed band styles are pairwise distinct, hit testing, clipboard copy with exact turn text, Dark and Light rendering, and the 390x700 phone shell, with zero model calls during browsing. The fixture builder is `scripts/platform/flows/roll-bands-fixture.mjs`; its rngKeys are verified against the production `rollCheck` in `tests/roll-bands-fixture.test.mjs`.

11. `responsive`: one Play screen runs at 390 CSS px, 390×700 CSS px short phone, and at 200% host text size. It checks overflow, labels, removed Try controls, keyboard fill from collapsed Ideas, and keyboard operation. It also checks the play shell in Dark and Light themes with art off, rail and Here & Now drawers with Tab containment and Escape focus restore, scene-heading mouse time versus Turn keyboard time targets, Story so far drawer, the phone action bar gradual proof (real-wheel monotonic p at 390x700 and 390x600, 56px release, Hide/re-arm, strip-tap Ideas lifecycle, sign labels), phone reading prose minimums with Ideas tucked and open, draft preservation across collapse and expand, and earlier chapter pages with computed chapter announcements under reduced motion, per-turn Here & Now, Turn notes for the selected Turn id, Copy and Save-as-text on an earlier page, and no head move or new nodes. The layout proofs run on independent imported fixture campaigns (story-layout and finite-lines) with explicit role connection ids.

12. `look_follow`: hour colours and the painting background layer follow the actual scene/time boundary at 55% of the visible viewport on desktop and at 390x700. The proof checks the 1.4-second painting and tone cross-fade after the settle, plus instant reduced-motion behavior. One Turn gets a deterministic same-origin fake place painting, another keeps none; the proof asserts a meaningful computed colour change across the hour boundary, neutral background without a painting, and no model calls or durable writes from scrolling. It imports its own story-layout fixture campaign.

13. `touch_focus`: in a real hasTouch 390px context, branching from a mid-page Turn lands at p=1 with the Say/Do group focused and the textarea not focused; Turn the page activation keeps the same focus rule. It imports its own finite-lines fixture campaign and creates its own registered touch context.

14. `cp4_lines`: the bookmark and named-line checks on an independent imported finite-lines fixture campaign. It verifies bookmark toggle, bookmark route state, public reader flags (`bookmarked` and `bookmarkRevision` only), Marked drawer, reload persistence and clear, and no Play History entry outside the Menu. It also verifies earlier-page browsing with no line or head writes and no model calls, **Branch from this page** creating one named line `{fork=tip=target}` with the previous line's tip unchanged, the line chip name, the Lines drawer row count, and line selection opening the selected line's tip. It also moves head from History twice, once to an existing line's tip (reuse) and once to a non-tip turn (line creation), and checks on returning to Play without reload that the line chip name, the Lines drawer `aria-current` row and row count, and the rail other-lines block all match the refreshed campaign detail.

15. `cp6_look`: a dedicated browser context runs the Look preference checks on a campaign the flow creates through the real Setup UI. It checks device-local `tavola:prefs:v1` persistence with `tavola:look-theme` sync, larger story text that leaves the host root font size unchanged, art-off behavior that keeps the saved painting setting, Play notes version-dependent default (Off on the 0.4.0 public release, On on prerelease builds) with Turn-ID keyed ratings preserved through Look Off/On and History unchanged, and Look Ideas Shown/Hidden explicit-click-only `ideasHidden` updates across scroll and reload with drafts kept.

16. `cp6_motion`: a dedicated browser context runs the motion and staged-reveal checks on its own Setup-UI campaign. It checks Match Marinara and On motion choices driven by live host `reduceAmbientEffects` and device `prefers-reduced-motion` without Engine localStorage fallback or host writes, staged instant reveal in both motion modes with identical stored result order and announcements, immediate reveal when reduced motion turns on mid-roll with zero server or model calls, and no hint claim or display while a location-changing instant Turn is staged with the scene hint after Roll.

17. `cp6_hints`: a dedicated browser context runs the hint storage and check-hint checks on its own Setup-UI campaign. It checks `{retiredIds,turnId,hintId}` hint storage, one hint per Turn with no replacement after irrelevance, permanent retirement on use or Got it, no `?fresh` or Reset controls, check hint above the active quiet-table veil and undimmed at 390×700 and 390×667 with odds, stake, rule/strength, Back-off cost, and buttons together and visible prose, 390×700 slim-active check hint Got it focusing visible non-inert slim Roll, corrupt storage recovery, and zero page or console errors. The check-hint phase sets a deterministic hint-retirement baseline that the former monolith reached through earlier sections.

18. `cp6_integrations`: a dedicated browser context runs the phone, two-tab, and chapter-pagination checks. It checks monotonic cross-tab retirement unions and storage-event repair with real two-tab stale-write retirement convergence, fresh 390×700 compact phone first-turn and Here & Now hints on reachable controls with phone Got it never focusing textarea and 200% host text phone-bar flex budget keeping hint card bottom and every dock-foot button at or above innerHeight (verified by visible intersection and settle recheck) with prose visible and non-vacuous internal hint scroll only when overflow exists, the tucked-phone masthead Here & Now hint case, visible-only modal focus/inert containment, same-chapter reader pagination that never triggers Chapters hint plus a two-chapter positive control, and the strict Load-earlier click with response-backed advancement.

19. `cp7_art`: a separate art foundation proof (`scripts/platform/flows/cp7-art.mjs`) in its own browser context on a campaign the flow creates through the real Setup UI. Its manual campaigns keep automatic painting Off and create no claims. It restores the prior Tavola settings after the run. The proof checks creation and Settings **Art and portraits** fields, Image connection picker selection and clear, the exact request/fallback cost copy, `listCharactersPage`/`listPersonas` link choices, and saving owner links. It checks linked sprite, avatar, and player persona portraits with `imageConnectionId` null and no model calls. It checks source priority, image-error fallback from a failed sprite to an avatar and then to no image and no trigger button, no image for an original unlinked NPC, hidden NPC links kept out of public responses, and lightbox focus containment over a drawer. It checks Art Off on desktop and 390x700 phone with zero images, initials, or `figure-open` buttons and keyboard Tab never landing on a hidden portrait control. It seeds explicit portrait, figure, and place assignments, checks assignment priority and cross-line place reuse on an exact `placeKey` without covering prose, and restarts the isolated Engine with an admin secret and `MARINARA_REQUIRE_ADMIN_SECRET_ON_LOOPBACK` to prove `<img>` loads `media: true` and Engine media URLs while non-media package routes refuse requests without admin access. It restores normal Engine environment afterwards. The art flow also checks Setup/Settings over-limit, deleted-owner, no-introduced-people, and link states with settled modal captures, fallback-trigger lightbox starting candidate and unavailable fallback, non-tabbable-before-load and focused-trigger heading focus fallback, all-URL failure across Here & Now, chips and margin, 60x60 margin avatars and open badges, book-style speaker name lines and quote-word correction on desktop and phone, with prose faces that open the figure-first lightbox, speaker-correction parity, and byte-for-byte unlabelled DOM after Off, dirty NPC unlink survival across head-change link filtering without hidden-link loss, and unknown-to-known correction Person drawer art fetched by correction head ID while display keeps the base Turn ID. It also checks figure framing, the real-size top-38% face crop, and figure-first lightbox candidates with full-body sprites.

20. `cp8_art`: runs `scripts/platform/flows/cp8-art-generation.mjs` against the deterministic `engine-image.ts` fake on its own art foundation built by `setupCp8ArtFoundation` (its own campaign created through the real Setup UI, local image model row, linked character card with avatar and sprite, and a no-model correction that introduces a hidden NPC at a new head Turn). Manual campaigns keep automatic painting Off before the Image connection is selected. This proof checks Tavola's own prompt review, generation after a stock preview mismatch, and discard after a response prompt mismatch. It also checks confirmed Close, Escape, and Art Off discard, fresh targets, correction-head person reservations, heartbeat failure after restart, linked and original portraits, measured grades, exact-place manual reuse, no automatic paid retry, and neutral canvas-failure colors. It covers one/two Portraits modes, three-quarter and full-body figure requests, server-validated committed-head references, and partial failure that keeps the saved head with a full-body-only manual action. A final automatic-art sequence enables the per-campaign switch and proves automatic reserve mode, one fake generation per target, banner installation, one generic announcement, reading-anchor scroll compensation with focus kept, the insertion fade under normal motion, and the reduced-motion ready-review line with its controller-owned dialog. It writes `cp8-art-generation.json` and focused screenshots.
21. `secrets_scan`: the final scan checks the platform evidence directory and repository files for the per-run credentials and the scripted provider key.

The script writes `platform-results.json`, `platform-summary.md`, and PNG screenshots to the evidence directory. The results file contains the tier, the Engine commit, version, Capability API, Tavola version, artifact hashes and sizes, step results and timings, cleanup results, and the secrets scan result. It does not contain credentials, prompt text, or model prose.

### Evidence location

The evidence directory defaults to `<work>/evidence` in the platform work directory. Set `TAVOLA_PLATFORM_EVIDENCE_DIR` to write the results and screenshots to another directory.

### Evidence policy

Each run uses a fresh evidence directory. The runner refuses a non-empty evidence directory. It never deletes existing evidence. Use a new directory for each run.

The runner writes `platform-results.json`, `platform-summary.md`, and `platform-artifacts.json`. The artifact manifest lists every file in the evidence directory with its size and SHA-256 hash. The runner writes the manifest last, after all other files are final. The manifest excludes only itself. A missing manifest or a manifest write failure fails the run.

The fast tier keeps a small evidence set. It writes the results, the summary, the artifact manifest, and three canonical screenshots. Full failure traces, DOM snapshots, console tails, and request tails are written only when a step fails.

The full tier keeps the broader release visual set and all computed assertion results. Success-only debug dumps are not written. Failure-only diagnostics are written when a step fails. The parent manifest and the lane manifests each count the physical files under their own directory. They do not double-count files.

The flow modules are `scripts/platform/flows/install.mjs`, `setup.mjs`, `story.mjs`, `history.mjs`, `backup.mjs`, `due-knows.mjs`, `story-end.mjs`, `reader-return.mjs`, `cp3-bands.mjs`, `roll-bands-fixture.mjs`, `responsive.mjs`, `responsive-helpers.mjs`, `phone-bar.mjs`, `look-follow.mjs`, `touch-focus.mjs`, `cp4-story-lines.mjs`, `cp6-harness.mjs`, `cp6-look.mjs`, `cp6-motion.mjs`, `cp6-hints.mjs`, `cp6-integrations.mjs`, `cp7-art.mjs`, `cp8-art-generation.mjs`, `fast-smoke.mjs`, `fast-layout.mjs`, `fast-reader.mjs`, `fixture-kit.mjs`, `fixtures.mjs`, and `shared.mjs`. The runner is `scripts/platform/run-platform.mjs`. `scripts/platform/support.mjs` holds the certificate, catalog, proxy, Engine process, and API helpers. `scripts/platform/browser-proof.mjs` holds the Playwright helpers. `scripts/platform/scripted-provider.mjs` is the deterministic loopback OpenAI-compatible provider.

The runner gives the isolated Engine a port from the registered range, so no local outbound socket takes it during the Engine start. It waits for the health route and fails fast with the Engine log tail when the Engine exits first.

### Environment overrides

| Variable                          | Required | Default                                     | Effect                                                                                                                                                                                     |
| --------------------------------- | -------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `TAVOLA_ENGINE_DIR`               | yes      | none                                        | Path to the built Engine checkout at the pinned commit.                                                                                                                                    |
| `TAVOLA_PLATFORM_TIER`            | no       | `full`                                      | Proof tier: `full` or `fast`. The `--tier` flag overrides this variable.                                                                                                                   |
| `TAVOLA_PLATFORM_WORK_DIR`        | no       | `<temp>/tavola-platform-<timestamp>`        | Fresh work directory for the Engine data directory, certificates, and logs.                                                                                                                |
| `TAVOLA_PLATFORM_EVIDENCE_DIR`    | no       | `<work>/evidence`                           | Directory for `platform-results.json`, `platform-summary.md`, and screenshots.                                                                                                             |
| `TAVOLA_PLATFORM_BROWSER_CHANNEL` | no       | tries Chrome then Edge                      | Installed browser channel or path to a browser executable.                                                                                                                                 |
| `TAVOLA_PLATFORM_STEPS`           | no       | tier default                                | Comma-separated step ids. Full tier: exactly these steps plus prerequisites. Fast tier: these modules added to the base fast scope. Prerequisites resolve automatically. Unknown ids fail. |
| `OPENSSL_PATH`                    | no       | Git for Windows path or `openssl` on `PATH` | OpenSSL binary for the test certificate authority.                                                                                                                                         |

### Optional Stable Horde soak

Run this non-CI soak only after the full fake-seam platform proof passes. It installs the build in a fresh isolated Engine and selects the saved image connection and model through the Engine connection API. It then uses the avatar-generation route for one original portrait and one people-free place. Each image has one bounded request. The script never retries a provider failure. It records free-preview differences, generation response checks, queue waits, worker failures, and visible art.

Set `TAVOLA_CP8_PREVIEW_ONLY=1` to run only the two free previews. This mode restarts the Engine between reservations and fails if any generation request occurs.

```powershell
$env:TAVOLA_ENGINE_DIR = "C:\path\to\engine"
$env:STABLE_HORDE_KEY_FILE = "C:\path\to\private\stable-horde.key"
$env:TAVOLA_HORDE_EVIDENCE_DIR = "C:\path\to\evidence\art\horde"
node scripts/platform/cp8-horde-soak.mjs
```

The script reads the key file and passes the key directly to the isolated Engine connection API. It never prints or logs the key. The evidence scan checks every output file for the key. A provider failure is a recorded outcome and sets a failing exit code. The script makes no automatic retry.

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
- Package version: `0.4.3`
- Manifest schema version: 2
- Capability API: 1.869
- Engine range: `2.5.4` to below `4.0.0`
- Built against: Marinara Engine `2.5.4`, commit `1d64edd2b2a1d78143671fb9532148bdf0076de1`
- Home slot: `home-browser-tab`, element `marinara-capability-tavola`

The Capability API minor is one constant in `src/manifest-meta.mjs`.

## Capability API requirement

Tavola requires Capability API 1.869 or newer. This value covers the host interfaces that Tavola uses:

- `api.runtime.logger` (1.1) and `api.runtime.persistence.documents` (1.4).
- The language model facade, with `resolveForRequest` and `fitContext` (1.6).
- Language model usage fields arrived in Capability API 1.6. The 1.869 minimum is newer than 1.6, so every supported Engine has these fields.
- The `home-browser-tab` slot and the `homeBrowserTab` contribution with `iconPaths` (1.8).
- The client host module namespace `__MARINARA_HOST__` for `react`, `react/jsx-runtime`, and `react-dom/client` (1.341).
- `api.files` and `api.registerRoutes` for package files and web-standard routes (1.866).
- Optional `api.media` reads for bounded painting references (1.867).
- Parsed `query` and `body` on web-route handler context (1.868).
- The `media: true` route flag for Engine-media-access file routes (1.869). `GET /campaigns/:id/art/:assetId` uses it so `<img>` loads registered campaign art without an admin header.
- `api.runtime.resources` character pages and rows (`listCharactersPage`, `getCharacters`, `listCharacters`, 1.819) and persona records (`listPersonas` with record `avatarPath`, 1.838). These list and resolve owner choices without private card REST calls.
- `api.runtime.sprites.resolve` (1.834) resolves selected or library sprite URLs for linked owners. All of these are below 1.869, so the minimum stays 1.869.

The client checks `capabilityProps.ui.pickConnection` before it uses the shared connection picker. An Engine without this method shows a message that the picker needs a newer Engine. Tavola does not use the host character or persona pickers.

## Public rules

- Do not edit generated `dist` or `release` files by hand. Use the build or release commands.
- Build and release tests must use `--out` with temporary directories.
- Do not import Engine source paths. Use the host facades and local structural types in `src/server/host-types.ts`.
- Keep generated output deterministic for the same source and options.
- Keep the catalog base URL on HTTPS.
- Do not put private documentation, credentials, private paths, private addresses, or Engine data in public files.
- Do not add a router, state library, or component catalog to the client.
