import { useEffect, useMemo, useRef, useState } from 'react';
import type { CutoutResult } from '../engine';
import { inAppName } from '../lib/inapp';

interface Props {
  result: CutoutResult;
  /** The original photo, for the before/after comparison. */
  original: Blob;
}

/** Shows the cutout on a transparency checkerboard with a before/after slider, and saves the full-res PNG. */
export default function RemoveBgView({ result, original }: Props) {
  const cutUrl = useObjectUrl(result.png);
  const origUrl = useObjectUrl(original);

  // % of width showing the cutout (left); the original photo shows to the right of it.
  const [split, setSplit] = useState(100);
  const [msg, setMsg] = useState<string | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);

  const moveTo = (clientX: number) => {
    const r = boxRef.current!.getBoundingClientRect();
    setSplit(Math.max(0, Math.min(100, ((clientX - r.left) / r.width) * 100)));
  };

  const file = useMemo(() => new File([result.png], 'draw-me-no-bg.png', { type: 'image/png' }), [result.png]);
  const canShare =
    typeof navigator.share === 'function' && (typeof navigator.canShare !== 'function' || navigator.canShare({ files: [file] }));

  const save = () => {
    if (!cutUrl) return;
    const a = document.createElement('a');
    a.href = cutUrl;
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };
  const share = async () => {
    setMsg(null);
    try {
      await navigator.share({ files: [file] });
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setMsg('Sharing didn’t open. Use “Download PNG” instead.');
    }
  };

  const scaled = result.width !== result.originalWidth;

  return (
    <div className="stack full">
      <div
        className="compare checker"
        ref={boxRef}
        style={{ aspectRatio: `${result.width} / ${result.height}`, width: `min(100%, calc(68vh * ${result.width / result.height}))` }}
        onPointerDown={(e) => {
          dragging.current = true;
          (e.target as Element).setPointerCapture?.(e.pointerId);
          moveTo(e.clientX);
        }}
        onPointerMove={(e) => dragging.current && moveTo(e.clientX)}
        onPointerUp={() => (dragging.current = false)}
        onPointerCancel={() => (dragging.current = false)}
      >
        {origUrl && <img src={origUrl} alt="Original photo" draggable={false} style={{ clipPath: `inset(0 0 0 ${split}%)` }} />}
        {cutUrl && <img src={cutUrl} alt="Photo with the background removed" draggable={false} style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }} />}
        <div className="compare-handle" style={{ left: `${split}%` }} aria-hidden />
      </div>
      <p className="muted small">Drag across the picture to compare with the original.</p>

      <p className="small">
        <strong>
          {result.width} × {result.height}
        </strong>{' '}
        transparent PNG{scaled ? ` (scaled down from ${result.originalWidth} × ${result.originalHeight}, the largest size this tool makes)` : ', same size as your photo'}
      </p>

      <div className="controls">
        {!inAppName && (
          <button className="primary" onClick={save}>
            ⬇ Download PNG
          </button>
        )}
        {canShare && <button onClick={share}>📤 Share</button>}
      </div>
      {inAppName && !canShare && (
        <p className="warn small">{inAppName}'s browser can't save files. Open Draw Me in your browser to download it.</p>
      )}
      {msg && <p className="warn small">{msg}</p>}
    </div>
  );
}

/** Object URL for a blob, created and revoked by an effect (safe under StrictMode's double effects). */
function useObjectUrl(blob: Blob): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const u = URL.createObjectURL(blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob]);
  return url;
}
