# Changelog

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
