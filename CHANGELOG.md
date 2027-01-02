# Changelog

## 0.4.5

This release improves Story pitches and painted portraits. It includes everything from 0.4.4.

### Story pitches

- Story pitch generation asks for four candidate pitches. Tavola chooses one for you.
- The choice prefers a candidate that differs from the opening pitches of your recent campaigns.

### Portraits and figures

- A head portrait is a tight close-up. The face fills the frame.
- A full-body figure shows one standing person from head to feet, once.
- A prompt mentions a reference image only when Tavola sends one.
- Portrait and figure requests refuse multi-view sheets, insets, and a second person.
- Head portraits, three-quarter figures, and full-body figures get a backdrop that fits the setting.
- Small faces on screen draw from a smaller copy of the image.

**Save compatibility:** This release uses package version 0.4.5. It keeps save version 16 and backup format 16, the same as 0.4.4. Campaigns and backups from 0.4.4 keep working.

Campaigns and backups from 0.3.0-beta.12 (save version 15) and all older versions remain unsupported. Old campaigns show as unsupported with a Remove action. Tavola refuses old backups, and the import writes nothing. There is no migration.

## 0.4.4

This release fixes Say dialogue, New pitch without feedback, place labels, automatic painting, New turn signs, and known people chips. It includes everything from 0.4.3.

### Say and pitches

- Say action words always show. When prose omits them, Tavola shows a cast-style player dialogue with your portrait.
- Art Off or a missing image keeps the dialogue text and shows no placeholder.
- New pitch without feedback rejects the old initiating situation instead of rewording it.

### Places, painting, and people

- Place headings and labels use the short place name. The full location stays available in details.
- Automatic painting starts when a new Turn brings a new place or person while you read, without leaving or reopening Tavola.
- The current-place status shows work, paused, or failure.
- Your just-sent Turn never shows the New turn sign while you stay in Tavola. A cleared New turn sign does not return while you stay in Tavola.
- Known Introduced and Arrives chips open the person drawer or Records People. This works even when the person is absent from Here & Now.

**Save compatibility:** This release uses package version 0.4.4. It keeps save version 16 and backup format 16, the same as 0.4.3. Campaigns and backups from 0.4.3 keep working.

Campaigns and backups from 0.3.0-beta.12 (save version 15) and all older versions remain unsupported. Old campaigns show as unsupported with a Remove action. Tavola refuses old backups, and the import writes nothing. There is no migration.

## 0.4.3

This release fixes setup recovery, Say Ideas, NPC names and status, story-end Ideas, and prompt wording. It includes everything from 0.4.2.

### Setup and openings

- Setup keeps a finished Story pitch review when you leave and return.
- A failed or interrupted opening keeps its reason and approved pitch. **Start the opening again** retries it.

### Say Ideas and people

- Spoken Ideas that ask or tell me or us keep the Say label. Spoken Ideas with a question mark or colon also keep it.
- An NPC rename cannot duplicate another active NPC name.
- Free-text NPC status no longer hides a present person. Only inactive, gone, or closed status counts as inactive. Fallback Ideas do not address dead or gone people.

### Story end and prompts

- A live story-end card hides the finished story's Ideas.
- Records prompts state the NPC status values and ask for the live thread id on quest create and update.
- World resolution asks for a concrete act and a visible result, not only waiting or tension. Your action and choice stay protected.

**Save compatibility:** This release uses package version 0.4.3. It keeps save version 16 and backup format 16, the same as 0.4.2. Campaigns and backups from 0.4.2 keep working.

Campaigns and backups from 0.3.0-beta.12 (save version 15) and all older versions remain unsupported. Old campaigns show as unsupported with a Remove action. Tavola refuses old backups, and the import writes nothing. There is no migration.

## 0.4.2

This release adds automatic painting, book-style speaker names, and one- or two-image portraits. It also fixes how the play screen follows your reading and writing. It includes everything from 0.4.1.

### Reading, Setup, and corrections

- Look follows the actual scene or time boundary at 55% of the visible viewport. Painting and hour colours cross-fade for 1.4 seconds after the settle. Load, jumps, and reduced motion apply changes instantly. The masthead and Here & Now keep their reading-line context.
- When you send while following the story, the waiting status stays visible above the bottom fade even when the layout shifts late. The follow yields to your own scrolling.
- Setup keeps manual choices when settings cannot load. Retry fills only untouched rows. A Save with no campaign changes still retries a pending Tavola-default write. A defaults failure leaves the campaign saved.
- Only a confirmed unavailable connection blocks starting. A lookup error offers Revalidate for the same connection. Menu subviews restore the reading position and the originating Turn control when possible. Records and point-of-use corrections share drafts and save behavior.

### Speaker names and figures

- Speaker attribution uses book-style name lines. Quote words are silent correction links that open the Who said this? dialog in Play. The choices include You, known people, `Someone you don't know yet`, and `Nobody, it's narration`. History keeps static name lines and plain quote text. Unknown and narration attributions show no Not sure or Not spoken label.
- Known speaker names open Here & Now or the Person drawer. Prose faces open the figure lightbox in Play.
- Person art supports one or two images. Portraits defaults to one image. Two-image mode paints a head and then a full body that references the saved head. Face crops use the real image size and top 38% head band. A full-body failure keeps the saved head.

### Automatic painting

- Automatic painting is on by default. An existing campaign that has an Image connection may paint several pictures the first time it is opened in this version. You can turn it off per campaign. Imports still start Off.
- Automatic painting uses durable claims. New campaigns copy the Tavola default once. Backups omit automatic-painting state. Targets follow place, player, then present known people. Linked owners and unread or concealed Turns are excluded.
- One campaign-root runner shares the manual paint path. Resume clears a stop. Manual painting remains available after a stop or capacity limit. Cost copy states one requested image, or two per person in two-image mode, with one fallback attempt per requested image. Place paintings remain one image.
- The Image row's **Save as Tavola default** box now starts unchecked.

**Save compatibility:** This release uses package version 0.4.2. It keeps save version 16 and backup format 16, the same as 0.4.1. Campaigns and backups from 0.4.1 keep working.

Campaigns and backups from 0.3.0-beta.12 (save version 15) and all older versions remain unsupported. Old campaigns show as unsupported with a Remove action. Tavola refuses old backups, and the import writes nothing. There is no migration.

## 0.4.1

This release fixes how the play screen follows your reading and writing. It includes everything from 0.4.0.

### Reading and writing

- The hour colours and the background painting follow the reading line. They match the turn you read. They never use an unread or staged turn.

- A send moves the story only when you are at the story end. The **Writing the story** status then scrolls fully into view above the bottom fade.

- A deliberate upward scroll cancels the follow. While you reread older turns, an unfollowed ordinary Say or Do send leaves you on the turn you read. A regeneration, a Roll, a Back off, or a head move keeps near-end framing. These arrivals scroll the new turn into view when you are close to the story end.

- Unread turns stay hidden until you read them. The masthead, Here & Now, and Story so far show your last read turn. A staged instant roll stays concealed until you tap Roll.

- A quiet sign sits at the bottom of the story. It shows **Latest turn**, **New turn**, **Writing the story**, or **The turn was not written** when they are off screen. The Writing sign carries the timer. One timer shows the wait in one place. The waiting block carries it when you see it. The sign carries it otherwise, never both.

### Phone bar and touch focus

- On a phone, the action bar opens gradually as the story end approaches. When you raise the bar, the story text does not move, so the bar cannot flap.

- A tap on the Write strip opens the bar. Here & Now and Ideas stay within reach. The keyboard opens only when you tap the text box.

- On touch, an Idea tap fills the text box and never moves focus to it. After a branch, Continue draft, or Turn the page, focus moves to the Say and Do group. Focus never moves to the text box.

### Cleanup

- This release also includes code and test cleanup.

**Save compatibility:** This release uses package version 0.4.1. It keeps save version 16 and backup format 16, the same as 0.4.0. Campaigns and backups from 0.4.0 keep working.

Campaigns and backups from 0.3.0-beta.12 (save version 15) and all older versions remain unsupported. Old campaigns show as unsupported with a Remove action. Tavola refuses old backups, and the import writes nothing. There is no migration.

## 0.4.0

This release adds the play-screen UI: a paged public reader, the new play screen with all check bands, save version 16 with named story lines and bookmarks, monotonic read state with cross-chapter Find and a safe Welcome back, device-local Look preferences with motion and hint rules, linked and generated art with deliberate painting, and both portable backups (story-only JSON and story + art ZIP). It also makes a chapter's conclusion approach over several turns instead of arriving in one forced reply, and updates the Plan-family conclusion rules, the Narrator direction texts, and the Records thread rules. It also includes everything from 0.3.0-beta.12.

### Play screen, lines, and read state

- Pause versus instant now follows a check's base tier. Routine and Easy base tiers roll at once even when a weakness shifts the target to Risky or higher. Risky, Hard, and Desperate base tiers pause with Roll even when a strength shifts the target to Easy or Routine. Target and odds still use the shifted tier. A forced check on a pausing base tier shows only Roll and refuses Back off even when its target eases. Instant base offers always store `backOff: "allowed"` with no back-off cost. Turn, pending-check, Roll Turn, and backup checks enforce these pairings.
- Progress now stores named `lines` and `activeLineId` with a limit of 32 lines and names of up to 80 code points. Each line holds `{id, name, forkTurnId, tipTurnId}`. The opening commit creates `Main line` in the same Progress write that commits the opening Turn. Only a committed new Turn that moves the head advances the active line's tip in that same write. Head moves never rewrite an existing tip backward.
- Ordinary reading in Play or History never creates lines, never moves the head, and never writes Progress. Explicit version, branch, and save-point head moves reuse a line whose tip is at the target or create a line `{fork=tip=target}` named `From Story point N`. New routes `GET` and `POST /campaigns/:id/lines` and `POST /campaigns/:id/lines/:lineId/select` list lines, create a named line at a turn, and select a line to open its tip. At the 32-line cap, reading, line reuse, and line selection still work. Only line-creating moves refuse with 409 `lines_full`. Recovery moves only a lost line tip to its nearest loadable ancestor and leaves healthy inactive tips alone.
- Progress `turnAnnotations` records can now hold a `bookmark` part `{revision, markedAt}` beside `feedback` and `speaker`. New routes `GET` and `PATCH /campaigns/:id/turns/:turnId/bookmark` read and write bookmarks. Same-value writes make no write. A stale revision returns 409 `conflict` with the current bookmark. All part merges keep the other annotation parts. Reader pages project only `bookmarked` and `bookmarkRevision` and omit raw bookmark and note fields. Backups validate and remap lines, active line, and bookmarks. Bookmarks and line operations make no model calls.
- Play now shows a line chip, a Lines drawer, a Marked drawer, other-lines entries on the wide rail, and bookmark buttons on each turn. Branch forms start a named line from a turn's Here & Now or from an earlier chapter page. Lines switch to their own tips. Chapter pages show stored chapter cards with `Story N · Chapter M` titles, recaps, and choices. A live page on a chapter-end card shows **Turn the page →** (or **Turn the page: a new story →** at story end) and reveals the composer locally without a save or model call. Bookmark buttons keep the fixed accessible name `Mark this moment` and carry state in `aria-pressed`. Play adds no History button. The campaign History tab and its versions, save points, GM data, and records-failure links stay in place.
- Three visual fixes in the play shell: the dock top edge now fades out with no hard border or shadow, margin **In this scene** notes pin within their own turn (`align-self: stretch` and sticky at 22px) and their last items and the last rail items can scroll into view above the dock and fade, and the Ideas button now sits inline in the Here & Now row before Say and Do with its open list above the composer for a more compact bar. Fork notes on turns space the middle dot around `lines from this turn`.
- The platform proof now covers format 16 backup export and format 15 refusal, local **Turn the page** handling in `finite_story`, and bookmark, Marked, reader browsing, line branching, line switching, and History line reuse and creation checks in `responsive`.
- Selecting a line with a missing or lost tip now probes without side effects and repairs lost markers and line tips in one atomic recovery Progress write. Recovery `unsupported` and `conflict` outcomes return their own errors with no fallback `turn_lost` and no partial write. Head and active-line selection still write in a separate CAS only when the selection changes.
- Successful History head moves now refresh the full campaign detail before finishing. Play updates its line chip, `aria-current` row in Lines, drawer membership, and rail lines after line creation or reuse moves without needing a reload.
- Play now keeps a monotonic read mark per campaign and durable line on the device in `localStorage`. A Turn counts as read when its bottom passes mid-screen or when the reader reaches the page bottom. Scrolling back never marks a read Turn unread. Read state keeps a bounded creation-time watermark and ancestor IDs so a regenerated or lost replacement Turn never inherits read from its story point and surviving read Turns never unmark, even for regeneration far behind the frontier. Writes merge with the latest stored mark and listen to cross-tab storage events, so another tab never rolls back newer read state. Story so far, Find, and Welcome back all use this mark, and a line branched from a read Turn starts with the read prefix up to that branch Turn.
- Story so far now shows recaps only for Turns you have read and shows `Read this turn to see its recap.` for unread Turns. A pinned **Find** field above the drawer results searches all loaded read recaps (with no fixed 2,000-recap cutoff) from earlier chapters as well as Learned, Carrying, and people from turns you have reached on this page. Find lazy-loads earlier chapters through the public reader, highlights matches with `<mark>`, caps each group at 50 rows with exact totals, and never calls a model. While earlier chapters remain unloaded, Find states the exact searched counts, oldest searched Story point, and omitted Story-point range, warns that no-match is not global yet, and offers **Load more earlier chapters** to search that older window. Choosing a result opens that Turn inside its chapter page view, including after a delayed chapter load, or opens its person panel. Escape in a non-empty Find input clears the query and stops propagation to host listeners. Play still has no History button or recap history drawer outside the campaign tabs.
- While the latest live Turn is unread, the masthead, dock **Here & Now** text and label, and the Here & Now panel they open show only your last read Turn (or a plain prompt when nothing is read yet), never the unread location or people, the rail Due line also stays on that last read Turn until you read the new one, and Story so far Places and rail Places and locked rows' labels leave out unread locations until you read them. No-model corrections now also update Story so far locations, Find's correction-projected pools, and Welcome back's location, people, and facts on the base story Turn.
- Play now shows an inline **Welcome back** card on a fresh return after at least 60 minutes away, after a browser restart with a draft at this head, or when the latest Turn is unread. A new unread latest Turn is named **New turn** with no recap, people, records, or location from it, and `With you`, the thread line, and `Last turns` stop at the last read Turn. Card actions dismiss it for that head across reloads. Close and Escape inside Tavola keep scroll position and move focus to the story scroller; Escape outside Tavola is left to the host. A quiet **Welcome back** button in Story so far reopens it. On short phones, compact spacing keeps the action row and read button above the bottom fade.
- Action drafts now save to `localStorage` keyed by campaign, durable line, and head Turn (`tavola:drafts:v1:<campaignId>`). Each draft keeps up to 2000 code points, and storage keeps at most 8 drafts per line and 64 per campaign within a shared size budget that drops oldest drafts deterministically when full so active drafts never vanish on reload. Drafts survive reload, browser restart, and no-model corrections on the same line, flush on `pagehide` and when the tab hides, and never cross lines even at a shared head. They clear only when you clear the box or when a committed Say or Do action still matches the box text and submission slot; edits you make after sending and drafts on other lines stay intact, including through **Check again**. Failure, cancel, **Retry**, and Roll or Back off commits keep the draft. Client-only staged instant reveal keeps its `tavola:instant-reveals:v1` format and concealment rules through the shared local storage seam.
- The platform proof adds a `reader_return` browser step that covers read marks, cross-tab read merging, lazy-loaded cross-chapter Find and delayed targets, safe masthead/dock/Here & Now on unread returns on desktop and phone, Escape ownership, safe Welcome back with unread and draft states, drafts across corrections, and 390×700 phone layout geometry above the bottom fade. The load-earlier helper now requires a real earlier-page reader response and confirmed chunk growth.

### Look, motion, Play notes, and hints

- Look preferences are device-local: theme (Dark, Light, Auto), art on/off, painting strength, text size, Ideas hidden, Play notes, hints, and motion. They persist in `localStorage` and never touch campaign data or Engine settings.
- Play notes (turn ratings and notes) are **Off by default** in this public release and can be enabled in Look. Prerelease versions default them On. The Look override persists across reloads. History always shows stored ratings and notes regardless of the Play notes setting.
- Reduced motion offers **Match Marinara** (default) and **On**. Match Marinara follows the host's reduce-effects setting and the device preference; On forces reduction in Tavola. There is no Off. Reduced motion still announces check results.
- Hints use one small ordered fixed table. At most one hint shows per Turn; page or phase irrelevance hides it, and use or **Got it** retires it permanently. The check hint stays above the veil and undimmed.
- Every stored check band has its own honest presentation: critical success (amber title, thicker rule, natural 20 note), success, miss (rust title, greyed die), critical miss (heavier rule, natural 1 note), instant (small roll line under the action), and forced (Roll only, no Back off). One stored-roll formatter drives screen, copy, and Markdown export.

### Art and portable backups

- Campaigns offer two portable backups. **Export story only (.json)** keeps the story, owner links, and Art direction but excludes generated art assets, assignments, and files. **Export story + art (.zip)** carries the save-16 `campaign.json` manifest plus only the manifest-declared generated art files under `art/`. ZIP import validates every entry before any write. It checks per-file and total size caps, required declared files, asset ids, image signatures and dimensions, path tricks, and case-insensitive name collisions. Unrelated entries are ignored, entry paths never choose file locations, and a missing declared art file fails with no partial import. The JSON import path refuses envelopes that declare generated art and points at the ZIP. Both paths remap NPC links, named lines, bookmarks, and art Turn and asset references through the existing remap path. The only new runtime dependency is fflate (MIT), bundled with its notice in `THIRD_PARTY_NOTICES.md`.
- **Generation prompt check:** Generation runs when the Engine version supports prompt overrides, and Tavola checks the reported prompt afterward instead of requiring preview equality, because stock Engine preview ignores those overrides. The generation report must match the reserved prompt exactly. A mismatch means the provider charged for the requested image, so Tavola discards that image and keeps existing art.
- Campaign now stores `playerOwner`, `npcLinks`, `imageConnectionId`, `artDirection`, and bounded `art` asset and assignment lists in save version 16. Save version stays 16 with no migration. Immutable Turn NPC records never carry owner links. Campaign patch validates NPC link keys against indexed Turn NPCs and merges `npcLinks` per key. Normal campaign responses omit NPC links for people not introduced at the head and never include raw art assets or assignments.
- Setup and Settings share an **Art and portraits** foundation. It has an Image connection picker, a bounded Art direction field, and exact painting cost copy. Player and NPC link controls list characters and personas from documented `resources.listCharactersPage` and `listPersonas` calls. Settings link saves submit explicit per-key user link edits (`null` for an explicit unlink) against the latest revision and never infer deletes from filtered absence or endanger hidden links; dirty drafts and explicit intents survive head moves, corrections, conflicts, and in-flight saves. Missing owner labels say `not in the current list` until all choices load and `no longer in your library` once loaded. Linked art resolves with no Image connection.
- Painting is deliberate. A painting request reserves one in-memory job per campaign, shows Tavola's own prompt for optional review before any paid call, and never retries an ambiguous result automatically. A free connection preview runs first; a preview failure makes no image request. On a provider failure or a prompt mismatch, old art stays and the player retries explicitly. Existing place paintings are listed first on an exact place-key miss for one-click reuse before any paid call. One time-independent painting supplies every hour through recolouring.
- Portrait resolution follows one order: explicit campaign assignment, saved sprite, character or persona avatar, then no image. Portrait assignments require introduction and ancestor-chain placement at the viewed turn. People-free place paintings match an exact normalized `placeKey` and can reuse art painted on another line. Image load failures try the next URL and then remove the image and its button. There are no initials or placeholder tiles. Turning art off in Look removes all art images and figure buttons from Play.
- Added `GET /campaigns/:id/art`, `GET /campaigns/:id/art/:assetId` (a `media: true` route served through `api.files.serve` for registered non-SVG assets only), and `GET /art/owners`. Campaign removal and interrupted-import cleanup delete the campaign's art folder.
- Client speaker faces: when Speaker labels is on and Art is on, attributed ready labels for known people and You can show a decorative `aria-hidden` non-tabbable face beside the label on desktop and phone. Unknown, Not sure, and Not spoken labels show no face and leak no hidden names or IDs. Faces preserve prose text, italics, speaker correction controls, and unlabelled DOM byte-for-byte, and disappear under Art Off and staged-instant concealment. Correction-projected rows fetch art with the correction head Turn ID and alias views to base display IDs. `ArtLightbox` opens on the trigger's currently shown candidate and falls back to its bounded unavailable line. Portrait triggers stay non-tabbable until image load and move focus to the person heading if a focused trigger unmounts. Margin faces are 60x60 round and scene paintings and figure triggers carry `aria-hidden` open badges. Campaign body cap `CAMPAIGN_BODY_MAX_BYTES` is derived from complete schema limits (270,336 bytes) so max-Unicode NPC-link patches pass through the real route. `isEngineImageUrl` decodes pathname once, refuses malformed escapes and encoded separators, and checks canonical path for SVG, control characters, and traversal segments.
- Story-only JSON backups now also clear `imageConnectionId` on export and import and refuse non-null values in imported backups. They keep owner links for NPCs in the backup, `playerOwner`, and `artDirection`, and exclude generated art assets and assignments. `remapBackup` remaps art Turn references and rebuilds asset paths for imported envelopes that carry art.

### Conclusion timing

- Only fresh `act` turns advance `actCount`. Roll, Back off, and correction turns add no act. Directions other than a pressure trigger need an eligible fresh act. An eligible fresh act has no check offer (paused or instant) and no delivered world move. Priority order does not change: `pressure_trigger`, `aftermath`, `closing`, `world_resolves`, `new_story`, `due`, `main_beat`, then `push`.
- The approach still uses `main_beat` with beat `conclusion`. It is due at main stage `turned` when `mainConclusionDue` is true or 10 acts have passed since `stageAct`. It rides the existing main push path and still waits during `holdAfterWin`. The approach sets stage `finale` and records the approach act in `conclusionDeliveredAct`.
- A backstop fires a due main beat on the next eligible fresh act when the beat is at least 8 acts past its time-driven due point, even when `holdAfterWin`, the idle count, an ancestor move, or a pending move closes the push path. The open-stage turn beat is due at `stageAct + 12` and its backstop fires at `stageAct + 20`. The turned-stage conclusion approach is due at `stageAct + 10` and its backstop fires at `stageAct + 18`. Higher-priority directions still win, and the backstop never fires an ordinary push.
- The arrival still uses `closing`. With the approach at act N, arrival is due on an eligible fresh act with `actCount >= N + 2`. `closingDirectionActs` is now 2, down from 8. The marker `closingDirectionAct` records the arrival act.
- A narrow win hold (`arrivalHold`) can delay the arrival at N+2 and N+3 only. It is non-durable and comes from the parent story Turn. A success-band roll or a quest newly moved to `resolved` sets it. Thread progress and main closes do not set it. From N+4 on, `arrivalHold` never holds the arrival (`arrivalHoldUntilActs` is 3). Check offers and delivered moves still defer the arrival. `holdAfterWin` from thread progress alone never holds the arrival.
- `world_resolves` is due after the arrival when `finaleIdleActs` is 4 or more, or when `actCount - closingDirectionAct` is 12 or more (`finaleLimitActs` is 12). Code selects it on the first eligible fresh act that meets either condition. A higher-priority direction or an already closed main prevents selection. Ineligible fresh acts still add to `actCount`, so checks and moves can make resolution later. No win hold or progress hold blocks `world_resolves`.

### Player choices at the conclusion

- A close on the approach turn now counts (`startsFinale`). On that turn, an explicit main `closedThreads` close or a same-turn terminal linked-quest close acts as a finale player close. It sets `pendingChapterEnd` and `closeHow` under the existing rules and leaves `mainConclusionDue` false. The next eligible fresh act carries `aftermath` and ends the chapter. On that turn the Records prompt labels the main `(finale)` and asks for `finaleHow`.
- Back off and paused-check protections still block every main close, including `startsFinale` and `world_resolves` player choices. Early closes at `open`, or at `turned` without the approach direction, keep their beta.12 behavior.
- On a due `world_resolves` turn, only one close counts as the player's choice. Records must put the main thread in `closedThreads` and supply a non-empty `finaleHow`. A terminal quest close without that pair, an explicit close without `finaleHow`, or no close stays a world close.
- Both `world_resolves` branches end the chapter on that same turn. Neither sets `pendingChapterEnd` or stored `closeHow`, and no `aftermath` follows on the next act.
  - In the player-choice branch, the chapter card `choice` gets `finaleHow` cut to 200 code points. Code emits no `world_resolves` notice.
  - In the world-close branch, the chapter card `choice` is null and the `world_resolves` notice stays.
- On a final chapter, both `world_resolves` branches end the story on that turn. The player receives one story-end narration on that turn. The next eligible fresh act runs the Story Plan with `new_story`, not a story-end aftermath.
- A finale main thread no longer receives ordinary pushes, which would repeat its stale opening lead. Side threads can still receive pushes.

### Validators, prompts, and Records input

- Turn validation and backup import accept `startsFinale` player closes in history. A non-null chapter card `choice` on a `world_resolves` turn requires the main id in `operations.threads.closed` and a non-blank bounded `choice`. The Turn must end the chapter at once, carry no pending chapter end, store no `closeHow`, and carry no `world_resolves` notice; with a parent, the parent live main must match. The Turn stores no `finaleHow` and the world close records the same closed id, so these checks are stored evidence of the player branch, not proof of an explicit close. Chapter and story counter checks still apply.
- The Narrator system prompt adds a rule for planned conclusions. A planned conclusion never authorizes a cut to it, unchosen travel, or a player decision. The approach, arrival, turn beat, and `world_resolves` texts now answer the player's action first. They forbid moving the player character to force the climax.
- While the main is `finale` before its arrival, the Narrator plan line labels its conclusion `conclusion (approaching; do not force the decision before play reaches it)`. After the arrival the label returns to `conclusion`.
- Plan-family prompts now write conclusions as decisive situations with incompatible wants. They state what refusal or escape changes. A conclusion may name a place, but never requires the player character to travel there or be present. Other people can still act when the player character is away. New system caps and lengths are listed below.
- Records asks for `advanced` (`Put a live thread in advanced when...`) when prose materially changes a live thread, including approach, resistance, flight, and refusal, but only once the main thread's conclusion approach has started. Before the approach starts, Records receives the earlier closed-thread line without the `advanced` sentence, so early-play thread marking stays conservative. Records validation also accepts the narrow `advancedThreads` alias only when `advanced` is absent. Canonical `advanced` always wins.

### Soak fixes

- When code closes a thread, every quest still linked to that thread with status `offered` or `active` becomes `abandoned`. This applies to explicit main closes, world closes, and Replan, chapter Replan, and Story Plan thread closes. An explicit terminal quest status from Records on the same Turn wins and is never overwritten. Player-facing views show `Left unfinished` for these quests, never `Abandoned`, so the wording does not suggest the player gave up. GM and raw views keep the stored status.
- A Records failure no longer leaves the turn with zero Ideas. The turn keeps deterministic fallback Ideas: a Say Idea for a present known person and a Do Idea to take stock. A pending check still shows no Ideas because you must Roll or Back off first. The `records_failed` notice and its Correct and History actions stay visible. The Ideas panel also shows a **Try again** control next to the fallback Ideas when the head Turn is eligible for regeneration. It asks for confirmation, then regenerates the turn through the existing regeneration flow, which runs Records again. The confirmation states that a new Turn version is created. A correction Turn is not eligible, so the control stays hidden there and the Correct and History actions remain the recovery path. Roll and Back off Turns are eligible; the server honestly refuses any actual revealed-version conflict.
- A quest may now go directly from `offered` to `resolved` when the story treats the goal as settled. A Records proposal to set a `triggered` pressure back to `active` is a harmless no-op because code resolves triggered pressures at chapter end, so code ignores it instead of rejecting it. Other invalid transitions still fail.
- The `thread_left_behind` notice appears only in the History GM-notes section when GM notes are on, never on player surfaces or in public notices. Overlong notice text cuts at the last sentence end within the 300-code-point cap, else at a word boundary with an ellipsis, never mid-word.

### System caps and versions

- System caps in UTF-16 characters are Narrator 6,200, Records 7,015, Decision 4,150, Plan 4,400, Story Plan 5,600, Replan 3,500, and chapter Replan 4,600.
- System text lengths are Narrator 6,168, Records 7,015, Decision 4,119, Plan 4,340, Replan 3,128, chapter Replan 4,514, and Story Plan 5,496.
- This release uses save version 16 and package version 0.4.0.

**Save compatibility:** This release uses save version 16 and backup format 16 only. Campaigns and backups from 0.3.0-beta.12 (save version 15 and backup format 15) and all older versions are unsupported by this release. Old campaigns appear as unsupported with a Remove action. Old backups are refused, and the import writes nothing. There is no migration. Existing 0.3.0-beta.12 campaigns cannot be carried into this release, and 0.3.0-beta.12 backups cannot be imported.

## 0.3.0-beta.12

This beta updates Narrator and Records prompts for character knowledge, narration endings, and fact attribution. It hides a separate Say line when the prose already voices your words. It also includes seven playtest fixes for facts, JSON repair, chapter closes, time skips, quest links, present people, and plan failure notices.

**Save compatibility:** This release uses save version 15 and backup format 15. Campaigns and format 15 backups from 0.3.0-beta.11 keep working. Campaigns and backups from 0.3.0-beta.10 (save version 14) and older remain unsupported. Old campaigns appear as unsupported with a Remove action. Old backups are refused and write nothing. There is no migration.

### Narration prompts

- Characters know their trade and past, local talk and news, their `knows` list, and what they see now. They also know what happened in front of them and what they said there. GM notes, Carrying, and Facts are not character knowledge. A character can voice a guess from something visible as a guess. A character never states sure knowledge of hidden things or events they did not see.
- A present character with an empty `knows` list now shows `knows: none recorded` on their full Narrator line.
- The Narrator Carrying line adds that other people see carried items only when shown or handled in front of them.
- The Narrator's own voice no longer tells you what to do or whom to ask. It gives no recalled advice or suggested next step, and it recalls only words said on screen. Characters can still say what they think in their own voice.
- On a critical success, information comes from the current action in the current scene. The narration ends on the benefit, with no recollection, forecast, or words attributed to someone who did not say them on screen.
- On a miss or critical miss, the prose ends on the changed scene. Any lead is something you can notice there or a person's own words, not narration recalling advice or suggesting what to try.
- On a Say turn, the Narrator final block adds a reminder right after your action text. It says your words are already shown above the prose and must not be written again in full or reworded. This reminder appears on plain, paused-check, and instant-roll Say turns. It never appears on Do turns, Roll or Back off turns without a Say action, the opening, or earlier history turns.

### Records prompts

- Records now keeps only what the current story text shows. Recalled or offscreen words and knowledge add no established fact and no `learned` item. A claim spoken or thought in this story text stays attributed to that person. Records writes it only as what the person says or thinks, never as an unqualified fact.
- Ideas now seek an unknown answer without presuming one. A place or route known only by a name or guess is something to ask about or search for. Travel to a place whose location the records or story text give is still a valid Idea.

### Main plan detail in the Narrator prompt

- The Narrator main thread line now omits `lead`, `contact`, and `secret` in ordinary turns. It still shows them when a direction or push targets the main thread. It also shows them when the main contact's NPC is named in your action or in the newest turn prose. Missing `contact` text counts as hidden detail.
- A line with hidden main detail keeps the thread title. It also keeps `turn` at the `turned` or `finale` stage and `conclusion` after a delivered conclusion, unless a budget cut removes them.
- When the main thread is vacant, main detail hiding is a strict no-op. Side thread lines never hide their detail.
- Under prompt budget pressure, the main plan floor cut now removes `turn` and `conclusion` from a hidden-detail main line. The never-cut plan floor keeps the main thread title, plus `lead` when main detail is shown.

### Say line display and History GM notes

- On a Say act, Play and History show your words as a quoted first line above the prose unless the prose already delivers them. Code computes this at render time from the stored action text and prose. Nothing new is stored on the Turn, there is no `sayCovered` field, and save version stays 15.
- The rule normalizes case, compatibility forms, and punctuation into word tokens. It never hides a line with fewer than 4 tokens or fewer than 2 non-function tokens. A window match needs a prose span of the line's token count plus 2 tokens. That span must hold at least 80% of the line's tokens in order. It must also hold at least 2 of the line's non-function tokens in order. An exact match needs one exact run of at least 7 tokens with at least 2 non-function tokens in the prose. The line hides on either match.
- A Roll or Back off turn never repeats the Say line. The paused check panel always keeps `Your action: <text>` with your Say text.
- With GM notes on in History, a hidden Say line appears inside the GM block. It shows the label **Your words (hidden above the prose):** and then the exact original `action.text`. With GM notes off, the separate quoted Say line and that GM row do not render. The narration prose still renders as written and can repeat your words verbatim. Normal Turn data still carries exact `action.text`.

### Seven playtest fixes

1. **Fact limits.** Fact `close` operations no longer count against the 4-per-kind fact limit. The 12-operation total limit still applies to all operations, including closes. Records also gets a prompt rule to close the fact a state change replaces in the same reply. A reply with 4 closes and 1 add keeps the add.
2. **Records JSON repair.** Failed JSON extraction now keeps a bounded parser message of up to 200 characters and passes it in the repair request. A narrow pre-parse candidate inserts the missing closing quote on `usedComplication`, `newScene`, or `knownToPlayer` before `:`. Another candidate removes one extra trailing `}`. Each candidate runs on the original text alone and never combines with the other. Parsed candidates still pass full JSON and Records validation. The shared repair message builder now appends each issue's message text after its path and code.
3. **Chapter close rules.** At the finale, main-thread closure through linked quests requires a linked quest to close in that same turn. Quests closed in earlier turns do not count. A main thread closed only through linked quests stores `closeHow` from a non-empty `finaleHow` or `null`, never from the recap. An explicit close in `closedThreads` still uses `finaleHow`, then the turn recap cut to 200 code points. A deferred close uses the same `closeHow` value. `world_resolves` still stores no `closeHow`.
4. **Clock moves.** The `world_resolves` direction now adds the same time-passing cut line as `aftermath`. Records gets a prompt rule to set `scene.time` whenever the prose skips ahead through a wait, travel, or routine cut, even without clock words. Code does not tick time automatically.
5. **Quest links.** Records gets a prompt rule to set `threadId` on quest create to the thread the quest serves. When quest create omits `threadId`, code links it only if exactly one live thread matches the quest title after lowercasing, punctuation replacement, and whitespace normalization. Explicit `threadId` values are never overridden.
6. **Who is present.** The Records prompt now specifies `new:npc:N` only for a person created in this reply and `npc:N` for an existing NPC. Code resolves two narrow same-reply references when standard resolution drops them. An unknown `npc:N` can resolve to its single matching `new:npc:N` create from this reply. A `new:npc:N` can resolve to one existing NPC. That NPC must be the only existing NPC updated in this reply. Also, no raw NPC create in this reply may claim that local ref, including a create that later drops. Existing IDs and valid create refs resolve first. Ambiguous references still drop with a notice, and code never adds a created NPC to `scene.present` on its own.
7. **Plan failure notices.** When a chapter Replan fails and promotes a side thread, the turn adds a public notice. The text is `The next chapter plan failed, so an existing side goal now leads the story for now.` For Replan, chapter Replan, and Story Plan calls, some capacity failures now count as `output_exhausted`. This applies when the model reply has `finishReason` set to `length`. An output-exhausted failure stamps `planOutputExhaustedAct` on the failed plan state. Play then shows the persistent output-exhausted line, and cold Replan keeps its 8-act wait.

### System caps and versions

- Package version is 0.3.0-beta.12. Save version stays 15.
- System caps in UTF-16 characters are now Narrator 6,200, Records 7,015, Decision 4,150, Plan 4,200, Story Plan 5,500, Replan 3,500, and chapter Replan 4,400.
- System text lengths are Narrator 5,961, Records 7,015, and Decision 4,119 characters.
- The platform proof now hides a scripted Say act's quoted line through the rule in Play and History. It reuses an existing scripted Say turn so it adds no turn jobs to the Engine. It checks Play and History with GM notes off and on. It also checks the exact History GM disclosure text and paused-card Say text. All of these display checks make no extra model calls.

## 0.3.0-beta.11

- Core modules now hold single copies of limits, ID patterns, wire codes, and status predicates.
- Server, parser, test, and build scripts now share common helpers.
- Server correction validation now counts Unicode code points like the other field validators. Client input length limits do not change.
- Opening, act, regenerate, Roll, and Back off now check job capacity before they write the in-progress marker. When the server is full, a turn no longer leaves a stale marker.
- Plan-family calls now use an 8,192-token output cap on a small known context that cannot keep an 8,000-token prompt budget with the 16,384 cap. A planning attempt can run on those models. Large and unknown contexts keep their current caps.
- Records now protects facts with a due time when budget pressure cuts the prompt. It cuts facts with no due time first. A fact with a due time stays visible through the early cuts and drops only in the late cuts. GM History shows these late cuts with their own cut code.
- The History GM data label now reads **Estimated prompt token limit (per attempt)**. The stored value and its meaning do not change.
- The chapter rules in the README now match the code: a present NPC linked to the main thread does not reset the finale idle count. Only recorded main-thread progress resets it.
- Backup import now checks the stored campaign after a failed write. When the ready update landed, the import reports success and keeps every document. Cleanup runs only while the campaign is still importing, so a ready campaign is never deleted.
- Progress validation now rejects parent cycles between Turn nodes. A cycle made the recovery walk loop without end and blocked the campaign list. The new check is iterative, so deep chains cannot overflow the stack. Recovery also keeps a visited guard, so a walk stops instead of looping.
- Host tests now cover Turn publication faults. They check a Progress write that lands and then fails, a write that never lands, a Turn create that fails after it lands, and a write that returns no result. The tests pin the reply codes, the retry behavior with the same request id, and the cleanup of each case.
- The JSON reader now tolerates one extra closing brace at the end of a model reply. A reply with one extra `}` still parses. Replies with two extra closers, a trailing bracket, or other broken shapes still fail, and the repair attempt still runs for them.
- Normal player labels no longer show raw NPC record ids. The People list, the World Present line, quest giver and involved labels, and correction form options show the plain NPC name. An NPC with `knownToPlayer` false still shows `(name not known)`. GM-only labels and data attributes keep the record id.
- Correction receipts now show what changed. Each receipt lists the record name and the new value for each public field, for example `Ferryman: Summary: The ferryman now trusts the player.` Cleared fields show `None`. Scene day and part changes show as one time value. GM-only fields and pressure edits stay hidden behind the `GM records corrected` summary.
- Strength and weakness now show as a bonus or penalty on the roll. A strength shows the base tier, the bonus, and the equation, for example `Risky roll, stealth +5: 9 + 5 = 14 (needs 11+) — Success`. A weakness shows the final tier, the penalty, and the raw-die target, for example `Risky roll, weak: brawling −5: 8 on d20 (needs 11+) — Miss`. The bonus changes only the display. The stored dice, total, target, bands, and odds stay the same.
- The check panel no longer shows the miss text before a roll. The Success and Miss rows keep their whole percentages. The Decision and Narrator still use the miss text, and the story prose shows the miss outcome after the roll.
- Progress now keeps a required `turnAnnotations` collection. Each record holds optional player feedback for one Turn: a thumbs up or down rating, a short note of at most 500 code points, and a revision counter. A record can also hold optional speaker label data. Backups carry the collection, and import refuses a record that names a Turn outside the backup.
- Campaign now keeps a nullable `speakerConnectionId` field. Null means Speaker labels are off. Export clears the field, and import starts with it cleared.
- Turn feedback now has a server API. GET and PATCH routes at `/campaigns/:id/turns/:turnId/feedback` read and write the rating and note for one Turn. Writes run under the campaign queue, merge only the feedback part, and make no model calls. A stale revision returns 409 with the current feedback. A repeat of the same value writes nothing.
- Play and History now show a quiet turn notes row for each loaded turn. Thumbs up and thumbs down save a rating for the exact turn. Add note and Edit note open an inline text box for a plain-text note of at most 500 characters. Cancel and failed saves keep the draft text. Delete removes only the note and keeps the rating. Ratings and notes stay with their exact turn across versions, branches, and save points. Backups carry them. Tavola never sends ratings or note text to a model.
- Speaker labels now have a client UI. The Settings tab shows a Speaker labels connection row that is Off by default and never shows Same as Narrator. It stages a connection pick or Off and saves with a separate Save speaker connection command, with its own pending, conflict, and discard paths. Play and History show quiet inline text labels after each quoted line when a connection is chosen. A label shows You for your own words, the plain name for a known character, Not sure for an unknown or hidden speaker, and Not spoken for quoted text that is not speech. Labels arrive through a separate model call for each new or opened Turn with detected quotes. Automatic ensures share one in-flight attempt per Turn, and each explicit Retry speaker labels command can start one additional call. The story does not wait, and late labels arrive with no reload, click, focus, scroll, or screen reader announcement. Each label opens a keyboard-reachable correction with You, known characters, Not sure, and Not spoken. A correction saves at once, makes no model call, and announces the update. Off hides the labels at once and keeps the stored labels and notes. A failed Turn shows a note and a Retry speaker labels command when a retry can help. A persisted failure does not retry on reload, and an unsupported quote layout shows no Retry.
- The speaker label status now reports an in-memory annotations_full outcome ahead of a stored failure for the same Turn. The status never offers a Retry that cannot succeed until the player frees annotation space.
- The platform proof now runs a separate Speaker Proof campaign inside the story step. The scripted provider classifies the speaker system opening first, returns deterministic valid label lines, and holds and releases speaker replies through provider control instead of fixed sleeps. The segment covers the Off default, the Settings picker and save, held replies during commit, late labels with no focus or scroll or live-region change, one provider call across ensure and polling, History ensure with a stale-response guard, keyboard correction, hidden-name neutral treatment, manual Retry after a persisted invalid reply, and no Retry for an unsupported quote layout.
- The Records prompt now guides what a person learns and what stays present. The `learned` field takes one plain sentence of at most 18 words, only for what the person could hear or see and did not already know. The Recap takes at most 40 words. The scene line lists only who is still present at the turn end and drops anyone the prose showed leaving. The Records system cap is now 6,200 characters.
- Records Ideas are now attempts the character can begin at the turn end. When the goal's person or thing is present, at least 2 Ideas engage it directly. When it is absent, the Ideas are first moves toward it. No Idea promises a discovery, an answer, compliance, or a cleared goal, and no Idea needs an arrival, an answer, or an earlier success first. The old rule that sent at least one Idea all the way to the goal in one action is removed. A Say Idea addresses someone present within earshot. This earshot rule can still fail in some cases, and playtesting must check it.
- The Decision prompt now writes the stake as a present-tense sentence that starts with you, in the action's own words. A search, watch, listen, or question settles what you find or learn, not what you do with it. A purpose phrase does not authorize entry, and later actions you declare stay in scope. The Decision system cap is now 4,150 characters.
- The Narrator success and critical-success directions now stop where your words stop. A success achieves the stake within the action you declared. A search ends when you find the route, before you use it. A critical success adds only a benefit you gain without another action, and on a search it gives a better finding, never its use. The critical-success wording for a search can still carry the story past the finding in some cases. This wording ships for now, and playtesting must check it.
- The README now gives Records model guidance from a measured check on the current Records and Decision prompts. The check used the same 56 cases for each model, one reply per case, with no repair or retry. Kimi K3.2 Flash at high effort had the lowest wait, with 55 of 56 valid replies. Mistral 5 Flash at low effort had 56 of 56 valid replies. Mistral 5 Nano at high effort had 43 of 56, and this version does not recommend it for Records.

**Save compatibility:** This release uses save version 15 and backup format 15 only. Campaigns and backups from 0.3.0-beta.10 (save version 14) and all older versions are unsupported. Old campaigns appear as unsupported with a Remove action. Old backups are refused, and the import writes nothing. There is no migration. Existing 0.3.0-beta.10 campaigns cannot be carried into this release, and 0.3.0-beta.10 backups cannot be imported.

## 0.3.0-beta.10

Chapters now close when the story stalls, even with a companion present. This beta also raises the decision stake and miss text limit.

**Save compatibility:** Tavola 0.3.0-beta.10 uses save version 14 for Campaign, Progress, Turn, world snapshot, rules, check rules, and backup format. No save change: 0.3.0-beta.9 campaigns and backups keep working. Older saves and backups from 0.3.0-beta.8 and earlier, including version 13 and version 12, remain unsupported. There is no migration.

### Finale idle acts

- After the closing direction, only recorded main-thread progress resets `plan.finaleIdleActs`. A present NPC linked to the main thread no longer resets it. A link is a cast `npcId`, a cast name match, or a main-linked quest giver or involved person. Presence is not progress.
- Four consecutive idle fresh acts after the closing direction still make `world_resolves` due on the next eligible fresh act.
- A Records failure, a check offer, a Roll, a Back off, or a delivered pressure move still leaves the count unchanged. A main-thread close still resets it to 0.

### Decision text limit

- Decision `stake` and `onMiss` text allow up to 500 code points. A value over 500 code points still fails the decision.
- An overlong `onBackOff` still cuts at the last sentence end or word boundary, within the same 500-code-point limit.
- Stored check offer text in Turns and backups allows up to 500 code points for `stake`, `onMiss`, and `onBackOff`. Values over 500 fail validation.

### Versions and backups

- Package version is 0.3.0-beta.10.
- Save version stays 14. No document, rule, or backup schema changes.

## 0.3.0-beta.9

This beta adds d20 checks with four narrative bands, character traits and edges, a player closing turn with an aftermath, a four-act world fallback, due times, Records reliability changes, the player Say line, memory of what people know, thread casts with reasons, and finite stories of 2 to 4 chapters.

**Save compatibility:** Tavola 0.3.0-beta.9 uses save version 14 for Campaign, Progress, Turn, world snapshot, rules, check rules, and backup format. It does not support 0.3.0-beta.8 or any older saves and backups, including version 13 and version 12 saves. Older campaigns and their Progress, Turns, and snapshots appear as **Made with an older Tavola. Not supported.** Select **Remove** to delete them. Tavola refuses backup formats 1 through 13 with an older-version message and writes nothing. There is no migration.

### Checks and character traits

- Checks have five tiers: `routine`, `easy`, `risky`, `hard`, and `desperate`. All tiers roll 1d20. The tiers use these success targets in order: Routine 3+, Easy 6+, Risky 11+, Hard 14+, and Desperate 17+.
- Checks have four narrative bands: `critical_success`, `success`, `miss`, and `critical_miss`. A natural 20 is a critical success. A natural 1 is a critical miss. Any other total below the target is a miss. Any other total at or above the target is a success. The bands use the labels **Critical success**, **Success**, **Miss**, and **Critical miss**. There is no partial success band and no cost text. The offer drops `onCost` and stores no cost threshold.
- The tiers use these whole success and miss percentages: Routine 90/10, Easy 75/25, Risky 50/50, Hard 35/65, and Desperate 20/80.
- The pending check panel shows **The GM calls for a roll**, **Your action**, the tier, `d20, needs N+`, and the stake. It shows **Success** and **Miss** rows with whole percentages and the miss text. It always shows `A natural 20 is a critical success. A natural 1 is a critical miss.` It has no **Partial success** row and no cost text.
- The dice line shows the d20 face and target, for example `Easy roll: 14 on d20 (needs 6+) — Success`. A strength adds its label: `Easy roll (charm): 14 on d20 (needs 6+) — Success`. A weakness shows `weak: <label>`: `Risky roll (weak: brawling): ...`. A natural 1 or 20 shows `natural 1 on d20` or `natural 20 on d20`.
- Routine and easy checks are instant. Code rolls them when the act commits, applies a linked Miss on either miss band, stores the roll on the Turn, and shows the dice line in the turn and waiting panel. Risky, hard, and desperate checks pause with Roll and Back off. A forced check stores `backOff: "none"` and returns HTTP 409 with error `back_off_not_allowed` for Back off. Instant offers always allow Back off and carry no back-off cost.
- The decision prompt tells the model that questions, small talk, compliments, looking, waiting, ordinary movement, routine preparation, and requests the person would grant anyway need no roll. A social roll needs a deliberate try to change a resisting mind: persuade, lie, bluff, threaten, bargain, or charm. An evident bluff or cover story counts as persuasion. The decision sizes the stake to the reach of the action: a named goal is one stake, and a named step is that step. Steps that nothing contests, or that only carry out a secured goal, need no roll. For routine and easy checks the miss stays in proportion. The `onMiss` line says the approach closes and the situation moves, and it forbids only a new person at the same spot, `nothing happens`, or `try again`. There is no partial success, and the miss never undoes progress earned earlier unless it is the stake.
- The Narrator miss direction says to show the stated miss and nothing worse: add no other loss, revocation, or setback. Things the player character holds or was granted stay as they are unless the miss names them. Both miss bands show the approach as closed and what changes because of the miss. The Narrator moves the player character elsewhere only when the stated miss says so, leaves a new way forward, and never only shows a failed attempt or puts a new person at the same spot. The critical-miss direction makes that same stated miss sharper and adds no other loss. The old critical-miss escalation and the old general earlier-progress sentence are removed.
- The success direction carries the action to where the stake is secured and ends there, with no new question, doubt, demand, or threat about what was won, and nothing new in the way. No other character moves the player character or chooses for them. A named step settles and stops. The critical-success direction adds one small benefit and otherwise handles the result as a success. The Narrator system text adds a cut rule, and the grounding and ending lines allow a cut and forbid ending on a new obstacle to a goal the player character just won. The aftermath direction appends a cut when nothing here still needs the player character: the Narrator says how they leave and how much time passes, and ends where they are free to act.
- Code derives a scene window from the active path. It walks back from the parent Turn and stops at and excludes the first Turn that ended a chapter, applied `scene.newScene`, or changed world time. A success does not reset the window. Miss-band stakes in the window, newest first, up to two, each cut to 120 code points, form the `Missed in this scene` line in the decision message after the traits line and in the Narrator final block on non-opening turns. The current check is excluded and the line is omitted when empty. A second miss in the same window appends the cornered text to that miss outcome direction on instant and Roll turns. The scene ends at the stated miss and moves to a later moment. No ally chooses the way out for the player character. The player character keeps everything already held. Regeneration derives the same window and lines from the same parent, with no stored state.
- Code lists success-band stakes in the current chapter, newest first, up to three, each cut to 120 code points, as `Secured this chapter` in the decision message after the traits line and in the Narrator final block on every non-opening turn. The current check is excluded and the line is omitted when empty. It replaces the old miss-only `Earned earlier` line. Regeneration derives the same list from the same parent and stores no state. Records prompts do not include it.
- After a win, the next act holds ordinary pushes and main beats. A win is a success-band roll, a quest moved to resolved, thread progress, or a player close of the main thread. A pressure trigger, the aftermath direction, the closing direction, and world resolution still fire during the hold. The world move holds on that next act and on the act of an instant success: code selects no new move and delivers no pending move, and the snapshot carries the pending move unchanged. The pending move is delivered on the next unheld act. Regeneration keeps its stored move. A model act Turn can carry a pending move with a null move field when the move is held. Replan and chapter Replan add the rule that only the main thread's secret answers the hook and that no secret devalues a recent win or turns a trusted person without a clue already in play.
- The opening Plan can return optional `traits`: `strengths` from 0 to 3 labels and an optional `weakness`, taken from the player description only. Each label is 1 to 24 code points after trimming and uses only letters, spaces, hyphens, or apostrophes. Strength labels are unique without regard to case. The weakness cannot repeat a strength. Code drops invalid or extra labels with debug notices. A missing or invalid `traits` value gives no traits and never fails the Plan.
- After the opening Turn commits, Tavola writes the traits to the Campaign with a best-effort queued write. It writes only when the Campaign `traits` value is still null. A failed or lost write leaves the value null. There is no retry and no recovery copy.
- The Campaign stores `traits: { strengths, weakness } | null`. The World tab shows one line: `Strengths: charm, stealth, trickery. Weakness: brawling`, or `Strengths: not set` when there are no strengths. When there is no weakness, the line shows only the strengths.
- The Settings tab has a **Character traits** card with **Strengths** and **Weakness** fields. The help text is **Strengths and weakness shift a check tier by one step. Separate strengths with commas. Each label uses letters, spaces, hyphens, or apostrophes.** **Save traits** uses the campaign revision check and handles a conflict like the other Settings commands. **Discard trait edits** restores the stored values.
- The decision prompt receives the current traits as `Character traits: strengths: ...; weakness: ...` or `Character traits: none`. The model may return `edge`: one listed strength or weakness label. Code matches the label without regard to case. An unknown label is ignored with a debug notice and does not fail the decision.
- The Decision model judges the base tier as if no listed strength or weakness applied. Code applies the shift: a strength eases the tier by one step, and routine stays routine. A weakness hardens the tier by one step, and desperate stays desperate. The offer stores `baseTier` and `edge`, and the final tier must equal the base tier shifted by the edge.
- The final tier controls the flow. A risky check with a strength becomes easy and rolls at once. An easy check with a weakness becomes risky and pauses. A forced check that shifts to an instant tier stores `backOff: "allowed"` and no `onBackOff`.
- If a Say action gets a base tier of routine, code drops the check and adds a debug-only `check_dropped` notice. The check decision plays without a roll.
- The pending panel shows `From <base tier>, eased by <label>` or `From <base tier>, hardened by <label>` when the edge changes the tier. History shows the same line, the d20 target, the natural note, and the roll line with the edge label.

### Say line and Records reliability

- On a Say act, Play and History show the player's exact words as the first quoted line above the prose: `"<text>"`. A Roll or Back off turn does not repeat the Say line. The Do action line stays **You do: <text>**.
- The Narrator system rule for Say turns now says that the player's words are already shown above the prose, and that the Narrator must not repeat or reword them. It opens with a short action beat or the reply instead.
- Records uses the Plan output-cap rule only when the model context keeps a 16,384-token prompt budget with that cap. Otherwise Records uses an 8,192-token cap, including when the model does not report a context window.
- When a Records call ends on output exhaustion or capacity with only empty or whitespace replies, Tavola tries the Records call one more time. A second failure uses the usual Records failure path. Other failures, including an empty reply after a normal stop and format failures, do not retry. The prose commits, earlier records stay, and the turn shows the Records failure notice.
- Records accepts a plain-text Idea string with a `Say:` or `Do:` prefix and reads its kind and text. An invalid prefix or empty text drops the Idea with a notice. Object Ideas still work.
- Records, Replan, and chapter Replan accept a bare numeric thread id only when the exact `thread:N` id exists. A matching value becomes `thread:N` with a normalization notice. An unknown numeric id still drops or fails validation as before.
- When the main thread is in the finale stage, the Records user message adds one sentence that asks for `finaleHow` when the prose settles the main thread: one short sentence that says what the player character chose. `finaleHow` is an optional top-level Records key.
- System message caps are Narrator 5,500, Records 5,100, Decision 3,850, Plan 4,200, Story Plan 5,500, Replan 3,500, and chapter Replan 4,400 characters.

### Director close, aftermath, and world fallback

- The closing and conclusion directions keep the scene where the player character's current action leads. They keep the place unless the player moves, and time passes only along the action. If the decision cannot reach the player there, a person or message brings it and the decision waits. The conclusion direction also shows why each person is at that place. The `world_resolves` direction adds that the outcome is consistent with the player character's last stance.
- A pressure trigger direction can still land on a Roll. Closing, world resolution, main beats, and ordinary pushes need an eligible fresh act with no check offer.
- At the finale, a main-thread close by Records or by its terminal linked quests is the player's close. At `open` the close is still ignored. At `turned` the close is still ignored and the conclusion becomes due on the next main push. Code ignores a main-thread close on a Back off or on an act that leaves a paused check pending, and adds the `main_close_ignored` notice.
- A player close stores `plan.closeHow`: the `finaleHow` text when non-empty, otherwise that turn's recap cut to 200 code points at a word boundary with trailing spaces, commas, semicolons, colons, and hyphens trimmed and sentence punctuation kept (hard-cut when there is no boundary), otherwise null. A player close sets `plan.pendingChapterEnd` to the main thread id and does not end the chapter on that turn.
- While `pendingChapterEnd` is set, no Replan runs. The next fresh act with no check offer carries the `aftermath` direction and ends the chapter. A due pressure trigger fires first, and the aftermath waits for the next such act. The aftermath direction says the player character settled the main story, or quotes `closeHow`, asks for one response from the people the choice touched and what it sets in motion, and forbids reopening the decision or deciding the player character's actions. Then, if nothing still needs the player character, it asks the Narrator to say how they leave this place and how much time passes, and end where they are free to act.
- A check between a player close and the aftermath turn defers the chapter end. The chapter ends on the Roll, Back off, or instant check act that resolves the check, with no direction.
- A `world_resolves` close ends the chapter at once and stores no `closeHow`.
- The chapter card adds `choice`. Play and History show **You chose: <text>** under **Chapter N complete** when `closeHow` is non-null. The line is omitted when `closeHow` is null.
- `plan.finaleIdleActs` replaces `plan.closingOpportunities`. It is an integer from 0 to 4. It counts consecutive idle fresh acts after the closing direction. An idle fresh act has an applied Records result, no check offer, no delivered pressure move, no main-thread progress, and no present NPC linked to the main thread. Main-thread progress or a present main-linked NPC resets it to zero. A Records failure, a check offer, a Roll, or a Back off leaves it unchanged.
- At `finaleIdleActs` 4, the next eligible fresh act carries `world_resolves`. The world makes the decision without the player character, and the chapter ends at once.
- Direction priority on an eligible fresh act is pressure trigger, aftermath, closing, world_resolves, new story, due, main beat, then ordinary push.
- GM notes on the World tab and History show **Finale idle acts** instead of **Closing opportunities**. The plans response includes `closeHow`.
- Backup import refuses a Replan on a turn whose parent has a pending chapter end. It requires a chapter end to clear `pendingChapterEnd`. It requires a closed main thread to have a pending chapter end or a chapter end. Historical thread operations treat a player close like a pending-check close.

### Things come due

- Records can set a due time on a promise or debt fact, a quest, or a quest update. The prompt adds the `due` line and adds `due` to the fact add, quest create, and quest update shapes. The Records user message shows each open fact or quest stored due time on its line as `(due day <d>, <part>)`. Code drops a due time on another fact kind with a debug notice and keeps the fact. The Records system cap is now 5,100 characters.
- Records returns `due` as `{days, part}`. `days` is an integer from 0 to 30. `part` is morning, afternoon, evening, or night. Code converts the value to an absolute `{ day, part }` time from the turn-end world time after the same turn's `scene.time` applies.
- A due time drops with a debug notice and no public notice when it is not valid, is more than 30 days ahead, or is earlier than the turn end. The rest of the fact or quest operation still applies. The Turn never fails for a dropped due time.
- Facts and quests store `due` and `dueShownStoryPoint`. Both keys are required and both values can be null. A quest update or a correction that changes `due` resets `dueShownStoryPoint` to null. An identical due value keeps the stamp. Corrections for facts and quests can set or clear `due` with a day and a part.
- The `due` direction kind fires on an eligible fresh act with no check offer. It fires when an open record is due at or before the parent world time and `dueShownStoryPoint` is null. An open record is an active fact, or an offered or active quest. Overdue records count. The oldest due time fires first, then the lower ID, one per turn. The hold after a win does not block it. A chapter end does not clear a due time on a record that stays open. A missed due item never fails a quest.
- The due direction text is `DIRECTION (due): <fact text or quest title>, due day <d>, <part>. Show it coming due now where the player character is: the person it involves arrives or sends word, or the passed time shows a visible effect. Do not decide the player character's actions.`
- Firing stamps `dueShownStoryPoint` with the Turn story point in the reducer, so replay and regeneration give the same snapshot. It skips a record whose `due` changed in that same turn's Records reply. Regeneration reuses the stored due direction. The Turn validator checks the record in the parent snapshot: the record must exist, be open, be due at or before the parent time, and have a null `dueShownStoryPoint`. Backup import uses the same path.
- The Narrator scene notes add `Next due: <text>, day <d>, <part>` for the soonest open, unshown due fact or quest. The line is omitted when no item is due.
- The World tab adds one line: `Due: <text> (day 3, evening); <text> (day 4, morning)`. It lists up to three open, unshown public records, soonest first, and omits the line when none exists. It uses public snapshot records only, so closed facts and other GM-only records stay out.
- Facts and quests show their due time on their cards. The fact and quest correction forms add **Due day (optional)** and **Due part (choose None to clear)**.

### Memory and what people know

- NPC records have an optional `knows` list. It holds 0 to 8 items. Each item is 1 to 120 code points. The oldest item is first.
- Records accepts an optional `learned` text of 1 to 120 code points on an NPC create or update. Code trims the text, collapses whitespace runs, including newlines, to one space, and appends it to `knows`. A repeat that differs only by case is ignored. Over 8 items, code drops the oldest item. Over 120 code points, code cuts the text at the last word boundary at or under the limit, trims trailing spaces, commas, semicolons, colons, and hyphens but keeps sentence punctuation, keeps the cut text, and adds a hidden GM notice. A single overlong token with no word boundary drops with a hidden GM notice. A blank `learned` drops with a hidden GM notice, and the rest of the Records reply still applies. `learned: null` is omitted with a hidden GM notice.
- A summary rewrite keeps `knows`. The chapter-end clue sweep does not touch `knows`. The NPC correction form can edit or clear `knows` as one item per line while GM notes are on, and its label states the limits: at most 8 items of 120 characters each. Corrections trim each item, collapse whitespace runs to one space, skip repeats that differ only by case, and check the length after normalising.
- The Narrator and Records user messages show `knows: a; b` on present NPC lines and on NPC lines named in the current player action or the parent turn prose. A match is case-insensitive and whole-word. It uses the full NPC name, or the first word when that word has at least 3 letters. The Narrator adds a lowest tier for NPCs present earlier in the current chapter or in the last 10 non-correction story Turns before the parent, not present now and not named. The 10-Turn window may cross a chapter end; the chapter window may not. Corrections do not count toward the 10. It shows their newest 2 items each. Code derives the tier from stored Turns on the active path with `recentPresentNpcIds` and passes it as `recentPresentIds`. The combined knows text across those lines is capped at 1,000 code points. Over the cap, recent-present items drop oldest first, then named, then present. Records shows present and named NPCs only. An omitted named or recent-present NPC keeps a short knows line. The check-decision prompt receives no `knows` text.
- Replan and chapter Replan user messages add a `What people know (from records):` section. It lists up to 8 NPCs with a non-empty `knows` list. Present NPCs come first, then NPCs named in a thread contact, then the highest NPC ID. The section is capped at 2,000 code points. Each listed NPC keeps at least its newest item. When the section is over the cap, the oldest items drop in turn from each list, then the lowest-priority NPCs drop. The prompt cut ladder drops this section after the recaps and before thread detail.
- The Records system text adds `learned` to the NPC shape and adds a rule for `learned` and `summary`. The Plan and chapter Replan system texts add the pressure rule: sign, moves, and consequence say what a pressure does, never what it knows. The Replan and chapter Replan system texts add the rule that a person never asks for or lacks what the input says they know.
- The system caps are Records 5,100 and chapter Replan 4,400 characters.
- `PROBE_LIMITS` adds `learnedMax` 120 and `knowsMax` 8. Snapshot and backup validation enforce both bounds. Backup refuses a 9-item list and a 121-code-point item.
- The NPC record cap is 70. Records creation and snapshot validation use the cap from the rules table. The budget test builds 70 NPCs with 8 knows items of 40 characters each, 120 active facts, and 100 closed-fact stubs. It fits the 160,000-character snapshot budget after closed facts trim, with 16 characters to spare. A long campaign with many closed facts can still exceed the budget until closed-fact stubs are removed.

### People with reasons

- Each plan thread has an optional `cast` of 0 to 3 entries. Each entry has `name`, `reason`, and an optional `npcId`. `name` is 1 to 60 code points. `reason` is 1 to 200 code points. `reason` says where the person is in this stretch of the story and why. Plan, Replan, and chapter Replan system texts add the cast rule and the `cast` shape field. The Plan system cap is 4,200 characters.
- Plan parsing is lenient. Code trims `name` and `reason`. Overlong text cuts and the entry stays. An empty name or reason drops the entry. Code keeps the first 3 valid entries. Code emits at most one debug-only `cast_dropped` notice per cast path per call with counts in the message. Code turns a bare numeric `npcId`, as a digit string or an integer number, into `npc:<n>` when that NPC exists. Code keeps `npcId` only when that NPC exists and the cast name matches the stored NPC name by whole words of 3 or more letters. Short names do not match longer names. A missing or invalid cast never triggers a repair and never fails the Plan.
- The main thread cast is an arc field. It stays frozen with `turn` and `conclusion` outside the chapter Replan. A side thread cast replaces the old cast when provided and keeps the old cast when omitted. If a side turn or conclusion changes and the reply omits the cast, the old cast drops with a `cast_dropped` notice. Chapter Replan sets new casts. Regeneration copies the stored cast from the stored plan copy.
- At read time, `castNpcIdsForThread` links a cast entry to its stored `npcId` or to the single NPC whose name matches strictly. It lowercases the names and drops a leading article. The names match when equal, or when the shorter name occurs as whole words in the longer name and has at least 3 letters. Two or more matches resolve none. Push dedup, the knows tier, push links, and `finaleIdleActs` use this helper.
- The Narrator system text adds: `- A person may arrive suddenly, but show why they are at that place.`
- The Narrator adds a People line to the thread turn, conclusion, closing, and push directions. The line is `People: <name> — <reason>; …` with at most 4 entries and a trailing `. `. The line is omitted when there are no entries. The conclusion and closing directions place it directly after the conclusion text. The turn direction places it directly after the turn text.
- A push adds up to 2 active absent NPCs linked to the thread to the People line. A link comes from a resolved cast entry, the thread contact, or a giver or involved person on an open linked quest. Closed quests do not link a push person. Code skips present NPCs, inactive NPCs, cast entries, and NPCs with neither want nor nextAction. It cuts `want` and `nextAction` to 120 code points each. Each entry reads `<name> — wants <want>; next: <nextAction>`, and missing parts are omitted. The push keeps the `Lead:` and `Contact:` lines. Its tail is `Show one concrete, perceivable opportunity or sign from this thread. If one of these people has their own reason to act now, they may bring it, and the scene shows that reason. Do not decide the player character's actions.`
- Replan and chapter Replan user messages show each thread `cast: <name> — <reason> [npcId]; …`. They add an `Absent people with open business:` section. The section lists up to 8 active absent NPCs in ascending NPC ID order. Inactive NPCs stay out. An NPC qualifies with a want, a next action, an open quest as giver or involved person, or an active promise or debt fact. Each line includes the NPC id, name, and a short reason. A quest, promise, or debt piece comes before the want and next action. Each reason piece is cut to 120 code points and each line to 300 code points. The section is omitted when empty. The Plan-family cut ladder drops this section after the recaps and the knows section, before thread detail.
- The knows section in Replan and chapter Replan treats a resolved thread cast entry in the same tier as a thread contact. `plan.finaleIdleActs` also resets when a present NPC resolves from a main-thread cast entry.
- `PROBE_LIMITS` adds `castMax` 3, `castNameMax` 60, and `castReasonMax` 200. Snapshot validation and backup import enforce the cast bounds and the NPC link. Backup refuses 4 entries, a 61-code-point name, a 201-code-point reason, and an unknown `npcId`.

### Finite stories

- World snapshot plan adds required `story` (integer at least 1), `storyStartChapter` (1 to `chapter`), and `storyChapters` (2 to 4). The empty plan holds `story: 1`, `storyStartChapter: 1`, and `storyChapters: 3`. The story chapter is `chapter - storyStartChapter + 1`. The global chapter never resets.
- The opening Plan returns optional `storyChapters`. A value that is not an integer from 2 to 4 gives 3. The Plan system text defines the hook as the story's central question and its answer, adds the `storyChapters` shape field, and adds the `storyChapters` rule. The Plan system text is 4,097 characters against the 4,200 cap.
- Chapter Replan system text may rewrite `hook` (1 to 600 code points). A missing, empty, or invalid hook keeps the old hook with the debug `chapter_hook_ignored` notice. A hook over 600 code points cuts at the last sentence end at or under 600 code points, or at the last word boundary with trailing punctuation and spaces trimmed, keeps the cut text, and adds the debug `chapter_hook_cut` notice. If nothing usable remains, the old hook stays with `chapter_hook_ignored`. Stored plan hooks allow 600 code points in snapshot validation and backup import. The opening Plan and Story Plan keep the 1 to 400 hook rule. Cold Replan cannot edit the hook.
- Chapter Replan system text may return `dropped` entries with an `id` and a one-sentence, player-safe `outcome` of at most 160 code points. Every omitted or listed in-play side thread closes. The Replan turn adds a public `thread_left_behind` notice: `Left behind: <title>: <outcome>` or `Left behind: <title>.`. The whole notice fits 300 characters. An invalid entry, such as an id that is not an in-play side thread or a thread that is also returned, is ignored with the debug `chapter_dropped_ignored` notice. When the main is vacant, the first thread is a real side thread and can be dropped. The validated entries are stored on the chapter Replan copy, and the reducer emits the notices for chapter Replan and Story Plan copies alike, so a regenerated chapter Replan act repeats the same notices.
- Chapter Replan user messages add the story phase line. The non-final line is `Chapter <m> of <n> in this story: the new main thread answers part of the hook.` The final line is `Final chapter of this story (<m> of <n>): the new main thread's conclusion answers the hook, and its secret is the hook's answer.` The message also adds `Choices so far in this story: chapter <m>: <choice>; …` from chapter cards' `choice` values in the current story, and omits it when none exist.
- The chapter Replan parser ignores a main thread id that does not name an in-play side thread. It adds the debug `chapter_main_id_ignored` notice and gives the first thread a new code id from the thread counter. An id that names an in-play side thread is still reused.
- The chapter Replan hook line asks for two or three sentences and to drop settled parts. The Chapter Replan system text is 4,271 characters against the 4,400 cap.
- On the final story chapter, the `aftermath` direction says `DIRECTION (story end): <first sentence> This ends the story. Show the answer to its central question (<hook>) through the people this choice touched and what it sets in motion. Then, if nothing here still needs the player character, cut forward: say where they go and how much time passes (days are fine), and end on a quiet moment where they are free to act. Do not start a new problem or decide the player character's actions.`
- On the final story chapter, `world_resolves`, and a deferred chapter end resolved by Roll, Back off, or an instant-check act, the Narrator final block adds `STORY END: This turn ends the story. Show the answer to its central question (<hook>) through what happens now and the people it touches. Do not start a new problem or decide the player character's actions.` Regeneration derives the same text from the same parent.
- The chapter Replan does not run when the story has ended.
- When the story has ended, the next eligible fresh act runs one Story Plan on the Planning connection in the same slot as the chapter Replan, before the decision. Plan call triggers add `"story"`. The Story Plan system text appends a `NEW STORY` block (1,154 characters) to the Plan text before its single final child-safety line. A new story can grow from an open quest. The block says that the player character stays where the current action leaves them and that open quests carry over. The Story Plan system text is 5,253 characters against the 5,500 cap.
- The Story Plan user message lists the campaign section and traits line, `Previous story hook:`, `Choices in that story:`, known people (up to 12, present first, then open-quest givers and involved people, then the highest NPC ID, with role and want; inactive NPCs are skipped and a `knownToPlayer` false NPC is marked ` (not met)`), the knows section, open quests, up to 20 active lasting non-scene non-possession facts, the Carrying line, old in-play side threads with ids, the last 4 recaps, time and scene, and `CURRENT PLAYER ACTION`. Under budget pressure it drops the recaps, knows section, people, facts, open quests, setup detail, and thread detail in order.
- The Story Plan returns a required hook and opening (1 to 400 code points each), 1 to 3 new threads with fresh ids from the thread counter and the main first, 0 to 1 pressure, `storyChapters`, and `dropped` entries for old in-play side threads with one-sentence optional outcomes of at most 160 code points. Model-supplied ids on Story Plan threads are ignored. An over-400 hook or opening cuts at the last sentence end or word boundary with a debug `story_plan_cut` notice. A missing, empty, or unusable hook or opening gives the `story_plan.hook` or `story_plan.opening` error for the single repair. `traits` is ignored. Invalid `dropped` entries are ignored with the debug `story_dropped_ignored` notice. A missing pressure shows the chapter pressure missing notice; 12 pressures show the pressure limit notice.
- A Story Plan starts the next story in the same world. Every old thread closes and open quest links unlink; each old in-play side thread adds a public `thread_left_behind` notice (`Left behind: <title>: <outcome>` or `Left behind: <title>.`). The plan gets a new hook, opening, threads, optional pressure, and story length. The plan `story` value increments, `storyStartChapter` becomes the current chapter, `mainVacant` is false, and the chapter-start fields reset. The global chapter keeps counting up, so the next chapter card reads `Story <n+1> · Chapter 1` and the new story starts at chapter 1 of its length.
- At a Story Plan apply only, code removes every closed or expired fact that nothing references: no NPC, quest, thread, pressure, pending move, or remaining fact, including exact `fact:N` tokens in snapshot text. Ids and counters do not change, and earlier Turns keep their snapshots.
- At the same Story Plan apply, in the same places and the same pattern, code removes every `resolved` pressure that nothing references: no NPC, quest, thread, fact, pending move or check, scene, or carried event, including exact `pressure:N` tokens in snapshot text. A cause log entry is not a reference: a resolved pressure's own cause log entries are its history, and code removes them with the pressure while the other entries keep their order. Active, dormant, and triggered pressures stay. One shared core helper builds the pre-trim Story Plan snapshot for the pressure cap check, the prompt snapshot, and the reducer. The removal runs before the 12-pressure limit check, so a world at the limit can get a new story pressure. Counters do not change, and ids are never reused. The Turn validator, backup checks, and regeneration accept pressure removal only on a story copy and only for resolved pressures, and backup accepts the matching cause log suffix.
- A Story Plan copy adds mode `"story"` to the chapter Replan copy, with the plan, thread counter, closed old thread ids, pressure create and notice, and the validated dropped list. A failed Story Plan stores mode `"failed"` with trigger `"story"`, keeps the ended story, the global chapter, and the old side threads, stamps the 3-story-point gap and the output-exhaustion marker, and adds the public notice **The new story plan failed. The next attempt waits for the normal gap.** The next Story Plan retries after the gap and closes the kept side threads with left-behind notices. Regeneration reuses the stored story copy with a null plan call and makes no Plan call.
- The `new_story` direction is stored as `{ kind: "new_story" }`. It needs an eligible fresh act whose Story Plan copy has mode `"story"`, has no thread, pressure, beat, or record field, and ranks after `world_resolves` and before `due`. Its exact Narrator text is `DIRECTION (new story): A new story begins. Answer the player's action first, where it leads. Then show the first sign of the new main thread from there, at a distance or passing by: <opening>. Do not show its people or objects up close yet, and do not decide the player character's actions.`
- Chapter cards add required `story`, `storyChapter`, and `storyEnd`. Play and History show `Story <n> · Chapter <m>`. When `storyEnd` is true, they also show **Story complete** and **The world goes on. Your next action starts a new story.**
- The World tab adds a story line. While a story runs it shows `Story <n> · Chapter <m> of <k>`. When the story has ended, it shows `Story <n> complete. Your next action starts a new story.` It never shows chapter k+1 of k.
- Backup checks that `storyEnd` matches `storyChapter >= storyChapters`, that the chapter card matches the chapter-end story counters, that a story copy starts the next story in the current chapter with a live main, and that a failed Story Plan keeps the ended story counters on the played state while its stored copy keeps the parent threads and no closed ids. Historical thread operations accept chapter-copy and story-copy closes, and pressure removal is accepted only on a story copy and only for resolved pressures.
- The platform proof `backup` flow checks format 14 export and import and refuses format 13 and 0.3.0-beta.2 format 4.

### Display details

- The World tab Carrying line strips trailing sentence punctuation (`.`, `!`, `?`, and trailing spaces) from each item before it joins the items with `; `. Closing quotes and brackets stay. The Narrator, Records, and decision prompt Carrying line text does not change.
- The GM Story plan card shows each thread cast as `Cast: <name> — <reason> [npcId]; …` with the link id when present. The thread progress line shows `started` or `not started yet` instead of `in play` or `not in play`. `inPlay` marks a thread the story has started with a beat, a push, or progress, so a new main thread is not started yet while **Main vacant** is no.
- The People list and the World Present line use one NPC label helper. An NPC with `knownToPlayer` false shows `<name> (name not known) (<id>)` in both views.

### Shape guidance and code cuts

- The Decision, Records, Plan, Replan, chapter Replan, Story Plan, Pitch, and Guided system texts describe field shapes instead of character counts. System caps do not change. Narrator and Records word-count phrases stay.
- System text lengths are Narrator 5,436, Decision 3,768, Records 4,970, Plan 4,097, Replan 2,885, chapter Replan 4,271, Story Plan 5,253, Pitch 936, and Guided 1,397 characters.
- Story Plan hook and opening cut at the last sentence end or word boundary with the debug `story_plan_cut` notice. A missing, empty, or unusable value still gives the repair error.
- Guided parsing cuts overlong character and question prose at the last sentence end or word boundary, and character names at a word boundary. It keeps the item and adds a warning. A required value with nothing usable after the cut still drops the item.
- Decision `stake` and `onMiss` over 300 code points still fail the decision, because a cut stake would change what the roll is for. An overlong `onBackOff` cuts at the last sentence end or word boundary. A rendered Story pitch over 2000 code points spreads the overflow across `start`, `hook`, and `play` in proportion to their length. Each part cuts at its last sentence end at or under its target, else at a word boundary, and never below one sentence or half its original length, whichever is shorter. A word cut that would fall below that floor moves forward to the first word boundary at or above it. Overflow that a part cannot give carries to the next part. Only after no prose part can be cut does it cut the longest direction, at a sentence end or word boundary, with the same floor and forward word cut, and never below half its length. Every part and direction stays, and a warning says the pitch was shortened. The `pitch.too_long` repair error stays only when the pitch still cannot fit or a required part would become empty.
- The Records failure recap from prose cuts at the last sentence end or word boundary. Records response text keeps its existing sentence-end or word-boundary cuts with debug notices.
- Pitch limits increase: each pitch part is at most 600 code points (was 400), and the rendered pitch, the previous pitch copy, the stored Story pitch field, and a pitch-history entry are at most 2000 code points (was 1200). The pitch-history canonical JSON bound stays 262,144 characters, so fewer maximum-size entries fit. Save version 14 stays.
- Model-facing repair messages for the Story Plan hook and opening and for the pitch no longer state character or code-point limits. They ask for a two-or-three-sentence hook, a short opening paragraph, shorter pitch parts, or one short sentence for each direction. The pitch setup view and setup validation state the 2000-code-point limit from the shared constant.
- Sentence-end cuts ignore initials and the abbreviations `Mr`, `Mrs`, `Ms`, `Dr`, `St`, `Mt`, `No`, `Lt`, `Capt`, `Sgt`, `Jr`, `Sr`, `vs`, and `etc`. The recap first sentence uses the same sentence-end rule. Word-boundary cuts trim a dangling opening bracket or quote and the text after it, and keep the untrimmed word cut when the opener is the first character; `truncateModelText` uses the same rule. `learned` and `closeHow` keep sentence punctuation at the cut. Guided cut warnings come after drop and extra warnings and only for kept items.

### Versions and backups

- Package version is 0.3.0-beta.9.
- Save version 14 is shared by Campaign, Progress, Turn, world snapshot, rules, check rules, and backup format 14 only. Campaign adds the nullable `traits` field. Check offers add `baseTier` and `edge` and drop `costAt` and `onCost`. World snapshot plan adds the nullable `closeHow` field, the required `story`, `storyStartChapter`, and `storyChapters` fields, and replaces `closingOpportunities` with `finaleIdleActs` from 0 to 4. World snapshot plan threads add the optional `cast` list. World snapshot NPC records add the optional `knows` list. Turns add the `aftermath`, `due`, and `new_story` directions, plan call triggers add `"story"`, and the chapter Replan copy adds mode `"story"` and a required `dropped` list. NPC operations carry an optional `learned` text. Facts and quests add nullable `due` and `dueShownStoryPoint` fields. Chapter cards add `story`, `storyChapter`, `storyEnd`, and the bounded nullable `choice` field. Backup format 14 carries these fields. There is no compatibility code.
- The platform proof scripted flows cover the d20 targets, the natural note, the removal of the partial band, the World traits line, the quoted Say line, the check target in History, backup format 14, refusal of format 13 and 0.3.0-beta.2 format 4, traits in the backup, the World Due line, the People knows lists and their no-model corrections, the story-end chapter card and World story line, the Story Plan with the `new_story` direction and new story pressure, and the new story opening. The browser helper reads the Play action line in one shadow-root snapshot, so a fast commit cannot leave a locator waiting on a replaced element.

## 0.3.0-beta.8

This beta adds a five-tier dice flow with instant rolls and back-off choices. It adds prompt token budgets, a protected Narrator core, in-world time, a Carrying list, and Debug-gated pitch history.

**Save compatibility:** Tavola 0.3.0-beta.8 uses save version 12 for Campaign, Progress, Turn, world snapshot, rules, check rules, and backup format. It does not support 0.3.0-beta.7 or any older saves and backups, including version 11 saves. Older campaigns and their Progress, Turns, and snapshots appear as **Made with an older Tavola. Not supported.** Select **Remove** to delete them. Tavola refuses backup formats 1 through 11 with an older-version message and writes nothing. There is no migration.

### Dice and checks

- Checks have five tiers: `routine`, `easy`, `risky`, `hard`, and `desperate`. All tiers roll 3d6. The tiers use these success, cost, and miss percentages in order: Routine 91/7/2, Easy 74/21/5, Risky 50/41/9, Hard 26/48/26, and Desperate 9/41/50.
- Routine and easy checks are instant. Code rolls the check when the act commits, applies a linked Miss, and stores the roll on the Turn. The turn shows the dice line as soon as the prose arrives. The waiting panel also shows the roll before the Narrator call. The act has no Roll panel, no Back off choice, and it can offer Ideas.
- Risky, hard, and desperate checks pause. The player selects Roll or Back off. A Roll reveals the stored dice and result at once. A Back off shows no dice.
- Each stored check offer has `backOff`: `allowed` or `none`. It can also have `onBackOff` text of at most 300 code points when Back off is allowed. Missing or invalid values default to allowed. An instant check always allows Back off and carries no `onBackOff`.
- The decision prompt lists all five tiers and asks for a tier that matches the fiction. The decision system cap is 3,000 characters. The Records system cap is 4,200 characters.
- A forced check shows only Roll and the line **No backing off: this is already happening.** A Back off request on a forced check returns HTTP 409 with error `back_off_not_allowed` and the message **This check cannot be avoided. Roll to resolve it.** It writes nothing.
- The act admission error message is **Resolve the pending check before playing another action.** The composer shows **Resolve the pending check before sending another action.**
- With `onBackOff`, the check panel shows **Backing off: <text>.** The Narrator user message includes the cost of pulling back. The Back off Records prompt includes the same cost as an established fact. Back off at the table does not change mechanics beyond the story text.
- Regenerating an instant act copies the offer and roll. The job shows the copied roll at start, makes no Check decision call, and applies the same linked Miss with the same dice.
- Turn validation accepts an instant act only with a stored roll, no pending check, and a response check that matches the stored offer. A paused offer with a roll and an instant offer without a roll are invalid. Backup Rule 10 refuses a Back off child under a forced check. The reducer fails a Back off input under a forced check.

### Prompts and context

- Tavola uses its own deterministic token estimator. It sums code-point classes and adds 10 tokens per message. Unknown context uses one budget of 8,000 prompt tokens for both prompt fitting and the generator gate.
- `promptTokenBudget` replaces the character budget. It subtracts the output cap and a context margin of at least 600 tokens or 3 percent of context, whichever is larger. A 32,768-token context with an 8,192-token output cap leaves 23,592 prompt tokens. The host `fitContext` gate remains the final check.
- The Narrator core is never cut. It contains the system message, every setup field, the scene line with time, the Carrying line, the newest three story nodes as full turns, the final block with action and result, the plan floor, and live pressures. The opening turn also keeps the opening location block and `plan.opening`.
- The Narrator cut ladder drops optional material in one bounded step at a time. It measures again after each step. The first cuts remove scenery, inactive absent NPCs, and optional plan detail. The last cuts remove recaps and cap the two older protected turns to 4,000 code points. The Narrator keeps at most 50 recap lines. If the core is still over budget, the call fails with `prompt_capacity` and the fixed message about shortening setup text or choosing a larger context. The failure happens before the Narrator call. Side prompts still cut closed records when over budget.
- Decision and Records prompts keep the system message, setup fields, scene line, present IDs, and Carrying line. Writing directions and tone are the first side-prompt cuts. Setup fields are never cut in side prompts. A decision that does not fit plays without a roll. Records that do not fit takes the prose-only fallback.
- A Turn's model info stores `promptTokenBudget` and `promptCuts`. History GM data shows both next to prompt characters.
- The Narrator and Records system texts use shorter wording where meaning stays the same. The Narrator text is 4,861 characters. The Records text is 4,199 characters. The Say and Do rules apply to instant RESULT turns. The RESULT rule covers both a Roll result and an instant act. The opening length line moved to the opening job text.
- Every Narrator user message adds a fixed second-person line before the final `PLAYER ACTION`, `RESULT`, or Back off block. The opening job block adds the same line. The line stays in the protected core and survives every prompt cut. Tavola always inserts the line, even when writing directions ask for another point of view. The system rule `unless writing directions override` still applies.
- The Plan system text keeps every place name from the Story pitch and sets the opening there when the pitch names a place.
- The Records system text describes Ideas that move the scene, first-person Do Ideas, the `time` scene field, pressure clocks, and Carrying items. It says `days` counts nights that pass during the turn and is omitted when no night passes.
- When Tavola shortens overlong model text, it cuts at the last sentence end within the code-point limit. If there is no sentence end, it cuts at a word boundary and adds an ellipsis within the limit.
- The fixed safety line stays last in every system message.

### Plan output cap and refresh pause

- Every Plan-family call (opening Plan, Replan, and chapter Replan) uses one output-cap rule. When the Planning model reports a context window, Tavola computes `promptTokenBudget(model, 32768)` with the shared budget rule: `max(0, maxContext - computeMaxTokens(maxOutputTokens, 32768) - max(600, ceil(0.03 * maxContext)))`. If that value is at least 16,384, Tavola uses an output cap of 32,768 tokens. Otherwise it uses 16,384 tokens. When the model does not report a context window, Tavola uses 16,384 tokens and keeps the 8,000-token prompt budget. `computeMaxTokens` still clamps the chosen cap to a known `maxOutputTokens`.
- A Plan or chapter Replan failure that returns only empty or whitespace replies sets a durable flag. Play shows one line while the flag is set: **The story director could not refresh: the model ran out of output. Try a different Plan model in Settings.** Tavola detects empty replies without Debug raw output storage. Other Plan failures do not set or clear this line.
- After that failure, Tavola skips cold Replan calls for the next 8 committed acts. Chapter Replan and no-thread Replan still run. Tavola stores the failure act count on the world snapshot plan. Any Plan success clears both the line and the pause. Save version stays 12 in this unreleased beta, with no migration.

### Setup and pitch history

- Setup has a **Debugging** card with **Store raw model output**. The checkbox is on by default in setup during the beta. The setting saves with the draft and campaign. The help text on Setup and Settings reads: **Store raw model text from each call for History GM notes, and every Story pitch with your rewrite notes. Tavola never stores prompt text. Each stored output is at most 8000 Unicode code points, including the truncation marker.**
- A pitch job requires a campaign id and expected revision. Tavola saves the draft before each pitch. If the campaign revision does not match, Tavola returns HTTP 409 with error `conflict` and `currentRevision` before any model call. A recorded pitch history write adopts the new campaign revision in the client. A different base revision shows the existing campaign conflict UI.
- When Debug is on, Tavola appends a pitch history entry to the Campaign under the campaign queue after a model-written pitch completes. The entry holds the time, rewrite notes, rendered pitch, and model metrics with raw output. Guided jobs never write history. A campaign with an opening or an in-flight job skips the append. The canonical JSON bound is 262,144 characters.
- Setup and GM notes show the same collapsed **Pitch history** list. Rows are newest first and show version, time, model, elapsed time, tokens, notes or **First pitch**, pitch text, and collapsed raw output. GM notes mark the version that matches `openingPlan`.
- The pitch job view adds `history`, `baseRevision`, and `campaignRevision`. The client shows one muted notice when history is full or could not be added. The pitch is still available. The Campaign view omits `pitchHistory`.
- Setup jobs are still separate bounded in-memory jobs. They never lock Turn admission. The only durable write is the Debug pitch-history append to the Campaign, under the campaign queue, before the opening.

### Time and Carrying

- The world snapshot has `time`: `day` from 1 to 9,999 and `part` from `morning`, `afternoon`, `evening`, and `night`. The opening starts at Day 1, morning by default and can set a part.
- Records can send `scene.time` only when the prose shows time passing. `days` from 1 to 30 counts nights that pass during the turn and replaces the inferred wrap. The Records prompt says to omit `days` when no night passes. With no `days`, a part earlier in the day order advances the day by one. Invalid values drop the change with the `time_invalid` notice and do not fail the turn.
- The scene line in Narrator, decision, and Records prompts includes the current time as `Now: day N, part.` It is part of the protected core.
- The World tab scene card shows the time as **Day N, part**. The scene correction form has **Day** and **Part** fields. The World tab shows the campaign character's name in **Present** instead of `Player`. If the campaign has no usable character name, it shows **You**. Other labels for the player use the same name.
- Code builds one closed Carrying list from active possession facts in fact order. The prompt line starts with `Carrying (complete list):` and ends with the fixed notice that anything not listed, including money, is not carried. The list is never cut. The Records Carrying line adds each active `[fact:N]` id before its text so Records can close spent or lost items. Narrator, decision, and World tab Carrying text omit ids.
- The opening Narrator and Records prompts have no Carrying line because the opening Records call creates the possession facts. Later Narrator, Records, and decision prompts include it. Possession facts appear only in the Carrying line, not again in the facts list. Closed possession facts stay out of Carrying.
- The World tab shows **Carrying: <items>** or **Carrying: nothing**. Corrections that add or close a possession fact change this list. Tavola has no separate item system.

### Versions and backups

- Package version is 0.3.0-beta.8.
- Save version 12 is shared by Campaign, Progress, Turn, world snapshot, rules, check rules, and backup format 12 only. Campaign adds `pitchHistory`. World snapshot adds `time` and the nullable plan field `planOutputExhaustedAct`. Turns add the instant act `roll`, `promptTokenBudget`, `promptCuts`, and scene correction `day` and `part`. Check offers add `backOff` and `onBackOff`. Backup format 12 carries these fields. There is no compatibility code.

## 0.3.0-beta.7

This beta adds a Planning Connection, changes fact retention and side-thread handling, and updates the opening and Records prompts.

**Save compatibility:** Tavola 0.3.0-beta.7 uses save version 11 for Campaign, Progress, Turn, world snapshot, rules, check rules, and backup format. It does not support 0.3.0-beta.6 or any older saves and backups, including version 10 saves. Older campaigns and their Progress, Turns, and snapshots appear as **Made with an older Tavola. Not supported.** Select **Remove** to delete them. Tavola refuses backup formats 1 through 10 with an older-version message and writes nothing. There is no migration.

**License:** Tavola now uses the GNU Affero General Public License v3.0 (`AGPL-3.0-only`), the same license as Marinara Engine. Earlier releases used the Apache License 2.0.

### Model connections

- Campaign setup and Settings have a **Planning model (optional)** row between Narrator and Records. The default is **Same as Narrator**. The help text is **Writes the story pitch and the hidden story plan, and plans each new chapter. It runs rarely, so a slow, careful model is fine.**
- The Story pitch, the opening Plan, the cold Replan, and the chapter Replan use the Planning Connection. Guided Propose and Refine and narration use the Narrator Connection. The Check decision, Records, and Ideas use the Records Connection. Tavola does not send a reasoning effort for a role. To use a different reasoning level, make a separate Engine Connection with that level.
- Tavola resolves the Planning Connection only when the turn makes a Plan-family call. It resolves the connection before the first write. When the Planning Connection is not available, a Plan-family turn stops with **The selected Planning connection is not available. Choose another saved Connection.** and writes nothing. Ordinary acts, Rolls, and Back off succeed and never resolve Planning. Regenerated acts and openings reuse their stored plan and never resolve Planning.
- Backup export clears `planConnectionId`. Backup import refuses a non-null value.

### Facts

- At chapter end, active lasting clue facts above 40 close the oldest clues down to 40 with close reason `chapter_end`. Scene-scoped clues and other fact kinds do not close in this trim. The chapter end notice counts linked clues and trimmed clues together.
- At the active fact cap of 120, a new scene-scoped fact closes the oldest active scene-scoped fact. When no scene-scoped fact exists, the new fact is rejected. A new lasting fact closes the oldest active scene-scoped fact first, then the oldest active lasting clue. When neither exists, the new fact is rejected. These closes use close reason `fact_cap`.
- Tavola applies every fact close before every fact add in one Records reply. A close in the reply frees room before the cap check. One notice per turn reports the capped facts: **Closed N old facts to make room for new ones.** A rejected add produces one rejection notice and no separate notice for an invalid `about` link.
- Lasting facts of other kinds, such as possessions, promises, debts, injuries, and conditions, do not close at the chapter trim or the cap. They remain subject to the active fact cap.

### Side threads

- Records cannot close a side thread directly with `closedThreads`. Tavola ignores a non-main ID that no terminal linked quest closes and shows **Records closed a side thread. The close was ignored.** A side thread closes through its linked quests when the last linked quest becomes terminal, or at a Replan.
- The per-turn Records line asks Records to put only the main thread in `closedThreads` when the turn prose settles it. It forbids activation of the main quest. It says to activate a side quest when the player pursues it, and to resolve, fail, or abandon a side quest only when the turn prose ends its objective or the player drops it.
- Each plan thread has `addedAct`. A side thread leaves the Narrator `STORY PLAN` after 8 acts without progress, a push, its creation, or a new chapter. It stays in the plan unchanged. Records receives only the main thread label (marked `(finale)` at that stage) and in-play side thread labels. Records cannot name a non-in-play thread. Records progress on an in-play side thread, or a push, returns a hidden idle thread to the Narrator. A pushed thread stays visible. The main thread never leaves the Narrator prompt because of idleness.

### Prompts

- The Plan `opening` instruction asks for the exact spot where the player character starts. It asks for the concrete reason they are at that spot, taken from the setup or pitch. It asks for the first sign of the main thread that they can see or hear from there, at a distance or passing by. Any offer or item that the Story pitch promises comes later, when the player approaches. No validation changes.
- The Narrator opening job line starts with the player character already at that spot, doing what brought them. The main lead's place or sign may be visible from there, at a distance. The lead's objects and people wait for later turns.
- The Narrator system message forbids stating the player's options in prose, such as **You can go up the hill or down the hill**. It tells the Narrator to show possibilities in the scene instead, such as a fork in the road.
- The finale and conclusion DIRECTION lines ask the Narrator to bring the decision to a clear point and end on that moment, shown in the scene, without listing the player character's options. Characters and in-world text such as signs or notes may state choices directly.
- The fixed safety line stays last in every system message.

### Versions and backups

- Package version is 0.3.0-beta.7.
- Save version 11 is shared by Campaign, Progress, Turn, world snapshot, rules, check rules, and backup format 11 only. Campaign adds the nullable `planConnectionId` field. World snapshot plan threads add `addedAct`. Stored Turns accept `fact_cap` as a fact close reason. There is no compatibility code.

## 0.3.0-beta.6

This beta changes the opening, scenery, and Story pitch prompts and adds a pressure pause rule.

**Save compatibility:** Tavola 0.3.0-beta.6 uses save version 10 for Campaign, Progress, Turn, world snapshot, rules, check rules, and backup format. It does not support 0.3.0-beta.5 or any older saves and backups, including version 9 saves. Older campaigns and their Progress, Turns, and snapshots appear as **Made with an older Tavola. Not supported.** Select **Remove** to delete them. Tavola refuses backup formats 1 through 9 with an older-version message and writes nothing. There is no migration.

### Fixed

- Records cannot resolve a pressure or set a new chapter pressure to dormant before the next act. A pressure id no longer causes a false protected-field notice.
- A pressure that Records sets dormant returns to active on the next scene change or after 6 fresh acts. Player-corrected dormant pressures do not wake automatically. The clock does not change on wake.
- At chapter end, active pressures, triggered pressures, and pressures that Records set dormant become resolved. A pressure that you set dormant with Correct stays dormant.

### Prompts

- The Narrator system message no longer has an `OPENING` section. The opening call sends the system message and one user message with `# Secret GM Notes`, the campaign background, the hidden Story plan, the opening location, and `# Your job` with the `OPENING` block. When the plan opening is empty, the opening location section and its two job lines are omitted. The opening still omits the Story pitch and other threads' secrets.
- Non-opening Narrator calls receive passive opening-area scenery in GM notes after the `Scene:` line for fresh acts 1 to 10 after the opening in chapter 1. The scenery stops when a committed turn after the opening records a new scene. Roll and Back off turns use the act they resolve, and corrections do not count. Under prompt budget pressure this block is cut first among the GM-note cuts. Normal routes and views never show it.
- The Story pitch system text asks for two or three disparate, choosable directions. It tells the model to respect the content boundaries without restating them or the safety rule in the pitch.
- The Records pressure rule offers only active and dormant statuses. It says dormant is only for a threat that the story clearly sets aside and pauses briefly.
- The fixed safety line stays last in every system message.

### Versions and backups

- Package version is 0.3.0-beta.6.
- Save version 10 is shared by Campaign, Progress, Turn, world snapshot, rules, check rules, and backup format 10 only. Backup format 10 adds the nullable per-pressure `recordsDormantAct` marker. There is no compatibility code.

## 0.3.0-beta.5

This beta adds hidden story arcs, chapters, and chapter cards, and prepares version 0.3.0-beta.5.

**Save compatibility:** Tavola 0.3.0-beta.5 uses save version 9 for Campaign, Progress, Turn, world snapshot, rules, check rules, and backup format. It does not support 0.3.0-beta.4, 0.3.0-beta.3, 0.3.0-beta.2, 0.3.0-beta, 0.2.x, or earlier 0.3.0-beta.5 campaigns, Progress, Turns, or snapshots. **Older saves and backups are unsupported.** Older campaigns and their Progress, Turns, and snapshots appear as **Made with an older Tavola. Not supported.** Select **Remove** to delete them. Tavola refuses backup formats 1 through 8 with an older-version message and writes nothing. There is no migration.

### Story arcs and chapters

- Every plan thread has hidden `turn` and `conclusion` text of at most 300 code points. The `turn` follows from the `secret` and changes what the thread means or what the player can do. The `conclusion` is a decisive situation with at least two outcomes the player chooses between. Plan, Replan, and chapter Replan prompts include an original worked example.
- Plan, Replan, and chapter Replan require every new or revised thread to state the player character's personal stake in its objective, drawn from the setup: something the player character wants, owes, fears, or lost. The objective is player-safe. No stored field, schema, or save version changes.
- An invalid main thread fails the opening through Retry. Invalid side threads drop. Code never invents arc text. The Story pitch has no arc text.
- Each thread has code-owned `stage` (`open`, `turned`, `finale`), `stageAct`, `lastPushAct`, and `conclusionDeliveredAct`. The main stage clock is time-driven: the `turn` beat is due at 12 acts since the stage started, the `conclusion` beat at 10 acts after the turn, and the closing direction at 8 acts after the conclusion. Thresholds live in Rules. Plan state adds `closingOpportunities` and `mainConclusionDue`.
- One direction per eligible turn: pressure trigger, closing direction, world resolution, main beat, then ordinary push. `Turn.direction` records `world_resolves` with its thread id. Check offers, Rolls, Back off, corrections, and pressure-move turns are not eligible fresh-act opportunities. A main beat rides the main push and sets the stage, stage clock, zero pushes, and last push act. Ordinary pushes pick never-pushed threads first, then the oldest last push, then plan order.
- A cold main resets its pushes to zero with no Replan and no beat. Cold Replan excludes the main thread. Replan keeps the main at index 0; its title, secret, turn, and conclusion are locked. An omitted in-play side is restored with a GM notice.
- Early Records `closedThreads` closes of the main thread do not end the story. At the open stage the close is ignored with a GM notice. At the turned stage the close is ignored with a GM notice, and the conclusion becomes due on the next main push without exposing it in hidden plan lines. At the finale stage the close applies as usual.
- The safety net sends one closing direction, then gives the player two eligible fresh-act opportunities. A Records close at the finale during those opportunities closes as the player's decision. If the main stays live, the next eligible fresh act sends one `world_resolves` direction with the hidden conclusion. Other people or forces make the decision without the player character, and the prose shows the consequence. Code closes the main even when Records fails. A pending check still defers the chapter end until Roll or Back off. The old automatic close on the next action is removed.
- All linked quests terminal close a thread only when the parent stage was `finale`. Code closure and chapter end still run when Records fails.
- Main closure sets `mainVacant`, captures the closing main, and defers the chapter end when a check is pending. The chapter end increments `chapter`, resolves active or triggered pressures, drops a pending move with a notice, closes clue facts linked to the closed main, records the chapter card, and writes a best-effort save point named `Chapter N`. The save point is idempotent by turn ID and is skipped with a visible notice at the save-point cap or on a write conflict.
- A chapter card in the turn flow shows **Chapter N complete** and up to four public recaps from the chapter's first, turn, conclusion, and closing acts. No thread titles appear. History marks chapter ends.
- The next fresh act while `mainVacant` runs one chapter Replan with the closing turn prose and recap and the NPCs present in the chapter. Its system rule requires the new main to be a different problem that grows from the consequence of the last decision, not the open decision of the closing scene. It selects a new main, may reuse an in-play side at `open`, revises or drops sides, and adds one new pressure. Missing pressure leaves no new pressure with a notice. On failure, code promotes the most recently pushed side; with no side, the chapter retries after the normal gap. Resolved pressures stay for history at most 12 in total.
- A regenerated act copies the target's chapter Replan application and makes no new Replan call. Direction selection, closing opportunities, and conclusion-due state stay deterministic. Regenerating the closing act recomputes closure as usual.
- Records lists the main thread (marked `(finale)` at that stage) and in-play threads, plus the line: Put a thread in closedThreads only when its decision is made in this turn's prose.
- The Narrator system text stays at 5,000 characters and the Records system text stays below 4,000 characters. New direction instructions go in per-turn user messages. Undelivered arc text never reaches the Narrator, Records, Decision, Ideas, or normal views. GM views, History GM notes, raw output, and backups include it.
- Decision no longer receives triggered or resolved pressures as linkable records.
- Opening Plan, Replan, and chapter Replan calls have a dedicated 16,384-token output allowance so reasoning models can finish the larger arc JSON. Narrator, Decision, and Records keep the 8,192-token cap. The Plan-family prompt character budget reserves the same per-call allowance so prompt fitting and host context fitting agree.
- Normal Turn views include the chapter card and chapter end number. GM views include plan stage, arc text, direction (including `world_resolves`), closing opportunities, conclusion-due state, chapter-pending fields, and the chapter Replan copy. History GM notes show direction, chapter and stage fields, and thread arcs.

### Versions and backups

- Package version is 0.3.0-beta.5.
- Save version 9 is shared by Campaign, Progress, Turn, world snapshot, rules, check rules, and backup format 9 only.
- Backup format 9 includes chapter end, chapter card, chapter Replan copy, closing opportunities, conclusion-due state, the `world_resolves` direction, and Progress chapter markers. Import checks chapter state consistency.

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
- The Narrator STORY PLAN shows only the main thread, threads already in play, and the currently pushed thread. A side thread unlocks when the main thread is in play and at least 5 acts have passed, or when the main thread is cold. Records still receives only the main thread label and in-play side thread labels.
- The Narrator opening instructions now ask for a real first scene for a reader who knows nothing. The scene establishes the place, the player character, and why the player character is there before any hook. It gives one sign of the main hook and no player-character dialogue or decision that the player did not declare. An opening is 150 to 300 words. Ordinary turn length does not change.
- The new-person limit counts each foreground person who speaks or acts, named or unnamed. Background crowds stay unnamed and brief. The limit applies to the opening and to ordinary turns.

### Setup

- Campaign setup has a **Records model (optional)** picker again. The default is **Same as Narrator**. The selection saves with the campaign through create or PATCH. Pitch and Plan calls stay on the Narrator connection. Records and Check decision calls use the Records connection.

## 0.3.0-beta.2

This beta release adds campaign direction, a shared guided and manual setup flow with a Story pitch, bounded prompt sizes, scene facts, and stronger Records handling.

**Save compatibility:** Tavola 0.3.0-beta.2 uses new document versions and backup format 4. It does not support 0.3.0-beta campaigns, Progress, or Turns. They appear as **Made with an older Tavola. Not supported.** and you can remove them. Tavola refuses format 3 backups with an older-version message and writes nothing. There is no migration. Keep 0.3.0-beta if you need those campaigns or backups.

### Story direction

- The opening runs one **Plan** call on the Narrator Connection before the Narrator. It makes one hidden hook, one opening situation, one to three live threads, and zero or one active world pressure with four escalating moves. Code owns thread and pressure IDs, the pressure clock, and cadence.
- A **Story pitch** previews the start, visible hook, intended experience, and two or three directions before turn 1. The Campaign field `openingPlan` is labelled **Story pitch**, holds at most 2000 code points, and is saved with the campaign. It locks after the opening commits.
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
