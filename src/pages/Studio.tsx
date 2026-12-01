import { useEffect, useRef, useState } from 'react';
import { makeDrawing, PRESETS, warmUp, type Drawing, type Effort } from '../engine';
import { EffortChoice } from '../components/Options';
import DrawView from '../components/DrawView';
import { compressImage, uploadPhoto } from '../lib/track';

type Phase = 'pick' | 'working' | 'drawing';

export default function Studio() {
  const [file, setFile] = useState<Blob | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [effort, setEffort] = useState<Effort>('perfect');
  const [phase, setPhase] = useState<Phase>('pick');
  const [stage, setStage] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [drawing, setDrawing] = useState<Drawing | null>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);

  useEffect(() => warmUp(effort), [effort]);
  useEffect(() => () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);

  const onPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setFile(f);
    setPreviewUrl(URL.createObjectURL(f));
    setError(null);
  };

  const start = async () => {
    if (!file) return;
    setPhase('working');
    setError(null);
    try {
      setStage('Preparing photo');
      const photo = await compressImage(file);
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
      <section className="stack">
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

  return (
    <section className="stack">
      <div className="photo-pick">
        {previewUrl ? (
          <img src={previewUrl} alt="Your photo" />
        ) : (
          <div className="placeholder">
            <span className="big">🧑‍🎨</span>
            <p>Pick a photo with people in it and I'll sketch them, stroke by stroke.</p>
          </div>
        )}
        <div className="row">
          <button onClick={() => cameraRef.current?.click()}>📷 Take photo</button>
          <button onClick={() => galleryRef.current?.click()}>🖼️ Choose photo</button>
        </div>
        <input ref={cameraRef} type="file" accept="image/*" capture="user" hidden onChange={onPick} />
        <input ref={galleryRef} type="file" accept="image/*" hidden onChange={onPick} />
      </div>

      <EffortChoice value={effort} onChange={setEffort} />


      {error && <p className="error">{error}</p>}

      <button className="primary big-btn" disabled={!file || phase === 'working'} onClick={start}>
        {phase === 'working' ? `${stage}…` : 'Draw me!'}
      </button>
    </section>
  );
}
