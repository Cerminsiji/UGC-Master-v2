import type { Metadata } from 'next';
import Script from 'next/script';
import './globals.css';

export const metadata: Metadata = {
  title: 'UGC Master - Creator Studio',
  description: 'Aplikasi pembuatan dan generator storyboard UGC (User Generated Content) dengan template video viral, AI script generator, teleprompter, dan export JSON/PDF.',
  icons: {
    icon: [
      { url: '/favicon.ico', sizes: 'any' },
      { url: '/icon.png', type: 'image/png', sizes: '192x192' },
    ],
    shortcut: '/favicon.ico',
    apple: '/apple-touch-icon.png',
  },
  openGraph: {
    title: 'UGC Master - Creator Studio',
    description: 'Aplikasi pembuatan dan generator storyboard UGC (User Generated Content) dengan template video viral, AI script generator, teleprompter, dan export JSON/PDF.',
    type: 'website',
    images: [
      '/assets/aistudio/logo__1__888708fe.png',
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'UGC Master - Creator Studio',
    description: 'Aplikasi pembuatan dan generator storyboard UGC (User Generated Content) dengan template video viral, AI script generator, teleprompter, dan export JSON/PDF.',
    images: [
      '/assets/aistudio/logo__1__888708fe.png',
    ],
  },
};

const CHUNK_RECOVERY_SCRIPT = `
(function () {
  if (typeof window === 'undefined') return;
  var KEY = 'ugc_chunk_reload_ts';
  function tryRecover(msg, src) {
    var text = String(msg || '');
    var url = String(src || '');
    var isChunkErr =
      /Unexpected token\\s*['"]?<|Invalid or unexpected token|ChunkLoadError|Loading chunk .* failed|Failed to fetch dynamically imported module|Importing a module script failed/i.test(text) ||
      (url.indexOf('/_next/static/') !== -1 && (text === '' || /Script error/i.test(text)));
    if (!isChunkErr) return false;
    try {
      var now = Date.now();
      var last = Number(window.sessionStorage.getItem(KEY) || '0');
      if (!isFinite(last) || now - last > 15000) {
        window.sessionStorage.setItem(KEY, String(now));
        window.location.reload();
        return true;
      }
    } catch (e) {}
    return false;
  }
  window.addEventListener('error', function (ev) {
    try {
      var target = ev && ev.target;
      var src = target && target.tagName === 'SCRIPT' ? target.src : (ev && ev.filename);
      if (target && target.tagName === 'SCRIPT' && String(src || '').indexOf('/_next/static/') !== -1) {
        tryRecover('ChunkLoadError', src);
        return;
      }
      if (ev && ev.message) {
        tryRecover(ev.message, src);
      }
    } catch (e) {}
  }, true);
  window.addEventListener('unhandledrejection', function (ev) {
    try {
      var reason = ev && ev.reason;
      var msg = reason && (reason.message || reason.name || String(reason));
      var src = reason && reason.request ? String(reason.request) : '';
      if ((msg || src) && tryRecover(msg, src) && ev.preventDefault) {
        ev.preventDefault();
      }
    } catch (e) {}
  });
})();
`;

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="id">
      <body className="bg-[#070a12] text-slate-100 antialiased selection:bg-purple-600 selection:text-white" suppressHydrationWarning>
        <Script id="ugc-chunk-recovery" strategy="beforeInteractive">
          {CHUNK_RECOVERY_SCRIPT}
        </Script>
        {children}
      </body>
    </html>
  );
}
