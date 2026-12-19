import React, { useState } from 'react';
import {
  Video,
  Eye,
  Type,
  Music2,
  Mic,
  FileText,
  Clock,
  ArrowUp,
  ArrowDown,
  Copy,
  Trash2,
  Sparkles,
  ChevronDown,
  Plus,
  Minus,
  Check,
  Flame,
  AlertCircle,
  Layers,
  Image as ImageIcon,
  Wand2,
  GripVertical,
  X,
  Link2,
  ShieldAlert,
  Frame,
  Lock,
} from 'lucide-react';
import type { DraggableAttributes } from '@dnd-kit/core';
import type { SyntheticListenerMap } from '@dnd-kit/core/dist/hooks/utilities';
import { Scene, HookVariant, ReferenceRole, VisualContinuityBible } from '../types';
import { copyToClipboard } from '../utils/helpers';
import { scanTextCompliance } from '../utils/complianceChecker';
import {
  formatReferenceTagsForScene,
  getReferenceRoleLabel,
  formatPromptWithConsistencyLock,
  CONSISTENCY_LOCK_NEGATIVE_TOKENS,
  evaluateVoPacing,
  hasSmallLabelRisk,
  VIDEO_GENERATOR_TARGETS,
} from '../lib/ugc-client-helpers';
import type { AiTextOverlayMode, VideoGeneratorTarget } from '../types';
import {
  CAMERA_ANGLE_PRESETS,
  SFX_PRESETS,
  SFX_CATEGORIES,
  VO_TONE_PRESETS,
  MOOD_PRESETS,
  POPUP_TEXT_CATEGORIES,
  POPUP_TEXT_PRESETS,
} from '../data/categories';

export interface SceneCardProps {
  scene: Scene;
  index: number;
  totalScenes: number;
  productName?: string;
  targetPlatform?: string;
  referenceImages?: string[];
  referenceRoles?: ReferenceRole[];
  visualBible?: VisualContinuityBible;
  consistencyLockEnabled?: boolean;
  targetVideoGenerator?: VideoGeneratorTarget;
  aiTextOverlayMode?: AiTextOverlayMode;
  onUpdate: (updatedScene: Scene) => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onEnhanceAI: (scene: Scene) => void;
  onOpenHooksModal?: () => void;
  isEnhancing?: boolean;
  hookVariants?: HookVariant[];
  activeHookIndex?: number;
  onSelectHookVariant?: (variantIndex: number) => void;
  onAddHookVariant?: () => void;
  onDeleteHookVariant?: (variantIndex: number) => void;
  dragHandleRef?: (element: HTMLElement | null) => void;
  dragHandleAttributes?: DraggableAttributes;
  dragHandleListeners?: SyntheticListenerMap;
  isDragging?: boolean;
}

export const SceneCard: React.FC<SceneCardProps> = ({
  scene,
  index,
  totalScenes,
  productName = 'Produk',
  targetPlatform = 'TikTok Shop',
  referenceImages = [],
  referenceRoles = [],
  visualBible,
  consistencyLockEnabled = true,
  targetVideoGenerator = 'google_flow',
  aiTextOverlayMode = 'capcut_separate',
  onUpdate,
  onMoveUp,
  onMoveDown,
  onDuplicate,
  onDelete,
  onEnhanceAI,
  onOpenHooksModal,
  isEnhancing = false,
  hookVariants = [],
  activeHookIndex = 0,
  onSelectHookVariant,
  onAddHookVariant,
  onDeleteHookVariant,
  dragHandleRef,
  dragHandleAttributes,
  dragHandleListeners,
  isDragging = false,
}) => {
  const [showAngleMenu, setShowAngleMenu] = useState(false);
  const [showPopupMenu, setShowPopupMenu] = useState(false);
  const [showSfxMenu, setShowSfxMenu] = useState(false);
  const [showMoodMenu, setShowMoodMenu] = useState(false);
  const [showVoMenu, setShowVoMenu] = useState(false);
  const [selectedSfxCat, setSelectedSfxCat] = useState<string>('Semua');
  const [selectedPopupCat, setSelectedPopupCat] = useState<string>('Semua');
  const [copiedFlow, setCopiedFlow] = useState(false);
  const [copiedLockBundle, setCopiedLockBundle] = useState(false);
  const [copiedPopup, setCopiedPopup] = useState(false);

  const handleChange = (field: keyof Scene, value: any) => {
    onUpdate({
      ...scene,
      [field]: value,
    });
  };

  const handleDurationChange = (delta: number) => {
    const newDuration = Math.max(1, Math.min(60, (Number(scene.duration) || 1) + delta));
    handleChange('duration', newDuration);
  };

  // Dialog Speech Pacing Calculator (Indonesian natural speech ~2.0 - 2.8 words/sec)
  const voPacing = evaluateVoPacing(scene.dialogVO, scene.duration);
  const wordCount = voPacing.wordCount;
  const smallLabelRisk = hasSmallLabelRisk(
    `${productName} ${visualBible?.exactLabelText || ''} ${visualBible?.productShapeMaterial || ''}`
  );
  const targetMeta =
    VIDEO_GENERATOR_TARGETS.find((t) => t.id === targetVideoGenerator) || VIDEO_GENERATOR_TARGETS[0];

  // Anti-Shadowban & Affiliate Compliance Scanner
  const complianceScan = scanTextCompliance(
    `${scene.dialogVO || ''} ${scene.popupText || ''}`,
    targetPlatform
  );

  const handleFixCompliance = () => {
    const fixedVo = scanTextCompliance(scene.dialogVO || '', targetPlatform).sanitizedText;
    const fixedPopup = scanTextCompliance(scene.popupText || '', targetPlatform).sanitizedText;
    onUpdate({
      ...scene,
      dialogVO: fixedVo,
      popupText: fixedPopup,
    });
  };

  return (
    <div
      className={`bg-[#0f1422] border rounded-2xl p-4 sm:p-5 transition-all shadow-xl relative ${
        isDragging
          ? 'opacity-35 border-dashed border-purple-400/80 ring-2 ring-purple-500/50'
          : index === 0
            ? 'border-purple-600/60 shadow-purple-950/20'
            : 'border-[#1e293f] hover:border-[#2b3a58]'
      }`}
    >
      {/* Card Header: Drag Handle, Scene Number Badge, Scene Type, Timing Stepper, and Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 mb-4 border-b border-[#1c273e]">
        <div className="flex items-center flex-wrap gap-2">
          {/* Drag-and-Drop Handle */}
          {dragHandleRef && (
            <button
              ref={dragHandleRef}
              type="button"
              {...dragHandleAttributes}
              {...dragHandleListeners}
              disabled={totalScenes <= 1}
              aria-label={`Seret untuk mengurutkan ulang Adegan ${index + 1}`}
              title={
                totalScenes <= 1
                  ? 'Minimal 2 adegan untuk mengurutkan ulang'
                  : 'Seret untuk mengubah urutan adegan'
              }
              className={`touch-none p-2 rounded-lg border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-500 ${
                totalScenes <= 1
                  ? 'bg-[#111726] border-[#1c263b] text-slate-600 cursor-not-allowed'
                  : 'bg-[#141b2b] hover:bg-[#1e2840] border-[#222e47] hover:border-purple-500/50 text-slate-400 hover:text-purple-300 cursor-grab active:cursor-grabbing'
              }`}
            >
              <GripVertical className="w-4 h-4" />
            </button>
          )}

          {/* Adegan Badge */}
          <span className="bg-gradient-to-r from-purple-800 to-indigo-800 text-purple-200 border border-purple-500/50 text-xs font-black px-3 py-1 rounded-lg uppercase tracking-wider shadow-sm tabular-nums">
            ADEGAN {index + 1}
          </span>

          {/* Special Hook Badge for Scene 1 */}
          {index === 0 && (
            <div className="flex items-center gap-1.5 bg-amber-950/80 text-amber-300 border border-amber-600/40 text-[11px] font-bold px-2.5 py-0.5 rounded-lg shadow-sm">
              <Flame className="w-3.5 h-3.5 text-amber-400" />
              <span>Hook 3 Detik (Penentu FYP)</span>
            </div>
          )}

          {/* Closing / CTA Badge for Last Scene */}
          {index === totalScenes - 1 && totalScenes > 1 && (
            <span className="bg-emerald-950/80 text-emerald-300 border border-emerald-600/40 text-[11px] font-bold px-2.5 py-0.5 rounded-lg">
              🛒 Call to Action (Klik Keranjang di Bawah)
            </span>
          )}
        </div>

        {/* Right Header: Duration Stepper & Action Icons */}
        <div className="flex items-center gap-2 self-end sm:self-auto">
          {/* Quick Duration Stepper */}
          <div className="flex items-center gap-1.5 bg-[#141b2b] border border-[#222e47] rounded-xl px-2.5 py-1">
            <Clock className="w-3 h-3 text-slate-400" />
            <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mr-1">
              Durasi:
            </span>

            <button
              type="button"
              onClick={() => handleDurationChange(-1)}
              className="w-5 h-5 rounded bg-[#1c263b] hover:bg-purple-900/60 text-slate-300 hover:text-white flex items-center justify-center text-xs transition-colors"
              title="Kurangi 1 detik"
            >
              <Minus className="w-2.5 h-2.5" />
            </button>

            <span className="font-mono font-bold text-xs text-emerald-400 min-w-[28px] text-center">
              {scene.duration}s
            </span>

            <button
              type="button"
              onClick={() => handleDurationChange(1)}
              className="w-5 h-5 rounded bg-[#1c263b] hover:bg-purple-900/60 text-slate-300 hover:text-white flex items-center justify-center text-xs transition-colors"
              title="Tambah 1 detik"
            >
              <Plus className="w-2.5 h-2.5" />
            </button>
          </div>

          {/* Move, Duplicate, AI Enhance, Delete */}
          <div className="flex items-center gap-0.5 bg-[#141b2b] border border-[#222e47] rounded-xl p-0.5">
            <button
              onClick={onMoveUp}
              disabled={index === 0}
              className={`p-1.5 rounded-lg transition-colors ${
                index === 0
                  ? 'text-slate-600 cursor-not-allowed'
                  : 'text-slate-400 hover:text-white hover:bg-[#1e2840]'
              }`}
              title="Pindahkan ke atas"
            >
              <ArrowUp className="w-3.5 h-3.5" />
            </button>

            <button
              onClick={onMoveDown}
              disabled={index === totalScenes - 1}
              className={`p-1.5 rounded-lg transition-colors ${
                index === totalScenes - 1
                  ? 'text-slate-600 cursor-not-allowed'
                  : 'text-slate-400 hover:text-white hover:bg-[#1e2840]'
              }`}
              title="Pindahkan ke bawah"
            >
              <ArrowDown className="w-3.5 h-3.5" />
            </button>

            <button
              onClick={onDuplicate}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-[#1e2840] transition-colors"
              title="Duplikat adegan"
            >
              <Copy className="w-3.5 h-3.5" />
            </button>

            <button
              onClick={() => onEnhanceAI(scene)}
              disabled={isEnhancing}
              className="p-1.5 rounded-lg text-purple-400 hover:text-purple-200 hover:bg-purple-950 transition-colors"
              title="Poles AI Kontekstual: selaraskan adegan ini agar tetap nyambung dengan adegan sebelum & sesudahnya"
            >
              <Sparkles className={`w-3.5 h-3.5 ${isEnhancing ? 'animate-spin' : ''}`} />
            </button>

            <button
              onClick={onDelete}
              disabled={totalScenes <= 1}
              className={`p-1.5 rounded-lg transition-colors ${
                totalScenes <= 1
                  ? 'text-slate-600 cursor-not-allowed'
                  : 'text-rose-400 hover:text-rose-200 hover:bg-rose-950/50'
              }`}
              title="Hapus adegan"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* A/B Hook Testing Variant Bar (Exclusively for Scene 1) */}
      {index === 0 && (
        <div className="mb-4 p-3 rounded-xl bg-gradient-to-r from-[#141b2c] to-[#0e1422] border border-amber-500/40 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-md">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[11px] font-bold text-amber-300 flex items-center gap-1 mr-1">
              <Layers className="w-3.5 h-3.5 text-amber-400" />
              <span>A/B Hook Testing:</span>
            </span>

            {/* Hook Variant Buttons */}
            {(hookVariants.length > 0
              ? hookVariants
              : [
                  {
                    id: 'hook_a',
                    name: 'Hook A (Utama)',
                    type: 'Utama',
                    dialogVO: scene.dialogVO,
                    visualAction: scene.visualAction,
                    popupText: scene.popupText,
                    soundEffect: scene.soundEffect,
                    duration: scene.duration,
                  },
                ]
            ).map((variant, vIdx, list) => {
              const isActive = activeHookIndex === vIdx;
              return (
                <div
                  key={variant.id || vIdx}
                  className={`inline-flex items-center rounded-lg border transition-all ${
                    isActive
                      ? 'bg-amber-400 text-black border-amber-300 shadow-md'
                      : 'bg-[#192236] text-slate-300 hover:text-white border-[#2a3854]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectHookVariant && onSelectHookVariant(vIdx)}
                    className={`px-2.5 py-1 text-xs cursor-pointer ${
                      isActive ? 'font-black' : 'font-bold'
                    }`}
                    title={variant.type ? `Formula: ${variant.type}` : variant.name}
                  >
                    {variant.name || `Hook ${String.fromCharCode(65 + vIdx)}`}
                  </button>
                  {onDeleteHookVariant && list.length > 1 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteHookVariant(vIdx);
                      }}
                      className={`pr-1.5 pl-0.5 py-1 transition-colors cursor-pointer ${
                        isActive
                          ? 'text-black/70 hover:text-red-700'
                          : 'text-slate-500 hover:text-rose-400'
                      }`}
                      title={`Hapus ${variant.name || `Hook ${String.fromCharCode(65 + vIdx)}`}`}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              );
            })}

            {onAddHookVariant && hookVariants.length < 5 && (
              <button
                type="button"
                onClick={onAddHookVariant}
                className="px-2.5 py-1 rounded-lg text-[11px] font-bold text-purple-300 hover:text-white bg-purple-950/80 hover:bg-purple-900 border border-purple-700/50 transition-colors flex items-center gap-1 cursor-pointer"
                title="Tambah varian Hook B/C baru otomatis untuk A/B Testing (maksimal 5 varian)"
              >
                <Plus className="w-3 h-3" />
                <span>+ Varian Hook</span>
              </button>
            )}
          </div>

          {onOpenHooksModal && (
            <button
              type="button"
              onClick={onOpenHooksModal}
              className="text-xs font-bold text-amber-400 hover:text-amber-300 flex items-center gap-1.5 transition-colors self-end sm:self-auto bg-amber-950/50 px-2.5 py-1 rounded-lg border border-amber-500/30 cursor-pointer"
            >
              <Flame className="w-3.5 h-3.5 text-amber-400" />
              <span>8 Formula Hook Viral</span>
            </button>
          )}
        </div>
      )}

      {/* Card Content organized into 3 Visual Zones */}
      <div className="space-y-3.5">
        
        {/* ZONE 1: VISUAL & SCREEN (Apa yang dilihat penonton) */}
        <div className="p-3 rounded-xl bg-[#121826] border border-[#1d273e] space-y-3">
          <div className="flex items-center gap-2 text-[11px] font-bold text-indigo-300 uppercase tracking-wider">
            <Video className="w-3.5 h-3.5 text-indigo-400" />
            <span>1. Visual & Layar Smartphone</span>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
            {/* Camera Angle */}
            <div className="lg:col-span-4 relative">
              <div className="flex items-center justify-between mb-1">
                <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1">
                  <Eye className="w-3 h-3 text-purple-400" />
                  <span>Angle Kamera</span>
                </label>
                <button
                  type="button"
                  onClick={() => setShowAngleMenu(!showAngleMenu)}
                  className="text-[10px] text-purple-400 hover:text-purple-300 flex items-center gap-0.5 font-medium"
                >
                  <span>Pilihan</span>
                  <ChevronDown className="w-3 h-3" />
                </button>
              </div>

              <input
                type="text"
                value={scene.cameraAngle}
                onChange={(e) => handleChange('cameraAngle', e.target.value)}
                placeholder="e.g. Medium Shot, POV, Close-up"
                className="w-full bg-[#0c101a] border border-[#202c44] focus:border-purple-500 rounded-xl px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 outline-none transition-colors"
              />

              {showAngleMenu && (
                <div className="absolute left-0 top-full mt-1.5 w-72 bg-[#121929] border border-[#2b3a58] rounded-xl shadow-2xl z-30 p-1.5 space-y-0.5 max-h-64 overflow-y-auto custom-scrollbar">
                  <div className="px-2 py-1 text-[10px] font-bold text-slate-400 uppercase tracking-wider border-b border-slate-800 mb-1 flex items-center justify-between">
                    <span>Pilihan Sudut Kamera ({CAMERA_ANGLE_PRESETS.length})</span>
                    <button
                      type="button"
                      onClick={() => setShowAngleMenu(false)}
                      className="text-slate-400 hover:text-white"
                    >
                      ✕
                    </button>
                  </div>
                  {CAMERA_ANGLE_PRESETS.map((angle) => (
                    <button
                      key={angle}
                      type="button"
                      onClick={() => {
                        handleChange('cameraAngle', angle);
                        setShowAngleMenu(false);
                      }}
                      className="w-full text-left text-xs px-2.5 py-1.5 rounded-lg text-slate-200 hover:bg-purple-900/40 hover:text-purple-200 transition-colors flex items-center justify-between"
                    >
                      <span className="truncate">{angle}</span>
                      {scene.cameraAngle === angle && (
                        <Check className="w-3 h-3 text-purple-400 shrink-0" />
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Visual Action Description */}
            <div className="lg:col-span-8">
              <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">
                Aksi Visual Talent / Produk
              </label>
              <textarea
                rows={2}
                value={scene.visualAction}
                onChange={(e) => handleChange('visualAction', e.target.value)}
                placeholder="Deskripsikan pergerakan talent, ekspresi, interaksi produk, dan lighting..."
                className="w-full bg-[#0c101a] border border-[#202c44] focus:border-purple-500 rounded-xl px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 outline-none transition-colors leading-relaxed resize-y"
              />
            </div>
          </div>

          {/* Composition & 9:16 Framing */}
          <div>
            <label className="flex items-center gap-1.5 text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">
              <Frame className="w-3 h-3 text-indigo-400" />
              <span>Komposisi &amp; Framing Layar 9:16</span>
            </label>
            <input
              type="text"
              value={scene.compositionFraming || ''}
              onChange={(e) => handleChange('compositionFraming', e.target.value)}
              placeholder="e.g. Rule of Thirds — subjek di sepertiga tengah, ruang aman UI caption di 25% terbawah"
              className="w-full bg-[#0c101a] border border-[#202c44] focus:border-indigo-500 rounded-xl px-3 py-1.5 text-xs text-indigo-200 placeholder-slate-500 outline-none transition-colors"
            />
          </div>

          {/* On-screen Popup Text */}
          <div className="relative">
            <div className="flex items-center justify-between mb-1">
              <label className="flex items-center gap-1.5 text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                <Type className="w-3 h-3 text-sky-400" />
                <span>Teks Pop-up di Layar (Overlay TikTok)</span>
              </label>
              <button
                type="button"
                onClick={() => setShowPopupMenu(!showPopupMenu)}
                className="text-[10px] text-sky-300 hover:text-white flex items-center gap-1 font-semibold bg-sky-950/60 hover:bg-sky-900 border border-sky-700/50 px-2 py-0.5 rounded-lg transition-colors active:scale-95 cursor-pointer"
                title="Pilih variasi teks pop-up yang tidak monoton"
              >
                <span>✨ Variasi Pop-up</span>
                <ChevronDown className="w-3 h-3" />
              </button>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={scene.popupText}
                onChange={(e) => handleChange('popupText', e.target.value)}
                placeholder="e.g. BANDINGIN BEDANYA DETIK INI! ⚡"
                className="flex-1 bg-[#0c101a] border border-[#202c44] focus:border-sky-500 rounded-xl px-3 py-1.5 text-xs font-bold text-sky-300 placeholder-slate-500 outline-none transition-colors"
              />
              {scene.popupText && (
                <div className="flex items-center gap-1.5 shrink-0">
                  <span
                    className={`text-[10px] px-2 py-1 rounded-lg font-mono border ${
                      aiTextOverlayMode === 'render_in_ai' &&
                      (scene.popupText.trim().split(/\s+/).filter(Boolean).length > 4 || scene.popupText.trim().length > 28)
                        ? 'bg-amber-950/60 text-amber-300 border-amber-600/50'
                        : 'bg-sky-950/60 text-sky-300 border-sky-700/40'
                    }`}
                    title={
                      aiTextOverlayMode === 'render_in_ai'
                        ? 'Batas aman anti-typo di AI video: maks. 4 kata / 28 karakter'
                        : 'Jumlah kata & karakter untuk CapCut'
                    }
                  >
                    {scene.popupText.trim().split(/\s+/).filter(Boolean).length}w · {scene.popupText.trim().length}c
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(scene.popupText || '').catch(() => {});
                      setCopiedPopup(true);
                      setTimeout(() => setCopiedPopup(false), 1600);
                    }}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold border transition-colors cursor-pointer bg-sky-950/70 hover:bg-sky-900 border-sky-700/50 text-sky-200"
                    title="Copy teks pop-up untuk ditempel ke CapCut"
                  >
                    {copiedPopup ? <Check className="w-3 h-3 text-emerald-300" /> : <Copy className="w-3 h-3" />}
                    <span className="hidden sm:inline">{copiedPopup ? 'Tersalin' : 'Copy'}</span>
                  </button>
                </div>
              )}
            </div>

            {showPopupMenu && (
              <div className="absolute left-0 top-full mt-1.5 w-full sm:w-[420px] max-h-72 overflow-y-auto bg-[#121929] border border-[#2b3a58] rounded-xl shadow-2xl z-30 p-2.5 space-y-2 custom-scrollbar">
                <div className="text-[11px] font-bold text-sky-300 pb-1.5 border-b border-slate-800 flex items-center justify-between">
                  <span>Pustaka Pop-up Viral ({POPUP_TEXT_PRESETS.length} Variasi):</span>
                  <button
                    type="button"
                    onClick={() => setShowPopupMenu(false)}
                    className="text-slate-400 hover:text-white text-xs px-1.5 py-0.5 rounded hover:bg-slate-800"
                  >
                    ✕
                  </button>
                </div>

                <div className="flex flex-wrap gap-1 pb-1">
                  {['Semua', ...POPUP_TEXT_CATEGORIES.map((c) => c.category.split(',')[0].split(' ')[0])].map((catName) => (
                    <button
                      key={catName}
                      type="button"
                      onClick={() => setSelectedPopupCat(catName)}
                      className={`text-[9px] px-2 py-0.5 rounded-md font-bold transition-all cursor-pointer ${
                        selectedPopupCat === catName
                          ? 'bg-sky-400 text-black shadow-sm'
                          : 'bg-[#0d121f] text-slate-400 hover:text-slate-200 border border-slate-800'
                      }`}
                    >
                      {catName}
                    </button>
                  ))}
                </div>

                <div className="space-y-2">
                  {POPUP_TEXT_CATEGORIES.filter(
                    (c) => selectedPopupCat === 'Semua' || c.category.includes(selectedPopupCat)
                  ).map((group) => (
                    <div key={group.category} className="space-y-1">
                      <span className="text-[9px] font-bold text-sky-400/90 uppercase tracking-wider block px-1">
                        {group.category}
                      </span>
                      <div className="space-y-0.5">
                        {group.items.map((pop) => (
                          <button
                            key={pop}
                            type="button"
                            onClick={() => {
                              handleChange('popupText', pop);
                              setShowPopupMenu(false);
                            }}
                            className="w-full text-left text-xs px-2.5 py-1.5 rounded-lg text-sky-200 hover:bg-sky-950/60 hover:text-white transition-colors flex items-center justify-between cursor-pointer"
                          >
                            <span className="font-bold truncate">{pop}</span>
                            {scene.popupText === pop && (
                              <Check className="w-3.5 h-3.5 text-sky-400 shrink-0 ml-1" />
                            )}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* ZONE 2: AUDIO & NARRATION (Apa yang didengar penonton) */}
        <div className="p-3 rounded-xl bg-[#121826] border border-[#1d273e] space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-[11px] font-bold text-rose-300 uppercase tracking-wider">
              <Mic className="w-3.5 h-3.5 text-rose-400" />
              <span>2. Audio, Dialog & Efek Suara</span>
            </div>

            {/* Smart Voiceover Pacing Indicator */}
            {wordCount > 0 && (
              <div className="flex items-center gap-1.5 text-[10px] flex-wrap">
                <span className="text-slate-400 font-mono">
                  {wordCount}/{voPacing.maxIdealWords} kata
                </span>
                <span>•</span>
                <span
                  title={voPacing.hint}
                  className={`font-semibold px-2 py-0.5 rounded-full border ${
                    voPacing.status === 'too_fast'
                      ? 'bg-red-950/80 text-red-300 border-red-700/50'
                      : voPacing.status === 'fast'
                      ? 'bg-amber-950/80 text-amber-200 border-amber-700/50'
                      : voPacing.status === 'slow'
                      ? 'bg-sky-950/80 text-sky-200 border-sky-700/50'
                      : 'bg-emerald-950/80 text-emerald-300 border-emerald-700/50'
                  }`}
                >
                  {voPacing.status === 'too_fast'
                    ? `⚠️ ${voPacing.label} • Saran ~${voPacing.recommendedDurationSec}s`
                    : voPacing.status === 'fast'
                    ? `⚡ ${voPacing.label}`
                    : voPacing.status === 'slow'
                    ? `⏳ ${voPacing.label}`
                    : `✅ ${voPacing.label}`}
                </span>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
            {/* Dialog / Voice Over */}
            <div className="lg:col-span-8 relative">
              <div className="flex items-center justify-between mb-1">
                <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                  Dialog / Narasi Voice Over
                </label>
                <button
                  type="button"
                  onClick={() => setShowVoMenu(!showVoMenu)}
                  className="text-[10px] text-rose-300 hover:text-white flex items-center gap-1 font-semibold bg-rose-950/60 hover:bg-rose-900 border border-rose-700/50 px-2 py-0.5 rounded-lg transition-colors active:scale-95"
                  title="Pilih inspirasi gaya bicara atau tone voiceover"
                >
                  <span>🎙️ Variasi Gaya VO</span>
                  <ChevronDown className="w-3 h-3" />
                </button>
              </div>
              <textarea
                rows={2}
                value={scene.dialogVO}
                onChange={(e) => handleChange('dialogVO', e.target.value)}
                placeholder="Kalimat yang diucapkan kreator atau voiceover pada adegan ini..."
                className="w-full bg-[#0c101a] border border-[#202c44] focus:border-rose-500 rounded-xl px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 outline-none transition-colors leading-relaxed resize-y"
              />

              {showVoMenu && (
                <div className="absolute left-0 top-full mt-1.5 w-full sm:w-[420px] bg-[#121929] border border-[#2b3a58] rounded-xl shadow-2xl z-30 p-2.5 space-y-2 max-h-72 overflow-y-auto custom-scrollbar">
                  <div className="text-[11px] font-bold text-slate-200 pb-1.5 border-b border-slate-800 flex items-center justify-between">
                    <span className="flex items-center gap-1.5">
                      <span>🎙️ Pustaka Gaya Bicara & Tone VO ({VO_TONE_PRESETS.length} Gaya):</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowVoMenu(false)}
                      className="text-slate-400 hover:text-white text-xs px-1.5 py-0.5 rounded hover:bg-slate-800"
                    >
                      ✕
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    {VO_TONE_PRESETS.map((t) => (
                      <button
                        key={t.name}
                        type="button"
                        onClick={() => {
                          handleChange('dialogVO', t.example);
                          handleChange('notesMood', `Tone VO: ${t.name}. ${scene.notesMood || ''}`.trim());
                          setShowVoMenu(false);
                        }}
                        className="w-full text-left p-2 rounded-xl bg-[#0d121f] hover:bg-rose-950/40 border border-[#1e293f] hover:border-rose-600/50 transition-all group"
                      >
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <span className="text-xs font-bold text-rose-300 group-hover:text-rose-200">{t.name}</span>
                          <span className="text-[9px] bg-rose-950 text-rose-300 border border-rose-800/40 px-1.5 py-0.5 rounded font-bold font-mono">
                            {t.badge}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-300 italic mb-1">&ldquo;{t.example}&rdquo;</p>
                        <p className="text-[10px] text-slate-500 group-hover:text-slate-400">{t.style}</p>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Sound Effect (SFX) */}
            <div className="lg:col-span-4 relative">
              <div className="flex items-center justify-between mb-1">
                <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1">
                  <Music2 className="w-3 h-3 text-amber-400" />
                  <span>Efek Suara (SFX)</span>
                </label>
                <button
                  type="button"
                  onClick={() => setShowSfxMenu(!showSfxMenu)}
                  className="text-[10px] text-amber-300 hover:text-white flex items-center gap-1 font-semibold bg-amber-950/60 hover:bg-amber-900 border border-amber-700/50 px-2 py-0.5 rounded-lg transition-colors active:scale-95"
                >
                  <span>SFX Viral</span>
                  <ChevronDown className="w-3 h-3" />
                </button>
              </div>

              <input
                type="text"
                value={scene.soundEffect}
                onChange={(e) => handleChange('soundEffect', e.target.value)}
                placeholder="e.g. Vine boom, Bell chime"
                className="w-full bg-[#0c101a] border border-[#202c44] focus:border-amber-500 rounded-xl px-3 py-1.5 text-xs text-amber-300 placeholder-slate-500 outline-none transition-colors italic"
              />

              {showSfxMenu && (
                <div className="absolute right-0 top-full mt-1.5 w-72 sm:w-80 max-h-72 overflow-y-auto bg-[#121929] border border-[#2b3a58] rounded-xl shadow-2xl z-30 p-2.5 space-y-2 custom-scrollbar">
                  <div className="text-[11px] font-bold text-amber-300 pb-1.5 border-b border-slate-800 flex items-center justify-between">
                    <span>Pustaka SFX Viral ({SFX_PRESETS.length} Efek):</span>
                    <button
                      type="button"
                      onClick={() => setShowSfxMenu(false)}
                      className="text-slate-400 hover:text-white text-xs px-1.5 py-0.5 rounded hover:bg-slate-800"
                    >
                      ✕
                    </button>
                  </div>

                  {/* Category Pills */}
                  <div className="flex flex-wrap gap-1 pb-1">
                    {['Semua', ...SFX_CATEGORIES.map((c) => c.category.split(' ')[0])].map((catName) => (
                      <button
                        key={catName}
                        type="button"
                        onClick={() => setSelectedSfxCat(catName)}
                        className={`text-[9px] px-2 py-0.5 rounded-md font-bold transition-all ${
                          selectedSfxCat === catName
                            ? 'bg-amber-400 text-black shadow-sm'
                            : 'bg-[#0d121f] text-slate-400 hover:text-slate-200 border border-slate-800'
                        }`}
                      >
                        {catName}
                      </button>
                    ))}
                  </div>

                  {/* Grouped SFX Items */}
                  <div className="space-y-2.5">
                    {SFX_CATEGORIES.filter(
                      (c) => selectedSfxCat === 'Semua' || c.category.includes(selectedSfxCat)
                    ).map((group) => (
                      <div key={group.category} className="space-y-1">
                        <span className="text-[9px] font-bold text-amber-400/90 uppercase tracking-wider block px-1">
                          {group.category}
                        </span>
                        <div className="space-y-0.5">
                          {group.items.map((sfx) => (
                            <button
                              key={sfx}
                              type="button"
                              onClick={() => {
                                handleChange('soundEffect', sfx);
                                setShowSfxMenu(false);
                              }}
                              className="w-full text-left text-xs px-2.5 py-1.5 rounded-lg text-amber-200 hover:bg-amber-950/50 hover:text-amber-100 transition-colors flex items-center justify-between group"
                            >
                              <span className="truncate">{sfx}</span>
                              {scene.soundEffect === sfx && (
                                <Check className="w-3.5 h-3.5 text-amber-400 shrink-0 ml-1" />
                              )}
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* ANTI-SHADOWBAN & AFFILIATE COMPLIANCE GUARDRAIL */}
        {complianceScan.issues.length > 0 && (
          <div className="bg-amber-950/35 border border-amber-500/45 rounded-xl p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
                <span className="text-[11px] font-bold text-amber-200">
                  Guardrail Kepatuhan {targetPlatform} ({complianceScan.issues.length} kata berisiko terdeteksi)
                </span>
              </div>
              <button
                type="button"
                onClick={handleFixCompliance}
                className="text-[10px] font-bold bg-amber-600 hover:bg-amber-500 text-slate-950 px-2.5 py-1 rounded-lg transition-colors cursor-pointer shrink-0"
              >
                Perbaiki Kata Aman
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {complianceScan.issues.map((issue) => (
                <span
                  key={issue.id}
                  className="text-[10px] bg-black/40 border border-amber-700/50 text-amber-100 px-2 py-0.5 rounded-lg"
                  title={`${issue.category}: ${issue.suggestion}`}
                >
                  <span className="text-rose-300 font-semibold line-through mr-1">{issue.matchedText}</span>
                  <span className="text-emerald-300 font-semibold">→ {issue.safeReplacement}</span>
                </span>
              ))}
            </div>
          </div>
        )}

        {/* ZONE 3: MOOD & PRODUCTION NOTES */}
        <div className="relative">
          <div className="flex items-center justify-between mb-1">
            <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1">
              <FileText className="w-3 h-3 text-slate-400" />
              <span>Catatan Khusus / Style & Mood Video</span>
            </label>
            <button
              type="button"
              onClick={() => setShowMoodMenu(!showMoodMenu)}
              className="text-[10px] text-slate-400 hover:text-slate-300 flex items-center gap-0.5"
            >
              <span>Preset Style</span>
              <ChevronDown className="w-3 h-3" />
            </button>
          </div>

          <input
            type="text"
            value={scene.notesMood}
            onChange={(e) => handleChange('notesMood', e.target.value)}
            placeholder="e.g. Gaya teks: Bold Red. Pencahayaan natural warm. Gerakan kamera cepat."
            className="w-full bg-[#121826] border border-[#1e293f] focus:border-purple-500 rounded-xl px-3 py-1.5 text-xs text-slate-300 placeholder-slate-500 outline-none transition-colors"
          />

          {showMoodMenu && (
            <div className="absolute left-0 top-full mt-1.5 w-72 max-h-52 overflow-y-auto bg-[#121929] border border-[#2b3a58] rounded-xl shadow-2xl z-20 p-1.5 space-y-0.5 custom-scrollbar">
              {MOOD_PRESETS.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => {
                    handleChange('notesMood', m);
                    setShowMoodMenu(false);
                  }}
                  className="w-full text-left text-xs px-2.5 py-1.5 rounded-lg text-slate-300 hover:bg-[#1a2336] hover:text-white transition-colors"
                >
                  {m}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* ZONE 4: GOOGLE FLOW VIDEO UGC (PROMPT AI VIDEO BERDASARKAN REFERENSI IMAGE) */}
        <div className="pt-2 border-t border-[#1a233a]/80">
          <div className="bg-gradient-to-r from-[#0d1627] to-[#121626] border border-cyan-500/30 rounded-xl p-3 space-y-2.5 shadow-sm">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2">
                <div className="w-5 h-5 rounded-md bg-cyan-950 border border-cyan-600/50 flex items-center justify-center text-cyan-400">
                  <Wand2 className="w-3 h-3" />
                </div>
                <div>
                  <span className="text-[11px] font-bold text-cyan-300 flex items-center gap-1.5 flex-wrap">
                    <span>AI Video Prompt ({targetMeta.shortLabel})</span>
                    <span className="text-[9px] bg-cyan-950 text-cyan-300 border border-cyan-800/60 px-1.5 py-0.5 rounded font-mono font-medium">
                      {referenceImages.length > 0
                        ? `${Math.min(4, referenceImages.length)} Ref Terkunci`
                        : 'Mengikuti Referensi Image'}
                    </span>
                    {consistencyLockEnabled === true && (
                      <span className="inline-flex items-center gap-1 text-[9px] bg-emerald-950/80 text-emerald-300 border border-emerald-700/60 px-1.5 py-0.5 rounded font-semibold">
                        <Lock className="w-2.5 h-2.5" />
                        <span>Consistency Lock</span>
                      </span>
                    )}
                    {aiTextOverlayMode === 'capcut_separate' && (
                      <span className="text-[9px] bg-indigo-950/80 text-indigo-200 border border-indigo-700/50 px-1.5 py-0.5 rounded font-medium">
                        Pisah ke CapCut
                      </span>
                    )}
                    {smallLabelRisk && (
                      <span
                        title="Produk terdeteksi punya label kecil: jaga produk tegak stabil menghadap kamera tanpa putaran cepat agar teks tidak morphing."
                        className="text-[9px] bg-amber-950/80 text-amber-200 border border-amber-700/60 px-1.5 py-0.5 rounded font-semibold"
                      >
                        Anti-Morph Label
                      </span>
                    )}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-1.5 flex-wrap">
                {consistencyLockEnabled === true && (
                  <button
                    type="button"
                    onClick={async () => {
                      if (scene.googleFlowPrompt) {
                        const neg = (
                          scene.negativePrompt ||
                          visualBible?.negativePromptGlobal ||
                          CONSISTENCY_LOCK_NEGATIVE_TOKENS
                        ).trim();
                        const lockedText = formatPromptWithConsistencyLock(
                          scene.googleFlowPrompt,
                          { productName, visualBible },
                          neg,
                          true
                        );
                        const ok = await copyToClipboard(lockedText);
                        if (ok) {
                          setCopiedLockBundle(true);
                          setTimeout(() => setCopiedLockBundle(false), 2000);
                        }
                      }
                    }}
                    className="flex items-center gap-1 bg-emerald-950/70 hover:bg-emerald-900/70 text-emerald-300 text-[10px] font-bold px-2 py-1 rounded-lg border border-emerald-700/60 transition-colors cursor-pointer"
                    title="Salin Master Consistency Lock lengkap + Prompt Klip + Negative Prompt untuk mencegah produk/motif/wajah berubah"
                  >
                    {copiedLockBundle ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-400" />
                        <span>+ Lock Tersalin!</span>
                      </>
                    ) : (
                      <>
                        <Lock className="w-3 h-3 text-emerald-400" />
                        <span>Salin + Lock</span>
                      </>
                    )}
                  </button>
                )}

                <button
                  type="button"
                  onClick={async () => {
                    if (scene.googleFlowPrompt) {
                      const neg = (
                        scene.negativePrompt ||
                        visualBible?.negativePromptGlobal ||
                        (consistencyLockEnabled === true ? CONSISTENCY_LOCK_NEGATIVE_TOKENS : '')
                      ).trim();
                      const fullCopyText = neg
                        ? `${scene.googleFlowPrompt}\nNegative Prompt: ${neg}`
                        : scene.googleFlowPrompt;
                      const ok = await copyToClipboard(fullCopyText);
                      if (ok) {
                        setCopiedFlow(true);
                        setTimeout(() => setCopiedFlow(false), 2000);
                      }
                    }
                  }}
                  className="flex items-center gap-1 bg-[#101c2e] hover:bg-[#16273f] text-cyan-300 text-[10px] font-bold px-2 py-1 rounded-lg border border-cyan-800/60 transition-colors cursor-pointer"
                  title="Salin Prompt Google Flow + Negative Prompt untuk Scene ini"
                >
                  {copiedFlow ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-400" />
                      <span>Tersalin!</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3 text-cyan-400" />
                      <span>Salin Prompt</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Multi-Image Reference Toggle Badges for Google Flow (Role-Aware) */}
            {referenceImages.length > 0 && (() => {
              const totalRefs = referenceImages.length;
              const promptMatches = Array.from((scene.googleFlowPrompt || '').matchAll(/\[Image\s+(\d+)/gi))
                .map((m) => Number(m[1]))
                .filter((n) => n >= 1 && n <= totalRefs);
              const activeIndexes =
                scene.referencedImageIndexes && scene.referencedImageIndexes.length > 0
                  ? scene.referencedImageIndexes.filter((n) => n >= 1 && n <= totalRefs)
                  : promptMatches.length > 0
                  ? promptMatches
                  : [1];

              return (
                <div className="flex items-center gap-1.5 flex-wrap bg-[#080d17]/90 border border-cyan-950 rounded-lg p-1.5">
                  <span className="text-[10px] text-cyan-400 font-semibold px-1">
                    Referensi Terkunci ({activeIndexes.length}):
                  </span>
                  {referenceImages.map((imgSrc, refIdx) => {
                    const refNum = refIdx + 1;
                    const role = referenceRoles[refIdx] || (refIdx === 0 ? 'product' : 'detail');
                    const roleLabel = getReferenceRoleLabel(role, true);
                    const isActiveRef = activeIndexes.includes(refNum);

                    return (
                      <button
                        key={refIdx}
                        type="button"
                        onClick={() => {
                          const exists = activeIndexes.includes(refNum);
                          let nextIndexes = exists
                            ? activeIndexes.filter((n) => n !== refNum)
                            : [...activeIndexes, refNum];
                          if (nextIndexes.length === 0) {
                            nextIndexes = [refNum];
                          }
                          nextIndexes.sort((a, b) => a - b);

                          const refTag = formatReferenceTagsForScene(nextIndexes, referenceRoles, productName);
                          const currentPrompt = scene.googleFlowPrompt || '';
                          const strippedPrompt = currentPrompt.replace(/^(?:\[Image\s+\d+[^\]]*\]\s*)+/i, '').trim();
                          const updatedPrompt = `${refTag} ${strippedPrompt}`.trim();
                          const refDesc = nextIndexes
                            .map((n) => `#${n} (${getReferenceRoleLabel(referenceRoles[n - 1] || (n === 1 ? 'product' : 'detail'), true)})`)
                            .join(', ');
                          const updatedNote =
                            totalRefs > 1
                              ? `Kunci visual mengikuti Gambar Referensi ${refDesc}`
                              : 'Pastikan Produk sesuai Gambar referensi yang sudah di attached';

                          onUpdate({
                            ...scene,
                            referencedImageIndexes: nextIndexes,
                            googleFlowPrompt: updatedPrompt,
                            imageReferenceNote: updatedNote,
                          });
                        }}
                        className={`flex items-center gap-1.5 px-2 py-1 rounded-md border text-[10px] font-mono font-bold transition-all cursor-pointer ${
                          isActiveRef
                            ? 'bg-cyan-900/70 border-cyan-400 text-white shadow-sm'
                            : 'bg-[#0d1526] border-cyan-900/60 text-cyan-300/75 hover:border-cyan-600'
                        }`}
                        title={`Toggle Foto Referensi #${refNum} (${roleLabel}) pada Adegan ${index + 1}`}
                      >
                        <img
                          src={imgSrc}
                          alt={`Ref ${refNum}`}
                          className="w-4 h-4 rounded object-cover border border-cyan-600/50"
                        />
                        <span>Image {refNum}</span>
                        <span className="text-[9px] font-sans font-semibold text-cyan-200/80 bg-cyan-950/80 px-1 rounded">
                          {roleLabel}
                        </span>
                      </button>
                    );
                  })}
                </div>
              );
            })()}

            {/* Prompt input / editor */}
            <div className="space-y-1">
              <textarea
                value={scene.googleFlowPrompt || ''}
                onChange={(e) => handleChange('googleFlowPrompt', e.target.value)}
                placeholder="[Image 1 (Produk): Produk] Handheld POV 9:16 vertical UGC video..."
                rows={2}
                className="w-full bg-[#080d17] border border-cyan-950 focus:border-cyan-500 rounded-lg p-2 text-xs font-mono text-cyan-200 placeholder-slate-600 outline-none resize-none leading-relaxed"
              />
            </div>

            {/* Transition Bridge & Negative Prompt */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              <div className="flex items-center gap-1.5 bg-[#09101b] border border-indigo-900/40 rounded-lg px-2.5 py-1.5 text-[10px]">
                <Link2 className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                <span className="text-indigo-300 font-bold shrink-0">Transisi Pose:</span>
                <input
                  type="text"
                  value={scene.transitionBridge || ''}
                  onChange={(e) => handleChange('transitionBridge', e.target.value)}
                  placeholder="Start Pose -> End Pose agar cut mulus..."
                  className="flex-1 min-w-0 bg-transparent text-slate-200 placeholder-slate-600 outline-none text-[10px]"
                />
              </div>

              <div className="flex items-center gap-1.5 bg-[#09101b] border border-rose-900/40 rounded-lg px-2.5 py-1.5 text-[10px]">
                <ShieldAlert className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                <span className="text-rose-300 font-bold shrink-0">Negative:</span>
                <input
                  type="text"
                  value={scene.negativePrompt || ''}
                  onChange={(e) => handleChange('negativePrompt', e.target.value)}
                  placeholder={visualBible?.negativePromptGlobal || 'no altered brand text, no extra fingers, no clipping...'}
                  className="flex-1 min-w-0 bg-transparent text-rose-200/90 placeholder-slate-600 outline-none text-[10px] font-mono"
                />
              </div>
            </div>

            {/* Catatan Kepatuhan Referensi Image */}
            <div className="flex items-start sm:items-center gap-1.5 bg-[#09101b] border border-cyan-900/40 rounded-lg px-2.5 py-1.5 text-[10px]">
              <ImageIcon className="w-3.5 h-3.5 text-cyan-400 shrink-0 mt-0.5 sm:mt-0" />
              <input
                type="text"
                value={scene.imageReferenceNote || ''}
                onChange={(e) => handleChange('imageReferenceNote', e.target.value)}
                placeholder="Pastikan Produk sesuai Gambar referensi yang sudah di attached"
                className="flex-1 bg-transparent text-slate-300 placeholder-slate-500 outline-none text-[10px]"
              />
            </div>
          </div>
        </div>

      </div>
    </div>
  );
};
