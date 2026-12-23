'use client';

import React, { useEffect } from 'react';
import { AlertTriangle, RefreshCw, RotateCcw } from 'lucide-react';

interface ErrorPageProps {
  error: Error & { digest?: string };
  reset: () => void;
}

const CHUNK_RELOAD_KEY = 'ugc_chunk_reload_ts';

function isChunkLoadError(err: Error & { digest?: string }): boolean {
  return (
    err?.name === 'ChunkLoadError' ||
    /ChunkLoadError|Loading chunk [\w-]+ failed|Failed to fetch dynamically imported module/i.test(
      err?.message || ''
    )
  );
}

export default function ErrorPage({ error, reset }: ErrorPageProps) {
  const isChunkErr = isChunkLoadError(error);

  useEffect(() => {
    console.error('App Router Error Boundary:', error);
    if (!isChunkErr || typeof window === 'undefined') return;
    try {
      const last = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY) || 0);
      const now = Date.now();
      if (!last || now - last > 15000) {
        sessionStorage.setItem(CHUNK_RELOAD_KEY, String(now));
        window.location.reload();
      }
    } catch {}
  }, [error, isChunkErr]);

  return (
    <div className="min-h-screen bg-[#070a12] text-slate-100 flex items-center justify-center p-6">
      <div className="bg-[#0d1322] border border-rose-500/30 rounded-2xl p-6 sm:p-7 max-w-md w-full space-y-4 shadow-2xl shadow-black/50">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 shrink-0 rounded-xl bg-rose-500/10 border border-rose-500/25 flex items-center justify-center text-rose-400">
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-bold text-white">
              {isChunkErr ? 'Pembaruan halaman terdeteksi' : 'Terjadi kendala pada tampilan'}
            </h2>
            <p className="text-xs text-slate-400 leading-relaxed mt-1">
              {isChunkErr
                ? 'Modul aplikasi sempat berubah saat server dimuat ulang. Klik Muat Ulang jika halaman tidak otomatis terbuka.'
                : 'Sesi dan data video yang sudah tersimpan di server tetap aman. Anda bisa mencoba memulihkan halaman tanpa kehilangan pekerjaan.'}
            </p>
          </div>
        </div>

        {error?.digest && (
          <div className="text-[11px] font-mono text-slate-400 bg-[#090d16] border border-white/[0.06] rounded-lg px-3 py-1.5 tabular-nums">
            Kode referensi: {error.digest}
          </div>
        )}

        <div className="flex flex-col sm:flex-row gap-2 pt-1">
          <button
            type="button"
            onClick={() => reset()}
            className="flex-1 min-h-[40px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Coba Lagi</span>
          </button>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="flex-1 min-h-[40px] px-4 py-2 rounded-xl bg-[#121927] hover:bg-[#1a2438] border border-[#22304d] text-slate-200 text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Muat Ulang</span>
          </button>
        </div>
      </div>
    </div>
  );
}
