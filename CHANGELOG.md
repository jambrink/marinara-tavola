# Changelog

## 0.3.0-beta

This beta release uses the 0.3 save version and the story-first turn flow. It does not open Tavola 0.2.x campaigns and does not import 0.2.x backups.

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
