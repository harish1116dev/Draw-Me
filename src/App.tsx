import { useEffect } from 'react';
import Studio from './pages/Studio';
import { trackVisit } from './lib/track';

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
      <main>
        <Studio />
      </main>
    </div>
  );
}
