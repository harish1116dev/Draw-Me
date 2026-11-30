import { useEffect, useRef, useState } from 'react';
import { Pen, renderVideo, type Drawing } from '../engine';

const SPEEDS = [1, 1.5, 2]; // max 2x, and no skipping

type VideoState =
  | { status: 'rendering'; progress: number }
  | { status: 'ready'; file: File; url: string }
  | { status: 'unsupported' }
  | { status: 'error' };

interface Props {
  drawing: Drawing;
  durationSec: number;
}

export default function DrawView({ drawing, durationSec }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const penRef = useRef<Pen | null>(null);
  const [progress, setProgress] = useState(0);
  const [paused, setPaused] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [finished, setFinished] = useState(false);
  const [video, setVideo] = useState<VideoState>({ status: 'rendering', progress: 0 });
  const [shareMsg, setShareMsg] = useState<string | null>(null);

  // Live animation.
  useEffect(() => {
    const wrap = wrapRef.current!;
    const canvas = canvasRef.current!;
    const overlay = overlayRef.current!;
    // Fit the drawing to the screen, at device resolution for crisp lines.
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const maxW = wrap.clientWidth;
    const maxH = window.innerHeight * 0.68;
    const aspect = drawing.height / drawing.width;
    const cssW = Math.min(maxW, maxH / aspect);
    const cssH = cssW * aspect;
    for (const c of [canvas, overlay]) {
      c.style.width = `${cssW}px`;
      c.style.height = `${cssH}px`;
      c.width = Math.round(cssW * dpr);
      c.height = Math.round(cssH * dpr);
    }
    wrap.style.height = `${cssH}px`;

    const pen = new Pen(canvas, overlay, drawing);
    penRef.current = pen;
    setFinished(false);
    setProgress(0);
    pen.onProgress = setProgress;
    pen.onDone = () => setFinished(true);
    pen.start(durationSec);
    // Dev-only hook for automated screenshots (users can't skip).
    if (import.meta.env.DEV) (window as unknown as { __finishDrawing?: () => void }).__finishDrawing = () => pen.finish();
    return () => pen.stop();
  }, [drawing, durationSec]);

  // Story video, rendered in the background while the user watches.
  useEffect(() => {
    setVideo({ status: 'rendering', progress: 0 });
    const job = renderVideo(drawing, durationSec, (p) => setVideo({ status: 'rendering', progress: p }));
    let url: string | null = null;
    job.promise
      .then((blob) => {
        const file = new File([blob], 'draw-me.mp4', { type: 'video/mp4' });
        url = URL.createObjectURL(file);
        setVideo({ status: 'ready', file, url });
      })
      .catch((e: Error & { unsupported?: boolean }) => {
        console.warn('video render failed', e);
        setVideo({ status: e.unsupported ? 'unsupported' : 'error' });
      });
    return () => {
      job.cancel();
      if (url) URL.revokeObjectURL(url);
    };
  }, [drawing, durationSec]);

  const togglePause = () => {
    const pen = penRef.current;
    if (!pen) return;
    pen.paused = !pen.paused;
    setPaused(pen.paused);
  };
  const cycleSpeed = () => {
    const next = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
    setSpeed(next);
    if (penRef.current) penRef.current.speed = next;
  };
  const downloadPng = () => {
    canvasRef.current!.toBlob((b) => b && download(URL.createObjectURL(b), 'draw-me.png'), 'image/png');
  };

  const canShareFiles =
    video.status === 'ready' && typeof navigator.canShare === 'function' && navigator.canShare({ files: [video.file] });

  const share = async () => {
    if (video.status !== 'ready') return;
    setShareMsg(null);
    try {
      // Files only: adding text/title makes Instagram ignore the video on some phones.
      await navigator.share({ files: [video.file] });
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setShareMsg('Sharing failed. Save the video and post it from Instagram.');
    }
  };

  return (
    <div className="drawview">
      <div className="canvas-wrap" ref={wrapRef}>
        <canvas ref={canvasRef} className="paper" />
        <canvas ref={overlayRef} className="overlay" />
      </div>
      <div className="progress">
        <div style={{ width: `${Math.round(progress * 100)}%` }} />
      </div>

      {!finished ? (
        <div className="controls">
          <button onClick={togglePause}>{paused ? '▶ Resume' : '⏸ Pause'}</button>
          <button onClick={cycleSpeed}>{speed}× speed</button>
        </div>
      ) : (
        <div className="stack full">
          {video.status === 'rendering' && (
            <button className="primary big-btn" disabled>
              🎬 Making your video… {Math.round(video.progress * 100)}%
            </button>
          )}
          {video.status === 'ready' && canShareFiles && (
            <button className="insta big-btn" onClick={share}>
              Share to Instagram Story
            </button>
          )}
          <div className="controls">
            {video.status === 'ready' && (
              <button className={canShareFiles ? '' : 'primary'} onClick={() => download(video.url, 'draw-me.mp4')}>
                ⬇ Save video
              </button>
            )}
            <button onClick={downloadPng}>🖼️ Save picture</button>
          </div>
          {video.status === 'unsupported' && (
            <p className="muted small">Video isn't supported in this browser. Update Chrome/Safari to get the video.</p>
          )}
          {video.status === 'error' && <p className="warn small">Couldn't make the video this time.</p>}
          {shareMsg && <p className="warn small">{shareMsg}</p>}
        </div>
      )}
    </div>
  );
}

function download(url: string, name: string) {
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
}
