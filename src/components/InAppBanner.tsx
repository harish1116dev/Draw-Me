import { useState } from 'react';
import { chromeIntentUrl, inAppName, isAndroid, siteUrl } from '../lib/inapp';

/** Shown only inside Instagram/Facebook/TikTok browsers, where saving and sharing don't work. */
export default function InAppBanner() {
  const [copied, setCopied] = useState(false);
  if (!inAppName) return null;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(siteUrl);
      setCopied(true);
    } catch {
      /* clipboard blocked; the steps below still work */
    }
  };

  return (
    <div className="inapp">
      <strong>You're in {inAppName}'s browser</strong>
      <p>It can't save or share your video. Open Draw Me in your browser for the full experience.</p>
      {isAndroid ? (
        <a className="inapp-btn" href={chromeIntentUrl()}>
          Open in Chrome
        </a>
      ) : (
        <p className="inapp-steps">
          Tap <b>•••</b> at the top right → <b>Open in browser</b> (or <b>Open in Safari</b>)
        </p>
      )}
      <button className="link" onClick={copy}>
        {copied ? '✓ Link copied' : '🔗 Copy link instead'}
      </button>
    </div>
  );
}
