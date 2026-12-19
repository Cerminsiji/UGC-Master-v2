import React from 'react';
import { Plus, X } from 'lucide-react';
import type { ReferenceRole } from '../../types';
import { REFERENCE_ROLE_OPTIONS, getPriorityReferenceIndexes } from '../../lib/ugc-client-helpers';

interface ReferenceGalleryStripProps {
  referenceImages: string[];
  referenceRoles: ReferenceRole[];
  onRoleChange: (idx: number, role: ReferenceRole) => void;
  onRemoveImage: (idx: number) => void;
  onAddMoreClick: () => void;
  maxAiSlots?: number;
}

export const ReferenceGalleryStrip: React.FC<ReferenceGalleryStripProps> = ({
  referenceImages,
  referenceRoles,
  onRoleChange,
  onRemoveImage,
  onAddMoreClick,
  maxAiSlots = 4,
}) => {
  if (referenceImages.length === 0) return null;

  const activeIndexes = new Set(
    getPriorityReferenceIndexes(referenceImages, referenceRoles, maxAiSlots)
  );
  const droppedCount = Math.max(0, referenceImages.length - activeIndexes.size);

  return (
    <div className="space-y-1.5 pt-1">
      <div className="flex items-center justify-between gap-2 text-[10px]">
        <span className="text-cyan-300/90 font-semibold">
          Dikirim ke AI: {activeIndexes.size} dari {referenceImages.length} foto (maks {maxAiSlots} prioritas: Produk → Detail → Talent → Ruangan)
        </span>
        {droppedCount > 0 && (
          <span className="text-amber-300 font-medium">
            {droppedCount} foto hanya tersimpan di proyek
          </span>
        )}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-2">
        {referenceImages.map((imgSrc, idx) => {
          const currentRole: ReferenceRole = referenceRoles[idx] || (idx === 0 ? 'product' : 'detail');
          const isSentToAi = activeIndexes.has(idx);
          return (
            <div
              key={idx}
              className={`relative group bg-[#0e1626] rounded-xl p-1.5 flex flex-col gap-1.5 shadow-sm border ${
                isSentToAi ? 'border-cyan-600/70' : 'border-slate-700/70 opacity-75'
              }`}
            >
              <div className="relative w-full h-16 rounded-lg overflow-hidden bg-[#080d17]">
                <img
                  src={imgSrc}
                  alt={`Reference ${idx + 1}`}
                  className="w-full h-full object-cover"
                />
                <span
                  className={`absolute top-1 left-1 text-[9px] font-mono font-bold px-1.5 py-0.5 rounded border ${
                    isSentToAi
                      ? 'bg-emerald-950/90 text-emerald-200 border-emerald-500/70'
                      : 'bg-slate-900/90 text-slate-300 border-slate-600/70'
                  }`}
                  title={isSentToAi ? 'Prioritas: dikirim ke Gemini AI' : 'Melebihi batas 4 foto prioritas'}
                >
                  {isSentToAi ? `AI #${idx + 1}` : `#${idx + 1}`}
                </span>
                <button
                  type="button"
                  onClick={() => onRemoveImage(idx)}
                  className="absolute top-1 right-1 w-5 h-5 rounded-full bg-black/80 hover:bg-red-600 text-white flex items-center justify-center opacity-90 group-hover:opacity-100 transition-colors"
                  title="Hapus foto referensi ini"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
              <select
                value={currentRole}
                onChange={(e) => onRoleChange(idx, e.target.value as ReferenceRole)}
                aria-label={`Peran gambar referensi ${idx + 1}`}
                className="w-full bg-[#080d17] border border-cyan-800/70 focus:border-cyan-400 rounded-lg px-1.5 py-1 text-[10px] font-semibold text-cyan-200 outline-none cursor-pointer"
              >
                {REFERENCE_ROLE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          );
        })}
        {referenceImages.length < 8 && (
          <button
            type="button"
            onClick={onAddMoreClick}
            className="h-full min-h-[96px] border border-dashed border-cyan-800/60 hover:border-cyan-400 bg-[#0d1422]/50 hover:bg-[#111c30] rounded-xl flex flex-col items-center justify-center gap-1 text-cyan-400 transition-colors p-2"
          >
            <Plus className="w-4 h-4" />
            <span className="text-[9px] font-bold text-center">Tambah Foto Lagi</span>
          </button>
        )}
      </div>
    </div>
  );
};
