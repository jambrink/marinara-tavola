import { rollBonusDisplay } from "../pure.ts";
import { formatReaderTurnRoll } from "../reader/page.ts";
import type { ReaderTurnView } from "../reader/types.ts";
import { Die20 } from "./dice.tsx";
import { rollBandClass } from "./model.ts";

export function RollResultBand({
  turn,
  allTurns,
  testIdPrefix,
}: {
  turn: ReaderTurnView;
  allTurns: readonly ReaderTurnView[];
  testIdPrefix?: string;
}) {
  const formatted = turn.roll ? formatReaderTurnRoll(turn, allTurns) : null;
  if (!formatted) return null;
  const classes = rollBandClass(formatted.band);
  const tid = (suffix: string) => (testIdPrefix ? `${testIdPrefix}-${suffix}` : undefined);

  if (formatted.instant) {
    return (
      <div
        className={`roll-instant ${classes}`}
        data-band={formatted.band}
        data-die={formatted.dieFace}
        data-testid={tid("result")}
        role="group"
        tabIndex={-1}
        aria-label={`Roll result: ${formatted.bandLabel}`}
      >
        <span className="die-tiny" aria-hidden="true">
          <Die20 face={formatted.dieFace} />
        </span>
        <span className="roll-instant-line" data-testid={tid("line")}>
          {formatted.line}
        </span>
      </div>
    );
  }

  const bonus =
    turn.check && turn.roll
      ? rollBonusDisplay({
          baseTier: turn.check.baseTier,
          tier: turn.check.tier,
          edge: turn.check.edge,
        })
      : null;

  return (
    <div
      className={`roll-line ${classes}`}
      data-band={formatted.band}
      data-testid={tid("result")}
      role="group"
      tabIndex={-1}
      aria-label={`Roll result: ${formatted.bandLabel}`}
    >
      <span className="die-mini" aria-hidden="true">
        <Die20 face={formatted.dieFace} />
      </span>
      <div className="roll-result-copy">
        <p className="roll-result-title">
          <span data-testid={tid("band")}>{formatted.title}</span>
        </p>
        {formatted.naturalNote ? <p className="roll-strength-line">{formatted.naturalNote}</p> : null}
        <p className="roll-line-text" data-testid={tid("line")}>
          {formatted.line}
        </p>
        <p className="roll-facts">
          <span className="roll-fact">
            <span className="roll-fact-k">Die</span>{" "}
            <span data-testid={tid("dice")}>{turn.roll?.dice.join(", ")}</span>
          </span>
          <span className="roll-fact-sep" aria-hidden="true">
            {" · "}
          </span>
          <span className="roll-fact">
            <span className="roll-fact-k">Total</span>{" "}
            <span data-testid={tid("total")}>{formatted.total}</span>
          </span>
          {bonus ? (
            <>
              <span className="roll-fact-sep" aria-hidden="true">
                {" · "}
              </span>
              <span className="roll-fact" data-testid={tid("bonus")}>
                {bonus.edge.kind === "strength"
                  ? `+${bonus.bonus} (${bonus.edge.label})`
                  : `−${Math.abs(bonus.bonus)} (${bonus.edge.label})`}
              </span>
            </>
          ) : null}
        </p>
      </div>
    </div>
  );
}

// The stamp on an offering Turn's action line once its stored roll is known.
export function RollStamp({ turn, allTurns }: { turn: ReaderTurnView; allTurns: readonly ReaderTurnView[] }) {
  const checkId = turn.check?.id;
  if (!checkId || turn.kind !== "act" || turn.roll !== null) return null;
  const rollTurn = allTurns.find((entry) => entry.roll?.checkId === checkId);
  if (!rollTurn) return null;
  const formatted = formatReaderTurnRoll(rollTurn, allTurns);
  if (!formatted) return null;
  return (
    <span
      className={`roll-stamp${formatted.band === "miss" || formatted.band === "critical_miss" ? " is-miss" : ""}`}
    >
      {formatted.total} · {formatted.bandLabel.toLowerCase()}
    </span>
  );
}
