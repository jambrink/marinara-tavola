import type { HintViewModel } from "../hints.ts";

export function HintCard({ view, onGotIt }: { view: HintViewModel; onGotIt: () => void }) {
  const className = view.where === "stream" ? "first-note in-stream" : "first-note";
  return (
    <section
      className={className}
      data-hint={view.id}
      data-testid={`hint-${view.id}`}
      role="note"
      aria-label={view.kicker}
    >
      <div className="first-note-head">
        <p className="first-note-kicker">{view.kicker}</p>
        <button
          type="button"
          className="first-note-ok"
          data-testid={`hint-${view.id}-got-it`}
          onClick={onGotIt}
        >
          Got it
        </button>
      </div>
      <p className="first-note-text">{view.text}</p>
    </section>
  );
}
