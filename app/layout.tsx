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
      '/assets/aistudio/file_0000000004dc82119cb1e14ad74b3554_optimized_500-removebg-preview_92599332.png',
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'UGC Master - Creator Studio',
    description: 'Aplikasi pembuatan dan generator storyboard UGC (User Generated Content) dengan template video viral, AI script generator, teleprompter, dan export JSON/PDF.',
    images: [
      '/assets/aistudio/file_0000000004dc82119cb1e14ad74b3554_optimized_500-removebg-preview_92599332.png',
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
      /Unexpected token\\s*['"]?<|ChunkLoadError|Loading chunk .* failed|Failed to fetch dynamically imported module|Importing a module script failed/i.test(text) ||
      (url.indexOf('/_next/static/') !== -1 && (text === '' || /Script error/i.test(text)));
    if (!isChunkErr) return;
    try {
      var now = Date.now();
      var last = Number(window.sessionStorage.getItem(KEY) || '0');
      if (!isFinite(last) || now - last > 15000) {
        window.sessionStorage.setItem(KEY, String(now));
        window.location.reload();
      }
    } catch (e) {}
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
