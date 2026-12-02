import { useEffect, useRef, useState } from 'react';
import { Pen, renderVideo, STORY_SHARE_SECONDS, type Drawing } from '../engine';
import { inAppName, siteHost, siteUrl } from '../lib/inapp';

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
  /** ~15 s video for "Share to Instagram" (Instagram cuts shared videos at 15 s). */
  const [video, setVideo] = useState<VideoState>({ status: 'rendering', progress: 0 });
  /** ~1 min video for "Save video" (a Story posted from the gallery can be a full minute). */
  const [longVideo, setLongVideo] = useState<VideoState>({ status: 'rendering', progress: 0 });
  const [shareMsg, setShareMsg] = useState<string | null>(null);
  const [tip, setTip] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(siteUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setShareMsg(`Copy this link: ${siteUrl}`);
    }
  };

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

  // Videos, rendered in the background while the user watches: the short Story video first
  // (needed for the main button), then the one-minute version for saving.
  useEffect(() => {
    setVideo({ status: 'rendering', progress: 0 });
    setLongVideo({ status: 'rendering', progress: 0 });
    let job: { cancel: () => void } | null = null;
    let cancelled = false;
    const urls: string[] = [];
    const make = (maxSeconds: number | undefined, set: (v: VideoState) => void) => {
      const j = renderVideo(drawing, durationSec, siteHost, (p) => set({ status: 'rendering', progress: p }), maxSeconds);
      job = j;
      return j.promise.then(
        (blob) => {
          const file = new File([blob], 'draw-me.mp4', { type: 'video/mp4' });
          const url = URL.createObjectURL(file);
          urls.push(url);
          set({ status: 'ready', file, url });
          return true;
        },
        (e: Error & { unsupported?: boolean }) => {
          if (cancelled) return false;
          console.warn('video render failed', e);
          set({ status: e.unsupported ? 'unsupported' : 'error' });
          return false;
        },
      );
    };
    void make(STORY_SHARE_SECONDS, setVideo).then((ok) => {
      if (cancelled) return;
      if (ok) void make(undefined, setLongVideo);
      else setLongVideo({ status: 'error' });
    });
    return () => {
      cancelled = true;
      job?.cancel();
      for (const u of urls) URL.revokeObjectURL(u);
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

  // Prepare the finished picture as soon as drawing ends, so sharing it needs no waiting
  // inside the tap (iPhone Safari only allows sharing directly in the tap).
  const pictureRef = useRef<File | null>(null);
  useEffect(() => {
    if (!finished) return;
    canvasRef.current?.toBlob((b) => {
      if (b) pictureRef.current = new File([b], 'draw-me.png', { type: 'image/png' });
    }, 'image/png');
  }, [finished]);

  const canShare = (file: File) =>
    typeof navigator.share === 'function' &&
    (typeof navigator.canShare !== 'function' || navigator.canShare({ files: [file] }));

  /**
   * One tap to Instagram: opens the phone's share sheet (pick Instagram → Story).
   * Shares the video when it's ready, the picture if this phone can't make the video,
   * and falls back to saving the file when the browser can't share files at all.
   */
  const shareToInstagram = async () => {
    setShareMsg(null);
    setTip(null);
    const file = video.status === 'ready' ? video.file : pictureRef.current;
    if (!file) return;
    // Saved (not shared) files are posted from the gallery, where a Story can be a full minute.
    const saveFile = longVideo.status === 'ready' ? longVideo.file : file;
    if (inAppName && !canShare(file)) {
      // In-app browsers can't download files either, so don't pretend it was saved.
      setShareMsg(`${inAppName}'s browser can't share or save videos. Open Draw Me in your browser (see the top of the page) and draw again.`);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    if (!canShare(file)) {
      download(URL.createObjectURL(saveFile), saveFile.name);
      setShareMsg('Saved to your phone. Open Instagram → Your story → pick it from your gallery.');
      return;
    }
    try {
      // Files only: adding text/title makes Instagram ignore the video on some phones.
      await navigator.share({ files: [file] });
      setTip('In Instagram, add a Link sticker and paste the link so friends can tap through to Draw Me. (Use “Copy link” below.) Want the slower 1-minute version? Tap “Save video” and add it to your Story from your gallery.');
    } catch (e) {
      if ((e as Error).name === 'AbortError') return; // user closed the share sheet
      download(URL.createObjectURL(saveFile), saveFile.name);
      setShareMsg('Sharing didn’t open, so it’s saved instead. Open Instagram → Your story → pick it from your gallery.');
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
          <button className="insta big-btn" onClick={shareToInstagram} disabled={video.status === 'rendering'}>
            {video.status === 'rendering'
              ? `Preparing your Story… ${Math.round(video.progress * 100)}%`
              : 'Share to Instagram Story'}
          </button>
          <div className="controls">
            {!inAppName && longVideo.status === 'rendering' && video.status === 'ready' && (
              <button disabled>⏳ Making 1-min video… {Math.round(longVideo.progress * 100)}%</button>
            )}
            {!inAppName && (longVideo.status === 'ready' || video.status === 'ready') && longVideo.status !== 'rendering' && (
              <button
                onClick={() =>
                  longVideo.status === 'ready' ? download(longVideo.url, 'draw-me.mp4') : video.status === 'ready' && download(video.url, 'draw-me.mp4')
                }
              >
                ⬇ Save video
              </button>
            )}
            {!inAppName && <button onClick={downloadPng}>🖼️ Save picture</button>}
            <button onClick={copyLink}>{copied ? '✓ Link copied' : '🔗 Copy link'}</button>
          </div>
          {tip && <p className="tip small">{tip}</p>}
          {video.status === 'unsupported' && (
            <p className="muted small">This browser can't make the video, so the picture is shared instead.</p>
          )}
          {video.status === 'error' && <p className="warn small">Couldn't make the video this time, so the picture is shared instead.</p>}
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
