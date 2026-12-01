import { useEffect, useRef, useState } from 'react';

/**
 * Shown the moment someone taps "Draw me!", while the photo is analysed (a few seconds, longer
 * the first time while the art tools download). It shows the photo turning into pencil, a
 * checklist driven by the real engine stages, and a progress bar that never stands still, so
 * nobody thinks the app froze.
 */

const STEPS = [
  { title: 'Looking at your photo', match: /preparing|reading|loading/i },
  { title: 'Finding the subject', match: /finding (people|the subject)|looking at faces/i },
  { title: 'Planning the lines', match: /outlin|tracing|studying|details/i },
  { title: 'Getting the shading ready', match: /shading|ready/i },
];

const QUIPS = [
  'Sharpening the pencil…',
  'Squinting at the shadows…',
  'Picking the softest graphite…',
  'Measuring with my thumb…',
  'Blowing away eraser crumbs…',
  'Finding the best angle…',
  'Stretching my drawing hand…',
];

function stepIndex(stage: string, previous: number): number {
  for (let i = STEPS.length - 1; i >= 0; i--) if (STEPS[i].match.test(stage)) return Math.max(i, previous);
  return previous; // unknown stage text: never go backwards
}

interface Props {
  photoUrl: string | null;
  stage: string;
}

export default function PrepView({ photoUrl, stage }: Props) {
  const stepRef = useRef(0);
  stepRef.current = stepIndex(stage, stepRef.current);
  const step = stepRef.current;

  // Time since this step started: the bar creeps forward inside each step.
  const [now, setNow] = useState(() => performance.now());
  const startedRef = useRef({ step: -1, at: performance.now(), t0: performance.now() });
  if (startedRef.current.step !== step) startedRef.current = { ...startedRef.current, step, at: performance.now() };
  useEffect(() => {
    const id = setInterval(() => setNow(performance.now()), 250);
    return () => clearInterval(id);
  }, []);
  const inStep = (now - startedRef.current.at) / 1000;
  const creep = 1 - Math.exp(-inStep / 4); // approaches 1, never reaches it
  const progress = Math.min(0.97, (step + 0.15 + 0.8 * creep) / STEPS.length);
  const total = (now - startedRef.current.t0) / 1000;

  const quip = QUIPS[Math.floor(total / 2.6) % QUIPS.length];
  // Frame takes the photo's own shape, so the pencil effects stay on the photo.
  const [ratio, setRatio] = useState<number | null>(null);

  return (
    <section className="prep fade-in" aria-busy="true">
      <div
        className="prep-frame"
        style={ratio ? { aspectRatio: `${ratio}`, width: `min(100%, 460px, calc(52vh * ${ratio}))` } : undefined}
      >
        {/* Only opacity and transform are animated (GPU-cheap): animating filters, clip-paths or
            blend modes on a big photo froze slower phones for over a minute. */}
        {photoUrl && (
          <>
            <img
              className="prep-photo"
              src={photoUrl}
              alt=""
              onLoad={(e) => setRatio(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight || null)}
            />
            <img className="prep-photo prep-graphite" src={photoUrl} alt="" />
          </>
        )}
        <div className="prep-hatch-track" aria-hidden>
          <div className="prep-hatch" />
        </div>
        <div className="prep-scan" aria-hidden />
        <div className="prep-pencil-track" aria-hidden>
          <span className="prep-pencil">✏️</span>
        </div>
      </div>

      <div className="prep-card">
        <div className="prep-head">
          <strong>Getting your sketch ready</strong>
          <span className="prep-pct">{Math.round(progress * 100)}%</span>
        </div>
        <div className="progress prep-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
          <div style={{ width: `${progress * 100}%` }} />
        </div>

        <ol className="prep-steps">
          {STEPS.map((s, i) => (
            <li key={s.title} className={i < step ? 'done' : i === step ? 'active' : 'todo'}>
              <span className="prep-dot" aria-hidden>
                {i < step ? '✓' : ''}
              </span>
              {s.title}
            </li>
          ))}
        </ol>

        <p className="prep-quip" aria-live="polite">
          {quip}
        </p>
        {total > 8 && <p className="muted small">The first drawing takes a little longer while the art tools load. Next time is quicker.</p>}
      </div>
    </section>
  );
}
