# Changelog

## 0.3.0-beta.4

This beta adds GM-only raw model output storage, adds bounded Records reference normalization, and prepares version 0.3.0-beta.4.

**Save compatibility:** Tavola 0.3.0-beta.4 uses save version 7 for Campaign, Progress, Turn, world snapshot, rules, check rules, and backup format. It does not support 0.3.0-beta.3, 0.3.0-beta.2, 0.3.0-beta, or 0.2.x campaigns, Progress, Turns, or snapshots. Older campaigns and their Progress, Turns, and snapshots appear as **Made with an older Tavola. Not supported.** Select **Remove** to delete them. Tavola refuses backups in formats 1 through 6 with an older-version message and writes nothing. This includes format 6 backups from 0.3.0-beta.3 and format 4 backups from 0.3.0-beta.2. There is no migration.

### Raw model output

- Each durable Turn stores the raw response text from its Plan, Replan, Check decision, Narrator, and Records calls. Each repair attempt stores its own raw response text. Tavola never stores prompt text.
- Settings has a **Debugging** card with the setting **Store raw model output**. The setting is on by default and saves on the campaign field `storeRawModelOutput`. When the setting is off, Tavola stores no raw model output on new Turns.
- Each stored response text is at most 8000 Unicode code points, including the truncation marker. Longer text keeps the leading text and appends the marker `[Raw model output truncated.]` on a new line. The stored entry also sets `truncated` to true.
- When a Turn exceeds the Turn budget, Tavola drops the raw model output first and checks the budget again. Story data is never cut for raw model output.
- Raw model output is GM-only. Normal routes and views omit it. History shows it in a collapsed **Raw model output** section for each call while GM notes are on. Backups include raw model output with the other hidden GM state.
- Setup jobs for Pitch and Guided skip raw model output because they are ephemeral and have no campaign setting.

### Records reference normalization

- A Records NPC update, quest update, or fact close accepts a bare non-negative integer id only when the exact prefixed stored id exists. For example, `2` becomes `npc:2` or `quest:2`, and `10` becomes `fact:10`. An unknown numeric id, a quoted numeric string, or an out-of-range number still drops with the usual notice.
- A fact `about` reference accepts a single-key object such as `{"id":"npc:2"}`. Tavola unwraps it to the exact id string and checks it with the same strict reference rules. Objects with other keys or unknown ids still drop the link.
- An Idea with no valid `kind` but `op` `say` or `do` takes that op as its kind and gets a GM-only normalization notice. Other invalid Idea shapes still drop.

### Narrator dialogue

- On a Say turn without a roll, the Narrator shows the player character speaking the player's words as quoted dialogue, nearly verbatim, with light grammar cleanup only and at most a short action beat. The result and world response follow.
- On a Do turn without a roll, the Narrator opens with one or two polished second-person sentences that show the declared action. The result and world response follow.
- The Narrator system message keeps its 5,000-character cap.

### Versions and backups

- Package version is 0.3.0-beta.4.
- Save version 7 is shared by Campaign, Progress, Turn, world snapshot, rules, check rules, and backup format 7 only.

## 0.3.0-beta.3

This beta release sharpens story direction and narration, and adds a Records model picker to campaign setup.

**Save compatibility:** Tavola 0.3.0-beta.3 uses save version 6 for Campaign, Progress, Turn, world snapshot, rules, check rules, and backup format. It does not support 0.3.0-beta.2 campaigns, Progress, Turns, snapshots, or format 4 backups. Older campaigns and their Progress, Turns, and snapshots appear as **Made with an older Tavola. Not supported.** Select **Remove** to delete them. Tavola refuses backups in formats 1 through 5 with an older-version message and writes nothing. This includes format 4 backups from 0.3.0-beta.2. There is no migration. Keep 0.3.0-beta.2 if you need those saves or backups. It also does not support 0.3.0-beta or 0.2.x saves.

### Story direction and prompts

- The Narrator never receives the Story pitch. Plan uses the saved Story pitch. Records receives it only on the opening. Replan uses the existing plan and recent context, not the raw pitch.
- The Plan `opening` field is one situation only. It states the place, the moment, why the player character is there, and the first perceivable sign of the main thread. It does not add other hooks. The field keeps its 400-code-point limit.
- The Narrator STORY PLAN shows only the main thread, threads already in play, and the currently pushed thread. A side thread unlocks when the main thread is in play and at least 5 acts have passed, or when the main thread is cold. Records still gets all live thread labels.
- The Narrator opening instructions now ask for a real first scene for a reader who knows nothing. The scene establishes the place, the player character, and why the player character is there before any hook. It gives one sign of the main hook and no player-character dialogue or decision that the player did not declare. An opening is 150 to 300 words. Ordinary turn length does not change.
- The new-person limit counts each foreground person who speaks or acts, named or unnamed. Background crowds stay unnamed and brief. The limit applies to the opening and to ordinary turns.

### Setup

- Campaign setup has a **Records model (optional)** picker again. The default is **Same as Narrator**. The selection saves with the campaign through create or PATCH. Pitch and Plan calls stay on the Narrator connection. Records and Check decision calls use the Records connection.

## 0.3.0-beta.2

This beta release adds campaign direction, a shared guided and manual setup flow with a Story pitch, bounded prompt sizes, scene facts, and stronger Records handling.

**Save compatibility:** Tavola 0.3.0-beta.2 uses new document versions and backup format 4. It does not support 0.3.0-beta campaigns, Progress, or Turns. They appear as **Made with an older Tavola. Not supported.** and you can remove them. Tavola refuses format 3 backups with an older-version message and writes nothing. There is no migration. Keep 0.3.0-beta if you need those campaigns or backups.

### Story direction

- The opening runs one **Plan** call on the Narrator Connection before the Narrator. It makes one hidden hook, one opening situation, one to three live threads, and zero or one active world pressure with four escalating moves. Code owns thread and pressure IDs, the pressure clock, and cadence.
- A **Story pitch** previews the start, visible hook, intended experience, and two or three directions before turn 1. The Campaign field `openingPlan` is labelled **Story pitch**, holds at most 1200 code points, and is saved with the campaign. It locks after the opening commits.
- A saved non-empty Story pitch is required to start an opening. Normal routes and notices never include the hidden plan, thread operations, push, plan call, or model metrics.
- When the live plan has no threads or a cold thread, a fresh act runs **Replan** before the Check decision under the **Planning the story** phase. Replan failure keeps the old plan, records a gap, and the act continues. Regeneration makes no Plan, Replan, or Check decision call.
- Quests can start as **offered** and become active after explicit commitment. Offered quests appear under **Leads** and active quests under **Quests**.
- An accepted thread advance can add one fallback offered Lead. A closed thread removes its live plan entry and clears quest links.
- GM notes add a collapsed **Story plan (spoilers)** section. It includes the hook, opening, threads, secrets, counters, and failure timestamp.

### Shared setup and Pitch

- **Guided setup** proposes setup fields, three or four characters with name, description, hook, and drive, and two or three questions with three options and free text. You can refine with feedback, choose a character or **Keep mine**, and confirm into **Edit setup**.
- **Confirm** fills the form through the shared setup helper. It saves nothing and makes no model call. Field help, examples, labels, and limits stay the same.
- **Edit setup** validates fields before **Continue to pitch**. A manual start with an empty Story pitch saves valid fields and runs the same Pitch flow. A typed Story pitch is marked player-authored and starts the opening as written without a Pitch call.
- **Pitch review** shows the exact rendered plain-text pitch and warnings. It offers **Approve and start**, **Save without starting**, **New pitch** with optional feedback, and **Edit setup**. Both approvals save the exact reviewed pitch and confirmed fields.
- Changing a setup field marks an unsaved pitch proposal stale. Start cannot silently use a stale proposal; request a new pitch or approve it again.
- Setup jobs use separate start, poll, and cancel routes. They never lock Turn admission. Reload rejoins a live job by its session-stored id or offers Retry with retained input. Session storage holds only bounded setup state and job ids, with no setup chat.
- The Records model picker stays in Settings only.

### Play, world, and history

- Wait text adds **Planning the story** for an opening or Replan call. Cancel works during planning, deciding, and writing.
- Facts use the kinds `promise`, `debt`, `injury`, `condition`, `possession`, `clue`, and `scene`. Scene is the default kind for most details. The Records prompt keeps a clue only when it has a later-use consequence. An about link alone does not make a scene detail a clue. A clue that the player character learned is lasting only when it links to an NPC or quest. A clue without an NPC or quest link is scene-scoped, closes on a new scene, and counts toward the scene cap. A scene boundary or the eight-fact scene cap closes active scene-scoped facts automatically. Public Facts hides closed scene-scoped facts. GM notes show active and closed facts, including **Closed fact.** stubs.
- Pressure cards show the plan **Moves** list. The old `nextMove` and `actorId` fields are gone.
- History GM data adds the Narrator model, the Story plan call, and a separate **Prompt characters** row for each model: `N characters (UTF-16 units; about ceil(N/4) tokens)`. Provider prompt tokens stay separate or show **not reported**. Tavola never adds character and token counts.
- Check decision text addresses the player as **you**.

### Records and prompts

- The Records response accepts optional `advanced`, `closedThreads`, and `scene.newScene`. Pressure input is status-only. The Records prompt lists the exact item operation shapes and keys. Bounded normalization maps common enum synonyms, strips protected fields, trims local references, and drops invalid items with GM-only notices. One bounded rule treats an NPC or quest item with a local `new:<kind>:N` ref and no operation as create. It treats a fact item with non-empty text and no operation as add.
- Records requests two or three Ideas on each model Turn except a check offer. Say Ideas are exact first-person dialogue. Ideas use known records and prose, not hidden plan data.
- New model Turns open by showing the declared action in second person before the result.
- The Narrator keeps GM-only pressure and faction names hidden after moves and triggers until a name becomes public in the story.
- Every model Turn stores `promptCharacters`, the largest request in UTF-16 units across attempts.

### Versions and backups

- Campaign schema is 5, Progress schema is 3, Turn schema is 3, world snapshot schema is 3, and rules version is 3 only.
- Backup format is 4. Format 1, 2, and 3 backups are refused with a message and no write. Format 4 round-trips complete hidden plan state.
- Backup import validates historical thread operations against each Turn's own parent and state, checks non-empty committed pitch, one pressure, required fact kind, prompt metrics, and closed fact stubs.

## 0.3.0-beta

This beta release uses the 0.3 save version and the story-first turn flow. It does not open Tavola 0.2.x campaigns and does not import 0.2.x backups. Use 0.3.0-beta.2 or later for current saves and backups.

### Turn flow

- A fresh Say or Do action runs three calls in one job: Check decision, Narrator, and Records.
- The Check decision call uses the Records Connection. It decides whether the action needs a roll. A failed or unavailable decision plays the action without a roll and shows a notice.
- The Narrator writes prose only. The Records step writes records, the recap, `usedComplication`, and 0 to 3 Ideas.
- When the Records step fails, the exact prose still commits. Tavola keeps the earlier records, shows a notice, and offers History and Correct actions.
- Every model Turn stores three timing timestamps and per-call model metrics.
- Turns are now schema 2.

### Play

- Try actions and beat display are removed. The composer has Say and Do options.
- The story view shows plain paragraphs with only `*italic*` inline text and the action line.
- **Ideas** start behind a collapsed button. An Idea fills the composer and never sends. An act that offers a check has no Ideas. Roll and Back off Turns can show Ideas.
- The check decision comes before the story. The check panel shows **The GM calls for a roll**, **Your action**, the tier, the stake, and the three bands. Use Roll or Back off.
- Waiting text shows **Deciding…**, **Writing the story**, **Updating records**, and **Finishing** with elapsed time.
- Cancel works during **Deciding…** and **Writing the story**. Tavola hides Cancel from **Updating records** on. A refused cancel returns a 409 message and the Turn still commits.
- Settings has a **Records model (optional)** picker. The default is **Same as Narrator**. The help text is **Decides when a roll is needed and updates records and ideas. A fast model is fine.**
- People shows unnamed NPCs with **(name not known)**. The NPC correction form has a **Player knows the name** Yes/No select.
- History shows the GM data block when GM notes are on. It includes timing, check decision status and model metrics, and Records status and model metrics. It never includes pre-rolled dice or the stored check result.

### Pressures

- A due world move is an optional complication for the Narrator.
- A first decline keeps the move pending for its second offer. A second decline makes the move happen offscreen. Its clock advances and the event becomes an established fact for the next Turn.
- Tavola does not select a new move on a Roll turn, a Back off turn, or after a shown move.
- The Records step creates 0 to 3 pressures in the opening.

### Saves and backups

- Campaign schema is 4, Progress schema is 2, Turn schema is 2, world snapshot schema is 2, and rules version is 2 only.
- Campaigns made with an older Tavola appear as **Made with an older Tavola. Not supported.** Select **Remove** to delete the campaign, its Progress, and its Turns.
- Campaigns made with a newer Tavola stay read-only and have no Remove action.
- Backup format is 3. Format 1 and format 2 backups are refused with a message and no write.
- Backup import checks structure, consistency, and size. It trusts stored dice, check results, moves, and clocks.
- Opening minimum quotas, rules version 1, and old campaign readers are removed.

## 0.2.2

This release removes old tooling and test weight. It also includes two play-feedback fixes.

### Play feedback

- The middle check band label is **Partial success**. The top band stays **Success**, and the bottom band stays **Miss**.
- New campaigns start with **Content ratings / boundaries** as an editable value. The default text is "Violence is fine; no excessive gore. Romance and adult content allowed between consenting adults. Never harm animals. Avoid body horror." Existing campaigns and saved drafts keep their text.

### Cleanup

- Backup import checks structure, references, and bounds. It no longer re-derives stored dice, moves, clocks, or causes from the seed.
- Tavola no longer has probe routes, evaluation commands, or the long-campaign growth test.
- The test suites and platform proof scripts are smaller and share more helpers.
- Contributor documentation is shorter.

## 0.2.1

This release hides GM state from normal views and improves setup, checks, and waiting text.

### Hidden GM state and GM notes

- Normal campaign and Turn responses no longer include pressures, world moves, the cause log, NPC plans, linked pressures, or check mechanics.
- A new **Show GM notes** toggle replaces **Show plans**. The toggle is off by default. It stays on for the browser session for each campaign.
- While GM notes are on, the World tab shows pressures, plans, world moves, the cause log, and pending check thresholds. History shows per-turn GM data with `?gm=1`.
- Pressure corrections and quest pressure links show only while GM notes are on. Otherwise the World tab shows **Turn on GM notes to correct pressures.**
- A correction that changes only pressure records shows **GM records corrected**.

### Check panel

- The check panel title is **The GM calls for a roll**.
- The panel shows **Your action**, the tier when the offer has one, the stake, and one row for each band.
- The band labels are **Success**, **Success, but…**, and **Miss**.
- Each band shows a whole percentage and the cost or miss text. The normal panel has no formula, thresholds, fractions, or linked pressure.
- A Roll Turn still shows the dice, total, and band.

### Setup, Settings, and waiting text

- **Content setting** and **Content limits** are one **Content ratings / boundaries** field.
- Each setup field has one line of help. Most fields have a collapsed **Example**. The content field uses placeholder text for its example.
- Field labels use **Campaign title**, **Character name**, and **Character description**.
- A character count shows above 80% of a field limit. A field over its limit shows an error and blocks Save and Start. Tavola does not truncate field text.
- Setup and Settings show the Narrator model name. The connection ID is the fallback when the model is not available.
- Play waiting text shows **Writing the story…**, elapsed time, and the Narrator model name. It adds a hint after 20 seconds and another hint after 90 seconds. The 90-second hint names Cancel only while Cancel is shown.

### Data and safety

- Campaign schema is 3. It accepts rules version 1. Tavola migrates older Campaign documents when the campaign is first changed.
- Backup format is 2. Tavola imports format 1 and format 2 backups.
- Every model call uses one system message that ends with the fixed child-safety rule.

### Notes

- Try actions and beat display remain in this release. They stay until 0.3.0.
- Backups contain the GM hidden state, including pressures, plans, and pre-rolled checks. Do not share a backup if that matters.
- Campaigns saved by 0.2.1 do not open in 0.2.0. Export backups before you upgrade.
