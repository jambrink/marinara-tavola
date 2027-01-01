// r20 play-shell stylesheet, scoped entirely to Tavola's shadow root. All
// selectors live under .tavola-play-host or .play-ui so History, Setup,
// Campaigns, and the host page keep their own rules. Variables are set inline
// on .play-ui from the neutral hour-tone derivation (no global @property).

export const PLAY_STYLES = `
  .tavola .play-shell-root { display: block; min-width: 0; }

  .tavola.tavola-play-host {
    padding: 0;
    max-width: none;
    display: block;
    gap: 0;
    background: var(--bg, transparent);
  }
  .play-ui {
    --bg: #101815;
    --panel: #15201c;
    --raised: #1c2924;
    --raise-2: #1c2924;
    --ink: #ece6d9;
    --prose: #ece6d9;
    --speech: #f2dca8;
    --say: #dbb47a;
    --muted: #a8b3ad;
    --faint: #8f9c95;
    --line: rgba(218, 229, 218, .14);
    --line-strong: rgba(218, 229, 218, .28);
    --amber: #dbb47a;
    --amber-bright: #e8c48d;
    --amber-dark: #8d6d42;
    --on-amber: #1a140c;
    --sage: #b7cdbd;
    --miss: #d7a18d;
    --spk1: #fab9b6;
    --spk2: #9ed9d9;
    --spk3: #d7c1f2;
    --wash-a: transparent;
    --wash-b: transparent;
    --wash-x1: 50%;
    --wash-y1: 0%;
    --wash-w1: 96%;
    --wash-h1: 76%;
    --wash-x2: 50%;
    --wash-y2: 100%;
    --serif: Georgia, "Times New Roman", serif;
    --sans: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    --r: 4px;
    --rail-w: 186px;
    --gutter: 40px;
    --prose-w: 41rem;
    --notes-w: 14rem;
    --border: var(--line-strong);
    --background: var(--bg);
    --secondary: var(--raised);
    --primary: var(--amber);
    --primary-foreground: var(--on-amber);
    --muted-foreground: var(--muted);
    --destructive: var(--miss);

    position: relative;
    color: var(--ink);
    font-family: var(--sans);
    font-size: 0.9412rem;
    line-height: 1.5;
    background: var(--bg);
    color-scheme: dark;
  }
  .play-ui[data-mode="light"] { color-scheme: light; }
  .play-ui *, .play-ui *::before, .play-ui *::after { box-sizing: border-box; }
  .play-ui button, .play-ui textarea, .play-ui input, .play-ui select, .play-ui summary { font-family: var(--sans); }
  .play-ui button { cursor: pointer; }
  .play-ui button:disabled { cursor: not-allowed; }
  .play-ui [hidden] { display: none !important; }
  .play-ui [inert] { pointer-events: none; }
  .play-ui button:focus-visible,
  .play-ui input:focus-visible,
  .play-ui textarea:focus-visible,
  .play-ui select:focus-visible,
  .play-ui summary:focus-visible,
  .play-ui a:focus-visible,
  .play-ui [tabindex]:focus-visible {
    outline: 2px solid var(--amber);
    outline-offset: 2px;
  }
  .play-ui .sr-only {
    position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
    overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
  }
  .play-ui .skip-link {
    position: fixed; left: 10px; top: -80px; z-index: 200;
    background: var(--amber); color: var(--on-amber); padding: 8px 14px; border-radius: var(--r);
    font-weight: 650; font-size: 0.7647rem; text-decoration: none;
  }
  .play-ui .skip-link:focus { top: 8px; }

  .play-ui .play-ui-layout {
    position: relative;
    display: flex;
    flex-direction: column;
    min-height: 0;
    width: 100%;
    max-width: 100%;
    overflow: hidden;
    isolation: isolate;
  }
  .play-ui .bgwrap {
    position: absolute; inset: 0; z-index: -1; overflow: hidden; pointer-events: none;
    background: var(--bg);
  }
  .play-ui .bg-layer {
    position: absolute; inset: 0; opacity: 0; pointer-events: none;
    background-position: center; background-size: cover; background-repeat: no-repeat;
    transition: opacity 1.4s ease;
  }
  .play-ui.reduce-motion .bg-layer { transition: none; }
  .play-ui .bg-veil {
    position: absolute; inset: 0;
    background:
      radial-gradient(var(--wash-w1) var(--wash-h1) at var(--wash-x1) var(--wash-y1), var(--wash-a), transparent 64%),
      radial-gradient(var(--wash-w2) var(--wash-h2) at var(--wash-x2) var(--wash-y2), var(--wash-b), transparent 70%);
  }
  .play-ui .quiet-scrim {
    position: absolute; inset: 0; z-index: 30; pointer-events: none;
    background: color-mix(in srgb, var(--bg) 55%, transparent);
    opacity: 0; transition: opacity .3s ease;
  }
  .play-ui .play-stage-wrap.quiet-table .quiet-scrim { opacity: 1; }

  /* Masthead */
  .play-ui .masthead {
    flex: 0 0 auto;
    min-height: 50px;
    padding: 0 18px;
    display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: 12px;
    background: color-mix(in srgb, var(--bg) 72%, transparent);
    border-bottom: 1px solid var(--line);
    position: relative; z-index: 6;
  }
  .play-ui .brand { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .play-ui .brand svg { width: 22px; height: 26px; color: var(--amber); flex: 0 0 auto; }
  .play-ui .brand-name {
    margin: 0; font-family: var(--sans); font-size: 0.6471rem; line-height: 1; letter-spacing: .24em;
    text-transform: uppercase; font-weight: 650; color: var(--ink);
  }
  .play-ui button.campaign-btn {
    background: none; border: 0; padding: 4px 10px; text-align: center; min-width: 0; max-width: 480px;
    border-radius: var(--r); color: inherit; min-height: 38px;
  }
  .play-ui button.campaign-btn:hover { background: color-mix(in srgb, var(--raised) 70%, transparent); }
  .play-ui .campaign-btn strong {
    display: block; font: 400 0.8824rem/1.2 var(--serif); color: var(--ink);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 420px;
  }
  .play-ui .campaign-btn .mast-sub {
    display: flex; align-items: baseline; margin-top: 2px; color: var(--muted); font-size: 0.6176rem; letter-spacing: .06em;
    white-space: nowrap; overflow: hidden; max-width: min(420px, 100%);
  }
  .play-ui .campaign-btn span.mast-campaign { flex: 0 0 auto; }
  .play-ui .campaign-btn span.mast-time { flex: 1 1 auto; min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; }
  .play-ui .campaign-btn span.mast-campaign { display: inline; margin: 0; font-size: inherit; color: inherit; letter-spacing: inherit; }
  .play-ui .campaign-btn span.mast-time { display: inline-block; margin: 0; font-size: inherit; color: inherit; letter-spacing: inherit; vertical-align: bottom; }
  .play-ui .campaign-heading-static { justify-self: center; min-width: 0; font: 400 0.8824rem/1.2 var(--serif); color: var(--ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .play-ui .mast-actions { justify-self: end; display: flex; align-items: center; gap: 6px; }
  .play-ui button.mast-btn {
    background: color-mix(in srgb, var(--raised) 70%, transparent); border: 1px solid transparent; border-radius: var(--r);
    color: var(--muted); min-height: 34px; min-width: 0; padding: 0 10px; font-size: 0.7059rem; font-weight: 600;
  }
  .play-ui button.mast-btn:hover { color: var(--ink); border-color: var(--line-strong); }
  .play-ui button.mast-btn.dock-collapse { min-height: 28px; padding: 0 8px; }
  .play-ui .mast-status { font-size: 0.6765rem; color: var(--muted); }

  /* Menu drawer rows and subview panel (replaces the old campaign tab bar) */
  .play-ui .menu-list { list-style: none; margin: 8px 0 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
  .play-ui .menu-row {
    display: block; width: 100%; text-align: left; background: none; border: 0; border-radius: 4px;
    padding: 10px 12px; min-height: 2.75rem; color: var(--ink); font: 600 0.8rem/1.3 var(--sans);
  }
  .play-ui .menu-row:hover { background: var(--raised); }
  .play-ui .recovery-menu { padding: 8px 0; }
  .play-ui .recovery-menu .menu-list { max-width: 320px; }

  /* Subview panel header with Back to the story */
  .play-ui .subview-head {
    display: flex; align-items: center; gap: 14px; flex-wrap: wrap;
    margin: 0 0 14px; padding: 0 0 12px; border-bottom: 1px solid var(--line-strong);
  }
  .play-ui .subview-title { margin: 0; font: 400 1.2941rem/1.2 var(--serif); color: var(--ink); }

  /* Records inner section switch */
  .play-ui .records-switch { display: flex; flex-wrap: wrap; gap: 2px; margin: 0 0 14px; }
  .play-ui .records-switch-btn {
    min-height: 32px; min-width: 0; padding: 4px 12px; border-radius: 4px;
    border: 1px solid transparent; background: none; color: var(--muted);
    font: 600 0.7059rem/1.2 var(--sans); white-space: normal;
  }
  .play-ui .records-switch-btn:hover { color: var(--ink); background: var(--raised); }
  .play-ui .records-switch-btn[aria-pressed="true"] {
    color: var(--amber-bright); background: color-mix(in srgb, var(--amber) 10%, transparent);
    border-color: color-mix(in srgb, var(--amber) 40%, transparent); box-shadow: none;
  }

  /* Fact rows with a point-of-use Correct action */
  .play-ui .fact-row-with-action { display: flex; align-items: flex-start; gap: 8px; flex-wrap: wrap; }
  .play-ui .fact-row-with-action > span { flex: 1 1 auto; min-width: 0; }

  /* Correction drawer form */
  .play-ui .correction-drawer-form .tavola-form { margin-top: 4px; }

  /* Play stage */
  .play-ui .play-stage-wrap {
    position: relative; flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column;
  }
  .play-ui .main { flex: 1 1 auto; min-height: 0; display: flex; position: relative; }
  .play-ui .recap {
    flex: 0 0 var(--rail-w); width: var(--rail-w); min-height: 0; overflow-y: auto; overflow-x: hidden;
    scrollbar-width: thin; padding: 18px 14px 56px 18px; scroll-padding-bottom: 56px; display: flex; flex-direction: column;
  }
  .play-ui .rail-title { margin: 0 0 4px; color: var(--faint); font: 650 0.5882rem/1.3 var(--sans); letter-spacing: .18em; text-transform: uppercase; }
  .play-ui .rail-story { margin: 12px 0 0; }
  .play-ui .rail-story-title { display: block; font: 400 1.1176rem/1.15 var(--serif); color: var(--ink); }
  .play-ui .rail-story-sub { display: block; margin: 3px 0 6px; color: var(--faint); font-size: 0.6176rem; }
  .play-ui .rail-chapters { list-style: none; margin: 0 0 4px; padding: 0; }
  .play-ui button.chap-btn {
    display: block; width: 100%; text-align: left; background: none; border: 0; border-radius: 3px;
    padding: 5px 4px; min-height: 32px; color: var(--muted); font-size: 0.7059rem; line-height: 1.35; min-width: 0;
  }
  .play-ui .chap-btn small { display: block; color: var(--faint); font-size: 0.5882rem; letter-spacing: .04em; }
  .play-ui .chap-btn:hover { color: var(--ink); background: color-mix(in srgb, var(--raised) 55%, transparent); }
  .play-ui button.chap-btn[aria-current="page"] { color: var(--ink); font-weight: 600; }
  .play-ui .chap-btn[aria-current="page"] small { color: var(--amber); }
  .play-ui .path { list-style: none; padding: 0; margin: 4px 0 8px 2px; position: relative; }
  .play-ui .path::before { content: ""; position: absolute; left: 4px; top: 10px; bottom: 14px; width: 1px; background: var(--line-strong); }
  .play-ui .path li { position: relative; margin: 0 0 3px; }
  .play-ui button.place-btn {
    display: block; width: 100%; text-align: left; background: none; border: 0;
    padding: 5px 4px 5px 20px; position: relative; color: var(--muted); font-size: 0.6765rem; line-height: 1.35;
    border-radius: 3px; min-height: 30px; min-width: 0; overflow-wrap: anywhere;
  }
  .play-ui .place-btn:hover { color: var(--ink); background: color-mix(in srgb, var(--raised) 60%, transparent); }
  .play-ui .place-btn::before { content: ""; position: absolute; left: 1px; top: 11px; width: 7px; height: 7px; border-radius: 50%; background: var(--bg); border: 1px solid var(--faint); }
  .play-ui .place-btn small { display: block; margin-top: 2px; color: var(--faint); font-size: 0.5882rem; }
  .play-ui button.place-btn[aria-current="true"] { color: var(--ink); font-weight: 600; }
  .play-ui .place-btn[aria-current="true"]::before { background: var(--amber); border-color: var(--amber); }
  .play-ui .rail-hidden-note, .play-ui .recap-note { margin: 12px 0 0; color: var(--faint); font-size: 0.6471rem; line-height: 1.5; }
  .play-ui .rail-due-note { color: var(--muted); border-top: 1px solid var(--line); padding-top: 8px; }

  .play-ui .stage { position: relative; flex: 1 1 auto; min-width: 0; min-height: 0; display: flex; flex-direction: column; }
  .play-ui .scroll {
    flex: 1 1 auto; min-height: 0; overflow-y: auto; overflow-x: hidden;
    scrollbar-width: thin; scrollbar-color: var(--line-strong) transparent; scroll-padding-top: 20px; scroll-padding-bottom: 56px;
  }
  .play-ui .scroll:focus { outline-offset: -3px; }
  .play-ui .stream { padding: 16px var(--gutter) 48px; padding-right: calc(var(--gutter) + var(--notes-w)); }
  .play-ui .stream-note { max-width: var(--prose-w); margin: 20px auto; color: var(--muted); font-size: 0.8235rem; }
  .play-ui .stream-error { max-width: var(--prose-w); margin: 20px auto; display: grid; gap: 10px; color: var(--miss); }
  .play-ui .load-earlier-row { max-width: var(--prose-w); margin: 8px auto 22px; display: flex; justify-content: center; }

  /* Scene heading: stored location and hour, neutral paint-off rule */
  .play-ui .scene-head {
    max-width: var(--prose-w); margin: 38px auto 0; padding: 20px 0 0;
    border-top: 3px solid var(--amber-dark);
  }
  .play-ui .scene-head:first-child { margin-top: 4px; }
  .play-ui .scene-time { margin: 0 0 6px; color: var(--amber); font: 650 0.5882rem/1.3 var(--sans); letter-spacing: .18em; text-transform: uppercase; }
  .play-ui button.scene-time-link {
    background: none; border: 0; padding: 0; min-height: 0; min-width: 0; color: inherit; font: inherit; letter-spacing: inherit; text-transform: inherit; cursor: pointer;
  }
  .play-ui .scene-time-link:hover { text-decoration: underline dotted; }
  .play-ui .scene-title { margin: 0; font: 400 1.9rem/1.12 var(--serif); color: var(--ink); overflow-wrap: anywhere; }
  .play-ui .scene-loc { margin: 6px 0 0; color: var(--muted); font-size: 0.7059rem; line-height: 1.5; }

  /* Chapter page header and chapter end card */
  .play-ui .chapter-open { max-width: var(--prose-w); margin: 10px auto 34px; text-align: center; }
  .play-ui .chapter-kicker { margin: 0; color: var(--amber); font: 650 0.6176rem/1.3 var(--sans); letter-spacing: .2em; text-transform: uppercase; }
  .play-ui .chapter-name { margin: 10px 0 0; font: 400 2.2353rem/1.1 var(--serif); color: var(--ink); }
  .play-ui .chapter-new-story { margin: 8px 0 0; color: var(--muted); font: italic 0.8824rem/1.4 var(--serif); }
  .play-ui .chapter-close {
    max-width: var(--prose-w); margin: 30px auto 0; padding: 26px 0 20px; border-top: 1px solid var(--line-strong); text-align: center;
  }
  .play-ui .chapter-close .cc-kicker { margin: 0; color: var(--amber); font: 650 0.5882rem/1.4 var(--sans); letter-spacing: .16em; text-transform: uppercase; }
  .play-ui .chapter-close .cc-title { margin: 8px 0 14px; color: var(--ink); font: 400 1.6471rem/1.2 var(--serif); }
  .play-ui .cc-story-end { margin: 8px 0 4px; color: var(--amber); font: 650 0.6176rem/1.3 var(--sans); letter-spacing: .18em; text-transform: uppercase; }
  .play-ui .cc-story-continue { margin: 0 0 10px; color: var(--muted); font: italic 0.8824rem/1.5 var(--serif); }
  .play-ui .cc-choice { margin: 6px auto 12px; color: var(--prose); font: 400 0.9412rem/1.5 var(--serif); max-width: 36em; }
  .play-ui .chapter-recap-list { list-style: none; margin: 12px auto 0; padding: 0; max-width: 34em; text-align: left; display: grid; gap: 8px; }
  .play-ui .chapter-recap-list li { color: var(--muted); font: 0.8235rem/1.55 var(--serif); border-left: 2px solid var(--line-strong); padding-left: 12px; }

  /* Turns */
  .play-ui .turn {
    /* Keep the notes' 2rem margin and the stream gutter inside the scroller.
       Large host text can shrink the flexible side tracks. */
    display: grid; grid-template-columns: minmax(24px, 1fr) minmax(0, var(--prose-w)) minmax(max(24px, 2rem), 1fr);
    margin: 0 0 46px;
  }
  .play-ui .turn-main { grid-column: 2; min-width: 0; padding-top: 24px; border-top: 2px solid var(--line-strong); }
  .play-ui .scene-head + .turn .turn-main { margin-top: 30px; border-top-color: var(--line); }
  .play-ui .turn-meta {
    display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px 12px;
    margin-bottom: 14px; padding-bottom: 10px; border-bottom: 1px solid var(--line);
    color: var(--faint); font-size: 0.6176rem; letter-spacing: .14em; text-transform: uppercase;
  }
  .play-ui .turn-meta.is-roll { border-bottom: 0; padding-bottom: 0; margin-bottom: 6px; }
  .play-ui .turn-meta.is-roll .turn-label { color: var(--amber); }
  .play-ui .turn-label { display: inline-flex; align-items: center; gap: 8px; }
  .play-ui .turn-meta-right { display: inline-flex; align-items: center; gap: 6px; margin-left: auto; letter-spacing: .06em; text-transform: none; }
  .play-ui .turn-meta-sep { color: var(--faint); margin-right: 6px; letter-spacing: .06em; text-transform: none; }
  .play-ui button.then-link {
    background: none; border: 0; padding: 4px 0; min-height: 28px; min-width: 0; border-radius: 3px;
    color: var(--muted); font: inherit; letter-spacing: .03em; text-transform: none;
    text-decoration: underline dotted; text-decoration-color: var(--line-strong); text-underline-offset: 3px;
  }
  .play-ui .then-link:hover { color: var(--amber-bright); text-decoration-style: solid; text-decoration-color: var(--amber); }
  .play-ui button.ti-btn {
    display: inline-grid; place-items: center; width: 28px; height: 28px; min-height: 28px; min-width: 28px;
    padding: 0; border: 1px solid transparent; border-radius: 5px; background: none; color: var(--faint);
  }
  .play-ui .ti-btn svg { width: 13px; height: 13px; }
  .play-ui .ti-btn:hover { color: var(--ink); border-color: var(--line); background: var(--raised); }
  .play-ui button.ti-btn.ti-mark[aria-pressed="true"] { color: var(--amber); border-color: color-mix(in srgb, var(--amber) 35%, transparent); }
  .play-ui .ti-mark[aria-pressed="true"] svg { fill: currentColor; }
  .play-ui .turn-fork-wrap { display: inline-flex; align-items: baseline; }
  .play-ui button.turn-fork {
    background: none; border: 0; padding: 0; min-height: 0; min-width: 0; color: var(--faint);
    font: inherit; letter-spacing: inherit; text-transform: inherit;
    text-decoration: underline dotted; text-decoration-thickness: 1px; text-underline-offset: 3px;
  }
  .play-ui button.turn-fork:hover { color: var(--amber-bright); text-decoration-style: solid; }
  .play-ui .bookmark-error { margin: 6px 0 0; color: var(--miss); font: 0.7059rem/1.4 var(--sans); }

  .play-ui .say-line { margin: 0 0 16px; font: 400 1.12rem/1.5 var(--serif); color: var(--say); overflow-wrap: anywhere; }
  .play-ui .say-k { font: 650 0.5882rem/1 var(--sans); letter-spacing: .16em; text-transform: uppercase; color: var(--amber); margin-right: 6px; }
  .play-ui .say-text { font-style: italic; }
  .play-ui .say-line + .voice { margin-top: 0; }
  .play-ui .voice[data-sp="you"] .q { color: var(--say); }
  .play-ui .do-line { margin: 0 0 16px; font: 400 0.8235rem/1.6 var(--serif); color: var(--muted); overflow-wrap: anywhere; }
  .play-ui .do-k { font: 650 0.5882rem/1 var(--sans); letter-spacing: .16em; text-transform: uppercase; color: var(--faint); margin-right: 6px; }
  .play-ui .do-line .do-text {
    display: block; margin-top: 6px; padding: 2px 0 2px 14px; border-left: 2px solid var(--amber-dark);
    color: var(--say); font: 400 1.02em/1.6 var(--serif); overflow-wrap: anywhere;
  }
  .play-ui .do-line .roll-stamp { margin-left: 0; margin-top: 6px; }
  .play-ui .roll-stamp {
    display: inline-block; margin-left: 10px; padding: 1px 7px 2px; border: 1px solid color-mix(in srgb, var(--sage) 65%, transparent);
    border-radius: 3px; color: var(--sage); font: italic 600 0.7059rem/1.2 var(--serif); vertical-align: .18em; white-space: nowrap;
  }
  .play-ui .roll-stamp.is-miss { color: var(--miss); border-color: color-mix(in srgb, var(--miss) 65%, transparent); }

  .play-ui .prose { font: 400 1.12rem/1.74 var(--serif); color: var(--prose); min-width: 0; overflow-wrap: anywhere; }
  .play-ui .prose p { margin: 0 0 1.15em; }
  .play-ui .prose p:last-child { margin-bottom: 0; }
  .play-ui .tavola-story { font: inherit; color: inherit; }
  .play-ui .q { color: var(--speech); }
  .play-ui .tavola-speaker-choices { font-family: var(--sans); }

  /* Book-style speaker prose (UX items 7 and 8). The quote words are a silent
     correction link: prose-inheriting appearance, pointer cursor only, with a
     keyboard focus ring. No underline, colour change, or icon. */
  .play-ui .speaker-quote-link {
    cursor: pointer; border-radius: 2px;
  }
  .play-ui .speaker-quote-link:focus-visible {
    outline: 2px solid var(--amber); outline-offset: 2px;
  }
  .play-ui .voice > .speaker .speaker-name {
    color: inherit; font: inherit; letter-spacing: inherit; text-transform: inherit;
  }
  .play-ui .voice > .speaker button.speaker-name {
    display: inline; margin: 0; padding: 0; border: 0; background: none;
    color: inherit; font: inherit; letter-spacing: inherit; text-transform: inherit;
    cursor: pointer; border-radius: 2px; min-height: 0; min-width: 0;
  }
  .play-ui .voice > .speaker button.speaker-name:hover { color: var(--amber-bright); }
  .play-ui .voice > .speaker button.speaker-name:focus-visible {
    outline: 2px solid var(--amber); outline-offset: 2px;
  }
  .play-ui .voice > .speaker .speaker-sep { color: var(--faint); }
  .play-ui button.voice-face {
    padding: 0; border: 1px solid var(--line-strong); background: var(--raise-2);
    cursor: zoom-in;
  }
  .play-ui button.voice-face:focus-visible { outline: 2px solid var(--amber); outline-offset: 3px; }

  .play-ui .presence-line {
    display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px;
    margin: 16px 0 20px; padding: 10px 0; border-top: 1px solid var(--line); border-bottom: 1px solid var(--line);
  }
  .play-ui .presence-label { color: var(--faint); font: 650 0.5882rem/1.3 var(--sans); letter-spacing: .18em; text-transform: uppercase; }
  .play-ui button.presence-chip, .play-ui .presence-chip.presence-static {
    display: inline-flex; align-items: center; gap: 8px; background: none; border: 1px solid var(--line-strong);
    border-radius: 6px; padding: 4px 10px; min-height: 32px; min-width: 0; color: var(--ink); font: 600 0.7353rem/1.2 var(--sans);
  }
  .play-ui button.presence-chip:hover { border-color: var(--amber-dark); background: var(--raised); }
  .play-ui .presence-static { border-color: var(--line); color: var(--muted); }

  /* Margin "In this scene" + first-seen notes: r20 sticky-within-turn pair.
     The outer grid item stretches with its turn while the inner block pins at
     22px from the scroller top and leaves with the turn bottom. Bottom padding
     and scroll-padding keep the last items reachable above the dock and fade. */
  .play-ui .turn-notes { grid-column: 3; justify-self: start; align-self: stretch; width: var(--notes-w); margin-left: 2rem; padding-top: 28px; font-family: var(--sans); }
  .play-ui .turn-notes-inner { position: sticky; top: 22px; }
  .play-ui .scene-note { margin: 0 0 18px; }
  .play-ui .scene-note-label { display: block; margin-bottom: 8px; color: var(--faint); font: 650 0.5294rem/1.3 var(--sans); letter-spacing: .16em; text-transform: uppercase; }
  .play-ui .scene-note-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
  .play-ui button.who-row {
    display: flex; align-items: center; gap: 10px; width: 100%; min-height: 30px; background: none; border: 0;
    padding: 3px 2px; border-radius: 4px; text-align: left; min-width: 0;
  }
  .play-ui .who-row .avatar { width: 60px; height: 60px; border-radius: 50%; }
  .play-ui .who-name { font: 400 0.8529rem/1.3 var(--serif); color: var(--ink); overflow-wrap: anywhere; }
  .play-ui .who-row:hover .who-name { color: var(--amber-bright); text-decoration: underline; text-underline-offset: 3px; }
  .play-ui .alone-note { margin: 0; color: var(--muted); font: italic 0.8235rem/1.4 var(--serif); }
  .play-ui .note { margin: 0 0 10px; padding-left: 10px; border-left: 1px solid var(--line-strong); }
  .play-ui .note-kicker { display: block; margin-bottom: 3px; color: var(--amber); font: 650 0.5294rem/1.3 var(--sans); letter-spacing: .14em; text-transform: uppercase; }
  .play-ui .note p { margin: 0; color: var(--prose); font: 0.7353rem/1.5 var(--serif); overflow-wrap: anywhere; }
  .play-ui .notes-fold { display: none; margin: 12px 0 0; }
  .play-ui .notes-fold summary { cursor: pointer; color: var(--muted); font-size: 0.7059rem; padding: 4px 0; }

  .play-ui .turn-recap-line { margin: 14px 0 0; color: var(--muted); font: italic 0.7941rem/1.55 var(--serif); overflow-wrap: anywhere; }
  .play-ui .turn-notice-list { list-style: none; margin: 14px 0 0; padding: 0; display: grid; gap: 8px; }
  .play-ui .turn-notice-item {
    padding: 10px 12px; border-left: 2px solid var(--amber-dark); background: color-mix(in srgb, var(--panel) 75%, transparent);
    color: var(--ink); font: 0.7647rem/1.5 var(--sans); overflow-wrap: anywhere;
  }
  .play-ui .records-failed-row { margin-top: 8px; }
  .play-ui .turn-notes-foot { margin-top: 12px; }
  .play-ui button.turn-notes-link {
    min-height: 30px; min-width: 0; padding: 2px 8px; background: none; border: 1px solid var(--line); border-radius: 5px;
    color: var(--faint); font: 600 0.6765rem/1.2 var(--sans);
  }
  .play-ui button.turn-notes-link:hover { color: var(--ink); border-color: var(--line-strong); }

  /* Buttons shared by shell controls */
  .play-ui .btn {
    min-height: 40px; min-width: 0; border-radius: 3px; padding: 0 16px; font: 650 0.7353rem/1.2 var(--sans); letter-spacing: .01em;
    border: 1px solid var(--line-strong); cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 8px;
    text-decoration: none; white-space: normal; text-align: center;
  }
  .play-ui .btn.primary { background: var(--amber); border-color: var(--amber); color: var(--on-amber); }
  .play-ui .btn.primary:hover:not(:disabled) { background: var(--amber-bright); border-color: var(--amber-bright); }
  .play-ui .btn.secondary { background: color-mix(in srgb, var(--panel) 85%, transparent); color: var(--ink); border-color: var(--line-strong); }
  .play-ui .btn.secondary:hover:not(:disabled) { border-color: var(--muted); }
  .play-ui .btn:disabled { opacity: .55; }
  .play-ui .btn.small-btn { min-height: 34px; padding: 0 11px; font-size: 0.7059rem; }

  /* Quiet table check */
  .play-ui .hinge-zone { max-width: 54rem; margin: 8px auto 24px; position: relative; z-index: 31; scroll-margin-top: 14px; }
  .play-ui .check-inline {
    position: relative; isolation: isolate; overflow: hidden;
    padding: 18px 22px 20px; border: 1px solid var(--amber-dark); border-top: 4px solid var(--amber);
    border-radius: var(--r); background: var(--panel); color: var(--ink);
    box-shadow: 0 16px 44px rgba(0, 0, 0, .22);
  }
  .play-ui .check-inline.arrive { animation: tavolaCheckOffer .3s cubic-bezier(.2,.8,.25,1) 1; }
  @keyframes tavolaCheckOffer { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
  .play-ui .check-kicker { margin: 0 0 6px; font: 650 0.6765rem/1.3 var(--sans); letter-spacing: .15em; text-transform: uppercase; color: var(--amber); }
  .play-ui .check-heading { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 6px 24px; margin: 0 0 10px; }
  .play-ui .check-title { margin: 0; color: var(--ink); font: 400 2.1rem/1.08 var(--serif); min-width: 0; overflow-wrap: anywhere; }
  .play-ui .check-odds { margin: 0; color: var(--sage); font: 600 0.8824rem/1.2 var(--sans); white-space: nowrap; }
  .play-ui .check-odds strong { font-size: 1.5294rem; line-height: 1; font-variant-numeric: tabular-nums; }
  .play-ui .check-stake { margin: 0 0 12px; max-width: 42ch; font: 400 1.2rem/1.38 var(--serif); color: var(--ink); overflow-wrap: anywhere; }
  .play-ui .check-rule {
    display: flex; flex-wrap: wrap; gap: 6px 16px; margin: 0 0 8px; padding: 9px 0;
    border-top: 1px solid var(--line-strong); border-bottom: 1px solid var(--line);
    color: var(--prose); font: 600 0.8235rem/1.45 var(--sans); font-variant-numeric: tabular-nums;
  }
  .play-ui .check-rule span + span::before { content: "·"; color: var(--faint); margin-right: 16px; }
  .play-ui .check-rule .check-strength { color: var(--amber-bright); }
  .play-ui .check-edge-line { margin: 0 0 6px; color: var(--amber-bright); font: 0.7353rem/1.45 var(--sans); overflow-wrap: anywhere; }
  .play-ui .check-natural-note { margin: 0 0 12px; color: var(--faint); font: 0.7059rem/1.45 var(--sans); overflow-wrap: anywhere; }
  .play-ui .backoff-cost { margin: 0 0 12px; color: var(--muted); font: 0.7647rem/1.5 var(--sans); max-width: 68ch; overflow-wrap: anywhere; }
  .play-ui .backoff-cost.is-forced { color: var(--ink); }
  .play-ui .check-roll-hint { margin: -4px 0 12px; color: var(--muted); font: 0.7353rem/1.45 var(--sans); overflow-wrap: anywhere; }
  .play-ui .check-actions-row { display: grid; grid-template-columns: minmax(120px, .65fr) minmax(220px, 1.35fr); align-items: stretch; gap: 14px; }
  .play-ui .check-actions-row.is-forced { display: flex; align-items: stretch; justify-content: flex-end; }
  .play-ui .check-actions-row.is-forced .roll-cta { flex: 0 1 19rem; width: 19rem; max-width: 100%; }
  .play-ui .check-actions-row > .btn { min-height: 58px; font-size: 0.8824rem; }
  .play-ui .roll-cta { display: grid; grid-template-columns: 56px minmax(0, 1fr); gap: 12px; align-items: center; }
  .play-ui .die-box { width: 54px; height: 60px; color: var(--amber-bright); }
  .play-ui .die-box svg, .play-ui .die-mini svg, .play-ui .die-tiny svg, .play-ui .rolling-die-svg svg { width: 100%; height: 100%; display: block; overflow: visible; }
  .play-ui .roll-cta .btn { width: 100%; min-height: 58px; font-size: 1rem; }
  .play-ui .roll-btn { flex-direction: column; gap: 4px; }
  .play-ui .roll-btn small { font: 600 0.6471rem/1.2 var(--sans); opacity: .82; }
  .play-ui .check-disabled-reason { margin: 10px 0 0; color: var(--muted); font-size: 0.7059rem; }
  .play-ui .rolling-block { display: grid; grid-template-columns: 110px minmax(0, 1fr) auto; align-items: center; gap: 16px; padding-top: 6px; }
  .play-ui .rolling-die-svg { width: 104px; height: 114px; display: block; animation: tavolaDieCast .6s ease-out 1; }
  .play-ui .rolling-copy { min-width: 0; }
  .play-ui .rolling-copy .status-phase { margin: 0 0 6px; font-size: 1.2941rem; color: var(--ink); }
  .play-ui .job-roll-line { margin: 0 0 8px; color: var(--sage); font: 600 0.7647rem/1.45 var(--sans); overflow-wrap: anywhere; }
  .play-ui .status-time-line { margin: 0 0 6px; color: var(--muted); font-size: 0.7353rem; }
  @keyframes tavolaDieCast { from { transform: rotate(-10deg) scale(.9); } to { transform: none; } }

  /* Stored roll presentations: every band its own look */
  .play-ui .roll-line {
    display: grid; grid-template-columns: 82px minmax(0, 1fr); align-items: center; gap: 18px;
    margin: 4px 0 22px; padding: 18px 0; border-top: 3px solid var(--sage); border-bottom: 1px solid var(--sage);
  }
  .play-ui .roll-line .die-mini { width: 76px; height: 84px; display: block; color: var(--sage); }
  .play-ui .roll-result-copy { min-width: 0; }
  .play-ui .roll-result-title { margin: 0 0 5px; color: var(--sage); font: 400 2.1176rem/1.08 var(--serif); }
  .play-ui .roll-strength-line { margin: 0 0 5px; color: var(--amber); font: 650 0.7059rem/1.3 var(--sans); letter-spacing: .1em; text-transform: uppercase; }
  .play-ui .roll-line.is-critmiss .roll-strength-line { color: var(--miss); }
  .play-ui .roll-line-text { margin: 0; color: var(--prose); font: 500 0.8824rem/1.5 var(--sans); overflow-wrap: anywhere; }
  .play-ui .roll-facts { margin: 8px 0 0; color: var(--muted); font: 0.7059rem/1.4 var(--sans); font-variant-numeric: tabular-nums; }
  .play-ui .roll-fact-k { color: var(--faint); text-transform: uppercase; font-size: 0.5882rem; letter-spacing: .1em; }
  .play-ui .roll-line.is-crit { border-top-width: 5px; }
  .play-ui .roll-line.is-crit .roll-result-title { color: var(--amber); }
  .play-ui .roll-line.is-crit .die-mini { filter: drop-shadow(0 0 12px color-mix(in srgb, var(--amber) 50%, transparent)); }
  .play-ui .roll-line.is-miss {
    border-top-color: var(--miss); border-bottom-color: color-mix(in srgb, var(--miss) 60%, transparent);
  }
  .play-ui .roll-line.is-miss .roll-result-title { color: var(--miss); }
  .play-ui .roll-line.is-miss .die-mini { color: var(--muted); filter: grayscale(.85) brightness(.8); }
  .play-ui .roll-line.is-critmiss { border-top-width: 5px; border-bottom-width: 2px; }
  .play-ui .roll-line.is-critmiss .roll-result-title { font-style: italic; }

  .play-ui .roll-instant {
    display: flex; align-items: center; gap: 9px; margin: -4px 0 16px;
    font: 500 0.7647rem/1.45 var(--sans); color: var(--muted); font-variant-numeric: tabular-nums; flex-wrap: wrap;
  }
  .play-ui .roll-instant .die-tiny { width: 26px; height: 28px; flex: 0 0 26px; display: block; color: var(--sage); }
  .play-ui .roll-instant.is-miss .roll-instant-line { color: var(--miss); }
  .play-ui .roll-instant.is-crit .roll-instant-line { color: var(--amber); }
  .play-ui .roll-instant-line { overflow-wrap: anywhere; }

  .play-ui .backoff-note { padding: 14px 0; margin-bottom: 18px; border-top: 1px solid var(--line-strong); border-bottom: 1px solid var(--line); }
  .play-ui .backoff-k { font: 650 0.6176rem/1.3 var(--sans); letter-spacing: .16em; text-transform: uppercase; color: var(--amber); display: block; margin-bottom: 6px; }
  .play-ui .backoff-note p { margin: 0; font: 400 0.9412rem/1.6 var(--serif); color: var(--prose); }
  .play-ui .backoff-sub { margin-top: 6px !important; font: 0.7059rem/1.4 var(--sans) !important; color: var(--faint) !important; }

  .play-ui .status-block { padding: 16px 0; border-top: 1px solid var(--line-strong); border-bottom: 1px solid var(--line); margin: 0 0 20px; }
  .play-ui .pending-turn { max-width: var(--prose-w); margin: 0 auto 24px; }
  .play-ui .status-phase { margin: 0; font: 600 0.8235rem/1.3 var(--sans); color: var(--ink); }
  .play-ui .status-hint { margin: 8px 0 0; color: var(--muted); font-size: 0.7353rem; line-height: 1.5; overflow-wrap: anywhere; }
  .play-ui .fail-actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 12px; }
  .play-ui .no-connection-block { max-width: var(--prose-w); margin-left: auto; margin-right: auto; }

  /* Slim check bar */
  .play-ui .slim-check-bar {
    flex: 0 0 auto; position: relative; z-index: 32;
    background: var(--panel); border-top: 2px solid var(--amber);
    padding: 10px 24px; display: flex; align-items: center; justify-content: space-between; gap: 12px;
    box-shadow: 0 -10px 24px rgba(0, 0, 0, .18);
  }
  .play-ui .slim-check-text { font-size: 0.7353rem; color: var(--muted); min-width: 0; line-height: 1.4; }
  .play-ui .slim-check-text strong { color: var(--amber-bright); font-weight: 600; margin-right: 8px; font-size: 0.7941rem; }
  .play-ui .slim-check-actions { display: flex; flex: 0 0 auto; gap: 8px; flex-wrap: wrap; }
  .play-ui .slim-check-actions .btn { min-height: 40px; padding: 0 14px; font-size: 0.7647rem; }
  .play-ui .slim-check-bar.is-compact .slim-check-text { display: none; }
  .play-ui .slim-check-bar.is-compact { justify-content: flex-end; }

  /* Action bar dock: r20 30px top fade above the bar box (no border, no shadow).
     The fade sits in ::before above dock.top so the story scroller still ends
     flush at dock.top and never slides under the bar. */
  .play-ui .dock {
    flex: 0 0 auto; position: relative; z-index: 4;
    display: flex; flex-direction: column;
    margin-top: 0;
    background: color-mix(in srgb, var(--bg) 95%, transparent);
    border-top: 0; box-shadow: none; max-height: 76%; overflow: visible;
  }
  .play-ui .dock::before {
    content: ""; position: absolute; left: 0; right: 0; top: -30px; height: 30px;
    background: linear-gradient(180deg, color-mix(in srgb, var(--bg) 0%, transparent) 0, color-mix(in srgb, var(--bg) 95%, transparent) 30px);
    pointer-events: none;
  }
  .play-ui .dock-inner { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; overflow: hidden; padding: 4px var(--gutter) 8px; }
  .play-ui .dock.chapter-closed .now-line,
  .play-ui .dock.chapter-closed form#tavola-action-form,
  .play-ui .dock.chapter-closed .play-notes-slot,
  .play-ui .dock.chapter-closed .dock-strip { display: none !important; }
  .play-ui .dock-strip { display: none; flex: 0 0 auto; align-items: center; gap: 8px; }
  .play-ui button.strip-write {
    flex: 1 1 auto; min-width: 0; display: flex; align-items: center; justify-content: space-between; gap: 10px;
    min-height: 44px; padding: 0 6px 0 12px; border: 1px solid var(--line-strong); border-left: 2px solid var(--amber-dark);
    border-radius: 4px; background: color-mix(in srgb, var(--panel) 80%, transparent); text-align: left;
  }
  .play-ui .strip-where { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); font-size: 0.7647rem; }
  .play-ui .strip-cta { flex: 0 0 auto; padding: 6px 12px; border-radius: 4px; background: var(--amber); color: var(--on-amber); font: 650 0.7353rem var(--sans); }
  .play-ui .composer-region { flex: 1 1 auto; min-height: 0; overflow-y: auto; overflow-x: hidden; scrollbar-width: thin; max-width: var(--prose-w); width: 100%; margin: 0 auto; }
  .play-ui .now-line { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 4px; min-width: 0; flex-wrap: wrap; }
  .play-ui button.line-chip {
    display: flex; align-items: center; gap: 6px; flex: 0 0 auto; min-width: 0; max-width: 11rem;
    background: none; border: 1px solid transparent; border-radius: var(--r);
    padding: 3px 8px; min-height: 32px; color: var(--muted); font: 600 0.7059rem/1.25 var(--sans);
  }
  .play-ui button.line-chip:hover { border-color: var(--line-strong); color: var(--ink); }
  .play-ui .line-chip-glyph { width: 14px; height: 14px; flex: 0 0 auto; color: var(--faint); }
  .play-ui .line-chip-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .play-ui button.line-chip:not(.is-main) { border-color: var(--line-strong); color: var(--ink); }
  .play-ui button.line-chip:not(.is-main) .line-chip-glyph { color: var(--amber); }
  .play-ui button.hn {
    display: flex; align-items: center; gap: 8px; min-width: 0; max-width: 100%; flex: 1 1 0;
    background: none; border: 1px solid transparent; border-radius: var(--r); padding: 3px 8px;
    text-align: left; color: var(--muted); min-height: 34px;
  }
  .play-ui .hn:hover { border-color: var(--line-strong); color: var(--ink); }
  .play-ui .hn-txt { display: flex; align-items: baseline; min-width: 0; max-width: 100%; font: 0.7353rem/1.3 var(--sans); white-space: nowrap; overflow: hidden; }
  .play-ui .hn-txt b { flex: 0 0 auto; }
  .play-ui .hn-where { flex: 1 1 auto; min-width: 0; display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .play-ui .hn-names { flex: 0 1 auto; min-width: 0; display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .play-ui .hn-txt b { font-weight: 650; color: var(--ink); margin-right: 6px; }
  .play-ui .hn-open { flex: 0 0 auto; font: 600 0.6765rem/1 var(--sans); color: var(--amber-bright); margin-left: 6px; }
  .play-ui .compose-right { flex: 0 0 auto; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; max-width: 100%; justify-content: flex-end; }
  .play-ui .intent-switch { display: flex; padding: 2px; border: 1px solid var(--line-strong); border-radius: 5px; background: color-mix(in srgb, var(--panel) 80%, transparent); }
  .play-ui .intent-option {
    display: inline-flex; align-items: center; gap: 6px; min-height: 28px; padding: 2px 10px; border-radius: 3px;
    color: var(--muted); font: 600 0.7059rem/1 var(--sans); cursor: pointer;
  }
  .play-ui .intent-option input[type="radio"] { width: 14px; height: 14px; min-height: 0; margin: 0; accent-color: var(--amber); }
  .play-ui .intent-option.is-active { background: var(--raised); color: var(--ink); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--amber) 30%, transparent); }
  .play-ui .intent-option:has(input:disabled) { opacity: .6; cursor: not-allowed; }

  /* Ideas button sits inline in the Here & Now row inside .compose-right next to
     Say/Do (r20 placement). The open panel renders in normal flow above the
     composer input inside the form. */
  .play-ui .ideas-box { margin: 0; border: 0; }
  .play-ui summary.ideas-summary {
    display: inline-flex; align-items: center; justify-content: center; width: auto; min-height: 32px; padding: 0 11px;
    border: 1px solid var(--line); border-radius: 4px; background: none; color: var(--muted); font: 600 0.6765rem/1 var(--sans); cursor: pointer; list-style: none;
  }
  .play-ui .ideas-summary::-webkit-details-marker { display: none; }
  .play-ui .ideas-summary:hover { border-color: var(--amber-dark); color: var(--ink); }
  .play-ui .ideas-box[open] .ideas-summary { color: var(--amber-bright); border-color: var(--amber-dark); background: color-mix(in srgb, var(--amber) 6%, transparent); }
  .play-ui .ideas-panel { margin: 0 0 8px; padding: 0; border: 0; }
  .play-ui .ideas-head { margin: 0 0 4px; font: 0.6471rem/1.5 var(--sans); color: var(--faint); }
  .play-ui .ideas-list { list-style: none; margin: 0; padding: 0; max-height: 178px; overflow-y: auto; overflow-x: hidden; }
  .play-ui .ideas-list li { border-bottom: 1px solid var(--line); }
  .play-ui .ideas-list li:last-child { border-bottom: 0; }
  .play-ui button.idea-btn {
    display: grid; grid-template-columns: 2rem minmax(0, 1fr); align-items: baseline; gap: 6px 10px; width: 100%; text-align: left;
    background: none; border: 0; padding: 8px 4px; min-height: 40px; color: var(--prose); font: 0.8824rem/1.45 var(--serif);
  }
  .play-ui button.idea-btn:hover { background: color-mix(in srgb, var(--amber) 8%, transparent); color: var(--ink); }
  .play-ui .idea-kind { font: 650 0.5882rem/1.5 var(--sans); letter-spacing: .12em; text-transform: uppercase; color: var(--amber); }
  .play-ui .idea-empty { margin: 6px 2px; font-size: 0.7059rem; color: var(--muted); }

  .play-ui .compose-line {
    position: sticky; bottom: 0; z-index: 3;
    display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: end; gap: 10px;
    background: var(--bg); padding-top: 4px; padding-bottom: 2px;
  }
  .play-ui textarea.action-input {
    min-width: 0; width: 100%; min-height: 46px; max-height: 120px; resize: vertical; padding: 8px 12px;
    border: 1px solid var(--line-strong); border-left: 2px solid var(--amber-dark); border-radius: 3px;
    background: color-mix(in srgb, var(--panel) 75%, transparent); color: var(--ink);
    font: 0.9412rem/1.45 var(--serif);
  }
  .play-ui textarea.action-input:focus { border-left-color: var(--amber); background: var(--panel); }
  .play-ui .action-input::placeholder { color: var(--faint); }
  .play-ui button.compose-send { min-width: 88px; min-height: 46px; padding: 0 18px; font-size: 0.8235rem; }
  .play-ui .compose-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 12px; margin-top: 4px; min-height: 0; }
  .play-ui .key-hint { color: var(--faint); font-size: 0.6471rem; line-height: 1.3; }
  .play-ui .composer-blocked-line { margin: 0; color: var(--muted); font: 0.7059rem/1.4 var(--sans); }

  .play-ui .page-bar { padding: 4px 0 2px; }
  .play-ui .page-bar-where { margin: 0 0 8px; color: var(--muted); font-size: 0.7647rem; }
  .play-ui .page-bar-where b { color: var(--ink); font-weight: 600; }
  .play-ui .page-bar-nav { display: flex; flex-wrap: wrap; gap: 8px; }
  .play-ui .page-branch-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 6px; }
  .play-ui .page-branch-row .small-btn { min-height: 32px; }

  /* Quiet play-notes row after composer */
  .play-ui .play-notes-slot { position: relative; flex: 0 0 auto; width: 100%; max-width: var(--prose-w); margin: 2px auto 0; padding-bottom: 14px; }
  .play-ui .play-notes-slot [data-testid="turn-notes-notice"] {
    position: absolute; left: 0; bottom: 0; margin: 0; line-height: 0.9412rem; font-size: 0.6471rem;
  }
  .play-ui .play-notes-slot .tavola-turn-notes { gap: 4px; }
  .play-ui .play-notes-slot .tavola-actions { gap: 4px; }
  .play-ui .play-notes-slot .tavola-turn-notes button {
    min-height: 28px; min-width: 0; padding: 2px 8px; border-radius: 5px; border: 1px solid transparent;
    background: none; color: var(--faint); font: 600 0.6471rem/1.2 var(--sans);
  }
  .play-ui .play-notes-slot .tavola-turn-notes button:hover:not(:disabled) { color: var(--ink); border-color: var(--line); }
  .play-ui .play-notes-slot .tavola-turn-notes button[aria-pressed="true"] { color: var(--amber); border-color: color-mix(in srgb, var(--amber) 45%, transparent); }
  .play-ui .play-notes-slot .tavola-muted { margin: 0; font-size: 0.6471rem; color: var(--muted); }
  .play-ui .play-notes-slot .tavola-field { position: relative; gap: 4px; }
  .play-ui .play-notes-slot .tavola-field > label {
    position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden;
    clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
  }
  .play-ui .play-notes-slot textarea { min-height: 58px; font: 0.7941rem/1.45 var(--serif); background: var(--panel); color: var(--ink); border-color: var(--line-strong); }
  .play-ui .play-notes-slot .tavola-turn-note-text { color: var(--prose); font: 0.7941rem/1.45 var(--serif); }

  .play-ui .dock-foot { flex: 0 0 auto; width: 100%; max-width: var(--prose-w); margin: 4px auto 0; display: flex; align-items: center; flex-wrap: wrap; gap: 2px 14px; }
  .play-ui button.rail-link {
    background: none; border: 0; text-align: left; color: var(--muted); font-size: 0.7059rem; font-weight: 600;
    padding: 4px 0; min-height: 28px; min-width: 0; border-radius: 3px;
  }
  .play-ui .rail-link:hover { color: var(--amber-bright); }

  /* Item 5: the sign. A quiet pill at the bottom edge of the visible story,
     above the 30px dock fade, on the live page only. It never focuses the
     textarea. Amber marks a new Turn or writing; the failure state uses the
     miss colour. */
  .play-ui button.story-sign {
    position: absolute; left: 50%; bottom: 36px; transform: translateX(-50%); z-index: 6;
    display: inline-flex; align-items: center; min-height: 38px; max-width: calc(100% - 32px);
    padding: 0 14px; border: 1px solid var(--line-strong); border-radius: 999px;
    background: var(--raised); color: var(--ink);
    font: 600 0.7813rem var(--sans); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35); cursor: pointer;
  }
  .play-ui button.story-sign.is-amber { border-color: var(--amber-dark); color: var(--amber-bright); }
  .play-ui button.story-sign.is-failed { border-color: var(--miss); color: var(--miss); }

  /* Story lines, other-lines rail block, branch form */
  .play-ui .rail-lines { margin: 0 0 12px; padding-bottom: 10px; border-bottom: 1px solid var(--line); }
  .play-ui .rail-lines-k { margin: 0 0 6px; color: var(--faint); font: 650 0.5882rem/1.3 var(--sans); letter-spacing: .08em; text-transform: uppercase; }
  .play-ui button.rail-line { display: block; width: 100%; text-align: left; background: none; border: 0; padding: 6px 2px; min-height: 32px; color: var(--muted); font: 500 0.7647rem/1.35 var(--sans); }
  .play-ui .rail-line small { display: block; color: var(--faint); font-size: 0.6471rem; margin-top: 2px; }
  .play-ui button.rail-line:hover { color: var(--ink); background: color-mix(in srgb, var(--raised) 50%, transparent); }
  .play-ui .lines-intro { margin: 0 0 14px; color: var(--muted); font-size: 0.7353rem; line-height: 1.55; }
  .play-ui .line-row .recap-text b { font: 400 1rem/1.3 var(--serif); color: var(--ink); }
  .play-ui .line-row-sub { display: block; margin-top: 3px; color: var(--muted); font: 0.7353rem/1.5 var(--sans); }
  .play-ui .line-row:disabled { cursor: default; opacity: .6; }
  .play-ui .lines-alone { margin: 14px 0 0; color: var(--muted); font: italic 0.8235rem/1.5 var(--serif); }
  .play-ui .branch-form-label { display: block; margin: 16px 0 6px; color: var(--faint); font: 650 0.6471rem/1.3 var(--sans); letter-spacing: .14em; text-transform: uppercase; }
  .play-ui .branch-name-input {
    width: 100%; min-height: 42px; padding: 8px 11px;
    background: var(--raised); border: 1px solid var(--line-strong); border-radius: var(--r);
    color: var(--ink); font: 0.8235rem/1.4 var(--sans);
  }
  .play-ui .branch-name-input:hover { border-color: var(--amber-dark); }
  .play-ui .branch-from-row { margin-top: 18px; }
  .play-ui .back-row { margin-top: 14px; }
  .play-ui .turn-page-btn { margin-top: 22px; }
  .play-ui .marked-list { margin-top: 8px; }

  /* Non-play tabs inside the themed shell */
  .play-ui .play-subview {
    flex: 1 0 auto; width: 100%; max-width: 1040px; margin: 0 auto; padding: 18px 22px 48px;
    color: var(--ink); background: transparent; font-family: var(--sans); overflow-wrap: anywhere;
  }
  .play-ui .play-subview .tavola-section { border-top-color: var(--line-strong); }
  .play-ui .play-subview .tavola-card, .play-ui .play-subview .tavola-row, .play-ui .play-subview .tavola-notice, .play-ui .play-subview .tavola-details {
    border-color: var(--line-strong); background: color-mix(in srgb, var(--panel) 65%, transparent); color: var(--ink);
  }
  .play-ui .play-subview .tavola-muted { color: var(--muted); }
  .play-ui .play-subview input, .play-ui .play-subview textarea, .play-ui .play-subview select { background: var(--panel); color: var(--ink); border-color: var(--line-strong); }

  /* Drawers and lightbox */
  .play-ui .scrim { position: fixed; inset: 0; z-index: 80; background: rgba(0, 0, 0, .55); }
  .play-ui .drawer {
    position: fixed; top: 0; right: 0; bottom: 0; z-index: 81;
    width: min(430px, 100vw); max-width: 100%; background: var(--panel); border-left: 1px solid var(--line-strong);
    display: flex; flex-direction: column; box-shadow: -24px 0 60px rgba(0, 0, 0, .45); color: var(--ink);
  }
  .play-ui .drawer.opening { animation: tavolaDrawerIn .18s ease-out 1; }
  @keyframes tavolaDrawerIn { from { opacity: 0; transform: translateX(14px); } to { opacity: 1; transform: none; } }
  .play-ui .scrim.opening { animation: tavolaFadeIn .16s ease-out 1; }
  @keyframes tavolaFadeIn { from { opacity: 0; } to { opacity: 1; } }
  .play-ui .drawer-head { flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 20px; border-bottom: 1px solid var(--line-strong); }
  .play-ui .drawer-head h2 { margin: 0; font: 400 1.2941rem/1.2 var(--serif); color: var(--ink); overflow-wrap: anywhere; }
  .play-ui .drawer-body { flex: 1 1 auto; overflow-y: auto; overflow-x: hidden; padding: 18px 20px 36px; color: var(--ink); }
  .play-ui .drawer-body h3 { margin: 22px 0 9px; color: var(--faint); font: 650 0.6176rem/1.3 var(--sans); letter-spacing: .16em; text-transform: uppercase; }
  .play-ui .drawer-body h3:first-child { margin-top: 0; }
  .play-ui .drawer-meta { margin: 0 0 8px; color: var(--muted); font: 0.7353rem/1.5 var(--sans); overflow-wrap: anywhere; }
  .play-ui .drawer-loc { margin: 0 0 4px; font: 400 1.1176rem/1.35 var(--serif); color: var(--ink); overflow-wrap: anywhere; }
  .play-ui .drawer-subnav { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: 14px; }
  .play-ui button.drawer-link { background: none; border: 0; padding: 4px; min-height: 32px; min-width: 0; color: var(--amber-bright); font: 600 0.7059rem/1.3 var(--sans); }
  .play-ui button.drawer-link:hover { text-decoration: underline; }
  .play-ui button.drawer-inline-btn { margin-top: 8px; }
  .play-ui .person-block { padding-bottom: 14px; margin-bottom: 14px; border-bottom: 1px solid var(--line); }
  .play-ui .person-big { display: flex; gap: 14px; align-items: flex-start; margin-bottom: 10px; }
  .play-ui .person-big h4 { margin: 2px 0 4px; font: 400 1.1176rem/1.25 var(--serif); color: var(--ink); overflow-wrap: anywhere; }
  .play-ui .person-role { color: var(--muted); font-size: 0.7059rem; text-transform: capitalize; }
  .play-ui .not-known { display: block; margin-top: 4px; color: var(--faint); font: italic 0.7059rem var(--serif); }
  .play-ui .person-summary { margin: 0 0 10px; color: var(--prose); font: 0.8529rem/1.6 var(--serif); overflow-wrap: anywhere; }
  .play-ui .plain-list { margin: 0; padding-left: 1.15em; color: var(--prose); font: 0.8235rem/1.55 var(--serif); }
  .play-ui .plain-list li { margin-bottom: 7px; overflow-wrap: anywhere; }
  .play-ui .here-chips { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 6px; }
  .play-ui button.chip {
    display: inline-flex; align-items: center; gap: 6px; max-width: 100%; min-height: 32px;
    background: var(--raised); border: 1px solid var(--line-strong); border-radius: 999px;
    padding: 3px 11px; color: var(--ink); font: 600 0.7059rem/1.2 var(--sans); text-align: left;
  }
  .play-ui button.chip:hover { border-color: var(--amber-dark); }
  .play-ui .standing-note { margin: 0 0 14px; color: var(--faint); font-size: 0.7059rem; line-height: 1.5; }
  .play-ui .place-row { display: flex; flex-wrap: wrap; gap: 7px; margin-bottom: 14px; }
  .play-ui .recap-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
  .play-ui button.recap-btn {
    display: block; width: 100%; text-align: left; background: none; border: 0;
    border-bottom: 1px solid var(--line); padding: 10px 4px; min-height: 40px; border-radius: 3px;
  }
  .play-ui .recap-btn:hover { background: color-mix(in srgb, var(--amber) 7%, transparent); }
  .play-ui .recap-meta { display: block; margin-bottom: 4px; color: var(--amber); font-size: 0.6176rem; letter-spacing: .06em; text-transform: uppercase; }
  .play-ui .recap-text { display: block; color: var(--prose); font: 0.8235rem/1.55 var(--serif); overflow-wrap: anywhere; }
  .play-ui .recap-locked { color: var(--faint); font: italic 0.7647rem/1.5 var(--serif); }
  .play-ui button.page-turn {
    margin-top: 16px; background: none; border: 0; padding: 6px 4px; min-height: 36px; border-radius: 3px;
    color: var(--muted); font: 600 0.7059rem/1.3 var(--sans); letter-spacing: .03em; text-align: left;
  }
  .play-ui button.page-turn:hover { color: var(--amber-bright); text-decoration: underline; text-underline-offset: 3px; }
  .play-ui .export-row { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }

  /* r20 Welcome back, Previously fold, and Story so far Find */
  .play-ui .return-card {
    max-width: var(--prose-w); margin: 0 auto 40px; padding: 18px 20px 16px;
    background: var(--panel); color: var(--ink);
    border: 1px solid var(--line-strong); border-top: 2px solid var(--amber-dark); border-radius: var(--r);
  }
  .play-ui .return-top { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; margin-bottom: 6px; }
  .play-ui .return-top .check-kicker { margin: 0; text-shadow: none; }
  .play-ui button.return-close { background: none; border: 0; padding: 4px 2px; min-height: 32px; border-radius: 3px; color: var(--muted); font: 600 0.7059rem/1.3 var(--sans); }
  .play-ui button.return-close:hover { color: var(--amber-bright); text-decoration: underline; text-underline-offset: 3px; }
  .play-ui .return-title { margin: 0; font: 400 1.5294rem/1.15 var(--serif); color: var(--ink); overflow-wrap: anywhere; }
  .play-ui .return-when { margin: 4px 0 0; color: var(--muted); font: 0.7353rem/1.45 var(--sans); }
  .play-ui .return-block { margin-top: 13px; }
  .play-ui .return-k { display: block; margin: 0 0 3px; color: var(--faint); font: 650 0.6176rem/1.3 var(--sans); letter-spacing: .15em; text-transform: uppercase; }
  .play-ui .return-who, .play-ui .return-aim { margin: 0; font: 400 0.8529rem/1.5 var(--serif); color: var(--prose); }
  .play-ui button.return-name {
    background: none; border: 0; padding: 1px 0; border-radius: 2px;
    color: var(--ink); font: inherit; text-align: left;
  }
  .play-ui button.return-name:hover { color: var(--amber-bright); text-decoration: underline; text-underline-offset: 3px; }
  .play-ui .return-sep { color: var(--faint); margin: 0; }
  .play-ui .return-draft { margin: 0; padding: 6px 0 0; font: italic 0.8529rem/1.5 var(--serif); color: var(--say); overflow-wrap: anywhere; }
  .play-ui .return-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin-top: 16px; }
  .play-ui .return-actions .page-turn { margin-top: 0; min-height: 40px; padding: 6px 2px; }
  .play-ui .return-recaps-wrap { margin-top: 16px; padding-top: 12px; border-top: 1px solid var(--line); }
  .play-ui .return-recaps .recap-btn { padding: 9px 2px; }
  .play-ui .return-recaps .recap-meta { margin-bottom: 3px; }
  .play-ui .return-recaps li:last-child .recap-btn { border-bottom: 0; padding-bottom: 2px; }

  .play-ui .prev-fold { margin-top: 16px; padding-top: 8px; border-top: 1px solid var(--line); text-align: left; }
  .play-ui .prev-fold > summary { cursor: pointer; padding: 8px 4px; min-height: 36px; border-radius: 3px; color: var(--muted); font: 600 0.7353rem/1.35 var(--sans); }
  .play-ui .prev-fold > summary:hover { color: var(--amber-bright); }
  .play-ui .prev-fold > summary .prev-sum-sub { color: var(--faint); font-weight: 400; margin-left: 6px; }
  .play-ui .prev-list { margin: 6px 0 4px; }
  .play-ui .prev-recap { padding: 8px 2px; border-bottom: 1px solid var(--line); }
  .play-ui .prev-fold .prev-open-page { display: inline-block; margin: 6px 4px 4px; }

  .play-ui .find-bar { flex: 0 0 auto; padding: 12px 20px 11px; border-bottom: 1px solid var(--line-strong); background: var(--panel); }
  .play-ui .find-row { display: flex; align-items: center; gap: 10px; }
  .play-ui .find-label { flex: 0 0 auto; color: var(--faint); font: 650 0.6176rem/1.3 var(--sans); letter-spacing: .15em; text-transform: uppercase; }
  .play-ui .find-input {
    flex: 1 1 auto; min-width: 0; min-height: 38px; padding: 6px 11px;
    border: 1px solid var(--line-strong); border-left: 2px solid var(--amber-dark); border-radius: 3px;
    background: color-mix(in srgb, var(--bg) 72%, transparent); color: var(--ink);
    font: 0.8529rem/1.35 var(--sans);
  }
  .play-ui .find-input::placeholder { color: var(--faint); }
  .play-ui .find-input:focus { outline: 2px solid var(--amber); outline-offset: 2px; border-left-color: var(--amber); }
  .play-ui .find-hint { margin: 7px 0 0; font-size: 0.7059rem; line-height: 1.45; }
  .play-ui .find-mark { background: color-mix(in srgb, var(--amber) 12%, transparent); color: var(--amber); border-radius: 2px; }
  .play-ui .find-group-h { margin: 20px 0 8px; color: var(--faint); font: 650 0.6176rem/1.3 var(--sans); letter-spacing: .16em; text-transform: uppercase; }
  .play-ui .find-group-h.first { margin-top: 2px; }
  .play-ui .find-older-note { margin-bottom: 12px; display: grid; gap: 8px; justify-items: start; }

  .play-ui .drawer-notes-slot .tavola-turn-notes button { min-height: 34px; padding: 4px 10px; background: var(--raised); color: var(--ink); border: 1px solid var(--line-strong); border-radius: 5px; font-size: 0.7059rem; }
  .play-ui .drawer-notes-slot textarea { background: var(--bg); color: var(--ink); border: 1px solid var(--line-strong); border-radius: 5px; padding: 8px; width: 100%; }

  .play-ui .look-group { margin: 0 0 20px; padding: 0; border: 0; }
  .play-ui .look-group legend { padding: 0; margin: 0 0 10px; color: var(--faint); font: 650 0.6176rem/1.3 var(--sans); letter-spacing: .16em; text-transform: uppercase; }
  .play-ui .seg { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; border: 1px solid var(--line-strong); border-radius: 8px; overflow: hidden; }
  .play-ui .seg button { border: 0; border-radius: 0; min-height: 40px; padding: 6px 8px; background: transparent; color: var(--muted); font: 600 0.7353rem/1.2 var(--sans); min-width: 0; }
  .play-ui .seg button + button { border-left: 1px solid var(--line); }
  .play-ui .seg button[aria-pressed="true"] { color: var(--ink); background: color-mix(in srgb, var(--amber) 20%, transparent); box-shadow: inset 0 -2px 0 var(--amber); }
  .play-ui .look-hint { margin: 10px 0 0; color: var(--muted); font: 0.7353rem/1.5 var(--sans); }

  .play-ui .art-lightbox {
    position: fixed; inset: 0; z-index: 110; background: var(--bg); color: var(--ink);
    display: flex; flex-direction: column; padding: 18px 22px 20px; overflow: hidden;
  }
  .play-ui .art-lb-head { flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
  .play-ui .art-lb-title { margin: 0; font: 400 1.2941rem/1.2 var(--serif); color: var(--ink); }
  .play-ui .art-lb-stage { flex: 1 1 auto; min-height: 0; display: flex; align-items: center; justify-content: center; }
  .play-ui .art-lb-stage img { display: block; max-width: 100%; max-height: 100%; width: auto; height: auto; object-fit: contain; border-radius: var(--r); border: 1px solid var(--line-strong); background: var(--panel); }
  .play-ui .art-lb-stage img.is-figure { object-fit: contain; }
  .play-ui .art-lb-foot { flex: 0 0 auto; display: flex; align-items: flex-end; justify-content: space-between; gap: 10px 20px; flex-wrap: wrap; padding-top: 14px; }
  .play-ui .art-lb-nav { display: flex; gap: 8px; flex-wrap: wrap; }
  .play-ui .is-figure-mode .art-lb-nav { display: none; }
  .play-ui .art-lb-missing { color: var(--muted); font: 0.8235rem/1.5 var(--sans); }

  .play-ui .paint-dialog-scrim { position: fixed; inset: 0; z-index: 105; background: rgba(0, 0, 0, .48); }
  .play-ui .auto-paint-status {
    display: inline-flex; align-items: baseline; gap: 6px; flex-wrap: wrap;
    margin-inline-start: 8px; color: var(--muted); font: 0.8235rem/1.5 var(--sans);
  }
  .play-ui .auto-paint-status-action {
    font: inherit; color: var(--accent, var(--ink)); background: none; border: 0; padding: 0;
    text-decoration: underline; cursor: pointer; min-height: 24px;
  }
  /* Completion insertion fade: only the image a completion just installed
     carries this class, and only until its animation end. Reduced motion never
     receives the class (the parent gates it) and the global reduced-motion
     rules below also disable the animation, so the image snaps. */
  .play-ui .art-insert-fade { animation: art-insert-fade 900ms ease both; }
  @keyframes art-insert-fade {
    from { opacity: 0; }
    to { opacity: 1; }
  }
  .play-ui .art-lightbox.paint-dialog {
    inset: 4vh max(18px, calc((100vw - 780px) / 2)); max-height: 92vh;
    border: 1px solid var(--line-strong); border-radius: var(--r); background: var(--panel);
  }
  .play-ui .paint-dialog-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 4px 0 0; }
  .play-ui .paint-dialog-body h3 { margin: 20px 0 8px; font: 600 0.8824rem/1.35 var(--sans); }
  .play-ui .paint-dialog-body p { font: 0.8235rem/1.5 var(--sans); }
  .play-ui .paint-cost, .play-ui .paint-explanation { color: var(--muted); }
  .play-ui .paint-pool-list { display: grid; gap: 8px; margin: 12px 0; padding: 0; list-style: none; }
  .play-ui .paint-pool-choice {
    display: flex; align-items: center; gap: 14px; width: 100%; min-height: 64px; padding: 8px;
    border: 1px solid var(--line-strong); border-radius: var(--r); background: var(--bg); color: var(--ink);
    text-align: left; font: 600 0.8235rem/1.4 var(--sans);
  }
  .play-ui .paint-pool-choice img { width: 80px; height: 48px; object-fit: cover; border-radius: 2px; }
  .play-ui .paint-pool-choice:hover { border-color: var(--amber); }
  .play-ui .paint-review pre {
    max-height: 34vh; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere;
    padding: 12px; border: 1px solid var(--line-strong); border-radius: var(--r);
    background: var(--bg); color: var(--ink); font: 0.7647rem/1.5 var(--sans);
  }
  .play-ui .paint-error { margin: 12px 0; padding: 10px 12px; border: 1px solid var(--miss); background: var(--bg); }
  .play-ui .paint-error p { margin: 0 0 6px; }
  .play-ui .paint-heartbeat-note { color: var(--miss); }
  .play-ui .paint-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 18px; }

  /* Speaker/person portraits (only rendered when a real image URL exists) */
  .play-ui .avatar {
    position: relative; display: inline-block; flex: 0 0 auto; width: 48px; height: 60px;
    border-radius: 6px; overflow: hidden; background: var(--raise-2); border: 1px solid var(--line-strong);
  }
  .play-ui .avatar img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  .play-ui .avatar .mono { display: none !important; }
  .play-ui button.figure-open { position: relative; padding: 0; border: 0; background: none; border-radius: 8px; cursor: zoom-in; min-width: 0; min-height: 0; }
  .play-ui button.figure-open:focus-visible { outline: 2px solid var(--amber); outline-offset: 3px; }
  .play-ui .art-open-badge {
    position: absolute; right: 4px; bottom: 4px; z-index: 2; width: 22px; height: 22px;
    display: inline-flex; align-items: center; justify-content: center; border-radius: 50%;
    background: rgba(14, 18, 24, .78); color: #f3efe6; border: 1px solid rgba(255, 255, 255, .28);
    pointer-events: none;
  }
  .play-ui .scene-art-feature .art-open-badge { right: 10px; bottom: 10px; width: 28px; height: 28px; }
  .play-ui .voice .voice-face {
    float: left; position: relative; width: 112px; height: 140px; margin: 0 20px 8px 0;
    overflow: hidden; border-radius: 8px; line-height: 0;
    background: var(--raise-2); border: 1px solid var(--line-strong);
  }
  .play-ui .voice .voice-face img { display: block; width: 100%; height: 100%; object-fit: cover; }
  .play-ui .voice > p { margin: 0; }
  .play-ui .presence-chip .avatar { width: 48px; height: 60px; }
  .play-ui .here-player-row { display: flex; align-items: center; gap: 12px; margin: 6px 0 12px; }

  /* Featured people-free place painting in scene headings (opens lightbox; never covers prose) */
  .play-ui .scene-art-feature {
    display: block; width: 100%; margin: 16px 0 12px; padding: 0;
    background: var(--panel); border: 1px solid var(--line-strong); border-radius: var(--r);
    overflow: hidden; cursor: pointer; position: relative;
  }
  .play-ui .scene-art-feature img {
    display: block; width: 100%; height: 210px; object-fit: cover; object-position: center 55%;
  }
  .play-ui .scene-art-feature:hover img { filter: brightness(1.06); }
  .play-ui .scene-art-feature:focus-visible { outline: 2px solid var(--amber); outline-offset: 3px; }
  .play-ui .scene-paint-link {
    min-height: 32px; padding: 3px 0; border: 0; background: none; color: var(--muted);
    font: 600 0.7353rem/1.4 var(--sans); text-decoration: underline; text-underline-offset: 3px;
  }
  .play-ui .scene-paint-link:hover { color: var(--amber); }
  .play-ui .paint-person-button { margin: 6px 8px 10px 0; }

  /* Art Off: no pictures, no initials, and no empty or invisible triggers. */
  .play-ui[data-art="off"] .avatar,
  .play-ui[data-art="off"] button.figure-open,
  .play-ui[data-art="off"] .scene-art-feature,
  .play-ui[data-art="off"] .voice-face,
  .play-ui[data-art="off"] .art-open-badge,
  .play-ui[data-art="off"] .art-lightbox:not(.paint-dialog) { display: none !important; }
  .play-ui .voice { display: flow-root; position: relative; margin: 1.3em 0; }
  .play-ui .voice > .speaker { display: block; margin: 0 0 3px; color: var(--muted); font: 650 0.5588rem/1.3 var(--sans); letter-spacing: .18em; text-transform: uppercase; }

  @media (max-width: 1279px) {
    .play-ui { --prose-w: 40.5rem; --notes-w: 0px; }
    .play-ui .turn { display: block; max-width: var(--prose-w); margin: 0 auto 44px; }
    .play-ui .turn-main { max-width: var(--prose-w); margin-left: auto; margin-right: auto; }
    .play-ui .turn-notes { display: none; }
    .play-ui .notes-fold { display: block; margin: 12px 0 0; }
    .play-ui .notes-fold .note { margin-top: 10px; }
    .play-ui .stream { padding-right: var(--gutter); }
    .play-ui .scene-head, .play-ui .chapter-close, .play-ui .load-earlier-row { margin-left: auto; margin-right: auto; }
  }
  @media (max-width: 1239px) {
    .play-ui { --rail-w: 164px; --gutter: 30px; }
    .play-ui .recap { padding-left: 14px; }
  }
  @media (max-width: 1023px) {
    .play-ui { --rail-w: 0px; }
    .play-ui .recap { display: none; }
  }
  @media (min-width: 1024px) {
    .play-ui .rail-your-story-btn { display: none; }
  }
  @media (max-width: 860px) {
    .play-ui { --gutter: 18px; --prose-w: 100%; }
    .play-ui .masthead {
      padding: 0 12px; min-height: 52px; grid-template-columns: minmax(0, 1fr) auto; gap: 8px;
      background: color-mix(in srgb, var(--bg) 94%, transparent);
    }
    .play-ui .brand { display: none; }
    .play-ui button.campaign-btn { justify-self: start; text-align: left; padding: 3px 4px; width: 100%; max-width: 100%; }
    .play-ui .campaign-btn strong { max-width: 100%; font-size: 0.8235rem; }
    .play-ui .campaign-btn .mast-sub { max-width: 100%; font-size: 0.6176rem; color: var(--ink); }
    .play-ui .campaign-btn span.mast-campaign { display: none; }
    .play-ui .mast-status { display: none; }
    .play-ui .campaign-heading-static { justify-self: start; font-size: 0.8235rem; }
    .play-ui .scene-head { margin-top: 34px; padding-top: 16px; }
    .play-ui .scene-art-feature { margin: 12px 0 10px; }
    .play-ui .scene-art-feature img { height: 150px; }
    .play-ui .art-lightbox.paint-dialog { inset: 0; max-height: none; border: 0; }
    .play-ui .scene-paint-link { min-height: 44px; }
    .play-ui .presence-chip .avatar { width: 40px; height: 50px; }
    .play-ui .scene-title { font-size: 1.5294rem; }
    .play-ui .scene-head + .turn .turn-main { margin-top: 22px; }
    .play-ui .turn { margin-bottom: 36px; }
    .play-ui .turn-main { padding-top: 20px; }
    .play-ui .prose { font-size: 1.0588rem; line-height: 1.68; }
    .play-ui .voice .voice-face { width: 76px; height: 95px; margin: 0 14px 6px 0; }
    .play-ui .say-line { font-size: 1.0294rem; }
    .play-ui .roll-line { grid-template-columns: 64px minmax(0, 1fr); gap: 13px; padding: 16px 0; }
    .play-ui .roll-line .die-mini { width: 60px; height: 68px; }
    .play-ui .roll-result-title { font-size: 1.7647rem; }
    .play-ui .roll-line-text { font-size: 0.7941rem; }
    .play-ui .check-inline { padding: 20px 18px 20px; }
    .play-ui .check-title { font-size: 1.8824rem; }
    .play-ui .check-stake { font-size: 1.1176rem; }
    .play-ui .check-actions-row { grid-template-columns: 1fr; gap: 10px; }
    .play-ui .check-actions-row.is-forced .roll-cta { flex: 1 1 auto; width: 100%; max-width: none; }
    .play-ui .rolling-block { grid-template-columns: 84px minmax(0, 1fr); }
    .play-ui .rolling-die-svg { width: 80px; height: 88px; }
    .play-ui .rolling-block > .btn { grid-column: 1 / -1; width: 100%; }
    .play-ui .dock { max-height: 60%; }
    .play-ui .now-line { gap: 8px; }
    /* Phone action bar (item 4, A2): the open part (.composer-region) and the
       Write strip (.dock-strip) trade height in proportion to p, set inline
       from React. Scroll-driven changes have no transition; taps, Hide and
       send add .phone-bar-anim for a 240ms ease. Reduced motion is instant. */
    .play-ui .dock.phone-bar .dock-strip { display: flex; flex: 0 0 auto; overflow: hidden; }
    .play-ui .dock.phone-bar .composer-region { flex: 0 0 auto; overflow: hidden; }
    .play-ui .dock.phone-bar .dock-inner { padding-top: 6px; padding-bottom: 6px; }
    .play-ui .dock.phone-bar .dock-foot { margin-top: 2px; }
    .play-ui .dock.phone-bar-anim .composer-region,
    .play-ui .dock.phone-bar-anim .dock-strip {
      transition: height 0.24s ease, opacity 0.24s ease;
    }
    .play-ui .compose-foot { margin-top: 0; min-height: 0; }
    .play-ui .dock-inner { padding-left: var(--gutter); padding-right: var(--gutter); }
    .play-ui .hn-open { display: none; }
    .play-ui .compose-line { grid-template-columns: minmax(0, 1fr) auto; gap: 8px; }
    .play-ui .ideas-list { max-height: 88px; }
    .play-ui .ideas-panel { margin: 0 0 6px; padding: 0; }
    .play-ui button.idea-btn { padding: 5px 4px; min-height: 32px; }
    .play-ui textarea.action-input { min-height: 48px; font-size: 0.9412rem; }
    .play-ui button.compose-send { min-width: 76px; min-height: 48px; padding: 0 12px; }
    .play-ui .play-notes-slot .tavola-turn-notes button { min-height: 32px; }
    .play-ui button.rail-link { min-height: 32px; }
    .play-ui .slim-check-bar { padding: 8px 12px; flex-wrap: wrap; gap: 8px; }
    .play-ui .slim-check-text { flex: 1 1 100%; }
    .play-ui .slim-check-bar.is-compact .slim-check-text { display: none; }
    .play-ui .slim-check-actions { width: 100%; }
    .play-ui .slim-check-actions .btn { flex: 1 1 0; min-height: 42px; }
    .play-ui .slim-check-bar.is-compact .slim-check-actions { width: auto; flex: 0 1 auto; margin-left: auto; }
    .play-ui .slim-check-bar.is-compact .slim-check-actions .btn { flex: 0 0 auto; min-width: 92px; }
    .play-ui .page-bar-nav { flex-wrap: nowrap; gap: 6px; }
    .play-ui .page-bar-nav .btn { flex: 1 1 auto; min-height: 40px; padding: 0 8px; font-size: 0.7059rem; }
    .play-ui .play-subview { padding: 14px 14px 36px; }
    .play-ui .art-lightbox { padding: 12px; }
    .play-ui .art-lb-title { font-size: 1.1176rem; }
    .play-ui .art-lb-foot { flex-direction: column; align-items: stretch; }
    .play-ui .return-card { padding: 15px 15px 13px; margin-bottom: 30px; }
    .play-ui .return-title { font-size: 1.3529rem; }
    .play-ui .return-actions { gap: 8px; }
    .play-ui .return-actions .btn { min-height: 44px; }
    .play-ui .return-actions .page-turn { flex-basis: 100%; min-height: 40px; text-align: left; }
    .play-ui button.return-name { min-height: 32px; display: inline-flex; align-items: center; vertical-align: middle; }
    .play-ui .find-input { min-height: 42px; font-size: 0.9412rem; }
    .play-ui .find-bar { padding: 10px 14px; }
    .play-ui [data-testid="find-clear"] { min-height: 42px; }
  }
  @media (max-width: 430px) {
    .play-ui { --gutter: 14px; }
    .play-ui .mast-actions .mast-btn { padding: 0 8px; }
    .play-ui .intent-option { padding: 2px 8px; }
    .play-ui .compose-right { gap: 6px; }
    .play-ui summary.ideas-summary { padding: 0 8px; }
    .play-ui .key-hint { display: none; }
    .play-ui button.line-chip.is-main { display: none; }
    .play-ui button.line-chip:not(.is-main) { padding: 3px 6px; max-width: 7.5rem; }
    .play-ui .return-card { padding: 13px 13px 12px; }
    .play-ui .return-block { margin-top: 10px; }
    .play-ui .return-recaps-wrap { margin-top: 12px; }
    .play-ui .return-actions .btn { flex: 1 1 auto; padding: 0 12px; }
    .play-ui .prev-fold > summary { padding: 8px 2px; }
    .play-ui .prev-fold > summary .prev-sum-sub { display: block; margin: 1px 0 0 14px; }
  }

  /* While a check is pending, the blocked write box stays mounted (disabled) but collapses
     visually so the check decision, not a disabled form, owns the short screen. */
  .play-ui .dock.is-check-pending .compose-line { display: none; }
  .play-ui .dock.is-check-pending .now-line { min-height: 30px; margin-bottom: 2px; }
  .play-ui .dock.is-check-pending .play-notes-slot { padding-bottom: 0; margin-top: 2px; }
  .play-ui .dock.is-check-pending .play-notes-slot [data-testid="turn-notes-notice"] { position: static; }
  .play-ui .dock.is-check-pending .dock-foot { margin-top: 0; }

  /* Short phones: tighter check, Back off beside Roll so the choice fits */
  @media (max-width: 860px) and (max-height: 760px) {
    .play-ui .masthead { min-height: 46px; }
    .play-ui .check-inline { padding: 10px 14px 12px; border-top-width: 3px; }
    .play-ui .check-kicker { margin-bottom: 3px; font-size: 0.6176rem; }
    .play-ui .check-heading { margin-bottom: 6px; gap: 4px 12px; }
    .play-ui .check-title { font-size: 1.4118rem; }
    .play-ui .check-odds { font-size: 0.7647rem; }
    .play-ui .check-odds strong { font-size: 1.1765rem; }
      .play-ui .check-stake { font-size: 0.9118rem; line-height: 1.32; margin-bottom: 6px; }
    .play-ui .check-rule { padding: 5px 0; margin-bottom: 5px; font-size: 0.7059rem; gap: 3px 8px; }
    .play-ui .check-rule span + span::before { margin-right: 8px; }
      .play-ui .check-natural-note { font-size: 0.6471rem; margin-bottom: 5px; line-height: 1.3; }
    .play-ui .backoff-cost { font-size: 0.6765rem; line-height: 1.38; margin-bottom: 6px; }
    .play-ui .check-roll-hint { font-size: 0.6471rem; line-height: 1.3; margin-bottom: 6px; }
    .play-ui .check-actions-row { display: flex; flex-direction: row; align-items: stretch; gap: 8px; }
    .play-ui .check-actions-row > .btn { min-height: 44px; width: auto; flex: 0 0 36%; font-size: 0.7647rem; padding: 0 10px; }
    .play-ui .roll-cta { order: 0; flex: 1 1 auto; grid-template-columns: minmax(0, 1fr); }
    .play-ui .roll-cta .die-box { display: none; }
    .play-ui .roll-cta .btn { min-height: 44px; font-size: 0.9412rem; }
    .play-ui .roll-btn small { font-size: 0.5882rem; }
    .play-ui .slim-check-bar.is-compact { padding: 4px 12px; }
    .play-ui .slim-check-bar.is-compact .slim-check-actions .btn { min-height: 40px; min-width: 88px; }
    .play-ui .notes-fold { margin-top: 6px; }
    .play-ui .ideas-list { max-height: 76px; }

    /* Short-phone Welcome back: compact vertical rhythm so the whole action row
       (including Read the new/last turn) sits above the 30px dock top fade. */
    .play-ui .return-card { padding: 10px 12px 10px; margin-bottom: 20px; }
    .play-ui .return-top { margin-bottom: 2px; }
    .play-ui button.return-close { min-height: 30px; }
    .play-ui .return-title { font-size: 1.1765rem; line-height: 1.15; }
    .play-ui .return-when { margin-top: 2px; font-size: 0.6765rem; line-height: 1.3; }
    .play-ui .return-block { margin-top: 7px; }
    .play-ui .return-k { margin-bottom: 1px; font-size: 0.5882rem; }
    .play-ui .return-who, .play-ui .return-aim { font-size: 0.7941rem; line-height: 1.32; }
    .play-ui button.return-name { min-height: 28px; }
    .play-ui .return-actions { margin-top: 9px; gap: 6px 8px; align-items: center; }
    .play-ui .return-actions .btn { min-height: 40px; padding: 0 10px; font-size: 0.7353rem; }
    .play-ui .return-actions .page-turn { flex-basis: auto; min-height: 40px; margin-top: 0; padding: 4px 2px; }
    .play-ui .return-recaps-wrap { margin-top: 10px; padding-top: 8px; }
    .play-ui .return-recaps .recap-btn { padding: 6px 2px; }
  }

  /* CP6 Look preferences and first-time hints: base rules before media overrides
     so phone rules always win. Check hint rides inside hinge-zone (z-index 31)
     above the quiet-table scrim (z-index 30) with an opaque raised background. */
  .play-ui .look-intro { margin: 0 0 16px; color: var(--muted); font: 0.7353rem/1.5 var(--sans); }
  .play-ui .look-sample { margin: 10px 0 0; color: var(--ink); font: 400 1.12rem/1.5 var(--serif); }
  .play-ui .look-hint.dim { color: var(--faint); margin-top: 4px; }
  .play-ui[data-text-size="large"] .prose { font-size: 1.2353rem; line-height: 1.76; }
  .play-ui[data-text-size="large"] .say-line { font-size: 1.2353rem; }
  .play-ui[data-text-size="large"] .check-inline .check-stake { font-size: 1.4706rem; }
  .play-ui[data-text-size="large"] .look-sample { font-size: 1.2353rem; }

  .play-ui .hint-slot { max-height: 30vh; overflow-y: auto; overscroll-behavior: contain; margin: 0 0 6px; }
  .play-ui .first-note {
    position: relative; z-index: 31;
    display: grid; gap: 4px;
    padding: 8px 12px 10px;
    background: var(--raised);
    border: 1px solid var(--line-strong); border-radius: var(--r);
    color: var(--ink); box-shadow: 0 8px 22px rgba(0, 0, 0, .16);
  }
  .play-ui .first-note.in-stream { margin: 0 0 10px; width: 100%; }
  .play-ui .first-note-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .play-ui .first-note-kicker { margin: 0; color: var(--amber); font: 650 0.5882rem/1.3 var(--sans); letter-spacing: .14em; text-transform: uppercase; }
  .play-ui .first-note-text { margin: 0; color: var(--ink); font: 0.7353rem/1.45 var(--sans); overflow-wrap: anywhere; }
  .play-ui button.first-note-ok {
    flex: 0 0 auto; background: none; border: 0; padding: 4px 2px; min-height: 32px;
    color: var(--amber-bright); font: 600 0.7059rem/1.4 var(--sans);
    text-decoration: underline; text-underline-offset: 2px; cursor: pointer;
  }
  .play-ui button.first-note-ok:hover { color: var(--ink); }
  .play-ui .hint-point { outline: 2px solid var(--amber); outline-offset: 3px; border-radius: var(--r); }

  @media (max-width: 860px) {
    .play-ui[data-text-size="large"] .prose { font-size: 1.1765rem; line-height: 1.72; }
    .play-ui[data-text-size="large"] .say-line { font-size: 1.1176rem; }
    .play-ui .first-note { padding: 7px 10px 8px; gap: 2px; }
    .play-ui .first-note-text { font-size: 0.7059rem; line-height: 1.4; }
    .play-ui button.first-note-ok { min-height: 44px; }

    /* Real phone dock budget: dock and hint-slot keep base rules at
       normal text size; at large host text the card budget shrinks with rem so
       Write strip, hint card, Got it touch target, and dock-foot all stay inside
       the dock and viewport while the card itself scrolls internally. */
    .play-ui .dock.phone-bar { max-height: 74%; }
    .play-ui .dock.phone-bar .hint-slot > .first-note {
      max-height: calc(166px - 2.5rem); overflow-y: auto; overscroll-behavior: contain;
    }
  }
  @media (max-width: 860px) and (max-height: 760px) {
    .play-ui[data-text-size="large"] .check-inline .check-stake { font-size: 1.0588rem; }
    .play-ui .first-note { padding: 8px 10px 6px; gap: 1px; }
    .play-ui .first-note-text { font-size: 0.7059rem; line-height: 1.3; }
    .play-ui button.first-note-ok { min-height: 44px; margin-top: -4px; }
    .play-ui .first-note.in-stream { margin-bottom: 4px; }

    /* With the first-roll hint above the check on a short phone, keep the hint,
       odds, stake, rule, cost line, and Roll/Back off controls together (r20). */
    .play-ui .first-note.in-stream + .check-inline { padding: 8px 12px 9px; }
    .play-ui .first-note.in-stream + .check-inline .check-kicker { margin-bottom: 2px; }
    .play-ui .first-note.in-stream + .check-inline .check-heading { margin-bottom: 4px; }
    .play-ui .first-note.in-stream + .check-inline .check-stake { margin-bottom: 4px; line-height: 1.26; }
    .play-ui .first-note.in-stream + .check-inline .check-rule { padding: 4px 0; margin-bottom: 4px; }
    .play-ui .first-note.in-stream + .check-inline .check-natural-note { margin-bottom: 4px; line-height: 1.25; }
    .play-ui .first-note.in-stream + .check-inline .backoff-cost { margin-bottom: 5px; line-height: 1.3; }
  }

  /* Reduced motion: instant changes, no glides */
  @media (prefers-reduced-motion: reduce) {
    .play-ui *, .play-ui *::before, .play-ui *::after {
      animation: none !important; transition: none !important; scroll-behavior: auto !important;
    }
  }
  .play-ui.reduce-motion *, .play-ui.reduce-motion *::before, .play-ui.reduce-motion *::after {
    animation: none !important; transition: none !important; scroll-behavior: auto !important;
  }
  .play-ui .play-stage-wrap.reduce-motion *, .play-ui .play-stage-wrap.reduce-motion *::before {
    animation: none !important; transition: none !important;
  }

  @media (forced-colors: active) {
    .play-ui button, .play-ui .btn, .play-ui .check-inline, .play-ui .turn-main, .play-ui .scene-head,
    .play-ui .scene-art-feature,
    .play-ui .drawer, .play-ui .art-lightbox, .play-ui .chip, .play-ui .seg, .play-ui .intent-switch,
    .play-ui summary.ideas-summary, .play-ui textarea.action-input, .play-ui .composer-region {
      border-color: ButtonText;
    }
    .play-ui .btn.primary, .play-ui .records-switch-btn[aria-pressed="true"] {
      forced-color-adjust: none;
      background: var(--amber); color: var(--on-amber); border-color: var(--amber);
    }
    .play-ui .seg button[aria-pressed="true"] {
      outline: 2px solid Highlight; outline-offset: -2px;
    }
    .play-ui .q, .play-ui .say-text, .play-ui .roll-result-title, .play-ui .check-title { color: CanvasText; }
    .play-ui .q { text-decoration: underline; text-underline-offset: 2px; }
    .play-ui .quiet-scrim, .play-ui .bgwrap { display: none; }
    .play-ui .dock::before { display: none; }
    .play-ui .dock { background: Canvas; border-top: 1px solid ButtonText; }
    .play-ui .branch-name-input { border-color: ButtonText; background: Field; color: FieldText; }
    .play-ui .return-card, .play-ui .find-bar, .play-ui .find-input { border-color: CanvasText; }
    .play-ui .return-card { border-top: 2px solid Highlight; }
    .play-ui button.return-name, .play-ui button.return-close { color: LinkText; text-decoration: underline; }
    .play-ui .find-input:focus { outline-color: Highlight; }
    .play-ui .find-mark { background: Highlight; color: HighlightText; }
    .play-ui .prev-fold, .play-ui .prev-recap { border-color: CanvasText; }
    .play-ui .first-note { border-color: CanvasText; background: Canvas; color: CanvasText; }
    .play-ui .first-note-kicker, .play-ui button.first-note-ok { color: LinkText; }
    .play-ui .first-note-text { color: CanvasText; }
    .play-ui .hint-point { outline-color: Highlight; }
  }
`;
