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
npm run release:prepare -- --tag v0.3.0-beta.12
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

| Source                                              | Exports                                                                                                                                                 | Bounds                                                                                             |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `src/core/limits.ts`                                | `PROBE_LIMITS`, `NPC_TEXT_LIMITS`, `QUEST_TEXT_LIMITS`, `NPC_TEXT_FIELDS`, `QUEST_TEXT_FIELDS`                                                          | Text code-point limits and field lists from `Object.keys`. NPC and quest maps read `PROBE_LIMITS`. |
| `src/core/limits.ts`                                | `PITCH_LIMITS`, `PITCH_HISTORY_LIMITS`, `RAW_OUTPUT_LIMITS`, `PROTECTED_FIELDS`                                                                         | Pitch code points and history JSON bound, raw output bounds, and protected names.                  |
| `src/core/campaign.ts`, `src/core/setup.ts`         | `CAMPAIGN_LIMITS`, `GUIDED_LIMITS`                                                                                                                      | Setup and Guided text and count bounds. `src/core/setup.ts` re-exports `PITCH_LIMITS`.             |
| `src/core/check.ts`, `src/core/traits.ts`           | `CHECK_LIMITS`, `CHECK_TIER_TABLE`, `TRAIT_LIMITS`                                                                                                      | Dice bounds, offer `textCodePointsMax`, tier rows, and trait bounds.                               |
| `src/core/notices.ts`, `src/core/progress.ts`       | `NOTICE_LIMITS`, `PROGRESS_LIMITS`                                                                                                                      | Notice count and UTF-16 slice bounds, and Turn ID list counts.                                     |
| `src/core/backup.ts`, `src/core/rules.ts`           | `BACKUP_MAX_BYTES`, `BACKUP_ERROR_LIMIT`, `BACKUP_LOST_TURN_IDS_MAX`, `RULES`                                                                           | Backup byte and count bounds, and `RULES` caps, budgets, and gaps.                                 |
| `src/core/prompt-base.ts`                           | `PROMPT_SYSTEM_CAPS`, `PROMPT_CUT_LIMITS`, `MAX_OUTPUT_TOKENS`, `PLAN_MAX_OUTPUT_TOKENS`, `PLAN_LARGE_MAX_OUTPUT_TOKENS`, `UNKNOWN_PROMPT_TOKEN_BUDGET` | UTF-16 system caps and token budgets. Callers render a constant system message and cut user state. |
| `src/core/prompt-shared.ts`                         | `REPAIR_PACKET_LIMITS`                                                                                                                                  | Repair packet bounds in UTF-16 units.                                                              |
| `src/server/service.ts`, `src/server/setup-jobs.ts` | `CAMPAIGN_BODY_MAX_BYTES`, `OPENING_BODY_MAX_BYTES`, `TURN_BODY_MAX_BYTES`, `CORRECTION_BODY_MAX_BYTES`, `SETUP_BODY_MAX_BYTES`                         | Request JSON body byte caps.                                                                       |

ID patterns and sources:

- `src/core/limits.ts` holds record and reference patterns: `RECORD_ID_PATTERN`, `NPC_ID_PATTERN`, `QUEST_ID_PATTERN`, `PRESSURE_ID_PATTERN`, `FACT_ID_PATTERN`, `MOVE_ID_PATTERN`, `THREAD_ID_PATTERN`, `LOCAL_REF_PATTERN`, and `LOCAL_REF_PATTERNS`.
- The same file holds key and bare ID values: `SAFE_REQUEST_ID_PATTERN`, `SHA256_HEX_PATTERN`, `RNG_KEY_PATTERN`, `BARE_NUMERIC_ID_MAX` (999,999), `BARE_NUMERIC_THREAD_ID_PATTERN`, and `bareNumericId`.
- `src/core/ids.ts` holds document prefixes, `CAMPAIGN_ID_PATTERN`, `isValidTurnId`, and `isValidCampaignDocumentId`.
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
- Fields with `plan: true` appear only when `showPlans` is true. `buildCorrectionEdit` skips them through the filtered `correctionFields`. `withoutPlanFields` is applied to stale drafts through `withoutStalePlanFields` when the head changes or GM notes turn off, not to live drafts.
- Two exports share the name `CampaignView`. The type in `src/core/campaign.ts` omits `seed` and `pitchHistory`. The component in `src/client/views/campaign.tsx` renders record tabs and correction forms.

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

- Core and rules (`npm test`, in `tests/`): `core.test.mjs`, `world.test.mjs`, `act.test.mjs`, `check.test.mjs`, `moves.test.mjs`, `history.test.mjs`, `backup.test.mjs`, `m3-direction.test.mjs`, `m3-records-reducer.test.mjs`, `m3-prompts.test.mjs`, and `speaker-labels.test.mjs`.
- Client and build (`npm test`, in `tests/`): `client.test.mjs` and `build.test.mjs`.
- Host routes (`npm run test:host`, in `tests/`): `host.test.mjs`, `opening-host.test.mjs`, `turns-host.test.mjs`, `history-host.test.mjs`, `backup-host.test.mjs`, `redaction-host.test.mjs`, `m3-flow-host.test.mjs`, `m3-setup-host.test.mjs`, `turn-feedback-host.test.mjs`, and `speaker-labels-host.test.mjs`. All run against `tests/fake-host.mjs`.
- Shared host helpers (never in `package.json`): `tests/fake-host.mjs` (`callKindOf`, `narratorCalls`, `decisionCalls`) and `tests/host-kit.mjs` (`createHost`).
- Shared pure helpers (never in `package.json`): `tests/core-helpers.mjs` and `tests/hash.mjs` (`sha256`).
- Platform proof (`npm run test:platform`): `scripts/platform/run-platform.mjs` runs steps from `scripts/platform/flows/`. See [Stock-Engine platform proof](#stock-engine-platform-proof) for flow filenames, support modules, and setup.

### Add a Turn invariant

Choose the validator that owns the rule scope, and do not copy rules between validators.

- `validateCheckOffer` (`src/core/check.ts`) owns stored offer rules for one offer: `CHECK_OFFER_KEYS` allowlist, dice bounds, and tier match. It also checks `baseTier` and `edge` shift, text caps, `backOff` pairing, and `pressureId` syntax.
- Stored Turn and pending-check callers pass `allowLocalPressure: false` to `validateCheckOffer`, so `new:pressure:` refs fail there.
- `validateCheckDecision` (`src/core/decision.ts`) owns model Check decision JSON, not stored offers, and builds offers with `offerForCheckTier`.
- `validateTurnDocument` (`src/core/turn.ts`) owns whole-Turn rules and links among `kind`, `request`, `response`, and `operations` (`checkOps`). It also links `roll`, `backOff`, `direction`, `move`, and chapter fields against `stateAfter`.
- `validateWorldSnapshot` (`src/core/world.ts`) owns snapshot record bounds and `RULES.caps`. `validatePendingCheck` (`src/core/check.ts`) owns pending-check IDs and result fields. `validateCorrectionEdits` (`src/core/correction.ts`) owns correction allowlists and edit rules. Do not duplicate these in `validateTurnDocument`.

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

The mirrored catalog is a snapshot. Official package updates appear in it only after the catalog branch is regenerated. To refresh the snapshot, run `npm run release:prepare -- --tag v0.3.0-beta.12 --mirror <official catalog URL>`, publish the new `release/catalog.json` to the catalog branch, and wait for the raw cache window. To restore the official catalog in an Engine, remove `MARINARA_AGENT_CATALOG_URL` and restart the Engine.

Set the build output directory with `--out <dir>` or `TAVOLA_BUILD_OUT`. The default is `dist`. The build tests use this option with temporary directories. The build refuses a non-empty output directory that has no staging marker from an earlier build. The default `dist` directory is the only output directory inside the repository that the build accepts.

```powershell
npm run build -- --out C:\temp\tavola-build
```

Set the catalog provenance URL with `--catalog-url`. It accepts an `https://` URL only. When omitted, the provenance URL is `<base-url>/catalog.json`.

```powershell
npm run build -- --base-url https://github.com/owner/repo/releases/download/v0.3.0-beta.12 --catalog-url https://raw.githubusercontent.com/owner/repo/catalog/catalog.json
```

The build output is deterministic. The same source and options give byte-identical files and hashes.

## Release preparation

`npm run release:prepare` builds the release assets for a public GitHub Release and a raw GitHub catalog branch.

```powershell
npm run release:prepare -- --tag v0.3.0-beta.12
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
   - It also runs Say and Do turns, phase labels, collapsed fill-only Ideas, Leads and Quests, world time, the Carrying list, and the World character traits line. It checks the quoted Say line and that a Say act has no Do action label. On a paused Say check it checks both `Your action: <text>` on the card and the quoted Say line above the prose. It checks closed scene fact visibility in public and GM Facts.
   - It checks the collapsed Story plan spoiler, the Planning default in Settings, and the Records Connection picker and clear state. It also checks one Records failure with working links.
   - It runs a risky check with Roll by keyboard, a desperate check with Back off and its cost, a forced hard check with Roll only, an easy instant check with the job roll and Ideas, the act admission text, and a no-model correction. It checks the d20 target lines, the natural note, the d20 roll line, and the absence of a partial success band and cost rows. It also checks GM notes with the unknown NPC known-name control.
   - It checks the turn notes row below the composer: thumb set, switch, and clear by mouse and keyboard, add, edit, and cancel with the draft retained, a confirmed save that moves no focus or scroll, plain-text multiline note rendering with no HTML parsing, reload persistence, confirmed deletion that keeps the rating, and zero provider calls for every note operation.
   - It also runs a separate Speaker Proof campaign for speaker labels. The scripted provider classifies the speaker system opening first, returns deterministic valid label lines, and holds and releases speaker replies through provider control instead of fixed sleeps. The segment covers Off by default with zero label calls on a quoted opening, the Settings Speaker labels connection picker with its staged Off selection and separate Save speaker connection command, a held label reply while the Turn commits and plain prose shows, labels with a visible You after release and no reload, click, focus, scroll, or live-region change, exactly one provider call across server and client ensure and polling, an older History Turn ensure with a stale-response guard, per-quote keyboard correction with persistence and zero model calls, neutral Not sure treatment for a hidden name with no correction choice, Off hiding stored labels and stopping calls, a persisted invalid reply that needs a manual Retry speaker labels command and does not retry on reload, and an unsupported quote layout that shows a note with no Retry.
   - It checks an expected call kind for every scripted provider call.

5. `history`: the browser starts a campaign with a typed Story pitch and checks that no Pitch call runs. History regenerates an act with a check. The new version has new prose and makes no Plan, Replan, or Check decision call. The browser moves to a previous version, loads a save point, and checks the History check d20 target line and the History GM data block while GM notes are on. The block shows timing, the Story plan call, Narrator, Check decision, and Records status, with prompt characters, estimated prompt token limits per attempt, prompt cuts, and provider prompt tokens shown separately for each available model. Each call shows raw model output in a collapsed section. The block never shows pre-rolled dice. GM notes on the story campaign show its Pitch history row. The flow also checks the turn notes row after the selected turn body and before Versions: it annotates the exact selected Turn id, the Versions head-move control reaches the original inactive version because it has no path entry in that graph, that version keeps its own rating and note while the sibling stays empty, and every note operation and head move makes no provider call.
6. `backup`: the browser exports a format 15 backup, refuses a format 14 backup and a format 4 backup from 0.3.0-beta.2 with the older-version message, imports the valid backup through Campaigns, checks the remapped campaign, world time, pitch history, character traits, the cleared Planning connection, and the missing connection state, and plays one Act with Check decision, Narrator, and Records calls.
7. `beta9`: a scripted Records reply sets a promise due time and NPC `knows` entries on a Say act whose scripted prose also voices the Say words. The flow covers the Say hide rule on that existing turn. Play omits `turn-say` and History omits `history-turn-say` with GM notes off and on. With GM notes off, the separate quoted Say line and `history-gm-hidden-say` do not render, and this fixture's deliberately non-verbatim exact `action.text` stays out of the selected turn body. With GM notes on, `history-gm-hidden-say` inside `history-turn-gm` has exact `textContent` `Your words (hidden above the prose): <original>`. No `sayCovered` key appears in Turn detail, normal view, or GM view. Those display checks and GM toggles make no provider calls, and GM notes return to off before the knows checks. Reusing this turn avoids adding a turn job to `JobManager`, whose `DEFAULT_MAX_JOBS` cap is 64 for a 10-minute TTL. The World tab shows the Due line. People shows both knows lists with GM notes on. No-model corrections change the due day and part and the `npc:1` knows list with no provider call. After a reload, the World tab shows the corrected Due line and People shows the corrected knows list.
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
- Package version: `0.3.0-beta.12`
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
