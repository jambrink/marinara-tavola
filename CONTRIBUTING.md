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

## Codebase reference

### Limits, ID patterns, and shared values

Not every numeric limit measures text. `RULES.caps` and item maxima count records or items. Dice limits count dice and sides, and Replan gaps count acts or story points. Token budgets count tokens. Byte limits count UTF-8 bytes.

Text and length units differ by layer:

- Field text validators count Unicode code points. `checkString` in `src/core/turn.ts` and `src/core/world.ts`, `checkText` in `src/core/correction.ts`, and `validateCheckOffer` in `src/core/check.ts` use `codePointLength` or `codePointsAtMost` from `src/core/canonical.ts`.
- Use `codePointsAtMost` for a new field text bound in core. Use `utf16Length` in the same file when you want UTF-16 code units.
- A few checks still read `.length` directly, such as `pendingMove.text` in `src/core/world.ts` and string slices in `makeNotice` in `src/core/notices.ts`. Check the local code before you assume a unit.
- Prompt character metrics and system caps count UTF-16 code units. `promptCharactersOf` and `largestPromptCharacters` in `src/core/prompt-base.ts` sum `.length`. Tests check system text `.length` against `PROMPT_SYSTEM_CAPS`.
- Prompt fitting compares tokens, not characters. `fitPromptBySteps` in `src/core/prompt-base.ts` compares `estimatePromptTokens` against `maxTokens` from `promptTokenBudget` or another caller value.
- Client `maxLength` attributes count UTF-16 code units. This covers correction descriptors and `maxLength` inputs in `src/client/views/`. A code point above U+FFFF takes two UTF-16 code units. For such characters, browser `maxLength` stops input before the server code-point limit.
- Route action text counts UTF-16 code units. `validateActBody` in `src/server/turns.ts` checks `trimmed.length > PROBE_LIMITS.actionTextMax` on the trimmed action text.
- Stored Turn action text uses code points. `request.action.text` in `src/core/turn.ts` goes through `checkString`. Text that passes the route UTF-16 limit also passes this code-point limit.
- Canonical JSON budgets count UTF-16 code units of serialized JSON. `canonicalJsonLength` in `src/core/canonical.ts` returns `.length`. `RULES.budgets` and `PITCH_HISTORY_LIMITS.charactersMax` use this measure.
- HTTP body caps and `BACKUP_MAX_BYTES` count bytes. `jsonByteLength` in `src/server/http.ts` uses `Buffer.byteLength(text, "utf8")`.

Limit tables and their owners:

| File                                                | Exports                                                                                                                         | What the bounds measure                                                                                                                                  |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/core/limits.ts`                                | `PROBE_LIMITS`                                                                                                                  | Text code points plus item, dice, and operation counts. `checkTextMax` is the shared check text bound.                                                   |
| `src/core/limits.ts`                                | `NPC_TEXT_LIMITS`, `QUEST_TEXT_LIMITS`                                                                                          | NPC and quest text field code points. Both maps read values from `PROBE_LIMITS`. Edit `PROBE_LIMITS` to change a value.                                  |
| `src/core/limits.ts`                                | `NPC_TEXT_FIELDS`, `QUEST_TEXT_FIELDS`                                                                                          | Key lists from `Object.keys` on the two maps above.                                                                                                      |
| `src/core/limits.ts`                                | `PITCH_LIMITS`, `PITCH_HISTORY_LIMITS`                                                                                          | Pitch text maxima in code points and cut sizes, plus the pitch-history canonical JSON bound.                                                             |
| `src/core/limits.ts`                                | `RAW_OUTPUT_LIMITS`                                                                                                             | Raw model output code points, attempt count, and truncation marker.                                                                                      |
| `src/core/limits.ts`                                | `PROTECTED_FIELDS`                                                                                                              | Field names that models and corrections cannot set. This is a name set, not a numeric limit.                                                             |
| `src/core/campaign.ts`                              | `CAMPAIGN_LIMITS`                                                                                                               | Setup text code points plus connection ID and save point bounds. `CAMPAIGN_FIELD_LIMITS` in `src/client/pure.ts` maps setup field names to these values. |
| `src/core/setup.ts`                                 | `GUIDED_LIMITS`                                                                                                                 | Guided text code points, cut sizes, and character or question counts. This module also re-exports `PITCH_LIMITS`.                                        |
| `src/core/check.ts`                                 | `CHECK_LIMITS`, `CHECK_TIER_TABLE`                                                                                              | Dice count and side bounds, `textCodePointsMax` for offer text, and tier thresholds with `instant` flags.                                                |
| `src/core/traits.ts`                                | `TRAIT_LIMITS`                                                                                                                  | Strength count and trait label code-point cap.                                                                                                           |
| `src/core/notices.ts`                               | `NOTICE_LIMITS`                                                                                                                 | Notice count and string slice lengths. `makeNotice` slices by UTF-16 code units.                                                                         |
| `src/core/progress.ts`                              | `PROGRESS_LIMITS`                                                                                                               | Interrupted and lost Turn ID list counts.                                                                                                                |
| `src/core/backup.ts`                                | `BACKUP_MAX_BYTES`, `BACKUP_ERROR_LIMIT`, `BACKUP_LOST_TURN_IDS_MAX`                                                            | Backup byte size and issue or ID count caps.                                                                                                             |
| `src/core/rules.ts`                                 | `RULES`                                                                                                                         | `caps` record counts, `budgets` canonical JSON sizes, and `direction` gaps. `clockSegments` and `pressureCadence` bound pressure clocks.                 |
| `src/core/prompt-base.ts`                           | `PROMPT_SYSTEM_CAPS`, `PROMPT_CUT_LIMITS`                                                                                       | UTF-16 system text caps and cut summary bounds. The fitter never cuts a system message.                                                                  |
| `src/core/prompt-base.ts`                           | `MAX_OUTPUT_TOKENS`, `PLAN_MAX_OUTPUT_TOKENS`, `PLAN_LARGE_MAX_OUTPUT_TOKENS`, `UNKNOWN_PROMPT_TOKEN_BUDGET`                    | Token output and prompt budgets. `promptTokenBudget`, `planOutputTokenCap`, and `recordsOutputTokenCap` derive call budgets.                             |
| `src/core/prompt-shared.ts`                         | `REPAIR_PACKET_LIMITS`                                                                                                          | Repair packet text bounds in UTF-16 code units through `truncateUtf16Units`.                                                                             |
| `src/server/service.ts`, `src/server/setup-jobs.ts` | `CAMPAIGN_BODY_MAX_BYTES`, `OPENING_BODY_MAX_BYTES`, `TURN_BODY_MAX_BYTES`, `CORRECTION_BODY_MAX_BYTES`, `SETUP_BODY_MAX_BYTES` | Request JSON body caps in bytes.                                                                                                                         |

Tests pin several limit values and maps. `tests/act.test.mjs` checks `NPC_TEXT_LIMITS`, `QUEST_TEXT_LIMITS`, and the derived field lists. `tests/m3-prompts.test.mjs` pins `PROMPT_SYSTEM_CAPS` values. Update these pins when you change a pinned limit. Client NPC and quest `maxLength` values read the shared maps directly.

ID and pattern sources:

- `src/core/limits.ts` holds record ID patterns: `RECORD_ID_PATTERN`, `NPC_ID_PATTERN`, `QUEST_ID_PATTERN`, `PRESSURE_ID_PATTERN`, `FACT_ID_PATTERN`, and `MOVE_ID_PATTERN`.
- The same file holds reference and key patterns: `LOCAL_REF_PATTERN`, `LOCAL_REF_PATTERNS`, `THREAD_ID_PATTERN`, `SAFE_REQUEST_ID_PATTERN`, `SHA256_HEX_PATTERN`, and `RNG_KEY_PATTERN`.
- `src/core/limits.ts` also holds `BARE_NUMERIC_ID_MAX` (999,999), `BARE_NUMERIC_THREAD_ID_PATTERN`, and `bareNumericId` for bare numeric model IDs. `REQUEST_ID_PATTERN` in `src/server/identity.ts` re-exports `SAFE_REQUEST_ID_PATTERN`.
- `src/core/ids.ts` holds document ID prefixes and `CAMPAIGN_ID_PATTERN` plus `isValidTurnId` and `isValidCampaignDocumentId`. `src/core/check.ts` holds `CHECK_ID_PATTERN` and `checkIdFor`.

Shared code and value definitions:

- `src/core/codes.ts` owns `NOTICE_CODES`, `FAILURE_CODES`, and `ROUTE_ERROR_CODES` plus their public and internal lists. Wire values must stay stable. Use these constants in `src/` instead of string literals. `tests/client.test.mjs` checks emitters, client labels, and bare code literals.
- `src/core/transitions.ts` owns `QUEST_STATUS_TRANSITIONS`, `PRESSURE_STATUS_TRANSITIONS`, and status predicates such as `isOpenQuestStatus` and `isClosedQuestStatus`. Use `isAllowedQuestTransition` and `isAllowedPressureTransition` for transition checks. `isLivePressureStatus` treats every status except `resolved` as live, including world-only `triggered`.
- Status and kind lists live in `src/core/limits.ts` (`QUEST_STATUSES`, `PRESSURE_STATUSES`, `FACT_KINDS`, `ACT_ACTION_KINDS`). Check tiers and bands live in `src/core/check.ts` (`CHECK_TIERS`, `CHECK_BANDS`). Turn direction kinds live in `src/core/arcs.ts` (`TURN_DIRECTION_KINDS`).

### How a record field flows

This flow follows an NPC or quest text field from a Records reply to the correction form. Other record kinds follow the same stages through their own tables.

1. In response parse, `validateRecordsResponse` in `src/core/response.ts` parses the Records JSON. The `parseNpcOp` and `parseQuestOp` helpers check keys through `NPC_TEXT_FIELDS` and `QUEST_TEXT_FIELDS`. They bound text in code points through `NPC_TEXT_LIMITS` and `QUEST_TEXT_LIMITS`. The `normalizedRequiredText` helper cuts overlong text at a word boundary and adds a normalized notice. Valid fields become `ValidatedChanges` inside a `ProbeResponse`.
2. The `TurnPipeline` class in `src/server/turns.ts` runs `reduceSnapshotResponse` in `src/core/reducer.ts` for model turns. The wrappers `reduceOpening`, `reduceAct`, `reduceRollResponse`, and `reduceBackOffResponse` call this reducer too. The reducer applies `response.changes` and returns `snapshot` and `operations`. The server stores `operations` on the Turn as `turn.operations`.
3. The `validateTurnDocument` validator in `src/core/turn.ts` checks each stored Turn. Its `checkOps` helper checks `turn.operations` text in code points and matches record references against `stateAfter`. The validator also checks `stateAfter` through `validateWorldSnapshot`.
4. The `validateWorldSnapshot` validator in `src/core/world.ts` checks snapshot text in code points with the shared limit maps. It checks ID patterns, `RULES.caps`, and `pendingCheck` through `validatePendingCheck`. It also checks the canonical JSON budget against `RULES.budgets.snapshotCharacters` unless `enforceBudget` is false.
5. The `validateCorrectionEdits` and `canonicalizeCorrectionEdits` functions in `src/core/correction.ts` share `parseEdits`. Its `checkText` helper uses `codePointsAtMost` with `NPC_TEXT_LIMITS` and `QUEST_TEXT_LIMITS`. The `KIND_FIELDS` list holds editable keys, and `CORRECTION_PROTECTED_FIELDS` blocks code-owned keys.
6. The `turnView` function in `src/server/views.ts` returns `stateAfter` from `publicSnapshotView` and a summary from `publicCorrectionView`. Its `publicNpcView` and `publicQuestView` helpers omit GM-only fields. The `plansView` function returns GM fields such as `want`, `nextAction`, `knows`, and `pressureId`. The plans route and `?gm=1` serve hidden data to the GM notes view. `publicCorrectionView` omits `HIDDEN_CORRECTION_FIELDS` and pressure edits.
7. The `correctionFields` helper in `src/client/pure.ts` returns `CorrectionFieldDescriptor` objects from per-kind tables. Examples are `NPC_CORRECTION_FIELDS` and `QUEST_CORRECTION_FIELDS`. Their `maxLength` values come from `NPC_TEXT_LIMITS`, `QUEST_TEXT_LIMITS`, and `PROBE_LIMITS`. A descriptor with `plan: true` only appears when `showPlans` is true.
8. The `CampaignView` component in `src/client/views/campaign.tsx` renders four record tabs from `headTurn.stateAfter`. These tabs are People, Quests, World, and Facts. When GM notes are on, it loads GM values through `getPlans` and ties them to the head Turn. The `CorrectionForm` component in the same file renders `correctionFields(kind, { showPlans })`. It sets `maxLength={descriptor.maxLength}` on each `<input>` or `<textarea>`.

Keep these invariants along the flow:

- NPC `learned` is an operation input, not a snapshot field. The reducer folds `learned` into snapshot `knows` and keeps `learned` in `turn.operations` `changes`.
- The `canonicalizeCorrectionEdits` function checks structure only. The `validateCorrectionEdits` function also takes a snapshot for record existence and status transitions. The `applyCorrection` function validates the candidate with `validateWorldSnapshot`. A correction Turn stores edits in `request.edits` and the corrected snapshot in `stateAfter`.
- Descriptor `field` names match `CorrectionEdit` change keys, not always snapshot keys. For example `giver` maps to `giverId`, `involved` maps to `involvedIds`, and `dueDay` with `duePart` maps to `due`.
- `plan` descriptors follow GM notes visibility. The `saveCorrection` function in `src/client/views/campaign.tsx` calls `buildCorrectionEdit` with `showPlans`. That helper skips `plan: true` fields when `showPlans` is false. The `withoutPlanFields` helper removes them when GM notes turn off.
- Two different exports share the name `CampaignView`. The `CampaignView` type in `src/core/campaign.ts` describes a Campaign document without `seed` or `pitchHistory`. The `campaignView` function in that file returns this view. The `CampaignView` component in `src/client/views/campaign.tsx` renders record tabs and correction forms.

### Add or change a prompt rule

System texts live in two modules. `src/core/prompt.ts` holds `NARRATOR_SYSTEM_TEMPLATE`, `DECISION_SYSTEM_TEXT`, and `RECORDS_SYSTEM_TEXT`. `src/core/prompt-m3.ts` holds `PLAN_SYSTEM_TEXT`, `REPLAN_SYSTEM_TEXT`, `CHAPTER_REPLAN_SYSTEM_TEXT`, `STORY_PLAN_SYSTEM_TEXT`, `PITCH_SYSTEM_TEXT`, and `GUIDED_SYSTEM_TEXT`. Several Plan-family rules use shared line constants at the top of `src/core/prompt-m3.ts`. Check each prompt array before you edit a constant. Some prompts keep an inline line instead of the matching constant.

Classifiers and test hooks match prompt openings and markers:

- `callKindOf` in `tests/fake-host.mjs` classifies model calls with `system.startsWith` on opening phrases such as `"You decide one thing only"`.
- `classifyCall` in `scripts/platform/scripted-provider.mjs` uses `system.includes` on the same openings. `scenarioFor` in that file also checks `"\nNEW STORY\n"` for Story Plan and `"You begin the next chapter"` for chapter Replan.
- Host tests also filter calls with `content.startsWith` on opening phrases. Examples are `tests/turns-host.test.mjs`, `tests/history-host.test.mjs`, `tests/opening-host.test.mjs`, `tests/m3-flow-host.test.mjs`, and `tests/m3-setup-host.test.mjs`.
- `scripts/platform/flows/backup.mjs` pins prompt opening samples in its negative check that a backup contains no prompt text.
- `scripts/platform/scripted-provider.mjs` matches user-message headers and markers in `isOpeningNarratorPrompt`, `scenarioFor`, and `promptSignals`. `repairTurn` or `buildRepairMessage` changes can affect the repair marker check in `promptSignals`.

Caps and exact pins:

- `PROMPT_SYSTEM_CAPS` in `src/core/prompt-base.ts` holds the UTF-16 system caps. `fitPromptBySteps` never cuts the system message. A core prompt over budget fails with `FAILURE_CODES.promptCapacity` (`prompt_capacity`).
- The `CHILD_SAFETY_RULE` constant from `src/core/prompt-base.ts` ends every system message and every `buildRepairMessage` repair message. The tests in `tests/m3-prompts.test.mjs` check this ending and a single Plan-family occurrence.
- `tests/m3-prompts.test.mjs` pins the `PROMPT_SYSTEM_CAPS` object in a `deepEqual`. It pins exact `.length` values for Narrator, Decision, Records, Plan, Replan, and chapter Replan. It also pins `STORY_PLAN_SYSTEM_BLOCK.length`, `STORY_PLAN_SYSTEM_TEXT.length`, and the fixed `new_story` direction length.
- `tests/core.test.mjs` pins `DECISION_SYSTEM_TEXT.length` and checks caps and `CHILD_SAFETY_RULE` endings for Narrator, Decision, and Records.
- Rule line assertions and direction strings appear in `tests/core.test.mjs` and `tests/m3-prompts.test.mjs`. Direction strings also appear in `tests/m3-flow-host.test.mjs`.

`npm test` and `npm run test:platform` use pure code, scripted doubles, or a scripted provider. They prove that code, parsers, and flows agree with a prompt. They cannot prove that a real model follows new wording. Test wording changes with real model calls in a lab before you ship them. Use a lab harness that records settings, raw replies, usage, and cost per cell. Reuse fixtures across lab runs.

Follow these steps:

1. Edit the rule text or shared line constant in `src/core/prompt.ts` or `src/core/prompt-m3.ts`.
2. Update each prompt array that needs the change, including inline copies that do not use the shared constant.
3. Keep `CHILD_SAFETY_RULE` as the last line of each system message.
4. Strip the old safety line from a base text, append the new block, and append `CHILD_SAFETY_RULE` once.
5. If you change a system prompt opening phrase, update `callKindOf` in `tests/fake-host.mjs` and `classifyCall` in `scripts/platform/scripted-provider.mjs`.
6. If you change the `NEW STORY` header or chapter Replan opening phrase, update `scenarioFor` in `scripts/platform/scripted-provider.mjs`.
7. If you change a system prompt opening phrase, update direct `startsWith` filters in host tests and prompt samples in `scripts/platform/flows/backup.mjs`.
8. If you change user-message headers or markers, update `isOpeningNarratorPrompt`, `scenarioFor`, and `promptSignals` in `scripts/platform/scripted-provider.mjs`.
9. If you change a system text length on purpose, update the exact `.length` pins in `tests/m3-prompts.test.mjs` and `tests/core.test.mjs`.
10. If you change a system cap on purpose, update `PROMPT_SYSTEM_CAPS` and its `deepEqual` pin in `tests/m3-prompts.test.mjs`.
11. Update rule text and direction assertions in `tests/core.test.mjs`, `tests/m3-prompts.test.mjs`, and `tests/m3-flow-host.test.mjs`.

For the lab comparison:

1. Run baseline and candidate wording on the same lab fixtures.
2. Keep the model, reasoning effort, and output token caps identical between runs.
3. Change one prompt variable per lab comparison.
4. Score lab replies through Tavola core validators and reducers instead of `JSON.parse` alone.
5. Use an isolated test Engine and test connections for live checks, and keep prompt labs off live campaigns.

### Test file map

`package.json` lists test files explicitly. `npm test` runs `scripts.test`, and `npm run test:host` runs `scripts["test:host"]`. Both scripts pass explicit file paths to `node --test`. A new `*.test.mjs` file runs only after you add its path to the matching script in `package.json`.

Core and rules (run with `npm test`):

- `tests/core.test.mjs`: Campaign schema, `SAVE_VERSION` links, `validateCheckDecision`, Narrator and Decision prompts, prompt fitting, repair packets.
- `tests/world.test.mjs`: world snapshot schema and bounds, unknown NPCs, `knows` limits, world time, raw version reads.
- `tests/act.test.mjs`: reduction order, pure reducers, limit and status contracts, correction code points, correction Turns.
- `tests/check.test.mjs`: check tiers, `validateCheckOffer`, result validation, d20 rolls, Turn check rules.
- `tests/moves.test.mjs`: move selection and skip rules, pending move delivery, `moveHold`, held-act regeneration.
- `tests/history.test.mjs`: version groups from `src/core/history.ts` and copy helpers from `src/core/regenerate.ts`.
- `tests/backup.test.mjs`: pure backup build, `validateBackupEnvelope`, `remapBackup`, format refusal, history rules.
- `tests/m3-direction.test.mjs`: Plan-family and setup parsers, Replan eligibility, finale and due rules, parent-dependent checks.
- `tests/m3-records-reducer.test.mjs`: Records normalization and notices, reducer transitions, `knows`, due times, pressure rules.
- `tests/m3-prompts.test.mjs`: system texts, cap and length pins, `CHILD_SAFETY_RULE` checks, prompt builders, cut ladders.

Client and build (run with `npm test`):

- `tests/client.test.mjs`: `src/client/pure.ts` helpers, API errors, correction descriptors and drafts, labels, wire code emitters and labels.
- `tests/build.test.mjs`: build and release scripts, `scripts/lib/` helpers, manifest and catalog checks, deterministic ZIP output, `--out` guards.

Host routes (run with `npm run test:host`, all against the fake host facade in `tests/fake-host.mjs`):

- `tests/host.test.mjs`: activation, Campaign routes and revisions, oversized bodies, invalid inputs, job faults.
- `tests/opening-host.test.mjs`: opening phases and persistence, Records failure, connection resolution, cancel and abort.
- `tests/turns-host.test.mjs`: acts, Roll and Back off, corrections, replay conflicts, prompt budgets, job capacity races.
- `tests/history-host.test.mjs`: regeneration routes, versions and save points, head moves, `plans` and `pitchHistory` views.
- `tests/backup-host.test.mjs`: `BackupManager` routes, older format refusal, remap, refused imports writing nothing.
- `tests/redaction-host.test.mjs`: view redaction across normal routes, `?gm=1`, and `/plans`, hidden Turn keys.
- `tests/m3-flow-host.test.mjs`: Plan-family flows, finale and story-end directions, failure markers, regeneration.
- `tests/m3-setup-host.test.mjs`: setup jobs, Guided and Pitch flows, cancel and expiry, pitch history, draft saves.

Shared test helpers (imported by tests, never listed in `package.json`):

- `tests/fake-host.mjs`: fake host facade and model doubles plus `callKindOf`, `narratorCalls`, and `decisionCalls`.
- `tests/host-kit.mjs`: shared host fixtures and setup helpers such as `createHost` and `waitSetup`.
- `tests/core-helpers.mjs`: helpers that drive `validateRecordsResponse` and pure reducers in validation-then-reduction order.
- `tests/hash.mjs`: the shared `sha256` test helper.

Platform proof (run with `npm run test:platform`):

See [Stock-Engine platform proof](#stock-engine-platform-proof) for Engine setup and environment overrides. `scripts/platform/run-platform.mjs` runs the flow steps and finishes with `secrets_scan`.

- `scripts/platform/flows/install.mjs`: `catalog` and `install` steps.
- `scripts/platform/flows/setup.mjs`: `setup` step.
- `scripts/platform/flows/story.mjs`: `story` step.
- `scripts/platform/flows/history.mjs`: `history` step.
- `scripts/platform/flows/backup.mjs`: `backup` step.
- `scripts/platform/flows/due-knows.mjs`: `beta9` step for due items, NPC `knows`, and their corrections.
- `scripts/platform/flows/story-end.mjs`: `finite_story` step.
- `scripts/platform/flows/responsive.mjs`: `responsive` step.
- `scripts/platform/flows/shared.mjs`: assertions and helpers shared by flow modules.

Platform support and release-check modules:

- `scripts/platform/support.mjs` holds Engine process, certificate, proxy, and API helpers.
- `scripts/platform/browser-proof.mjs` holds Playwright browser helpers.
- `scripts/platform/scripted-provider.mjs` holds the scripted model provider.
- `scripts/platform/post-publish-check.mjs` checks published release URLs separately. It does not run under `npm run test:platform`.

### Add a Turn invariant

Choose the validator that owns the scope of the rule. Do not copy rules from one validator into another.

- `validateCheckOffer` in `src/core/check.ts` owns self-contained invariants of one stored check offer. These cover allowed keys (`CHECK_OFFER_KEYS`), dice bounds, and exact tier row match through `checkTierFor`. They also cover `baseTier` and `edge` shape and label rules and final tier equal to `shiftedTier(baseTier, edge.kind)`. Text bounds (`stake`, `onMiss`, `onBackOff` at `CHECK_LIMITS.textCodePointsMax` code points) belong here too. So do `backOff` and `onBackOff` pairing, instant-offer back-off rules, and `pressureId` syntax. `allowLocalPressure` allows `new:pressure:` refs by default, and stored Turn and pending-check callers pass `false`.
- `validateCheckDecision` in `src/core/decision.ts` owns model Check decision JSON, not stored offers. It applies model-facing failure or cut rules and builds a `CheckOffer` with `offerForCheckTier`. Unit tests for it live in `tests/core.test.mjs`.
- `validateTurnDocument` in `src/core/turn.ts` owns whole-Turn invariants. These cover schema and rules versions, IDs and patterns, `parentId` by `kind`, `storyPoint` bounds, and the request tuple through `parseRequestTuple`. They also cover cross-field links among `kind`, `request`, `response`, and `operations` (`checkOps`). They link `roll`, `backOff`, `checkDecision`, `planCall`, `direction`, `move`, and `push` together. The fields `chapterEnd`, `chapterCard`, and `chapterReplanCopy` also cross-check against `stateAfter`. Examples are a paused `response.check` matching `stateAfter.pendingCheck.offer` and an instant offer carrying `roll` with no `pendingCheck`.
- The `validateWorldSnapshot` function in `src/core/world.ts` owns snapshot record field bounds and `RULES.caps` caps.
- The `validatePendingCheck` function in `src/core/check.ts` owns pending-check ID derivation and result fields. It calls `validateCheckOffer` with `allowLocalPressure: false`.
- The `validateCorrectionEdits` function in `src/core/correction.ts` owns correction allowlists and snapshot-dependent edit rules.
- Do not duplicate these rules inside `validateTurnDocument`.

Parent and call-site limits:

- The `validateTurnDocument` validator reads `options.parentSnapshot` for only three checks. They cover `due` record state, story-copy pressure removal, and parent `storyEnded` for a `"story"` plan call trigger.
- Callers that omit `parentSnapshot` skip those three checks. Examples are `TavolaDocumentStore.createTurn` and the correction pre-write call in `src/server/turns.ts`. The publication path in `TurnPipeline` passes `parentSnapshot`. The `validateBackupEnvelope` validator passes the `stateAfter` of each indexed parent.

Backup and regeneration coverage:

- `validateBackupEnvelope` in `src/core/backup.ts` runs `readCampaign`, `validateProgressDocument`, and `validateTurnDocument` on each Turn. It then checks cross-document rules that no single-Turn validator owns.
- Backup cross-document rules include node correspondence through `progressNodeFromTurn`, node and Turn order, parent links, and story point progression. They include `rngKey` rules and `requestHash` equal to `sha256(canonicalJson(request))`.
- The `validateBackupEnvelope` validator also checks regeneration targets against target Turns and nodes. A target must be an earlier non-correction sibling of the same kind and parent. It must keep the target action, `planOutputExhaustedAct`, and `rngKey`. An earlier node must not have revealed the target check.
- Other backup rules cover historical thread operations, Plan failure markers, chapter and story counters, and pending chapter ends.
- They cover correction parent-copy rules, `applyCorrection` on `request.edits`, and parent pending checks for Roll or Back off. World move bounds and correction budgets through `checkCorrectionCommitBudget` complete this group.
- The `BackupManager` class in `src/server/backup.ts` calls `validateBackupEnvelope` on export as a self-check and again before import writes.
- The copy helpers in `src/core/regenerate.ts` define what regeneration copies. Examples are `copiedCheckForTarget`, `copiedMoveForTarget`, and `copiedChapterReplanForTarget`. The `TurnPipeline` class builds a `RegenerationPolicy` from the target Turn and passes it to the reducer. The Turn validator checks local regeneration statuses. The backup validator checks target links and key equality on import.

Steps:

1. Put a self-contained check offer rule in `validateCheckOffer` in `src/core/check.ts`.
2. If you add a check offer field, update `CheckOffer`, `CHECK_OFFER_KEYS`, and `cloneCheckOffer` in `src/core/check.ts`.
3. If the Check decision model supplies the field, update `validateCheckDecision` and `offerForCheckTier` in `src/core/decision.ts`.
4. Put a cross-field Turn rule in `validateTurnDocument` or one of its field helpers in `src/core/turn.ts`.
5. Put a snapshot record field bound in `validateWorldSnapshot` instead of duplicating it in `validateTurnDocument`.
6. Guard a parent-dependent check for a non-null `options.parentSnapshot` inside `validateTurnDocument`.
7. Pass `parentSnapshot` to `validateTurnDocument` at any call site that must enforce a parent-dependent rule.
8. Add a cross-Turn history, target equality, or request-hash rule to `validateBackupEnvelope` in `src/core/backup.ts`.
9. If a rule changes copied regeneration data, update `src/core/regenerate.ts` and the `RegenerationPolicy` build in `src/server/turns.ts`.
10. Add unit and backup tests in the matching files from the test file map above.
11. If a rule affects regeneration routes or backup import, add cases in `tests/history-host.test.mjs` and `tests/backup-host.test.mjs`.
12. Add any new test file path to the matching script in `package.json`.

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
