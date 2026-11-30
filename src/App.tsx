import { useEffect } from 'react';
import Studio from './pages/Studio';
import { trackVisit } from './lib/track';
import InAppBanner from './components/InAppBanner';

export default function App() {
  useEffect(() => {
    void trackVisit();
  }, []);

  return (
    <div className="app">
      <header>
        <h1>
          ✏️ Draw <em>Me</em>
        </h1>
      </header>
      <InAppBanner />
      <main>
        <Studio />
      </main>
      <footer className="creator">
        <img src="/creator.webp" alt="The Wolf" width="44" height="44" />
        <div>
          <small>Made by</small>
          <strong>The Wolf</strong>
        </div>
      </footer>
    </div>
  );
}
