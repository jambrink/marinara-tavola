import { Fragment, type RefObject } from "react";
import { shortPlaceLabel, type WelcomeBackModel } from "../pure.ts";

// Inline Welcome back card above the latest turn (r20 return-card structure).
// All fields come from the pinned WelcomeBackModel built from read turns only.
export function WelcomeBackCard({
  model,
  cardRef,
  primaryButtonRef,
  onClose,
  onResume,
  onContinueDraft,
  onReadLast,
  onJumpRecap,
  onOpenPerson,
}: {
  model: WelcomeBackModel;
  cardRef: RefObject<HTMLElement | null>;
  primaryButtonRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onResume: () => void;
  onContinueDraft: () => void;
  onReadLast: () => void;
  onJumpRecap: (turnId: string) => void;
  onOpenPerson: (personId: string, trigger: HTMLButtonElement) => void;
}) {
  const locationLabel = shortPlaceLabel(model.location);
  return (
    <section
      className="return-card"
      id="returnCard"
      data-testid="welcome-back-card"
      aria-labelledby="tavola-return-title"
      data-unread={model.unread ? "true" : "false"}
      data-anchor-turn-id={model.anchorTurnId}
      ref={cardRef}
    >
      <div className="return-top">
        <p className="check-kicker">Welcome back</p>
        <button type="button" className="return-close" data-testid="welcome-back-close" onClick={onClose}>
          Close
        </button>
      </div>
      <h2
        className="return-title"
        id="tavola-return-title"
        title={locationLabel === model.location ? undefined : model.location}
      >
        {locationLabel}
      </h2>
      <p className="return-when">{model.whenLine}</p>
      <div className="return-block" data-testid="welcome-back-with-you">
        <span className="return-k">With you</span>
        {model.people.length === 0 ? (
          <p className="return-aim">Only you here.</p>
        ) : (
          <p className="return-who">
            {model.people.map((person, index) => (
              <Fragment key={person.id}>
                {index > 0 ? <span className="return-sep">, </span> : null}
                <button
                  type="button"
                  className="return-name"
                  data-testid="welcome-back-person"
                  data-person-id={person.id}
                  aria-haspopup="dialog"
                  onClick={(event) => onOpenPerson(person.id, event.currentTarget)}
                >
                  {person.label}
                </button>
              </Fragment>
            ))}
          </p>
        )}
      </div>
      {model.thread ? (
        <div className="return-block" data-testid="welcome-back-thread">
          <span className="return-k">{model.thread.label}</span>
          <p className="return-aim">{model.thread.text}</p>
        </div>
      ) : null}
      {model.unread ? (
        <div className="return-block return-new" data-testid="welcome-back-new-turn">
          <span className="return-k">{model.newTurnLabel}</span>
          <p className="return-aim">
            Written while you were away. It is just below; nothing of it is summed up here, so you read it
            first.
          </p>
        </div>
      ) : null}
      {model.showDraft ? (
        <div className="return-block" data-testid="welcome-back-draft">
          <span className="return-k">Your draft · {model.draftKindLabel}</span>
          <p className="return-draft">{model.draftText}</p>
        </div>
      ) : null}
      <div className="return-actions">
        <button
          type="button"
          className="btn primary"
          id="returnPrimaryBtn"
          data-testid="welcome-back-resume"
          ref={primaryButtonRef}
          onClick={onResume}
        >
          Resume
        </button>
        {model.showDraft ? (
          <button
            type="button"
            className="btn secondary"
            data-testid="welcome-back-continue-draft"
            onClick={onContinueDraft}
          >
            Continue draft
          </button>
        ) : null}
        <button type="button" className="page-turn" data-testid="welcome-back-read-last" onClick={onReadLast}>
          {model.primaryReadLabel}
        </button>
      </div>
      {model.recaps.length > 0 ? (
        <div className="return-recaps-wrap" data-testid="welcome-back-recaps">
          <span className="return-k">Last turns</span>
          <ul className="recap-list return-recaps">
            {model.recaps.map((row) => (
              <li key={row.turnId}>
                <button
                  type="button"
                  className="recap-btn"
                  data-testid="welcome-back-recap"
                  data-turn-id={row.turnId}
                  onClick={() => onJumpRecap(row.turnId)}
                >
                  <span className="recap-meta">{row.meta}</span>
                  <span className="recap-text">{row.recap}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
