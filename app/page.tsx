'use client';

import React, { useState, useEffect, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { PasswordGate, AUTH_STORAGE_KEY } from '@/components/PasswordGate';

function isChunkLoadError(err: unknown): boolean {
  if (!err) return false;
  const e = err as { name?: string; message?: string };
  return (
    e.name === 'ChunkLoadError' ||
    /ChunkLoadError|Loading chunk [\w-]+ failed|Failed to fetch dynamically imported module/i.test(
      e.message || ''
    )
  );
}

async function loadStudioWorkspace() {
  try {
    const mod = await import('@/components/StudioWorkspace');
    return mod.StudioWorkspace;
  } catch (err) {
    if (isChunkLoadError(err)) {
      await new Promise((r) => setTimeout(r, 400));
      const mod = await import('@/components/StudioWorkspace');
      return mod.StudioWorkspace;
    }
    throw err;
  }
}

const StudioWorkspace = dynamic(loadStudioWorkspace, {
  ssr: false,
  loading: () => (
    <div className="min-h-screen bg-[#070a12] flex items-center justify-center p-6">
      <div className="bg-[#0d1322] border border-[#1f2b47] rounded-2xl px-6 py-5 text-center space-y-2 max-w-sm w-full">
        <div className="w-6 h-6 border-2 border-purple-500 border-t-transparent rounded-full animate-spin mx-auto" />
        <div className="text-sm font-bold text-white">Memuat UGC Master Studio...</div>
        <div className="text-xs text-slate-400">Menyiapkan workspace storyboard &amp; AI tools</div>
      </div>
    </div>
  ),
});

export default function HomePage() {
  const [mounted, setMounted] = useState(false);
  const [isAuthenticated, setIsAuthenticated] = useState(false);

  useEffect(() => {
    setMounted(true);
    try {
      setIsAuthenticated(localStorage.getItem(AUTH_STORAGE_KEY) === 'true');
    } catch {
      setIsAuthenticated(false);
    }
  }, []);

  const handleAuthSuccess = useCallback(() => {
    try {
      localStorage.setItem(AUTH_STORAGE_KEY, 'true');
    } catch {}
    setIsAuthenticated(true);
  }, []);

  const handleLockStudio = useCallback(() => {
    try {
      localStorage.removeItem(AUTH_STORAGE_KEY);
    } catch {}
    setIsAuthenticated(false);
  }, []);

  if (!mounted) {
    return (
      <div className="min-h-screen bg-[#070a12] flex items-center justify-center p-6">
        <div className="bg-[#0d1322] border border-[#1f2b47] rounded-2xl px-6 py-5 text-center space-y-2 max-w-sm w-full">
          <div className="w-6 h-6 border-2 border-purple-500 border-t-transparent rounded-full animate-spin mx-auto" />
          <div className="text-sm font-bold text-white">Memuat UGC Master Studio...</div>
          <div className="text-xs text-slate-400">Memeriksa sesi akses studio...</div>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <PasswordGate onSuccess={handleAuthSuccess} />;
  }

  return <StudioWorkspace onLockStudio={handleLockStudio} />;
}
