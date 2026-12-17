# Tavola

Tavola adds model-led tabletop role-playing campaigns to Marinara Engine. It provides a Home tab for campaign setup, play, world state, and history.

A saved Marinara Connection supplies the Narrator model. Tavola uses the Connection that you select in campaign setup or Settings. It does not select a model or provider for the campaign. Tavola manages the campaign rules and stores the results in Engine document storage.

Current release: Tavola 0.2.2. This release contains the complete campaign loop: campaign setup, durable openings, turns, checks, world moves, corrections, history, and backup import.

Tavola 0.2.2 keeps Try actions and beat display. Tavola 0.3.0 replaces them with Say and Do options and plain prose.

## What you can do

- Create a campaign with a premise, tone, writing directions, character details, and content ratings or boundaries.
- Start a durable opening. Reload the page or restart the Engine without losing committed campaign progress.
- Play with Say, Do, and Try actions. The Narrator writes the story around your actions.
- Review a check before you roll. The check panel shows your action, the tier when the offer has one, the stake, and three bands with whole percentages and the cost or miss text. You can also back off without revealing the result.
- Track NPCs, quests, facts, scene details, pressure clocks, and world moves. Hidden GM state stays hidden until you select **Show GM notes**.
- Correct campaign records without a model call.
- Regenerate a response without changing its stored dice or world move.
- Open earlier versions, branch from an earlier turn, and create named save points.
- Export a campaign backup from Setup or Settings and import it from Campaigns.
- Use Tavola in a narrow browser window, on a phone, or through an HTTP LAN address.

Tavola uses a plain text interface. It does not require a separate account or application.

## Requirements

- Marinara Engine 2.5.3 or a compatible later 2.x or 3.x release.
- Capability API 1.341 or newer.
- A saved Connection that the Narrator can use.
- Engine administrator access to install, update, or remove the package.

## Install Tavola

### From a configured package catalog

1. Open the Marinara package catalog.
2. Find **Tavola** and select Install.
3. Restart Marinara Engine when prompted.
4. Open **Home** and select **Tavola**.

If Tavola is not listed, use the project catalog or ask the server administrator to configure a catalog.

### From the Tavola project catalog

The project catalog serves published version 0.2.2. It is available at:

```text
https://raw.githubusercontent.com/jambrink/marinara-tavola/catalog/catalog.json
```

1. Set `MARINARA_AGENT_CATALOG_URL` to the project catalog URL on the Engine host.
2. Restart Marinara Engine. The Engine reads this variable only at startup.
3. Install Tavola from the package catalog.
4. Restart Marinara Engine when prompted.
5. Open **Home** and select **Tavola**.

The project catalog includes a snapshot of the official packages. Official package updates appear only after the project catalog is regenerated.

Remove `MARINARA_AGENT_CATALOG_URL` and restart the Engine to use the latest official catalog.

Published packages and release notes are available from [GitHub Releases](https://github.com/jambrink/marinara-tavola/releases).

To upgrade from Tavola 0.1.0, 0.2.0, or 0.2.1, install the 0.2.2 package and restart the Engine. Tavola migrates Campaign documents to schema 3 when the campaign is first changed. Campaign IDs and Connections stay the same.

Campaigns that Tavola 0.2.1 or 0.2.2 saves do not open in Tavola 0.2.0. Export backups before you upgrade if you may need to return to 0.2.0.

## Start a campaign

1. Open **Tavola** and select **New campaign**.
2. Enter **Campaign title**, **Premise**, **Tone**, and **Character name**. These fields are required.
3. Add **Writing directions (optional)** and **Character description** as needed.
4. Change or clear **Content ratings / boundaries** as needed. A new campaign starts with this field already filled with a default value.
5. Select a **Narrator connection**. Tavola shows the Narrator model name and a Records line.
6. Select **Start campaign**.
7. Wait for the Narrator to create the opening scene.

Each field has one line of help. Most fields have a collapsed **Example**. **Content ratings / boundaries** starts with an editable default value. If you clear the field, it shows its example as placeholder text. When a field is above 80% of its limit, Tavola shows a character count. When a field is over its limit, Tavola shows an error and blocks Save and Start. Tavola does not truncate the text.

Tavola saves setup drafts in browser session storage. Committed campaign progress stays in Engine document storage.

## Play

### Say and Do

Use **Say** for speech and **Do** for other actions. Enter free-form text, then select **Send**.

The Narrator can also offer choices. A choice fills the composer for review. It does not send the action.

### Try a risky action

Use **Try** when the outcome is uncertain. The Narrator must define a check with a stake, a cost, and a miss consequence.

Before you roll, the check panel shows:

- the title **The GM calls for a roll**.
- **Your action**, the tier when the offer has one, and the stake.
- **Success**, **Partial success**, and **Miss**, with whole percentages and the cost or miss text.

Select **Roll** to reveal the stored result. Select **Back off** to withdraw without revealing that result. Other actions stay blocked until you resolve the check.

While a turn runs, Tavola shows **Writing the story…**, the elapsed time, and the Narrator model name. After 20 seconds it shows **Slow models can take a minute or two.** After 90 seconds it shows **Still working. Keep waiting.** When Cancel is available, the hint says **Still working. You can cancel or keep waiting.**

### Review campaign records

The campaign tabs contain different parts of the current state:

- **People** shows NPCs and their current status.
- **Quests** shows objectives and progress.
- **World** shows the scene.
- **Facts** shows established facts.
- **History** shows turns, versions, branches, and save points.

Select **Show GM notes** to reveal hidden GM state for the current head. This state includes pressures, plans, world moves, the cause log, and pending check thresholds. GM notes stay on for the browser session for that campaign. When the head changes, Tavola loads the current GM notes again. History shows per-turn GM data while GM notes are on. The normal views do not show this state.

While GM notes are off, the World tab shows **Turn on GM notes to correct pressures.** Select **Show GM notes** to correct pressure records or a quest pressure link.

Use **Correct** on a record to fix its stored fields. A correction does not call the Narrator model.

## Regenerate and branch

Open **History** and select a turn to manage its versions.

- **Regenerate** creates another response from the same parent. Stored dice and world-move outcomes stay the same.
- **Previous version** opens another version of the current head.
- **Branch from here** makes the selected turn the current head. Later turns remain stored on the old branch.
- **Branch to this version** opens a version that belongs to a turn on the current path.

Regeneration warns you before it moves the current head. Tavola prevents regeneration when any branch already revealed that turn's check result.

A new action after Branch receives a new random key. It does not reuse the replaced branch's dice.

## Use save points

In **History**, select a turn and enter a save-point name.

- **Load** moves the current head to the saved turn.
- **Rename** changes the save-point name.
- **Remove** deletes only the save point. It keeps every turn.

Save-point names can contain 1 to 80 characters after trimming. A campaign can have up to 100 save points.

Loading a save point does not call the model or apply world effects again.

## Change campaign settings

Open the **Settings** tab to edit the campaign fields, change the Narrator connection, or export a backup.

- **Campaign title**, **Premise**, **Tone**, **Writing directions (optional)**, **Character name**, **Character description**, and **Content ratings / boundaries** use the same labels, help, examples, and limits as campaign setup.
- **Save fields** sends only the fields that changed. If another session changed the campaign, Tavola loads the latest campaign, keeps your text, shows the current saved values, and shows a conflict notice. Select **Save fields** again to save with the new revision. Select **Discard field edits** to drop your local text.
- Select **Choose connection**, select a saved Connection, then select **Save connection**. If the campaign changed elsewhere, Tavola keeps your selection and loads the latest campaign. Select **Save connection** again to save it. Select **Discard selection** to drop your selection.
- Pending field text and connection selection stay in the Play screen when you switch tabs. They are cleared after a successful save or a discard.

## Export and import a campaign

Select **Export backup** in **Setup** for a draft campaign. Select **Export backup** in **Settings** for a started campaign. Tavola downloads a JSON backup file. To import it, open **Campaigns** and select **Import campaign**.

A backup file contains hidden GM state, including pressures, plans, pre-rolled checks, stored dice, and world moves. Do not share a backup file if that state must stay private. A backup file contains no credentials. Import creates a new campaign and does not change the original campaign. An imported campaign needs a Narrator connection in **Setup** or **Settings** before you can play it.

## Package access and updates

Tavola requests `ui`, `routes`, `storage`, and `network` permissions. These permissions support the Home tab, package APIs, campaign storage, and Narrator model calls.

Install package updates through the Marinara package catalog. Restart the Engine when prompted.

Uninstalling Tavola removes its active interface and routes. It keeps campaign documents. Reinstalling a compatible Tavola package restores access to those campaigns.

## Model access and content

Tavola sends campaign setup, current story state, and action text to the selected Narrator Connection. Your provider supplies the model and may charge for its use.

Do not put credentials or other secrets in campaign text. Keep provider credentials in Marinara Connections, not in campaign fields.

Tavola permits one active turn job per campaign. Wait for the job or cancel it before you start another turn or move the head.

## Troubleshooting

- **No Narrator Connection:** select a saved Connection in the Settings tab (Setup for a draft).
- **A turn failed:** use Retry. Tavola keeps the action text.
- **The result is unconfirmed:** use Check again to replay the same request.
- **The story moved:** review the current head before you send again.
- **Stored data is not valid:** Tavola cannot open or change the campaign until the stored document is repaired or restored. Do not edit Engine documents by hand. Report the problem to the server administrator.
- **Newer version, read only:** use an Engine and Tavola release that support the stored schema.
- **Official package updates are missing or late:** remove the custom catalog variable and restart the Engine.

## Current limitations

Tavola does not yet provide maps, travel systems, tactical combat, or generated NPC portraits. Presentation is limited to the plain text Home interface.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) for source setup, builds, tests, platform verification, and releases.

Tavola is available under the [Apache License 2.0](LICENSE).
