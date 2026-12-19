import React from 'react';
import { Lock, ShieldCheck, Layers, Type as TypeIcon, AlertTriangle } from 'lucide-react';
import type { AiTextOverlayMode, VideoGeneratorTarget } from '../../types';
import { VIDEO_GENERATOR_TARGETS } from '../../lib/ugc-client-helpers';

interface VideoSettingsPanelProps {
  targetDuration: number;
  setTargetDuration: (value: number) => void;
  targetSceneCount: number;
  setTargetSceneCount: (value: number) => void;
  targetVideoGenerator: VideoGeneratorTarget;
  setTargetVideoGenerator: (value: VideoGeneratorTarget) => void;
  aiTextOverlayMode: AiTextOverlayMode;
  setAiTextOverlayMode: (value: AiTextOverlayMode) => void;
  consistencyLockEnabled: boolean;
  setConsistencyLockEnabled: React.Dispatch<React.SetStateAction<boolean>>;
  physicsConsistencyCheck: boolean;
  setPhysicsConsistencyCheck: React.Dispatch<React.SetStateAction<boolean>>;
  detectedProductMotif: string | null;
  setDetectedProductMotif: (value: string) => void;
  detectedTalentOutfit: string | null;
  setDetectedTalentOutfit: (value: string) => void;
  detectedRoomLocation: string | null;
  setDetectedRoomLocation: (value: string) => void;
  smallLabelRiskDetected: boolean;
}

export const VideoSettingsPanel: React.FC<VideoSettingsPanelProps> = ({
  targetDuration,
  setTargetDuration,
  targetSceneCount,
  setTargetSceneCount,
  targetVideoGenerator,
  setTargetVideoGenerator,
  aiTextOverlayMode,
  setAiTextOverlayMode,
  consistencyLockEnabled,
  setConsistencyLockEnabled,
  physicsConsistencyCheck,
  setPhysicsConsistencyCheck,
  detectedProductMotif,
  setDetectedProductMotif,
  detectedTalentOutfit,
  setDetectedTalentOutfit,
  detectedRoomLocation,
  setDetectedRoomLocation,
  smallLabelRiskDetected,
}) => {
  const activeTarget =
    VIDEO_GENERATOR_TARGETS.find((t) => t.id === targetVideoGenerator) || VIDEO_GENERATOR_TARGETS[0];

  return (
    <div className="space-y-4">
      {/* Target Video Generator & AI Text Overlay Mode */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
        <div className="rounded-xl border border-[#23304d] bg-[#101625] p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label className="text-[11px] font-bold text-slate-200 uppercase tracking-wider flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-cyan-400" />
              Target Generator Video
            </label>
            <span className="text-[10px] font-mono text-cyan-300">
              ≤{activeTarget.maxChars} kar
            </span>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {VIDEO_GENERATOR_TARGETS.map((target) => {
              const selected = target.id === targetVideoGenerator;
              return (
                <button
                  key={target.id}
                  type="button"
                  onClick={() => setTargetVideoGenerator(target.id)}
                  className={`px-2 py-2 rounded-xl text-[11px] font-bold border transition-all text-center cursor-pointer ${
                    selected
                      ? 'bg-cyan-600/25 border-cyan-400 text-cyan-100 shadow-sm shadow-cyan-950/50'
                      : 'bg-[#141b2b] border-[#23304d] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <div>{target.shortLabel}</div>
                  <div className="text-[9px] font-normal opacity-80">{target.badge}</div>
                </button>
              );
            })}
          </div>
          <p className="text-[10px] text-slate-400 leading-snug">{activeTarget.description}</p>
        </div>

        <div className="rounded-xl border border-[#23304d] bg-[#101625] p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label className="text-[11px] font-bold text-slate-200 uppercase tracking-wider flex items-center gap-1.5">
              <TypeIcon className="w-3.5 h-3.5 text-purple-400" />
              Mode Teks Overlay
            </label>
            <span
              className={`text-[10px] font-mono font-bold ${
                aiTextOverlayMode === 'capcut_separate' ? 'text-emerald-300' : 'text-amber-300'
              }`}
            >
              {aiTextOverlayMode === 'capcut_separate' ? '0% Typo AI' : 'Maks. 4 kata'}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => setAiTextOverlayMode('capcut_separate')}
              className={`px-2.5 py-2 rounded-xl text-[11px] font-bold border transition-all cursor-pointer ${
                aiTextOverlayMode === 'capcut_separate'
                  ? 'bg-emerald-600/20 border-emerald-500/60 text-emerald-200'
                  : 'bg-[#141b2b] border-[#23304d] text-slate-400 hover:text-slate-200'
              }`}
            >
              <div>Pisah ke CapCut</div>
              <div className="text-[9px] font-normal opacity-80">Prompt AI bersih</div>
            </button>
            <button
              type="button"
              onClick={() => setAiTextOverlayMode('render_in_ai')}
              className={`px-2.5 py-2 rounded-xl text-[11px] font-bold border transition-all cursor-pointer ${
                aiTextOverlayMode === 'render_in_ai'
                  ? 'bg-amber-600/20 border-amber-500/60 text-amber-200'
                  : 'bg-[#141b2b] border-[#23304d] text-slate-400 hover:text-slate-200'
              }`}
            >
              <div>Render di Video AI</div>
              <div className="text-[9px] font-normal opacity-80">Statis &amp; ringkas</div>
            </button>
          </div>
          <p className="text-[10px] text-slate-400 leading-snug">
            {aiTextOverlayMode === 'capcut_separate'
              ? 'Pop-up text tetap tersimpan di storyboard untuk di-copy ke CapCut, sementara prompt video bebas teks/infografik.'
              : 'Dibatasi otomatis maks. 4 kata / 28 karakter tanpa emoji agar ejaan lebih aman & tidak memunculkan badge ganda.'}
          </p>
        </div>
      </div>

      {/* Small-Label Anti-Morphing Notice */}
      {smallLabelRiskDetected && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-950/25 px-3 py-2 flex items-start gap-2 text-[11px] text-amber-200">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <p className="leading-snug">
            <strong>Proteksi Label Kecil Otomatis Aktif:</strong> Produk terdeteksi memiliki kemasan/botol berteks detail.
            Prompt video akan otomatis mengunci posisi produk tegak menghadap lensa tanpa putaran cepat agar label tidak meleleh/typo.
          </p>
        </div>
      )}

      {/* Target Duration & Scene Count */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider">
              Target Durasi Video
            </label>
            <span className="text-[11px] font-bold text-purple-400 font-mono">
              {targetDuration === 0 ? 'Otomatis (AI Tentukan)' : `${targetDuration} Detik`}
            </span>
          </div>
          <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
            <button
              type="button"
              onClick={() => setTargetDuration(0)}
              className={`py-2 rounded-xl text-xs font-bold transition-all border cursor-pointer ${
                targetDuration === 0
                  ? 'bg-purple-600 text-white border-purple-400 shadow-md shadow-purple-900/40'
                  : 'bg-[#141b2b] text-slate-400 border-[#23304d] hover:bg-[#1a2338]'
              }`}
            >
              Auto
            </button>
            {[10, 15, 30, 45, 60].map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setTargetDuration(d)}
                className={`py-2 rounded-xl text-xs font-bold transition-all border cursor-pointer ${
                  targetDuration === d
                    ? 'bg-purple-600 text-white border-purple-400 shadow-md shadow-purple-900/40'
                    : 'bg-[#141b2b] text-slate-400 border-[#23304d] hover:bg-[#1a2338]'
                }`}
              >
                {d}s
              </button>
            ))}
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider">
              Jumlah Adegan
            </label>
            <span className="text-[11px] font-bold text-indigo-400 font-mono">
              {targetSceneCount === 0 ? 'Otomatis' : `${targetSceneCount} Adegan`}
            </span>
          </div>
          <div className="grid grid-cols-4 sm:grid-cols-8 gap-1.5">
            <button
              type="button"
              onClick={() => setTargetSceneCount(0)}
              className={`col-span-2 py-2 rounded-xl text-xs font-bold transition-all border text-center cursor-pointer ${
                targetSceneCount === 0
                  ? 'bg-purple-600 text-white border-purple-400 shadow-md shadow-purple-900/40'
                  : 'bg-[#141b2b] text-slate-400 border-[#23304d] hover:bg-[#1a2338]'
              }`}
            >
              Auto
            </button>
            {[3, 4, 5, 6, 7, 8].map((count) => (
              <button
                key={count}
                type="button"
                onClick={() => setTargetSceneCount(count)}
                className={`col-span-1 py-2 rounded-xl text-xs font-bold transition-all border cursor-pointer ${
                  targetSceneCount === count
                    ? 'bg-purple-600 text-white border-purple-400 shadow-md shadow-purple-900/40'
                    : 'bg-[#141b2b] text-slate-400 border-[#23304d] hover:bg-[#1a2338]'
                }`}
              >
                {count}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Consistency Lock */}
      <div className="rounded-xl border border-amber-500/35 bg-[#101625] p-3.5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <div
              className={`mt-0.5 p-1.5 rounded-lg border ${
                consistencyLockEnabled
                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                  : 'bg-slate-800 border-slate-700 text-slate-400'
              }`}
            >
              <Lock className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-bold text-amber-200">
                  Mode Video: {consistencyLockEnabled ? 'Strict Consistency Lock (Default)' : 'UGC Fast-Cut Bebas'}
                </span>
                <span
                  className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded border ${
                    consistencyLockEnabled
                      ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                      : 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                  }`}
                >
                  {consistencyLockEnabled ? 'STRICT LOCK' : 'FAST-CUT BEBAS'}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
                {consistencyLockEnabled
                  ? 'Aktif default: mengunci produk, wajah/outfit talent, ruangan, dan 1 aksi lambat per klip untuk meminimalkan morphing & flicker antar-klip.'
                  : 'Mode bebas: mengizinkan cut angle lebih agresif tanpa penguncian pose kontinu ketat.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={consistencyLockEnabled}
            onClick={() => setConsistencyLockEnabled((prev) => !prev)}
            className={`shrink-0 px-3.5 py-2 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
              consistencyLockEnabled
                ? 'bg-amber-600/20 border-amber-500/50 text-amber-200 hover:bg-amber-600/30'
                : 'bg-[#141b2b] border-[#23304d] text-slate-300 hover:text-white'
            }`}
          >
            {consistencyLockEnabled ? 'Strict Lock: ON' : 'Aktifkan Strict Lock'}
          </button>
        </div>

        {consistencyLockEnabled && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2 pt-2 border-t border-amber-900/30">
            <div>
              <label className="block text-[9px] font-bold text-amber-300 uppercase mb-0.5">
                Motif Produk Spesifik
              </label>
              <input
                type="text"
                value={detectedProductMotif || ''}
                onChange={(e) => setDetectedProductMotif(e.target.value)}
                placeholder="mis. label merah marun + segel silver tetap"
                className="w-full bg-[#080d17] border border-amber-900/40 focus:border-amber-400 rounded-lg px-2 py-1 text-[11px] text-amber-100 placeholder-slate-500 outline-none"
              />
            </div>
            <div>
              <label className="block text-[9px] font-bold text-amber-300 uppercase mb-0.5">
                Outfit Talent Spesifik
              </label>
              <input
                type="text"
                value={detectedTalentOutfit || ''}
                onChange={(e) => setDetectedTalentOutfit(e.target.value)}
                placeholder="mis. tunik beige + hijab senada tetap di semua klip"
                className="w-full bg-[#080d17] border border-amber-900/40 focus:border-amber-400 rounded-lg px-2 py-1 text-[11px] text-amber-100 placeholder-slate-500 outline-none"
              />
            </div>
            <div>
              <label className="block text-[9px] font-bold text-amber-300 uppercase mb-0.5">
                Lokasi / Ruangan Spesifik
              </label>
              <input
                type="text"
                value={detectedRoomLocation || ''}
                onChange={(e) => setDetectedRoomLocation(e.target.value)}
                placeholder="mis. kamar tidur gorden krem & cahaya jendela natural"
                className="w-full bg-[#080d17] border border-amber-900/40 focus:border-amber-400 rounded-lg px-2 py-1 text-[11px] text-amber-100 placeholder-slate-500 outline-none"
              />
            </div>
          </div>
        )}
      </div>

      {/* Physics Consistency Check Toggle */}
      <div className="rounded-xl border border-[#23304d] bg-[#101625] p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <div
            className={`mt-0.5 p-1.5 rounded-lg border ${
              physicsConsistencyCheck
                ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400'
                : 'bg-slate-800 border-slate-700 text-slate-400'
            }`}
          >
            <ShieldCheck className="w-4 h-4" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs font-bold text-slate-200">
                Physics Consistency Check (Anti-Floaty AI Motion)
              </span>
              <span
                className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded border ${
                  physicsConsistencyCheck
                    ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                    : 'bg-slate-800 border-slate-700 text-slate-400'
                }`}
              >
                {physicsConsistencyCheck ? 'AKTIF' : 'NONAKTIF'}
              </span>
            </div>
            <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
              Menyisipkan mandat <code className="text-emerald-300">realistic mass inertia</code> dan{' '}
              <code className="text-emerald-300">biomechanical constraint adherence</code> secara ringkas agar genggaman 5 jari solid dan objek tidak tampak melayang.
            </p>
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={physicsConsistencyCheck}
          onClick={() => setPhysicsConsistencyCheck((prev) => !prev)}
          className={`shrink-0 px-3.5 py-2 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
            physicsConsistencyCheck
              ? 'bg-emerald-600/20 border-emerald-500/50 text-emerald-300 hover:bg-emerald-600/30'
              : 'bg-[#141b2b] border-[#23304d] text-slate-400 hover:text-slate-200'
          }`}
        >
          {physicsConsistencyCheck ? 'Aktif • Kunci Fisika' : 'Aktifkan Fisika'}
        </button>
      </div>
    </div>
  );
};
