# Tavola

Tavola adds model-led tabletop role-playing campaigns to Marinara Engine. It provides a Home tab for campaign setup, play, world state, and history.

A saved Marinara Connection supplies the Narrator model. Tavola uses the Narrator Connection that you select in campaign setup or Settings. You can also select a separate Planning Connection for the Story pitch and hidden story plan, and a separate Records Connection. A slow, careful model is fine for the Planning Connection. A fast, inexpensive model is recommended for the Records Connection. Neither Connection needs to match the Narrator. Tavola does not select a model or provider for the campaign. Tavola manages the campaign rules and stores the results in Engine document storage.

Current source version: Tavola 0.4.1. This release fixes how the play screen follows your reading and writing. The hour colours and the background painting follow the reading line, so they match the turn you read. A send moves the story only when you are at the story end, and a rereading player is never moved by their own send. Unread and staged turns stay hidden until you read them. The Writing the story status stays fully visible, and one timer shows the wait in one place. A quiet sign at the bottom of the story shows Latest turn, New turn, Writing the story, or a failure when they are off screen. On a phone, the action bar opens gradually as the story end approaches. It keeps Here & Now and Ideas within reach, and the keyboard opens only when you tap the text box. Touch focus stays under your control after Ideas, branching, Continue draft, and Turn the page. This release also includes code and test cleanup. It includes everything from 0.4.0. The source uses save version 16 for Campaign, Progress, Turn, world snapshot, rules, check rules, and backup format. Campaigns and backups from 0.4.0 keep working. It does not open 0.3.0-beta.12 (save version 15) or older campaigns and backups. Save version 15 and older saves and backups are unsupported.

## What you can do

- Create a campaign with help and examples, or use **Guided setup** to propose fields, characters, and questions.
- Review a **Story pitch** before turn 1. Approve and start, save it without starting, request a new pitch, or edit setup. You can also type your own Story pitch.
- Start a durable opening from a saved Story pitch. Reload the page or restart the Engine without losing committed campaign progress.
- Follow a hidden story plan with live threads and one active pressure. Offered quests appear under **Leads**; active quests stay under **Quests**.
- Reach a story arc on the main thread, then an approach and arrival toward a finale you decide. A planned conclusion does not authorize a cut, unchosen travel, or a decision for you. An early Records close at `open`, or at `turned` without the conclusion approach, still waits for the beat. A player close on the approach or at the finale opens one aftermath turn that shows the response to your choice, unless the close falls on a `world_resolves` turn. The chapter card then shows what you chose. After the arrival, the world can resolve the decision on the first eligible fresh act after four idle fresh acts or at 12 acts past the arrival, even while you keep making progress. Only recorded progress on the main thread resets the idle count. A companion or linked person in the scene does not reset it. If your action on that `world_resolves` turn settles the decision and Records records it as your choice, your choice still counts and the chapter ends on that turn with your choice on the card. Main thread closure ends a chapter with a plain chapter card, public recaps, and a save point named `Chapter N`. The next chapter starts from a chapter Replan with a new main thread that grows from the last decision, and a new pressure. A story runs for 2 to 4 chapters. The opening Plan chooses the length. In the final chapter, the story reaches its answer. The chapter card then says **Story complete**, and your next action starts a new story in the same world.
- Choose an optional **Planning model (optional)** for the Story pitch and the hidden story plan, and an optional **Records model (optional)** for checks, records, and Ideas. Both default to **Same as Narrator**.
- Play with Say and Do actions. Each fresh action runs a Check decision call, a Narrator call, and a Records call. On a Say act, your words appear as the first quoted line above the story unless the prose already voices them. An opening starts with a Plan call, and a fresh act can run a Replan, chapter Replan, or Story Plan call under **Planning the story**. The Story pitch and Plan-family calls use the Planning Connection.
- Checks have five base tiers: Routine, Easy, Risky, Hard, and Desperate. All checks roll one d20. The tiers need 3, 6, 11, 14, or 17 or higher after any strength or weakness shift. Checks with a Routine or Easy base tier roll at once and show the dice line in the turn. Checks with a Risky, Hard, or Desperate base tier show a panel before you roll, even when a strength eases the target to Easy. The panel shows your action, the tier, the d20 target, the stake, and separate **Success** and **Miss** rows with whole percentages. It can also show what backing off costs. A forced check on a pausing base tier shows only Roll. There is no partial success band and no cost text. Check text addresses you as **you**.
- The opening Plan derives 0 to 3 character strengths and an optional weakness from your character description. The World tab shows them on one line, and you can edit them in Settings. A strength eases a check tier by one step, and a weakness hardens it by one step.
- Use optional Ideas to fill the composer. An Idea never sends an action.
- Track NPCs, leads, quests, facts, due times for promises and quests, scene details, in-world time, Carrying items, pressures with move lists, and world moves. People remember what you tell them. Each NPC keeps a short list of what they learned. Scene facts close at a scene change or the eight-fact cap. At chapter end, Tavola keeps the newest 40 lasting clue facts. At the active fact cap, Tavola closes the oldest scene fact first. For a lasting fact, it then closes the oldest lasting clue. Hidden GM state stays hidden until you select **Show GM notes**.
- Turn Debug on in setup or Settings to store raw model output and the Story pitch history. Setup has the same Debug checkbox. Debug is on by default during the beta.
- Correct campaign records without a model call.
- Regenerate a response without changing its stored check, edge, dice, or world move. Regeneration makes no Plan, Replan, or Check decision call and never resolves the Planning Connection.
- Open earlier versions, branch from an earlier turn, and create named save points. Keep named story lines to play several branches side by side, and bookmark moments to find them again in **Marked**.
- Catch up in **Story so far**. It shows turn recaps on the current page once you read the turn, places to jump to, and Markdown export. Use **Find** in Story so far to search recaps you have read (including all loaded earlier chapters) plus Learned, Carrying, and people from turns you have reached on this page. While earlier chapters are still loading, Find states exactly what it searched and what is omitted and lets you load more. Find never calls a model, and choosing a result opens that passage on its page or opens the person panel. While a new latest Turn is unread, the masthead and **Here & Now** bar and panel also show your last read scene until you read it.
- See **Welcome back** on a fresh return after a 60-minute break, after a browser restart with a saved draft, or when a newer latest Turn is unread. An unread latest Turn appears only as **New turn**, with people and recaps from your last read Turn. Close it, press Escape inside Tavola, or use **Resume**. Actions dismiss it for that head across reloads. Reopen it from **Story so far** with **Welcome back**. After a no-model correction, Story so far locations, Find, and Welcome back reflect the corrected scene on the story Turn.
- Your action draft saves on this device for the campaign, durable line, and head Turn. It survives reload, browser restart, and no-model corrections on that line and flushes on page hide. It never crosses lines, even when two lines share a head. It clears only when you clear the box or when your Say or Do action commits with matching text in the box; later edits and drafts on other lines are kept. **Retry** sends a fresh request with the same text. **Check again** checks the stored request id so an unconfirmed turn is not written twice.
- Link your character and people you have met to library characters or personas for their saved sprites or avatars. Linked art needs no Image connection and makes no model call.
- Choose an **Art direction** and an optional **Image connection** in Setup or Settings. The shared **Art and portraits** section states the painting cost rule. Paint an original or linked portrait from Here & Now. Paint a people-free place from its scene heading. Every request starts with a free connection preview. Tavola shows its own prompt for optional review. A preview failure makes no image request. Tavola never retries a paid request automatically. Old art stays after a failure or a reported prompt mismatch.
- Use words-only play with no portrait boxes, initials, or empty portrait buttons. Unlinked people and unintroduced people never show a portrait. Look **Hide** turns off all art on the Play screen, including speaker faces and open badges.
- Export a campaign backup from Setup or Settings and import it from Campaigns.
- Use Tavola in a narrow browser window, on a phone, or through an HTTP LAN address.

Tavola uses a plain text interface. It does not require a separate account or application.

## Requirements

- Marinara Engine 2.5.4 or a compatible later 2.x or 3.x release.
- Capability API 1.869 or newer.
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

The project catalog serves the latest published release. The source version is 0.4.1. The catalog is available at:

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

### Upgrade from an older Tavola version

Tavola uses save version 16 for Campaign, Progress, Turn, world snapshot, rules, check rules, and backup format in this source. It does not open, render, migrate, or import saves or backups from Tavola 0.3.0-beta.12 (save version 15) or any older version. **Older saves and backups, including save version 15 and save version 14, are unsupported.**

- Campaigns made with an older save version appear in **Campaigns** as **Made with an older Tavola. Not supported.** Tavola does not change them. Select **Remove** to delete the campaign, its Progress, and its Turns. Remove has a confirmation step.
- Tavola refuses backups in formats 1 through 15. The import shows an error and writes nothing.
- To keep an older campaign, stay on the older Tavola version and keep that Engine data. A 0.3.0-beta.12 campaign stays on 0.3.0-beta.12. An older backup is not usable in this version.
- Campaigns made with a newer Tavola appear as **Made with a newer Tavola.** They stay read-only in this release.

## Start a campaign

1. Open **Tavola** and select **New campaign**.
2. Select a **Narrator connection**. Tavola shows the Narrator, Planning, and Records model names.
3. Optionally select a **Planning model (optional)** and a **Records model (optional)**. Both default to **Same as Narrator**.

   - The Planning help text is **Writes the story pitch and the hidden story plan, and plans each new chapter. It runs rarely, so a slow, careful model is fine.** The Records help text is **Decides when a roll is needed and updates records and ideas. A fast model is fine.**
   - The selections save with the campaign.
   - The Story pitch, opening Plan, Replan, chapter Replan, and Story Plan calls use the Planning connection.
   - Guided setup uses the Narrator connection.
   - The Check decision and Records calls use the Records connection.
   - To use a different reasoning level for one role, make a separate Engine connection with that level and choose it here.
   - If a Plan-family turn needs the Planning connection and it is not available, Tavola stops before any write. It asks you to choose another saved Connection. Ordinary acts, Rolls, and Back off still work.

4. In **Debugging**, **Store raw model output** is on by default during the beta. The setting saves with the campaign. When it is on, setup and GM notes show the Story pitch history. You can turn it off in setup or Settings.
5. Optionally select **Guided setup**. Enter a setup request, select **Propose setup**, choose a character or **Keep mine**, answer the questions, and use **Refine setup** with feedback as needed. Select **Confirm** to fill the form and enter **Edit setup**. Confirm saves nothing and makes no model call.
6. In **Edit setup**, enter or change **Campaign title**, **Premise**, **Tone**, **Character name**, **Writing directions (optional)**, **Character description**, and **Content ratings / boundaries**. These fields keep their help, examples, labels, and limits.
7. Enter your own **Story pitch** of up to 2000 code points, or leave it empty. A typed pitch is marked player-authored and starts the opening as written without a Pitch call.
8. Select **Continue to pitch** for an empty pitch, or **Start campaign** for a typed pitch.
9. For **Continue to pitch**, Tavola saves valid fields and runs one Pitch call. Wait for the **Story pitch** review.
10. In the review, select **Approve and start**, **Save without starting**, **New pitch** with optional feedback, or **Edit setup**. Both approvals save the exact reviewed pitch and confirmed fields. Only **Approve and start** opens the campaign. After **Save without starting**, the **Story pitch** field shows the saved text. A pitch from the review shows **Saved Story pitch**. Only text that you type shows **Player-authored pitch**.
11. If you change any setup field while a pitch proposal is unsaved, Tavola marks it stale and shows **pitch may be out of date: New pitch**. Request a new pitch or approve the proposal again before you start.
12. With Debug on, the review also shows a collapsed **Pitch history** block. Each completed model pitch adds a row with the version, time, model, elapsed time, tokens, rewrite notes, pitch text, and collapsed raw output. A full history leaves the pitch available and shows a notice.

Each field has one line of help. Most fields have a collapsed **Example**. **Content ratings / boundaries** starts with an editable default value. If you clear the field, it shows its example as placeholder text. When a field is above 80% of its limit, Tavola shows a character count. When a field is over its limit, Tavola shows an error and blocks Save and Start. Tavola does not truncate the text.

**Writing directions (optional)** sets tense, pacing, and things to avoid. The default is second person, present tense. Even when the directions ask for another point of view, Tavola still adds a fixed second-person reminder before the action.

The Story pitch process uses a separate setup job. Reload rejoins a live job or offers Retry with your retained input. Setup jobs never lock Turn admission. The only durable setup-job write is the Debug pitch-history append to the campaign before the opening. After the opening Turn commits, Tavola also writes the opening Plan traits to the campaign once, best effort, only while the campaign traits are still empty. Tavola saves the draft before each pitch. The Pitch prompt asks for two or three disparate, choosable directions. It does not restate the content boundaries or the safety rule in the pitch.

Tavola saves setup drafts and bounded setup state in browser session storage. Committed campaign progress stays in Engine document storage.

### Records model guidance

The Records connection runs the Check decision and Records calls on each fresh act. These calls must finish before the turn commits, so you feel their wait.

A measured check compared three models on the Records and Decision prompts in 0.3.0-beta.11. The Records system text was 6,033 characters, and the Decision system text was 4,119 characters. The 0.3.0-beta.12 source changed the Records prompt to 7,015 characters and kept the Decision prompt at 4,119 characters, so the measurements below come from the 0.3.0-beta.11 prompt text. The check ran the same 56 cases for each model. Each case got one reply, with no repair and no retry. A valid reply passed the response checks, and a Records reply also applied its changes. p90 is the 90th percentile: 90 percent of replies waited that long or less.

- **Kimi K3.2 Flash at high reasoning effort** gave 55 valid and applied replies out of 56. The average wait was 4.7 seconds, and the p90 wait was 7.3 seconds. It is the fastest model in this check and a good choice when wait matters.
- **Mistral 5 Flash at low reasoning effort** gave 56 valid and applied replies out of 56. The average wait was 9.6 seconds, and the p90 wait was 20.5 seconds. It is the reliability leader in this check.
- **Mistral 5 Nano at high reasoning effort** gave 43 valid and applied replies out of 56. The output limit cut off 11 replies. The average wait was 14.9 seconds, and the p90 wait was 28.2 seconds. Do not use this model for Records in this version.

Choose Kimi K3.2 Flash for a lower wait. Choose Mistral 5 Flash for the cleanest measured reply rate. Provider speed and availability can differ from these measurements. These numbers come from automatic model replies, not from human play.

## Play

### Say and Do

Use **Say** for speech and **Do** for other actions. Enter free-form text, then select **Send**. Tavola does not have a Try action.

On a Say act, Tavola shows your words as the first quoted line above the prose in Play and History: `"<text>"`. When the prose already delivers your words, Tavola hides that separate quoted line so they do not show twice. The rule compares normalized word tokens. It never hides a line of fewer than 4 tokens or 2 non-function tokens, and it needs a close window match or an exact run of at least 7 tokens. Code computes the rule at render time and stores no flag on the Turn. Save version stays 16.

With GM notes on in History, a hidden Say line shows in the GM block as **Your words (hidden above the prose):** followed by your exact original text. With GM notes off, the separate quoted Say line and that GM row do not render. The narration prose still renders as written and can repeat your words verbatim. A Roll or Back off turn never shows the quoted Say line. The pending check panel always shows `Your action: <text>` with your Say text. The Narrator gets a reminder on Say turns not to repeat or reword your words, and it opens with a short action beat or the reply, then the result and world response.

On a Do act, the story opens with a short second-person account of your declared action. The action label reads **You do: <text>**.

A fresh opening runs one **Plan** step on the Planning connection and then Narrator and Records.

Plan writes:

- a hidden hook: the story's central question and its answer. The final chapter's conclusion reveals the answer.
- a story length from 2 to 4 chapters. The main thread's turn and conclusion lead to the answer. Later chapters pay it off and do not deepen it.
- one opening situation with the exact spot where the player character starts.
- the concrete reason they are at that spot.
- the first sign of the main thread that they can see or hear from there.
- one to three live threads.
- for each thread, a cast of 0 to 3 people who drive its turn or conclusion.
- at most one active pressure with four moves.
- optional character traits: 0 to 3 strengths and an optional weakness from your character description.

The sign is at a distance or passing by. Any offer or item that the Story pitch promises comes later, when the player approaches.

Code checks the traits before it stores them. Each label is 1 to 24 characters after trimming and uses only letters, spaces, hyphens, or apostrophes. Strength labels are unique without regard to case. The weakness cannot repeat a strength. Invalid or extra labels drop with a hidden GM notice. A missing or invalid traits value gives no traits and never fails the opening. After the opening commits, Tavola saves the traits on the campaign if they are still empty. This write is best effort and has no retry.

Each thread has three hidden fields:

- `secret`: an answer.
- `turn`: what changes the thread's meaning or options.
- `conclusion`: a decisive situation with at least two player-chosen outcomes.

Every new or revised thread states the player character's personal stake in its player-safe objective. The stake is drawn from the setup: something the player character wants, owes, fears, or lost.

Each thread can also list 0 to 3 people in its `cast`. Each person has a `name`, a `reason`, and an optional `npcId`. The reason says where the person is in this stretch of the story and why. Code trims the name and reason. Overlong text cuts and the entry stays. An empty name or reason drops the entry. Code keeps the first 3 valid entries and adds one hidden GM notice for each cast path with the counts. Code turns a bare numeric `npcId` into `npc:<n>`. Code keeps `npcId` only when that NPC exists and the cast name matches the NPC name by whole words. A missing or invalid cast never fails the Plan. The main thread cast stays fixed until the next chapter. A side thread cast changes with its own text. If the side turn or conclusion changes and the reply omits the cast, the old cast drops. At read time, a cast entry links to its stored `npcId` or to the single NPC whose name matches by whole words. The Narrator receives one People line with up to 4 entries in the thread turn, conclusion, closing, and push directions. The line is omitted when there are no entries. A push adds up to 2 active absent linked people with their own want or next action to that line.

Code owns all plan IDs, clocks, cadence, and arc stages.

- The opening requires a saved, non-empty Story pitch. Plan uses the Story pitch.
- Records receives the Story pitch only on the opening.
- Replan keeps the plan created from the pitch and uses the existing plan and recent context, not the raw pitch.
- The Narrator never receives the Story pitch.

On the opening turn, the Narrator receives the campaign background, hidden Story plan, and opening location in one user message with the `OPENING` job block. The opening starts with the player character already at that spot, doing what brought them. The main lead's place or sign may be visible from there, at a distance. The opening does not show the lead's objects or people up close yet. They wait for later turns, when the player goes closer or looks. No one in the scene points the player to that place.

The Narrator system message forbids stating the player's options in prose, such as **You can go up the hill or down the hill**. It tells the Narrator to show possibilities in the scene instead, such as a fork in the road.

During the first ten acts of chapter 1, the Narrator also receives the opening-area text as passive scenery in the hidden GM notes. The scenery stops after the first committed turn that Records marks as a new scene, and it is omitted from act 11 on. Roll and Back off turns use the act they resolve. The scenery is optional and is the first GM-note cut under prompt budget pressure. Normal routes and views never show this note.

The Narrator sees only the main story thread, threads already in play, and the thread pushed or directed on the current Turn.

- A side thread unlocks to the Narrator after five acts with the main thread in play.
- A side thread leaves the Narrator `STORY PLAN` after 8 acts without progress, a push, its creation, or a new chapter. It stays in the plan unchanged.
- Records progress on an in-play side thread, or a push, returns a hidden idle thread to the Narrator prompt.
- A pushed thread stays visible, and the main thread never leaves the Narrator prompt because of idleness.

On most turns, the main thread line in the Narrator prompt omits `lead`, `contact`, and `secret`. It keeps the title, and it keeps `turn` and `conclusion` once those are due and before budget cuts remove them. Main detail stays in full when a direction or push targets the main thread, or when the main contact's NPC is named in your action or the newest turn prose. When the main thread is vacant, main detail does not hide. Under budget pressure, the plan floor cut drops `turn` and `conclusion` from a hidden-detail main line. The never-cut floor keeps the main thread title, plus `lead` when main detail is shown.

Records receives only the main thread label (marked `(finale)` at that stage, and also on the approach turn that starts the finale from `turned`) and in-play side thread labels for lookup. It cannot name a non-in-play thread. Records also receives one per-turn rule line for `closedThreads` and `advanced`. That line puts only the main thread in `closedThreads` when the turn prose settles it. It allows a lasting refusal or escape to settle a thread marked finale, and asks for `advanced` when the turn materially changes a live thread, including approach, resistance, flight, and refusal. It forbids activation of the main quest and ties side quest transitions to the turn prose. While the main thread is marked `(finale)`, the line adds a request for `finaleHow`: one short sentence that says what the player character chose.

Records cannot close a side thread directly. Tavola ignores a direct side close and shows **Records closed a side thread. The close was ignored.** A side thread closes through its last linked quest when that quest becomes terminal, or at a Replan. Arc text stays out of Records and Decision prompts.

The main thread moves through three code-owned stages: `open`, `turned`, and `finale`. The stage clock is time-driven. Only fresh `act` turns advance `actCount`. Roll, Back off, and correction turns do not. The `turn` beat is due after 12 acts in `open`, and the `conclusion` approach is due after 10 acts in `turned` (or sooner when an early `turned` close set `mainConclusionDue`). Both ride the next eligible main push path. The conclusion approach (`main_beat` with beat `conclusion`) sets stage `finale` and marks the approach start act. The arrival (`closing`) is due on an eligible fresh act at least 2 acts after the approach start (`closingDirectionActs` is 2). That gives at least one free answered turn between the approach and the arrival. Both the approach and the arrival answer your current action first where you are. Neither direction authorizes a cut, unchosen travel, or time skip to force the climax, and neither decides for you. If the conclusion names another place, the decision reaches you by established people, word, or consequence, or it waits until your action goes there. If your action deliberately reaches the decision, the Narrator follows what your action declares.

At `open`, a Records close of the main thread is ignored. At `turned`, a close without the conclusion approach direction is ignored and sets `mainConclusionDue`, which brings the conclusion approach on the next main push. On the approach turn itself (`startsFinale`, main `turned` before Records with the conclusion approach direction), an explicit main close in `closedThreads` or a terminal linked-quest close that ends its last linked quest in that same turn counts as your finale close. At the finale, a main-thread close by Records in `closedThreads` or by its terminal linked quests that close in that same turn is your close. Code ignores a main-thread close on a Back off or on an act that leaves a paused check pending. A paused base-tier check offer defers an already pending chapter end until Roll or Back off. An instant base-tier check has no pending check and does not defer it.

The Narrator receives at most one DIRECTION per eligible turn, in this order: a one-time pressure trigger consequence, the aftermath direction, the closing direction (arrival), a world resolution, a new story, a due item, a main beat, or an ordinary push. A pressure trigger may still land on a Roll. Closing, world resolution, new story, due items, main beats, and ordinary pushes need an eligible fresh act with no check offer (paused or instant) and no delivered world move. Ordinary pushes select never-pushed threads first, then the oldest last push, then plan order. A main thread in stage `finale` is skipped by ordinary push selection, so side threads can still push during the finale. A main thread that reaches two pushes resets its pushes to zero without a Replan or a beat. Cold Replan applies only to side threads and keeps the main thread first; its title, secret, turn, and conclusion cannot change. An omitted in-play side thread is restored with a GM notice. A deferred direction changes no state. Replan and chapter Replan secrets may not show that a win was someone else's plan or not needed, or turn a trusted person without a clue already in play.

The Narrator can cut to the next moment that needs you when your goal is won or lost and nothing here still needs you, or when you wait or repeat routine work. It says in a sentence or two how you get there and how much time passes. Between, only routine things happen. After a win, the next act holds main beats (including the conclusion approach) and ordinary pushes. A win for that combined hold (`holdAfterWin`) is a success-band roll, a quest moved to resolved, thread progress, or a player close. The arrival (`closing`) uses a narrower hold (`arrivalHold`). Only a success-band roll or a quest newly moved to `resolved` on the parent turn sets `arrivalHold`. Thread progress and main closes never hold the arrival. `arrivalHold` holds the arrival only up to 3 acts after the approach (N+2 and N+3). From N+4 on, the arrival comes on the first eligible fresh act that is not deferred by a check offer, a delivered move, or a higher-priority direction. Neither hold blocks world resolution, aftermath, due items, or pressure triggers.

A fresh Say or Do action runs up to three model steps in one Turn:

1. **Planning and Check decision**: When the plan has no live threads, a side thread is cold, or the main is vacant after a chapter end, **Replan**, **chapter Replan**, or **Story Plan** runs first under **Planning the story** on the Planning connection. No Replan or Story Plan runs while a chapter end is pending. The Records model then decides whether the action needs a roll.
2. **Narrator**: the Narrator writes the prose. When a paused check is needed, the prose stops at the uncertain moment. When the check is instant, the Narrator narrates the declared action and the established result in one turn.
3. **Records**: the Records model updates records and the recap. It offers up to three Ideas unless a paused check is pending.

Tavola publishes one Turn after the final step. If the Records step fails, the story still commits. Tavola shows a notice and keeps the earlier records. Use **Correct** in People, Quests, or Facts, or regenerate the turn in History. Code closure and chapter end still run when Records fails. When a Records call ends on output exhaustion or capacity with only empty or whitespace replies, Tavola tries the call once more before it takes the failure path. Other failures, including an empty reply after a normal stop and format failures, do not retry.

The opening, Roll, and Back off Turns do not run the Check decision step. A regenerated act copies the stored check with its edge, roll, move, and chapter Replan application from its target and does not run a new Plan, Replan, or Check decision call. It never resolves the Planning connection. Regenerating an instant act shows the copied roll at job start and applies the same dice and linked Miss. Regenerating a closing act recomputes closure as usual. A Replan failure keeps the old plan and the act continues. A chapter Replan failure promotes the most recently pushed side thread and shows the public notice **The next chapter plan failed, so an existing side goal now leads the story for now.** With no side thread, play continues and the chapter Replan retries after the normal gap.

If a Replan, chapter Replan, or Story Plan call fails with output exhaustion, Play shows **The story director could not refresh: the model ran out of output. Try a different Plan model in Settings.** Output exhaustion covers empty or whitespace-only replies and a `capacity` failure with `finishReason` equal to `length`. The line stays across later acts, reloads, and history moves until a Plan call succeeds. Tavola skips cold Replan calls for the next 8 acts so a failing model does not keep spending money. Chapter Replan, Story Plan, and no-thread Replan calls still run. Other Plan failures do not set or clear the line.

Tavola resolves the Planning connection only when a turn makes a Plan-family call. It resolves the connection before the first write. When the Planning connection is not available, the turn stops with **The selected Planning connection is not available. Choose another saved Connection.** and writes nothing. Ordinary acts, Rolls, and Back off succeed and never resolve Planning. A regenerated act or opening reuses its stored plan and succeeds without the Planning connection.

### Speaker labels

Speaker labels are Off by default. When you choose a Speaker labels connection in Settings, Tavola shows a quiet text label after each quoted line in Play and History. The label shows **You** for your own words, the plain name for a known character, **Not sure** when the speaker is not known, and **Not spoken** for quoted text that is not speech. A hidden character never shows a name or a label choice.

Labels arrive through a separate model call for each new or opened Turn with detected quotes. The story does not wait. Plain prose shows first, and labels can arrive later without a reload, a click, a focus move, a scroll move, or a screen reader announcement. Automatic ensures share one in-flight attempt for a Turn, and a status check never starts a call. Each explicit Retry speaker labels command can start one additional call. If labels do not arrive within 30 seconds, Tavola stops waiting and offers **Check again**. Check again reads the status only.

Each label is a button. Open it with the keyboard to correct the speaker. The choices are **You**, the known characters, **Not sure**, and **Not spoken**. A correction saves at once, makes no model call, and announces the update. Only the quote you correct waits while it saves. A failed correction keeps the old label and shows a local error.

Off hides all labels at once and stops new calls. Stored labels and notes stay saved. A Turn whose labels failed shows a note and a **Retry speaker labels** command when a retry can help. A persisted failure does not retry on its own after a reload. A Turn with an unsupported quote layout shows a note and no Retry.

### Prompt context and memory

On each later turn, the Narrator sees the newest three story nodes as full turns, up to 50 one-line recaps, every setup field, the scene line with time, the Carrying line, the current action and result, the main plan floor (title, plus lead when main detail is shown), and live pressures. The Narrator Carrying line adds that other people see carried items only when shown or handled in front of them. The Narrator core is never cut.

Tavola measures each prompt with its own token estimator and a prompt token budget. Unknown context uses 8,000 prompt tokens. For a known context, Tavola subtracts the output allowance and a small context margin from the model context. A 32,768-token context with an 8,192-token output cap leaves 23,592 prompt tokens.

Plan-family calls use one output-cap rule. With a known context, Tavola chooses a 32,768-token output cap only when `promptTokenBudget(model, 32768)` is at least 16,384 tokens. Otherwise it uses 16,384 tokens when that cap leaves at least 8,000 prompt tokens. A smaller known context uses the 8,192-token cap, so a planning attempt still fits. Unknown context uses 16,384 tokens and the 8,000-token prompt budget. The model's own output limit still caps the chosen value.

Records uses the Plan output-cap rule only when the model context keeps a 16,384-token prompt budget with that cap. Otherwise Records uses 8,192 tokens, including when the model does not report a context window. When a Records call ends on output exhaustion or capacity with only empty or whitespace replies, Tavola tries the Records call once more. A second failure uses the usual Records failure path. Other failures do not retry.

When the Narrator prompt is over budget, Tavola cuts optional material in a fixed order and measures again after each step. The first cuts remove opening-area scenery, inactive absent NPCs, and optional plan detail. Later cuts trim quests, absent active NPCs, and lasting facts. The last cuts remove recaps and cap the two older protected turns to 4,000 code points. The newest turn is never cut. If the core is still too long, the Narrator call stops with a capacity error. The message asks you to shorten the writing directions or player description, or to choose a model with a larger context.

Decision and Records prompts keep the setup fields, scene line, present IDs, and Carrying line. They cut writing directions and tone first. When Records cuts facts under budget pressure, it cuts facts with no due time first. A fact with a due time stays visible until the later cuts. A decision that does not fit plays the action without a roll. Records that do not fit uses the prose-only fallback.

### What people know

Each NPC has an optional `knows` list with 0 to 8 items of 1 to 120 code points. The list starts empty. Records can add one item with each NPC create or update. The `learned` text is at most 120 code points. Code trims it, collapses whitespace runs to one space, appends it, ignores a repeat that differs only by case, and keeps the newest 8 items. Over 120 code points, code cuts `learned` at the last word boundary at or under the limit, trims trailing spaces, commas, semicolons, colons, and hyphens but keeps sentence punctuation, and keeps the cut text with a hidden GM notice. A single overlong token with no word boundary, a blank `learned`, or an invalid value drops with a hidden GM notice, and the rest of the Records reply still applies. A `learned: null` value is omitted with a hidden GM notice. A summary rewrite and the chapter-end clue sweep keep the list.

The Narrator and Records user messages show `knows: a; b` on present NPC lines and on NPC lines named in the current player action or the parent turn prose. A match is case-insensitive and whole-word. It uses the full NPC name, or the first word of the name when that word has at least 3 letters. The Narrator also shows a lowest tier: NPCs present earlier in the current chapter or in the last 10 non-correction story Turns before the parent, not present now and not named, show their newest 2 items each. The 10-Turn window may cross a chapter end; the chapter window may not. Corrections do not count toward the 10. The Narrator and Records know lists are capped at 1,000 code points. Over the cap, recent-present items drop oldest first, then named, then present. Records shows present and named NPCs only. An omitted named or recent-present NPC keeps a short knows line. A present NPC with no recorded knows items shows `knows: none recorded` on their full Narrator line. The check-decision prompt receives no knows text. Replan and chapter Replan user messages add a `What people know (from records):` section. It lists up to 8 NPCs: present NPCs first, then NPCs named in a thread contact or a cast `npcId`, then the highest NPC ID. The section is capped at 2,000 code points. Each listed NPC keeps at least its newest item. When the section is over the cap, the oldest items drop in turn from each list, then the lowest-priority NPCs drop. Under prompt budget pressure, Tavola drops this section after the recaps and before thread detail.

The same Replan and chapter Replan inputs show each thread `cast` and add an `Absent people with open business:` section. The section lists up to 8 active absent NPCs in NPC ID order. Inactive NPCs stay out. An NPC qualifies with a want, a next action, an open quest as giver or involved person, or an active promise or debt fact. Each line gives the NPC id, name, and a short reason. A quest, promise, or debt piece comes before the want and next action. Under prompt budget pressure, Tavola drops this section after the recaps and the knows section, before thread detail.

The Records system text adds the `learned` field to the NPC shape and a rule for `learned` and `summary`. The Plan and chapter Replan system texts say that a pressure's sign, moves, and consequence say what it does, never what it knows. The Replan and chapter Replan system texts say that a person never asks for or lacks what the input says they know. System caps are Narrator 6,200, Records 7,015, Decision 4,150, Plan 4,400, Story Plan 5,600, Replan 3,500, and chapter Replan 4,600 characters.

History GM data shows the estimated prompt token limit for each attempt and the prompt cut codes for each model call. The host context gate remains the final check.

### Records updates and limits

Records allows up to 4 operations per kind and 12 operations in total. Fact `close` operations do not count toward the 4-per-kind fact limit. They still count toward the 12-operation total limit. Records gets a prompt rule to close the fact that a state change replaces in the same reply.

When a Records reply fails JSON parsing, Tavola sends a bounded parser message (up to 200 characters) in the single repair request. Code tries two narrow fixes on the original text alone, never combined. One inserts a missing closing quote on `usedComplication`, `newScene`, or `knownToPlayer` before a colon. The other removes one extra trailing `}`. Parsed results still pass full validation. Shared repair messages now include each format issue's message text after its path and code.

Records sets `threadId` on a new quest for the thread it serves. If a quest create omits `threadId`, code links it only when exactly one live thread has the same normalized title. Explicit `threadId` values never change. In `scene.present`, Records uses `new:npc:N` only for a person created in this reply and `npc:N` from Current records for an existing NPC. Code also resolves two narrow same-reply slips with a normalization notice. An unknown `npc:N` resolves when it maps to one NPC create in this reply. An unmatched `new:npc:N` resolves to the single existing NPC updated in this reply only when no raw create claimed that local ref, even a dropped create. Existing references resolve first, and ambiguous ones drop. Code never adds a created NPC to `scene.present` on its own.

### Ideas

The Records step can offer 0 to 3 **Ideas**. The **Ideas** button sits inline in the bar above the composer, next to **Say** and **Do**, and starts collapsed. Select it to show the list above the action box. An Idea fills the Say or Do composer for review. It does not send the action. Records accepts object Ideas and plain text that starts with `Say:` or `Do:`. A plain-text Idea with an invalid prefix or no text is dropped with a notice.

An act that pauses for a check has no Ideas. Resolve the check with Roll or Back off first. Instant acts, Roll Turns, and Back off Turns can show Ideas.

### Checks

The Check decision step calls for a roll when the outcome is uncertain and either outcome would color the story. Questions, small talk, compliments, looking, waiting, ordinary movement, routine preparation, and requests the person would grant anyway need no roll. A social roll needs a deliberate try to change a resisting mind: persuade, lie, bluff, threaten, bargain, or charm. An evident bluff or cover story counts as persuasion. A failed or unavailable decision plays the action without a roll and shows a notice.

Checks have five tiers. All tiers roll one d20.

- **Routine** needs 3 or higher. Success and miss are 90% and 10%.
- **Easy** needs 6 or higher. Success and miss are 75% and 25%.
- **Risky** needs 11 or higher. Success and miss are 50% and 50%.
- **Hard** needs 14 or higher. Success and miss are 35% and 65%.
- **Desperate** needs 17 or higher. Success and miss are 20% and 80%.

Checks have four narrative bands: **Critical success**, **Success**, **Miss**, and **Critical miss**. A natural 20 on the d20 is a critical success. A natural 1 is a critical miss. Any other total at or above the target is a success, and any other total below the target is a miss. Code owns the dice and the band. The decision sizes the stake to the reach of your action, in your action's own words: a named goal (get in, get past, get away, win the bargain) is one stake, and a named step is that step. The stake is a present-tense sentence that starts with you. A search, watch, listen, or question settles what you find or learn, not what you do with it. A purpose phrase such as to find a way in does not authorize entry. Later actions you declare stay in scope. Steps that nothing contests, or that only carry out a won goal, need no roll. The decision prompt asks for an `onMiss` text that closes that approach and moves the situation without only adding someone new at the same spot or saying that nothing happens. The check panel does not show this miss text before you roll. A success achieves the stake within the action you declared and stops where your words stop. A search for a route ends when you find the route, before you use it. A purpose phrase does not authorize another action, and a goal or later action you declared stays in scope. A critical success adds only a benefit you gain without another action, such as information, timing, or an advantage in plain view. On a search it gives a better finding, never its use. Critical success information comes from this action in this scene, and narration ends on the benefit without recollection or unsaid words. There is nothing new about what was won, and no other character moves or chooses for you. On a **Miss** or **Critical miss**, the Narrator follows the stated miss and adds no other loss, revocation, or setback. Things you hold or were granted stay as they are unless the miss names them. The approach is closed, and the Narrator shows what changes. The Narrator moves you elsewhere only when the stated miss says so. The scene ends on what changed, with any lead in something you can notice or a person's own words. A **Critical miss** makes that same stated miss sharper and adds no other loss. There is no partial success band and no cost text.

Code derives a scene window from the active path. It walks back from the parent Turn and stops at and excludes the first Turn that ended a chapter, started a new scene, or changed world time. A success does not reset the window. The Narrator and decision messages list up to two miss-band stakes in the window, newest first, each cut to about 120 code points. The current check is excluded, and the line is omitted when the list is empty. A second miss in the same window adds the cornered direction: the scene ends at the stated miss and moves to a later moment. No ally chooses the way out for you. You keep everything already held.

Code also lists up to three success-band stakes from the current chapter, newest first, each cut to about 120 code points. The line appears on every non-opening Narrator turn and in the decision message. The current check is excluded, and the line is omitted when the list is empty. The Narrator line says to keep them; the decision line says they stay won unless you put them at risk again. The list uses the active path. Regeneration derives the same lines from the same parent, with no stored state. Records prompts do not include these lines.

- **Routine** and **Easy** base tiers are instant. Code rolls them when the act arrives and stores the result on the Turn, even if a weakness shifts the target to Risky. The story narrates the action and result in one turn. The waiting panel and the turn show the dice line. No check panel appears.
- **Risky**, **Hard**, and **Desperate** base tiers pause before the roll, even if a strength eases the target to Easy. The check panel shows:
  - the title **The GM calls for a roll**.
  - **Your action**, the tier, the d20 target as `d20, needs N+`, and the stake. When a strength applies, the target shows the bonus: `d20 + 5 stealth, needs 11+`.
  - **Success** and **Miss**, with whole percentages.
  - `A natural 20 is a critical success. A natural 1 is a critical miss.`
  - **Roll** and, when allowed, **Back off**.

The dice line shows the d20 face and target, for example `Easy roll: 14 on d20 (needs 6+) — Success`. A strength shows the base tier, its bonus, and the equation: `Risky roll, stealth +5: 9 + 5 = 14 (needs 11+) — Success`. A weakness shows the final tier, its penalty, and the raw-die target: `Risky roll, weak: brawling −5: 8 on d20 (needs 11+) — Miss`. A natural 1 or 20 shows `natural 1 on d20` or `natural 20 on d20` with no modified sum. The bonus changes only the display. The stored dice, total, target, and odds stay the same.

Select **Roll** to reveal the stored result at once. Select **Back off** to withdraw without revealing that result. With a back-off cost, the panel shows **Backing off: <text>** below the buttons. A forced check shows only **Roll** and the line **No backing off: this is already happening.** A stale Back off request returns an error, and the head reloads. Other actions stay blocked until you resolve the check. The composer shows **Resolve the pending check before sending another action.** The check panel never sits next to Ideas.

### Character traits and edges

The World tab shows one line for the character traits: `Strengths: charm, stealth, trickery. Weakness: brawling`. When there are no strengths, the line shows `Strengths: not set`. When there is no weakness, the line shows only the strengths. The **Character traits** card on the Settings tab edits the same line. **Strengths** is a comma-separated list. **Weakness** is one label or empty. **Save traits** uses the campaign revision check. **Discard trait edits** restores the saved values.

The decision prompt receives the current trait list. The model may name one listed strength or weakness as `edge`. Code matches the label without regard to case. An unknown label is ignored with a hidden GM notice and does not fail the decision. The Decision model judges the base tier as if no listed trait applied, so a strength does not count twice. Code applies the shift: a strength eases the tier by one step, and Routine stays Routine. A weakness hardens the tier by one step, and Desperate stays Desperate. The offer stores the base tier and the edge. The final tier must equal the base tier shifted by the edge.

The base tier sets whether the check pauses or rolls at once. The shifted tier sets the target and the odds. A Risky base check with a strength targets Easy 6 and still pauses for Roll. An Easy base check with a weakness targets Risky 11 and still rolls at once. A forced check on a pausing base tier shows only Roll and refuses Back off, even when a strength eases its target. A check on an instant base tier always allows Back off in its stored offer, carries no back-off cost, and never pauses. The check panel shows `From <base tier>, eased by <label>` or `From <base tier>, hardened by <label>` when the edge changes the tier. If a Say action gets a base tier of Routine, Tavola drops the check and adds a hidden GM notice.

### Waiting text and Cancel

While a turn runs, Tavola shows the job phase, the elapsed time, and the Narrator model name. The phases are **Planning the story** for an opening or Replan call, **Deciding…** for a fresh act, **Writing the story**, **Updating records**, and **Finishing**.

Cancel works during **Planning the story**, **Deciding…**, and **Writing the story**. From **Updating records** on, Tavola hides Cancel. If a cancel request arrives after records start, the server refuses it and the written story still commits.

After 20 seconds, the waiting panel shows **Slow models can take a minute or two.** After 90 seconds, it shows **Still working. You can cancel or keep waiting.** while Cancel is available. Otherwise it shows **Still working. Keep waiting.**

### Turn notes

Play notes are **Off by default** in this public release. Enable them in **Look → Play notes**; the On/Off choice persists on this device. When On, each loaded turn has a quiet row of controls below the action area in Play. History shows the same controls below the turn body regardless of the Play notes setting. The row shows **Thumbs up**, **Thumbs down**, and **Add note** or **Edit note**. The controls work without a Narrator connection and stay usable while another turn runs.

- **Thumbs up** and **Thumbs down** save a rating at once. The two ratings exclude each other. Select the active thumb again to clear the rating. A rating change does not change the note.
- **Add note** or **Edit note** opens an inline text box with **Save note** and **Cancel**. A note keeps its line breaks and shows as plain text. It is never read as HTML or Markdown. A note holds 1 to 500 characters after the outer spaces are trimmed. Blank text is not saved. Use **Delete** to remove a saved note.
- **Cancel** closes the text box and keeps your unsaved text. A failed save also keeps your text. Tavola keeps the draft for this campaign and turn across navigation and reload in the same tab.
- **Delete** asks for a small inline confirmation. It removes only the note. The rating stays.
- A note and rating stay with the exact turn you annotated. A regenerated version starts with no rating and no note. The old version keeps its own.
- If another session changed the same turn's feedback, Tavola shows the current saved value and keeps your draft. Save again to replace it with your text.
- Turn notes are part of the campaign backup. Tavola never sends ratings or note text to a model.

### Story lines

A campaign starts on **Main line**. Each stored line has a name, a fork turn, and a tip turn. The line chip above the composer shows the active line's name.

- Only a committed new Turn moves a line's tip forward. A new Turn advances only the active line's tip. Other lines keep their tips. Selecting, reading, or branching to a turn never moves an existing line's tip backward.
- Reading never creates a line. Opening **History**, reading earlier pages, and switching chapters create nothing and never move the campaign head.
- Select the line chip or **Lines** in the dock footer to open **Lines**. It lists your lines with where each one forks and stops. Selecting a line opens that line's tip and makes it the active line. Selecting the line you are already on returns you to your current page. Switching lines makes no model calls.
- To start a line at a specific turn, open **Here & Now** for that turn and select **Branch from this turn**. On an earlier chapter page you can also select **Branch from this page** below the page bar. Enter a name in **Line name** and select **Start the line**. A blank name uses `From Story point N`. The new line starts at that turn with its tip at that turn, and Play opens that page. The line you came from keeps its later turns.
- In **History**, explicit version, branch, and save-point moves also join or start a line. If a line's tip is already at that target turn, Tavola reuses that line. Otherwise Tavola creates a line named `From Story point N` at that turn. A move that changes nothing writes nothing.
- A campaign holds up to 32 lines. At 32 lines you can still read every line and switch between them. A move that would need a new line is refused with an explanation and changes nothing.
- On wide screens, **Your other lines** in the rail lists lines whose latest turn sits in another chapter. Selecting one switches to that line's tip. A turn that is the fork of other lines shows a `N lines from this turn` link that opens **Lines**.
- Named lines are saved in backups. Import keeps every line and remaps its turns to the imported Turns.

### Bookmarks

Each turn's label row has a bookmark button. Its accessible name is always **Mark this moment**, and screen readers announce whether it is pressed (bookmarked). Select it to bookmark that turn. Select it again to remove the bookmark.

- **Marked** in the dock footer lists the bookmarked turns on your current line's chain up to the page you are reading. Opening **Marked** loads older pages on that chain if needed. Selecting a marked item opens its chapter page and scrolls to that turn without moving the head or creating a line.
- A bookmark belongs to the exact Turn. A regenerated version starts unmarked. Bookmarks stay with their Turn across versions, lines, and save points.
- If another session changed the same bookmark, Tavola shows the current saved mark and asks you to select the button again to change it.
- Bookmarks are saved in backups. Tavola never sends bookmarks to a model.

## World state and pressures

The campaign tabs contain different parts of the current state:

- **People** shows NPCs and their current status. An unnamed NPC shows its description followed by **(name not known)**. Its **Correct** form has a **Player knows the name** Yes/No select. With GM notes on, each NPC also shows its **Knows** line, and the correction form adds a **Known facts** box with one item per line, at most 8 items of 120 characters each. Clear the box to empty the list. Corrections trim each item, collapse whitespace runs to one space, and skip repeats that differ only by case. The NPC record cap is 70.
- **Quests** shows offered quests under **Leads** and other quests under **Quests**.
- **World** shows the scene, the in-world time, the story line, the Carrying list, the character traits line, and a **Due** line when an open public record has a due time. While a story runs, the story line reads `Story N · Chapter M of K`. When the story has ended, it reads `Story N complete. Your next action starts a new story.`
- **Facts** shows established facts, including possessions and debts. Public Facts hides closed scene facts. Scene facts close at a new scene or after eight active scene facts. At chapter end, Tavola keeps the newest 40 active lasting clue facts. At the active fact cap of 120, Tavola closes the oldest active scene fact. For a lasting fact when no scene fact exists, it closes the oldest active lasting clue.
- **History** shows turns, versions, branches, and save points.

Select **Show GM notes** to reveal hidden GM state for the current head. This state includes pressures with their move lists, NPC plans, world moves, the cause log, pending check thresholds, the Pitch history list, and a separate collapsed **Story plan (spoilers)** section. GM notes stay on for the browser session for that campaign. When the head changes, Tavola loads the current GM notes again. History shows per-turn GM data while GM notes are on. The normal views do not show this state.

While GM notes are off, the World tab shows **Turn on GM notes to correct pressures.** Select **Show GM notes** to correct pressure records or a quest pressure link. With GM notes on, Facts shows active and closed facts, including **Closed fact.** stubs.

### Time and Carrying

The world clock has a day from 1 to 9,999 and one part of day: morning, afternoon, evening, or night. The opening starts at Day 1, morning by default. The World tab shows the time as **Day N, part**. The Narrator, decision, and Records prompts receive the same clock in the scene line.

Records can change the time only when the prose shows time passing. The prompt tells Records to set `scene.time` when prose skips ahead through a wait, travel, or routine cut, even without clock words. Code never ticks time on its own. A move from an earlier part to a later part stays on the same day. A move to an earlier part advances the day by one. Records can also send a whole-day count from 1 to 30 for a longer skip. An invalid time change drops with a notice and does not fail the turn. The scene correction form has **Day** and **Part** fields.

Code builds the Carrying list from active possession facts in fact order. The World tab shows **Carrying: <items>** or **Carrying: nothing**. The Narrator, decision, and Records prompts receive one closed list that says nothing else is carried. The opening prompts omit the line because the opening Records call creates the possession facts. A fact correction that adds or closes a possession fact changes the list. Tavola has no separate item system.

### Due items

Records can give a promise or debt fact, or a quest, a due time when the prose names when it falls due. A due time on another fact kind drops with a debug notice, and the fact stays. The value counts days ahead from 0 to 30 and gives a part of the next matching day. Code uses the turn-end world time. A vague or event-relative time has no due time. An invalid due time, one over 30 days, or one earlier than the turn end drops with a debug notice, and the rest of the fact or quest change applies.

Facts and quests store the due day and part, plus the story point that showed it. A change to the due time resets that stamp. You can set or clear the due time with **Correct**: use **Due day (optional)** and **Due part (choose None to clear)**.

When an open record is due at or before the current world time and it has not been shown, the next eligible fresh act with no check offer carries a due direction. Active facts and offered or active quests count as open. Overdue records count. The oldest due time fires first, then the lower ID, one per turn. A due direction shows the item coming due where you are: the person arrives or sends word, or the passed time shows a visible effect. It does not decide your actions. A chapter end does not clear a due time on a record that stays open. Missing a due time never fails a quest.

The Narrator notes add `Next due: <text>, day <d>, <part>` for the soonest open, unshown due item. The World tab adds a line like `Due: Bring the lantern (day 3, evening); Pay the toll (day 4, morning)` with up to three open, unshown public records, soonest first. The line is omitted when no item is due. It never includes closed or hidden GM records.

The opening Plan can create zero or one active pressure. Pressures track longer threats with four-segment clocks and four plan moves. During play, a due world move is an optional complication for the Narrator. If the Narrator does not use it on the first offer, the move stays pending. If the Narrator does not use it on the second offer, the move happens offscreen. Its clock advances, and the event becomes an established fact for the Narrator to reveal when it fits. Tavola does not select a new move on a Roll turn, a Back off turn, or after a shown move. After a win, the next act and the act of an instant win select no new move and deliver no pending move. The pending move stays and is delivered on the next unheld act. A win is a success-band roll, a resolved quest, thread progress, or a player close.

When a pressure triggers, its consequence is shown once on-page through the next eligible DIRECTION. At chapter end, active pressures, triggered pressures, and pressures that Records set dormant become resolved. A pressure that you set dormant with Correct stays dormant. A pending move is dropped with a GM notice. Resolved pressures stay for history and references, up to 12 in total. A chapter Replan adds one new pressure when the limit allows; at the limit the chapter has no new pressure and shows a notice. A Story Plan removes resolved pressures that nothing references before it checks the 12-pressure limit, so the new story can add a pressure. Active, dormant, and triggered pressures stay, and earlier turns keep their snapshots.

Records can set a pressure dormant only when the story clearly sets the threat aside. Dormant pauses the threat briefly. A pressure that Records sets dormant returns to active on the next scene change or after 6 fresh acts. Its clock does not change. Rolls and Back off do not count as acts. A pressure that you set dormant with Correct stays dormant until you change it.

A third idle act can deliver a soft push toward a live thread. Code selects the thread by rotation. The push shows the thread lead and contact, the thread People line, and up to 2 active absent linked people with open business. A person links through a cast entry, the thread contact, or an open linked quest. Closed quests do not link a push person. Inactive NPCs stay out. The Narrator shows one concrete opportunity or sign from the thread. If one of those people has a reason to act now, they may bring it, and the scene shows that reason. The Narrator does not decide your actions. A main thread that reaches two pushes resets to zero instead of ending a chapter.

## Chapters

At the finale (and on the `startsFinale` approach turn from `turned`), a main thread also closes through its terminal linked quests only when a linked quest closes on that same turn. Quests closed on earlier turns do not count. When a player closes the main thread at the finale or on the approach turn (and not on a due `world_resolves` turn), the chapter does not end on that turn. Tavola stores `plan.closeHow` from `mainCloseHow`. A close listed in `closedThreads` uses the Records `finaleHow` text when non-empty, otherwise that turn's recap cut to 200 code points at a word boundary with trailing spaces, commas, semicolons, colons, and hyphens trimmed and sentence punctuation kept, or hard-cut when there is no boundary, otherwise nothing. A close through linked quests alone uses `finaleHow` when non-empty or nothing, never the recap. It sets a pending chapter end. No Replan runs while a chapter end is pending. The next fresh act with no check offer carries the aftermath direction and ends the chapter. The aftermath direction says what you chose, shows one response from the people your choice touched, and what it sets in motion. Then, if nothing here still needs you, it asks the Narrator to say how you leave this place and how much time passes, and end where you are free to act. A due pressure trigger fires first, and the aftermath waits for the next such act. A check between your close and the aftermath turn defers the chapter end until the Roll, Back off, or instant check act that resolves it, with no direction.

Code ignores a main-thread close on a Back off or on an act that leaves a paused check pending. That protection also blocks `startsFinale` closes and `world_resolves` player choices. At `open`, and at `turned` without the conclusion approach direction, early closes keep their earlier handling.

If the main thread stays live after the arrival (`closing`), code counts idle fresh acts. An idle fresh act has an applied Records result, no check offer, no delivered pressure move, and no main-thread progress. A Records failure, a check offer, a Roll, a Back off, or a delivered pressure move leaves the count unchanged. Only recorded main-thread progress resets the count to zero. A present NPC linked to the main thread does not reset it.

`world_resolves` becomes due on the first eligible fresh act with `finaleIdleActs` at 4 (four completed idle fresh acts) or when `actCount - closingDirectionAct` reaches 12 (`finaleLimitActs` is 12). A higher-priority direction (pressure trigger or aftermath) or the main already closing first takes precedence. Ineligible fresh acts (check offers or delivered world moves) still advance `actCount`, so they count toward the 12 and can delay selection past arrival plus 12. No win hold or progress hold blocks `world_resolves`.

On a `world_resolves` turn, Narrator answers your current action first. If Records also closes the main thread explicitly in `closedThreads` with a non-empty `finaleHow`, and no Back off or paused-check protection blocks it, that close is your choice. Your cut `finaleHow` goes straight onto the chapter card as `choice`, and no `world_resolves` notice is added. Otherwise the world closes the thread without a credited choice. Other people or forces can act in the prose, card `choice` is null, and the `world_resolves` notice appears. Both branches end the chapter on that same turn, store no pending chapter end and no `plan.closeHow`, and have no `aftermath` on the next act. On the final chapter, both branches also end the story on that turn with one story-end narration, and your next eligible fresh act runs the Story Plan with `new_story` rather than a story-end aftermath. The `world_resolves` direction carries the same cut line as aftermath, asking how you leave and how much time passes when nothing still needs you.

On chapter end:

- Code increments the chapter number, keeps the story counters, and records the chapter card: **Story N · Chapter M**, up to four public recaps from the chapter's first, turn, conclusion, and closing acts, and, for a player close, **You chose: <text>**. When the chapter is the last chapter of the story, the card adds **Story complete** and **The world goes on. Your next action starts a new story.** No thread titles appear.
- When the final chapter of a story ends, the chapter Replan does not run. The story is complete. The chapter card marks the end, and the World tab shows **Story N complete. Your next action starts a new story.**
- On the final story chapter, the aftermath direction says that the story ends. It asks for the answer to the hook through the people the choice touched and what it sets in motion. It then asks for a cut forward when nothing here still needs you. A world resolution on the final chapter, and a deferred chapter end that Roll, Back off, or an instant check resolves, adds a `STORY END` line to the Narrator final block. The line asks for the answer to the hook through what happens now and the people it touches.
- Active pressures, triggered pressures, and pressures that Records set dormant become resolved. A pressure that you set dormant with Correct stays dormant. A pending move is dropped with a notice. Active clue facts linked to a quest of the closed main thread close. If more than 40 lasting clue facts remain active, the oldest lasting clues close to keep the newest 40. The notice shows the total number of closed clue facts. Scene-scoped clues and other fact kinds do not close in this trim.
- Tavola tries to add a save point named `Chapter N`. If the save-point list is full or the save conflicts, the turn still commits and a notice says the chapter save point was not saved.
- History marks the chapter end on the turn.

Play groups turns into chapter pages. The rail lists **Story N** and **Chapter M** and only shows chapters up to the page on screen. On the live page right after a chapter closes, the chapter card shows its stored title, recaps, and choice, and the composer stays hidden until you select **Turn the page →** (**Turn the page: a new story →** on a story end card). Turning the page only happens on your screen and makes no model call or save. Opening an earlier chapter from the rail shows **An earlier page** with its stored chapter card and no composer. **← Earlier**, **Next →**, and **Back to where I was** move only your view. They never move the campaign head or create a line. **Branch from this page** on an earlier page starts a new named line at that page's last turn.

On the next fresh act, one chapter Replan runs on the Planning connection with the closing turn prose and recap, the NPCs present in the chapter, the what-people-know section, the absent-people section, the story phase line, and the choices you made so far in this story. The phase line says how many chapters the story has and whether this is the final chapter. It sets new thread casts, selects a new main thread, may reuse an in-play side thread at `open`, revises or drops sides, and adds one new pressure. A thread id that does not name an in-play side thread is ignored with a hidden GM notice, and the first thread becomes a new main with a new id. The chapter starts at `open` with a fresh stage clock. Missing pressure leaves the chapter with no new pressure and shows a notice.

The chapter Replan can rewrite the story hook to the current truth in 1 to 600 characters. The new text states what is answered, what is still open, and only times still ahead. It keeps to two or three sentences and drops settled parts. It never adds a new open question. A hook over 600 characters is cut at the last sentence end, or at the last word boundary with trailing punctuation and spaces trimmed, and a hidden GM notice appears. If nothing usable remains or the hook is missing or invalid, the old hook stays and a hidden GM notice appears. Cold Replan cannot change the hook.

The chapter Replan can end an in-play side thread with a one-sentence, player-safe outcome of at most 160 code points. Each omitted or listed in-play side thread closes. The turn shows a public notice: `Left behind: <title>: <outcome>`, or `Left behind: <title>.` without an outcome. An invalid entry is ignored with a hidden GM notice. Regenerating the chapter Replan act repeats the same notices.

After a story ends, the next fresh act runs one Story Plan on the Planning connection, before the decision. It receives the campaign setup and traits, the previous story hook, the choices in that story, up to 12 known people with role and want (inactive people are skipped and people you have not met are marked `(not met)`), the what-people-know section, open quests, up to 20 active lasting facts, the Carrying line, old in-play side threads, the last 4 recaps, the time and scene, and the current action. It returns a new hook and opening (1 to 400 characters each), 1 to 3 new threads, an optional pressure, the new story length (2 to 4 chapters), and one player-safe outcome for each old side thread. A new story can grow from an open quest. The system text says that the player character stays where the current action leaves them and that open quests carry over. Model-supplied thread ids are ignored and every new thread gets a fresh id. An overlong hook or opening cuts at the last sentence end or word boundary with a hidden GM notice. A missing, empty, or unusable hook or opening gets one repair attempt. Invalid optional threads, pressures, and outcomes drop with hidden GM notices.

On a successful Story Plan, every old thread closes and its quest links unlink. Each old in-play side thread shows a public `Left behind: <title>.` or `Left behind: <title>: <outcome>` notice. The new story starts in the current world at `Story n+1 · Chapter 1`. The global chapter keeps counting up. The open quests, NPCs, what they know, facts, due items, time, traits, and history stay. Code removes closed or expired facts that nothing in the new snapshot references, so long campaigns stay within the snapshot size limit. Then code removes resolved pressures that no NPC, quest, thread, fact, pending move or check, scene, or carried event references, before the 12-pressure limit check. A cause log entry is not a reference: the pressure's own cause log entries are removed with it. Active, dormant, and triggered pressures stay. Counters do not change, ids are never reused, and earlier turns keep their snapshots. If the Story Plan fails, the story stays complete, the chapter number stays the same, and the old side threads stay in play. A public notice says **The new story plan failed. The next attempt waits for the normal gap.** Tavola retries after 3 story points, and the successful retry closes the old side threads with their left-behind notices. Regenerating a Story Plan act reuses its stored copy and makes no Plan call.

On the Story Plan act, the Narrator receives the `new_story` direction. It says a new story begins, answers the player's action first, then shows the first sign of the new main thread at a distance, using the new opening, without showing its people or objects up close.

Use **Correct** on a record to fix its stored fields. A correction does not call a model.

## Regenerate and branch

Open **History** and select a turn to manage its versions.

- **Regenerate** creates another response from the same parent. Stored dice, check results, instant act rolls, world-move outcomes, chapter Replan application, and Story Plan application stay the same. Regenerating a closing act recomputes chapter closure. Regenerating an instant act shows the copied roll at job start and makes no Check decision call.
- **Previous version** opens another version of the current head.
- **Branch from here** makes the selected turn the current head. Later turns remain stored on the old branch.
- **Branch to this version** opens a version that belongs to a turn on the current path.

These History head moves reuse a line whose tip is already at the target turn or create a line `{fork = tip = target}` named `From Story point N`. They never rewrite an existing line's tip. Regeneration keeps the active line's tip in place while the job runs and moves it to the regenerated Turn only when that Turn commits. A failed regeneration leaves the line tip where it was.

Regeneration warns you before it moves the current head. Tavola prevents regeneration when any branch already revealed that turn's check result.

A new action after Branch receives a new random key. It does not reuse the replaced branch's dice.

While GM notes are on, History also shows the selected turn's GM data. This includes the move, timing values, the Story plan call, direction, chapter and stage fields, **Finale idle acts**, thread arcs, Narrator, Check decision, and Records status and model metrics. The check section shows the d20 target, the edge shift line, and the natural note. Each available model shows **N characters (UTF-16 units; about ceil(N/4) tokens)**, the estimated prompt token limit (per attempt), and the prompt cut codes. Provider prompt tokens show separately or as **not reported**. Tavola never adds the character and token counts. Each call also shows its stored raw model output in a collapsed **Raw model output** section. This block does not include hidden pre-rolled dice or the stored check result.

GM notes on the People, Quests, World, and Facts tabs also show the collapsed **Pitch history** list for the campaign. The opening pitch row has an **Opening pitch** mark.

## Use save points

In **History**, select a turn and enter a save-point name.

- **Load** moves the current head to the saved turn.
- **Rename** changes the save-point name.
- **Remove** deletes only the save point. It keeps every turn.

Save-point names can contain 1 to 80 characters after trimming. A campaign can have up to 100 save points. Chapter ends add a save point named `Chapter N` when the list has room. If the list is full or the write conflicts, the chapter turn still commits and a notice says the save point was not saved.

Loading a save point does not call the model or apply world effects again. Like other explicit History head moves, loading a save point reuses a line whose tip is the saved turn or creates a line at that turn.

## Change campaign settings

Open the **Settings** tab to edit the campaign fields, edit character traits, change the Narrator connection, choose Planning and Records models, choose a Speaker labels connection, edit art settings and portrait links, change the debugging setting, or export a backup.

- **Campaign title**, **Premise**, **Tone**, **Writing directions (optional)**, **Character name**, **Character description**, and **Content ratings / boundaries** use the same labels, help, examples, and limits as campaign setup. **Writing directions (optional)** still gets the fixed second-person reminder before the action when its directions ask for another point of view.
- **Save fields** sends only the fields that changed. If another session changed the campaign, Tavola loads the latest campaign, keeps your text, shows the current saved values, and shows a conflict notice. Select **Save fields** again to save with the new revision. Select **Discard field edits** to drop your local text.
- Select **Choose connection**, select a saved Connection, then select **Save connection**. If the campaign changed elsewhere, Tavola keeps your selection and loads the latest campaign. Select **Save connection** again to save it. Select **Discard selection** to drop your selection.
- **Planning model (optional)** shows the help text **Writes the story pitch and the hidden story plan, and plans each new chapter. It runs rarely, so a slow, careful model is fine.** The default is **Same as Narrator**. Select **Choose connection** to use another Connection, or select **Use Same as Narrator** to clear the separate selection. Select **Save planning connection** to keep it.
- **Records model (optional)** shows the help text **Decides when a roll is needed and updates records and ideas. A fast model is fine.** The default is **Same as Narrator**. Select **Choose connection** to use another Connection, or select **Use Same as Narrator** to clear the separate selection. Select **Save records connection** to keep it. Planning, Narrator, and Records selections save with separate commands and keep separate conflict notices.
- **Speaker labels connection** shows **Off** by default. It never shows **Same as Narrator**. Select **Choose connection** to pick a saved Connection, or select **Turn off** to stage Off. Select **Save speaker connection** to keep the change. This selection saves with its own command and keeps its own conflict notice. The help text is **Shows who says each quoted line. Off is the default. When you choose a connection, Tavola makes an extra model call after each new or opened Turn with quotes is saved. Automatic calls share one attempt per Turn, and each Retry speaker labels command can start one more call. The story does not wait for these calls. Labels arrive later, and the wait depends on the connection you choose. Provider quota, cost, and local model load also depend on that connection. Low reasoning effort is recommended. The whole Turn prose and candidate NPC names go to the selected provider. Labels are guesses, and you can correct each one. Off hides labels and keeps stored labels and notes.**
- **Character traits** has **Strengths** and **Weakness** fields. The help text is **Strengths and weakness shift a check tier by one step. Separate strengths with commas. Each label uses letters, spaces, hyphens, or apostrophes.** **Save traits** uses the campaign revision check. If another session changed the campaign, Tavola loads the latest campaign, keeps your trait edits, and does not save them. Select **Save traits** again to save with the new revision. **Discard trait edits** restores the saved values.
- **Debugging** has one setting, **Store raw model output**. It is on by default. The help text is **Store raw model text from each call for History GM notes, and every Story pitch with your rewrite notes. Tavola never stores prompt text. Each stored output is at most 8000 Unicode code points, including the truncation marker.** When it is on, each durable Turn stores the raw response text from Plan, Replan, Check decision, Narrator, and Records calls and each repair attempt. Tavola also records each completed model Story pitch in the campaign Pitch history with the rewrite notes and raw reply. Guided jobs never write pitch history. The pitch history has a bounded size. A full history leaves the pitch available and shows a notice. When the setting is off, Tavola stores no raw model output and no new pitch history. Each stored response text has a cap of 8000 Unicode code points, including the truncation marker. Longer text keeps the start of the text and ends with `[Raw model output truncated.]`. When a Turn exceeds the Turn budget, Tavola drops raw model output first. Story data is never cut for raw model output. Select **Save debug setting** to keep the change.
- **Art and portraits** has **Choose image connection**, **Art direction** (up to 1000 characters), and portrait link controls. Setup shows the same fields for the campaign before you start it. Setup also lets you link your own portrait from a library character or persona. Settings lists only people whose names the player character knows at the current head.
- Select **Save art settings** to save staged art changes. A stale revision keeps your staged selections and offers a retry after reload. Art direction never truncates text. Save and Start stay disabled while Art direction is over its limit.
- Portrait source order is: the campaign's explicit assignment for that turn, then the linked owner's saved sprite, then the linked avatar, then no image. A portrait assignment must belong to the viewed turn's ancestor chain. The person must also be introduced by that turn. When a correction introduces someone or sets their assignment, their portrait in People panels uses that correction turn's art and chain. A place painting matches the exact normalized place name on the viewed turn and can appear on another line that reaches the same place.
- If an image fails to load, Tavola tries the next URL in that order. When all URLs fail, Tavola removes the image and its button. No portrait ever falls back to initials. Opening the full-screen view from a fallback portrait starts on the image you are already seeing; if that image also fails there, the view shows `Image unavailable.`.
- A portrait button enters Tab order after its image loads. If a focused portrait fails and disappears, focus moves to that person's name in the panel.
- When Speaker labels is on, an attributed ready label for a known person or You can show a large decorative portrait beside the dialogue. Not sure and Not spoken labels never show a portrait. Faces never change story text, italics, or speaker correction buttons. Art Off hides faces too.
- Art links save only the link changes you made. Unlinking someone stays queued in a dirty draft even if a head change or correction hides them from the current public list. A linked character missing from unloaded pages is labelled `Linked character (not in the current list)` until all character pages load, then `Linked character (no longer in your library)` when it is not in your library. Missing personas follow the same rule once personas load.
- The shared cost text is `Cost per painting: one requested image; the configured fallback connection may be tried once.` Selecting an Image connection never generates anything by itself.
- **Reuse or paint place** opens existing place paintings before the new-image controls. On an exact place miss, select an existing painting to assign it with no image request. Place names never use fuzzy matching.
- **Paint a new image** reserves one job and runs a free connection preview. If Marinara's **Review image prompts before sending** setting is on, confirm Tavola's prompt before the request. Closing the dialog stops the reservation heartbeat. Close during a paid request asks you to confirm **Close and discard the paid image**. A confirmed discard prevents the returned image from saving. An inactive reservation expires and permits a replacement.
- A returned image saves only after its file and campaign assignment commit. If the response reports a different prompt, Tavola discards the image and keeps the old art. A repeated commit with the same job and bytes returns the same asset. A campaign conflict keeps the result for a same-job commit after refresh. Do not request another image to resolve a conflict.
- Pending field text, trait edits, connection selections, and the debug setting stay in the Play screen when you switch tabs. They are cleared after a successful save or a discard. Staged **Art and portraits** edits in Settings stay while you stay on that campaign and are kept on a save conflict.

## Export and import a campaign

Select **Export story only (.json)** or **Export story + art (.zip)** in **Setup** for a draft campaign or in **Settings** for a started campaign. To import a backup, open **Campaigns**, select **Import campaign**, and choose a `.json` or `.zip` backup file.

Tavola exports and imports backup format 16. It refuses backup formats 1 through 15 with a message and writes nothing. Backups from 0.3.0-beta.12 use format 15 and do not import.

A backup file contains hidden GM state, including the Story plan, character traits, pitch history, pressures, NPC plans and knows lists, pre-rolled checks, stored dice, world moves, world time, turn ratings and notes, bookmarks, named lines and the active line, owner links for NPCs in the story, and stored raw model output. Do not share a backup file if that state must stay private. A backup file contains no credentials. Export clears the saved Planning, Records, Narrator, Speaker labels, and Image generation connection ids.

The story-only JSON backup carries **Art direction**, your own portrait link, and NPC portrait links. It excludes generated art assets, assignments, and image files. Linked character and persona art can resolve again after import, while generated paintings stay behind. The story + art ZIP backup carries the same JSON manifest plus only the declared generated art files. ZIP import validates every entry before any write. It checks size caps, required declared files, asset ids, image signatures and dimensions, safe entry paths, and name collisions. A missing or mismatched declared art file fails the import and writes nothing. A JSON file that declares generated art is refused with a message to import the ZIP instead. Import validates owner links against the NPCs in the backup turns and remaps Turn, line, bookmark, and art references. Import creates a new campaign and does not change the original campaign. An imported campaign needs a Narrator connection in **Setup** or **Settings** before you can play it.

## Package access and updates

Tavola requests `ui`, `routes`, `storage`, and `network` permissions. These permissions support the Home tab, package APIs, campaign storage, and model calls.

Install package updates through the Marinara package catalog. Restart the Engine when prompted.

Uninstalling Tavola removes its active interface and routes. It keeps campaign documents. Reinstalling a compatible Tavola package restores access to those campaigns.

## Model access and content

Tavola sends campaign setup, current story state, and action text to the selected Narrator Connection. The Narrator never receives the Story pitch. It sends setup, current records, recent story context, and the action or story prose to the Records Connection. The Story pitch, opening Plan, Replan, chapter Replan, and Story Plan use the Planning Connection. Guided setup uses the Narrator Connection. If no Planning Connection is selected, Tavola uses the Narrator Connection for the Story pitch and Plan-family calls. If no Records Connection is selected, Tavola uses the Narrator Connection for Records and Check decision calls. When Speaker labels is on, Tavola also sends the whole Turn prose and the candidate NPC names to the Speaker labels Connection. It makes a separate call for each new or opened Turn with detected quotes. Automatic ensures share one in-flight attempt per Turn, and each explicit Retry can start one additional call. The story does not wait for these calls. Your provider supplies the models and may charge for their use.

Tavola reads linked sprites and avatars through Engine's own package facades and Engine URLs. Those reads make no model calls and send no text to an image provider. To list portrait link choices, Tavola's server route reads character names and persona names through `resources.listCharactersPage` and `resources.listPersonas`. Those choices return only ids and names. Owner links live on the Campaign document and never change NPC records in a Turn.

Do not put credentials or other secrets in campaign text. Keep provider credentials in Marinara Connections, not in campaign fields.

Tavola permits one active turn job per campaign. Wait for the job or cancel it before you start another turn or move the head.

## Troubleshooting

- **No Narrator Connection:** select a saved Connection in the Settings tab (Setup for a draft).
- **Planning connection not available:** select a saved Connection in Settings, or use Same as Narrator. A turn that needs a new plan stops before it writes.
- **A turn failed:** use Retry. Tavola keeps the action text.
- **The result is unconfirmed:** use Check again to replay the same request.
- **The story moved:** review the current head before you send again.
- **Records were not updated:** the story is saved. Use Correct in People, Quests, or Facts, or regenerate the turn in History.
- **Cancel is hidden or refused:** the story is written and records are saving. Wait for the turn to finish.
- **Old campaign not supported:** Tavola does not open campaigns made with older save versions, including 0.3.0-beta.12 (save version 15) and all older versions. Select Remove to delete one, or return to the older Tavola version if you need the old campaign.
- **Old backup refused:** Tavola does not import backups in formats 1 through 15. Format 15 backups from 0.3.0-beta.12 and older format backups are refused.
- **Story pitch missing:** enter a Story pitch in Edit setup, or select Continue to pitch to generate one. An opening needs a saved, non-empty Story pitch.
- **Story pitch locked:** the opening already committed. The Story pitch cannot change after the opening.
- **Stored data is not valid:** Tavola cannot open or change the campaign. Select Remove to delete it. Do not edit Engine documents by hand. Report the problem to the server administrator.
- **Newer version, read only:** use an Engine and Tavola release that support the stored schema.
- **Official package updates are missing or late:** remove the custom catalog variable and restart the Engine.

## Current limitations

Tavola does not yet provide maps, travel systems, tactical combat, or generated NPC portraits. Presentation is limited to the plain text Home interface. Model output does not stream.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) for source setup, builds, tests, platform verification, and releases.

Tavola is available under the [GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0`).
