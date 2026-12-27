import { useEffect, useMemo, useState } from "react";
import { idleDieModel, settledDieModel, spinDieModel } from "./d20.ts";

export function Die20({
  face = null,
  settled = false,
  className,
}: {
  face?: string | null;
  settled?: boolean;
  className?: string;
}) {
  const model = useMemo(() => {
    if (face !== null) return settledDieModel(face);
    if (settled) return settledDieModel("20");
    return idleDieModel();
  }, [face, settled]);
  return (
    <svg
      className={className}
      viewBox="-30 -30 60 60"
      aria-hidden="true"
      focusable="false"
      data-die-face={face ?? undefined}
    >
      {model.polygons.map((poly, index) => (
        <polygon
          key={index}
          points={poly.points}
          fill={poly.fill}
          stroke="color-mix(in srgb, var(--amber) 62%, transparent)"
          strokeWidth=".65"
          strokeLinejoin="round"
        />
      ))}
      {model.text ? (
        <text
          x={model.text.x}
          y={model.text.y}
          textAnchor="middle"
          dominantBaseline="central"
          fill="#f2dca8"
          fontFamily="Georgia, 'Times New Roman', serif"
          fontWeight="700"
          fontSize={model.text.size}
        >
          {model.text.label}
        </text>
      ) : null}
    </svg>
  );
}

// Decorative tumble while a real resolution job is running. It never shows an
// outcome or a number before the server commits one, so it is aria-hidden and
// has no fake Skip button. Reduced motion renders the still die immediately.
export function TumblingDie({ reducedMotion }: { reducedMotion: boolean }) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (reducedMotion) {
      setTick(0);
      return;
    }
    let raf = 0;
    const start = performance.now();
    let lastPaint = 0;
    const frame = (now: number) => {
      if (now - lastPaint >= 32) {
        lastPaint = now;
        setTick(((now - start) % 1400) / 1400);
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [reducedMotion]);

  const model = useMemo(() => (reducedMotion ? idleDieModel() : spinDieModel(tick)), [reducedMotion, tick]);
  return (
    <span className="rolling-die-svg" aria-hidden="true">
      <svg viewBox="-30 -30 60 60" focusable="false">
        {model.polygons.map((poly, index) => (
          <polygon
            key={index}
            points={poly.points}
            fill={poly.fill}
            stroke="color-mix(in srgb, var(--amber) 62%, transparent)"
            strokeWidth=".65"
            strokeLinejoin="round"
          />
        ))}
      </svg>
    </span>
  );
}
