/**
 * In-app browsers (Instagram, Facebook, …) open links inside the app. They usually can't
 * download files or open the share sheet, so we detect them and help people open the
 * site in their real browser.
 */
const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';

export const inAppName: string | null = /Instagram/i.test(ua)
  ? 'Instagram'
  : /FBAN|FBAV|FB_IAB|FBIOS/i.test(ua)
    ? 'Facebook'
    : /musical_ly|TikTok|BytedanceWebview/i.test(ua)
      ? 'TikTok'
      : /Snapchat/i.test(ua)
        ? 'Snapchat'
        : null;

export const isAndroid = /Android/i.test(ua);
export const isIOS = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && typeof document !== 'undefined' && 'ontouchend' in document);

/** Android only: an intent link that reopens this page in Chrome. */
export function chromeIntentUrl(): string {
  const { host, pathname, search } = window.location;
  return `intent://${host}${pathname}${search}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(window.location.href)};end`;
}

/** The site's address as people should see it, e.g. "drawme.vercel.app". */
export const siteHost = typeof window !== 'undefined' ? window.location.host : '';
export const siteUrl = typeof window !== 'undefined' ? window.location.origin : '';
