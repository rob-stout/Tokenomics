import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';

interface Props {
  label: string;
  utilization: number;
  pace: number;
  sublabel: string;
  /** When true, paints with the long-window color (brand-300 / brand-500). */
  isLong?: boolean;
}

const BAR_HEIGHT = 6;
const BAR_FILL_MS = 500;
const PACE_SLIDE_MS = 800;
/** Brand Bars curve (tokens.css --ease-bars, Tokens.Motion.barFill on the Mac). */
const BARS_EASING = 'cubic-bezier(0.25, 0.46, 0.45, 0.94)';

function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Rolls the number up with the bar fill (brand Bars curve, approximated). */
function useCountUp(target: number, duration: number): number {
  const [value, setValue] = useState(prefersReducedMotion() ? target : 0);
  useEffect(() => {
    if (prefersReducedMotion()) { setValue(target); return; }
    let frame = 0;
    // Counts from 0 like the bar it labels, which always builds in from the left.
    const from = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min((now - start) / duration, 1);
      const eased = 1 - Math.pow(1 - t, 2.2);
      setValue(Math.round(from + (target - from) * eased));
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target]);
  return value;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** Centres the pace dot on its fraction of the track. */
function paceLeft(pace: number): string {
  return `calc(${pace * 100}% - ${BAR_HEIGHT / 2}px)`;
}

export function UsageBar({ label, utilization, pace, sublabel, isLong = false }: Props) {
  const target = clamp(utilization / 100, 0, 1);
  const clampedPace = clamp(pace, 0, 1);
  const showPaceMarker = clampedPace > 0.01 && clampedPace < 0.99;

  // Same choreography as the Mac popover: the fill grows in 500ms while the
  // pace dot slides in over 800ms, so the dot lands last and draws the eye.
  // Both always start from the left edge — on mount (popup open; the popup
  // remounts bars on tab switch and refresh) and whenever the value changes —
  // instead of travelling from wherever they were. The style holds the final
  // position and the animation plays on top, so reduced motion just skips it.
  // A layout effect starts it before the first paint, so the final position
  // never flashes. Pace isn't a dependency: it creeps every render with the clock.
  const fillRef = useRef<HTMLDivElement>(null);
  const paceRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (prefersReducedMotion()) return;
    const fill = fillRef.current?.animate(
      [{ width: '0%' }, { width: `${target * 100}%` }],
      { duration: BAR_FILL_MS, easing: BARS_EASING },
    );
    const paceDot = paceRef.current?.animate(
      [{ left: `${-BAR_HEIGHT / 2}px` }, { left: paceLeft(clampedPace) }],
      { duration: PACE_SLIDE_MS, easing: BARS_EASING },
    );
    return () => {
      fill?.cancel();
      paceDot?.cancel();
    };
  }, [target]);
  const shownPercent = useCountUp(Math.round(utilization), BAR_FILL_MS);

  return (
    <div class={`usage-bar${isLong ? ' usage-bar--long' : ''}`}>
      <div class="usage-bar__header">
        <span class="usage-bar__label">{label}</span>
        <span class="usage-bar__value">{shownPercent}%</span>
      </div>

      <div class="usage-bar__track">
        <div
          ref={fillRef}
          class="usage-bar__fill"
          style={{ width: `${target * 100}%` }}
        />
        {showPaceMarker ? (
          <div
            ref={paceRef}
            class="usage-bar__pace"
            style={{ left: paceLeft(clampedPace) }}
          />
        ) : null}
      </div>

      <span class="usage-bar__sublabel">{sublabel}</span>
    </div>
  );
}
