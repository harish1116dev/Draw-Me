import { useEffect, useRef, useState } from 'react';
import { makeDrawing, PRESETS, warmUp, type Drawing, type Effort } from '../engine';
import { EffortChoice } from '../components/Options';
import DrawView from '../components/DrawView';
import PrepView from '../components/PrepView';
import { compressImage, uploadPhoto } from '../lib/track';

type Phase = 'pick' | 'working' | 'drawing';

export default function Studio() {
  const [file, setFile] = useState<Blob | null>(null);
  /** A JPEG copy of the photo: shown on screen and used for drawing (HEIC can't be shown by most browsers). */
  const [preview, setPreview] = useState<Blob | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [effort, setEffort] = useState<Effort>('perfect');
  const [phase, setPhase] = useState<Phase>('pick');
  const [stage, setStage] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [drawing, setDrawing] = useState<Drawing | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const cameraRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);
  const topRef = useRef<HTMLElement>(null);

  useEffect(() => warmUp(effort), [effort]);
  useEffect(() => () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);

  const openPhoto = async (f: File) => {
    setError(null);
    setFile(null);
    setPreview(null);
    setPreviewUrl(null);
    setOpening(true);
    try {
      // Open the photo right away (HEIC, huge photos and EXIF rotation are handled in
      // lib/decode.ts), so any problem shows up now instead of after pressing the button.
      const small = await compressImage(f, 1600, 0.9);
      setFile(f);
      setPreview(small);
      setPreviewUrl(URL.createObjectURL(small));
    } catch (err) {
      console.error(err);
      setError(err instanceof Error ? err.message : "Couldn't open this photo.");
    } finally {
      setOpening(false);
    }
  };

  const onPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) void openPhoto(f);
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const f = [...e.dataTransfer.files].find((x) => x.type.startsWith('image/') || /\.(heic|heif)$/i.test(x.name));
    if (f) void openPhoto(f);
  };

  const start = async () => {
    if (!file) return;
    // Instant feedback: switch screens right away, buzz on Android, and bring the progress into view.
    navigator.vibrate?.(12);
    setStage('Preparing photo');
    setPhase('working');
    setError(null);
    requestAnimationFrame(() => topRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    try {
      const photo = await compressImage(preview ?? file);
      // Save in the background; never block or fail the drawing because of the network.
      uploadPhoto(photo, effort).catch((e) => console.warn('upload failed', e));
      const seed = (Math.random() * 2 ** 31) | 0;
      const d = await makeDrawing(photo, effort, seed, setStage);
      setDrawing(d);
      setPhase('drawing');
    } catch (e) {
      console.error(e);
      setError(e instanceof Error ? e.message : 'Something went wrong.');
      setPhase('pick');
    }
  };

  if (phase === 'drawing' && drawing) {
    return (
      <section className="stack fade-in" ref={topRef}>
        <DrawView drawing={drawing} durationSec={PRESETS[effort].drawSeconds} />
        <button
          className="ghost"
          onClick={() => {
            setPhase('pick');
            setDrawing(null);
          }}
        >
          ✏️ Draw another
        </button>
      </section>
    );
  }

  if (phase === 'working') {
    return (
      <section ref={topRef}>
        <PrepView photoUrl={previewUrl} stage={stage} />
      </section>
    );
  }

  const ready = !!file && !opening;

  return (
    <section className="stack" ref={topRef}>
      <div className="step-title">
        <span className="step-num">1</span> Pick a photo
      </div>
      <div
        className={`photo-pick${dragOver ? ' drag' : ''}${previewUrl ? ' has-photo' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
      >
        {previewUrl ? (
          <div className="preview-wrap fade-in">
            <img src={previewUrl} alt="Your photo" />
            <span className="ready-badge">✓ Photo ready</span>
          </div>
        ) : opening ? (
          <div className="skeleton" aria-busy="true">
            <span>Opening your photo…</span>
          </div>
        ) : (
          <button type="button" className="empty-pick" onClick={() => galleryRef.current?.click()}>
            <span className="empty-icon" aria-hidden>
              🧑‍🎨
            </span>
            <strong>Choose a photo to sketch</strong>
            <small>People, pets, costumes, objects or a whole scene. I'll draw it stroke by stroke.</small>
            <small className="drop-hint">or drop a photo here</small>
          </button>
        )}
        <div className="row">
          <button onClick={() => cameraRef.current?.click()}>📷 Take photo</button>
          <button onClick={() => galleryRef.current?.click()}>{previewUrl ? '🔄 Change photo' : '🖼️ Choose photo'}</button>
        </div>
        <input ref={cameraRef} type="file" accept="image/*,.heic,.heif" capture="user" hidden onChange={onPick} />
        <input ref={galleryRef} type="file" accept="image/*,.heic,.heif" hidden onChange={onPick} />
      </div>

      <div className="step-title">
        <span className="step-num">2</span> Choose a style
      </div>
      <EffortChoice value={effort} onChange={setEffort} />

      {error && (
        <div className="error-card" role="alert">
          <span aria-hidden>⚠️</span>
          <p>{error}</p>
        </div>
      )}

      <div className="cta-bar">
        <button className={`primary big-btn cta${ready ? ' cta-ready' : ''}`} disabled={!ready} onClick={start}>
          {opening ? 'Opening photo…' : ready ? '✏️ Draw me!' : 'Pick a photo first'}
        </button>
      </div>
    </section>
  );
}
