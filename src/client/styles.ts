import { PLAY_STYLES } from "./play-styles.ts";

export const STYLES =
  `

  :host { display: block; color: inherit; font: inherit; height: auto !important; min-height: 100% !important; }
  .tavola { padding: 16px; display: grid; gap: 16px; max-width: 960px; }
  .tavola, .tavola * { box-sizing: border-box; }
  .tavola h1, .tavola h2, .tavola h3, .tavola h4, .tavola h5, .tavola p { margin: 0; }
  .tavola h1 { font-size: 1.35rem; font-weight: 600; }
  .tavola h2 { font-size: 1.15rem; font-weight: 600; }
  .tavola h3 { font-size: 1rem; font-weight: 600; }
  .tavola h4 { font-size: 0.95rem; font-weight: 600; }
  .tavola h5 { font-size: 0.9rem; font-weight: 600; }
  .tavola code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; overflow-wrap: anywhere; }
  .tavola-header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }
  .tavola-stack, .tavola-result-stack { display: grid; gap: 16px; }
  .tavola-section { display: grid; gap: 10px; padding-top: 16px; border-top: 1px solid var(--border, rgba(127, 127, 127, 0.35)); }
  .tavola-form { display: grid; gap: 12px; }
  .tavola-field { display: grid; gap: 4px; }
  .tavola-field label, .tavola-fieldset legend, .tavola-label { font-weight: 600; }
  .tavola-fieldset { border: 0; margin: 0; padding: 0; display: grid; gap: 6px; }
  .tavola-fieldset legend { padding: 0; }
  .tavola input:not([type="radio"]):not([type="checkbox"]), .tavola textarea, .tavola select {
    width: 100%;
    min-height: 44px;
    padding: 10px 12px;
    border-radius: 6px;
    border: 1px solid var(--border, rgba(127, 127, 127, 0.5));
    background: var(--background, transparent);
    color: inherit;
    font: inherit;
    scroll-margin-block: 80px;
  }
  .tavola textarea { min-height: 88px; resize: vertical; }
  .tavola button {
    min-height: 44px;
    min-width: 44px;
    padding: 8px 14px;
    border-radius: 6px;
    border: 1px solid var(--border, rgba(127, 127, 127, 0.5));
    background: var(--secondary, transparent);
    color: inherit;
    font: inherit;
    cursor: pointer;
  }
  .tavola button.tavola-primary {
    background: var(--primary, #1d4ed8);
    color: var(--primary-foreground, #ffffff);
    border-color: var(--primary, #1d4ed8);
  }
  .tavola button:disabled { opacity: 0.65; cursor: not-allowed; }
  .tavola button:focus-visible, .tavola input:focus-visible, .tavola textarea:focus-visible, .tavola select:focus-visible {
    outline: 2px solid var(--primary, #1d4ed8);
    outline-offset: 2px;
  }
  .tavola-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .tavola-radio-row { display: flex; flex-wrap: wrap; gap: 8px; }
  .tavola-radio {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    min-width: 44px;
    padding: 0 10px;
    border: 1px solid var(--border, rgba(127, 127, 127, 0.5));
    border-radius: 6px;
    cursor: pointer;
  }
  .tavola-radio input { width: 20px; height: 20px; margin: 0; accent-color: var(--primary, #1d4ed8); }
  .tavola-notice {
    padding: 12px;
    border-radius: 6px;
    border: 1px solid var(--border, rgba(127, 127, 127, 0.5));
    display: grid;
    gap: 8px;
  }
  .tavola-error-box, .tavola-conflict { border-color: var(--destructive, #b42318); }
  .tavola-error-title { font-weight: 600; color: var(--destructive, #b42318); }
  .tavola-error-text { color: var(--destructive, #b42318); overflow-wrap: anywhere; }
  .tavola-issue-list { margin: 0; padding-inline-start: 1.25rem; display: grid; gap: 4px; }
  .tavola-muted { color: var(--muted-foreground, #6b7280); }
  .tavola-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
  .tavola-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 12px;
    border-radius: 6px;
    border: 1px solid var(--border, rgba(127, 127, 127, 0.35));
  }
  .tavola-row-text { display: grid; gap: 2px; min-width: 0; overflow-wrap: anywhere; }
  .tavola-state { font-weight: 600; }
  .tavola-notice p { overflow-wrap: anywhere; }
  .tavola-choice-list, .tavola-notice-list {
    margin: 0;
    padding-inline-start: 1.25rem;
    display: grid;
    gap: 6px;
    overflow-wrap: anywhere;
  }
  .tavola-result-stack section { display: grid; gap: 8px; }
  .tavola-metrics {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
    gap: 8px 16px;
    margin: 0;
  }
  .tavola-metrics dt { font-weight: 600; }
  .tavola-metrics dd { margin: 2px 0 0; overflow-wrap: anywhere; }
  .tavola-sr {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }
  .tavola-tabs { display: flex; flex-wrap: wrap; gap: 8px; }
  .tavola-tabs button[aria-pressed="true"] {
    border-color: var(--primary, #1d4ed8);
    background: var(--secondary, transparent);
    box-shadow: inset 0 -3px 0 var(--primary, #1d4ed8);
  }
  .tavola-card {
    display: grid;
    gap: 8px;
    padding: 12px;
    border-radius: 6px;
    border: 1px solid var(--border, rgba(127, 127, 127, 0.35));
    overflow-wrap: anywhere;
  }
  .tavola-card h4 { margin: 0; font-size: 1rem; font-weight: 600; }
  .tavola-card p { overflow-wrap: anywhere; }
  .tavola-card-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; }
  .tavola-pitch {
    margin: 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    font-family: inherit;
  }
  .tavola-details {
    border-radius: 6px;
    border: 1px solid var(--border, rgba(127, 127, 127, 0.35));
    padding: 0 10px;
  }
  .tavola-details summary {
    min-height: 44px;
    display: flex;
    align-items: center;
    cursor: pointer;
    font-weight: 600;
  }
  .tavola-details summary:focus-visible { outline: 2px solid var(--primary, #1d4ed8); outline-offset: 2px; }
  .tavola-details[open] { padding-bottom: 12px; }
  .tavola-details form { padding-top: 8px; }
  .tavola-dl { margin: 0; display: grid; gap: 4px; }
  .tavola-dl div { display: grid; gap: 2px; }
  .tavola-dl dt { font-weight: 600; }
  .tavola-dl dd { margin: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
  .tavola-inline-note { overflow-wrap: anywhere; }
  .tavola-turn-notes { display: grid; gap: 8px; }
  .tavola-turn-note-text { white-space: pre-wrap; overflow-wrap: anywhere; }
  .tavola-speaker-label-wrap { white-space: normal; }
  .tavola button.tavola-speaker-label {
    min-height: 0;
    min-width: 0;
    padding: 0 4px;
    margin-inline-start: 4px;
    border: none;
    border-radius: 4px;
    background: none;
    color: var(--muted-foreground, #6b7280);
    font-size: 0.85em;
    text-decoration: underline dotted;
    text-underline-offset: 2px;
    cursor: pointer;
  }
  .tavola-speaker-choices { display: inline-flex; flex-wrap: wrap; gap: 4px; margin-inline-start: 6px; vertical-align: baseline; }
  .tavola button.tavola-speaker-choice {
    min-height: 0;
    min-width: 0;
    padding: 2px 8px;
    font-size: 0.85em;
  }
  .tavola-speaker-status { display: grid; gap: 4px; }
  .tavola-history { overflow-wrap: anywhere; }
  .tavola-history section { display: grid; gap: 8px; }
  .tavola-history .tavola-row { align-items: stretch; }
  .tavola-history-select {
    flex: 1 1 180px;
    min-width: 0;
    display: block;
    text-align: start;
    background: transparent;
    border-color: transparent;
  }
  .tavola-history-entry.tavola-history-selected {
    border-color: var(--primary, #1d4ed8);
    box-shadow: inset 4px 0 0 var(--primary, #1d4ed8);
  }
  .tavola-history-selected .tavola-label { font-weight: 700; }
  @media (forced-colors: active) {
    .tavola button, .tavola input, .tavola textarea, .tavola select, .tavola-notice, .tavola-row, .tavola-radio, .tavola-card, .tavola-details {
      border: 1px solid ButtonText;
    }
    .tavola button.tavola-primary {
      forced-color-adjust: none;
      background: var(--primary, #1d4ed8); color: var(--primary-foreground, #ffffff); border-color: var(--primary, #1d4ed8);
    }
    .tavola-tabs button[aria-pressed="true"] { border-color: Highlight; }
    .tavola-history-entry.tavola-history-selected { border-color: Highlight; }
    .tavola-history-select { border-color: ButtonText; }
  }
` + PLAY_STYLES;
