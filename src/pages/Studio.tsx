import { useEffect, useRef, useState } from 'react';
import { makeDrawing, PRESETS, removeBackground, warmUp, warmUpBackgroundRemover, type CutoutResult, type Drawing } from '../engine';
import { ModeChoice, type Mode } from '../components/Options';
import DrawView from '../components/DrawView';
import RemoveBgView from '../components/RemoveBgView';
import { compressImage, uploadPhoto } from '../lib/track';

type Phase = 'pick' | 'working' | 'drawing' | 'cutout';

export default function Studio() {
  const [file, setFile] = useState<Blob | null>(null);
  /** A small JPEG copy of the photo for showing on screen (HEIC can't be shown by most browsers). */
  const [preview, setPreview] = useState<Blob | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [mode, setMode] = useState<Mode>('perfect');
  const [phase, setPhase] = useState<Phase>('pick');
  const [stage, setStage] = useState('');
  const [fraction, setFraction] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drawing, setDrawing] = useState<Drawing | null>(null);
  const [cut, setCut] = useState<CutoutResult | null>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (mode !== 'removebg') warmUp(mode);
  }, [mode]);
  useEffect(() => () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);

  const onPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setError(null);
    setFile(null);
    setPreview(null);
    setPreviewUrl(null);
    setOpening(true);
    // Every mode starts with background removal: start loading the model now.
    warmUpBackgroundRemover();
    try {
      // Opening the photo here (not later) means HEIC / huge photos are handled, and any
      // problem shows up right away instead of after pressing the button.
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

  const onStage = (s: string, f?: number) => {
    setStage(s);
    setFraction(f ?? null);
  };

  const start = async () => {
    if (!file) return;
    setPhase('working');
    setError(null);
    try {
      if (mode === 'removebg') {
        // Log a small copy in the background (needs supabase/migrations/0002_removebg.sql).
        compressImage(preview ?? file)
          .then((small) => uploadPhoto(small, 'removebg'))
          .catch((e) => console.warn('upload failed', e));
        // The original file, not a compressed copy: the PNG keeps the photo's full resolution.
        const r = await removeBackground(file, onStage);
        setCut(r);
        setPhase('cutout');
        return;
      }
      onStage('Preparing photo');
      const photo = await compressImage(preview ?? file);
      // Save in the background; never block or fail the drawing because of the network.
      uploadPhoto(photo, mode).catch((e) => console.warn('upload failed', e));
      const seed = (Math.random() * 2 ** 31) | 0;
      const d = await makeDrawing(photo, mode, seed, onStage);
      setDrawing(d);
      setPhase('drawing');
    } catch (e) {
      console.error(e);
      setError(e instanceof Error ? e.message : 'Something went wrong.');
      setPhase('pick');
    } finally {
      setFraction(null);
    }
  };

  const reset = () => {
    setPhase('pick');
    setDrawing(null);
    setCut(null);
  };

  if (phase === 'drawing' && drawing && mode !== 'removebg') {
    return (
      <section className="stack">
        <DrawView drawing={drawing} durationSec={PRESETS[mode].drawSeconds} />
        <button className="ghost" onClick={reset}>
          ✏️ Draw another
        </button>
      </section>
    );
  }

  if (phase === 'cutout' && cut && preview) {
    return (
      <section className="stack">
        <RemoveBgView result={cut} original={preview} />
        <button className="ghost" onClick={reset}>
          🖼️ Try another photo
        </button>
      </section>
    );
  }

  return (
    <section className="stack">
      <div className="photo-pick">
        {previewUrl ? (
          <img src={previewUrl} alt="Your photo" />
        ) : opening ? (
          <div className="placeholder">
            <span className="big">⏳</span>
            <p>Opening your photo…</p>
          </div>
        ) : (
          <div className="placeholder">
            <span className="big">🧑‍🎨</span>
            <p>Pick a photo of someone or something and I'll sketch it stroke by stroke, or remove the background.</p>
          </div>
        )}
        <div className="row">
          <button onClick={() => cameraRef.current?.click()}>📷 Take photo</button>
          <button onClick={() => galleryRef.current?.click()}>🖼️ Choose photo</button>
        </div>
        <input ref={cameraRef} type="file" accept="image/*,.heic,.heif" capture="user" hidden onChange={onPick} />
        <input ref={galleryRef} type="file" accept="image/*,.heic,.heif" hidden onChange={onPick} />
      </div>

      <ModeChoice value={mode} onChange={setMode} />

      {error && <p className="error">{error}</p>}

      <button className="primary big-btn" disabled={!file || opening || phase === 'working'} onClick={start}>
        {phase === 'working' ? `${stage}…` : mode === 'removebg' ? 'Remove background' : 'Draw me!'}
      </button>
      {phase === 'working' && fraction !== null && (
        <div className="progress stage-bar">
          <div style={{ width: `${Math.round(fraction * 100)}%` }} />
        </div>
      )}
    </section>
  );
}
