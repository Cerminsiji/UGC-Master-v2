'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import dynamic from 'next/dynamic';
import {
  saveProjectsToLocalStorage,
  loadProjectsFromLocalStorage,
  loadProjectsFromIndexedDB,
  mergeIndexedDBImagesIntoProjects,
  clearLegacyAdminStorageKeys,
  appendDeployLog,
  auditProjectStorage,
  saveProjectsToIndexedDBWithStatus,
  AUTO_SAVE_INTERVAL_SECONDS,
  nowTimeId,
} from '@/utils/storyboardStorage';
import { Header } from '@/components/Header';
import { Sidebar } from '@/components/Sidebar';
import { SortableSceneCard } from '@/components/SortableSceneCard';
import { AUTH_STORAGE_KEY } from '@/components/PasswordGate';
import { DirectLinkExtractorBar } from '@/components/DirectLinkExtractorBar';
import {
  DndContext,
  DragOverlay,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
  DragStartEvent,
  DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';

interface ConfirmDialogState {
  isOpen: boolean;
  title: string;
  description: string;
  details?: string[];
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'primary' | 'danger' | 'warning';
  isProcessing?: boolean;
  onConfirm: () => void | Promise<void>;
}
function isChunkLoadFailure(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as { name?: unknown; message?: unknown };
  const name = typeof record.name === 'string' ? record.name : '';
  const msg = typeof record.message === 'string' ? record.message : '';
  return (
    name === 'ChunkLoadError' ||
    /ChunkLoadError|Loading chunk .* failed|Failed to fetch dynamically imported module|Importing a module script failed|Unexpected token\s*['"]?</i.test(
      msg
    )
  );
}

function loadDynamicWithRetry<P extends object>(
  loader: () => Promise<React.ComponentType<P>>,
  moduleLabel: string
): () => Promise<React.ComponentType<P>> {
  return async () => {
    const retryDelays = [600, 1200, 2000];
    let lastError: unknown;

    for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
      try {
        return await loader();
      } catch (err) {
        lastError = err;
        if (attempt < retryDelays.length && isChunkLoadFailure(err)) {
          await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt]));
          continue;
        }
        break;
      }
    }

    if (typeof window !== 'undefined' && isChunkLoadFailure(lastError)) {
      try {
        const key = 'ugc_chunk_reload_ts';
        const lastReload = Number(window.sessionStorage.getItem(key) || '0');
        const now = Date.now();
        if (!Number.isFinite(lastReload) || now - lastReload > 15_000) {
          window.sessionStorage.setItem(key, String(now));
          window.location.reload();
          return (() => (
            <div className="bg-[#0e1422] border border-[#1d273e] rounded-2xl p-8 text-center text-xs text-slate-400 animate-pulse">
              Menyinkronkan versi modul {moduleLabel}...
            </div>
          )) as React.ComponentType<P>;
        }
      } catch {
        // Ignore storage restrictions and render fallback card
      }
    }

    const ChunkFallback: React.ComponentType<P> = () => (
      <div className="bg-[#0e1422] border border-rose-500/40 rounded-2xl p-8 text-center space-y-3">
        <div className="text-sm font-bold text-rose-300">
          Modul {moduleLabel} gagal dimuat
        </div>
        <div className="text-xs text-slate-400">
          Koneksi terputus atau cache modul di browser perlu disegarkan setelah pembaruan server.
        </div>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-xs font-semibold text-white transition"
        >
          Muat Ulang Halaman
        </button>
      </div>
    );
    return ChunkFallback;
  };
}

const ScriptTableView = dynamic(
  loadDynamicWithRetry(
    () => import('@/components/ScriptTableView').then((mod) => mod.ScriptTableView),
    'Script Table View'
  ),
  {
    ssr: false,
    loading: () => (
      <div className="bg-[#0e1422] border border-[#1d273e] rounded-2xl p-8 text-center text-xs text-slate-400 animate-pulse">
        Memuat tampilan tabel storyboard...
      </div>
    ),
  }
);
const MotionControlPanel = dynamic(
  loadDynamicWithRetry(
    () => import('@/components/MotionControlPanel').then((mod) => mod.MotionControlPanel),
    'Motion Control Studio'
  ),
  {
    ssr: false,
    loading: () => (
      <div className="bg-[#0e1422] border border-[#1d273e] rounded-2xl p-8 text-center text-xs text-slate-400 animate-pulse">
        Memuat Motion Control Studio...
      </div>
    ),
  }
);
const TikTokDanceStudio = dynamic(
  loadDynamicWithRetry(
    () => import('@/components/TikTokDanceStudio').then((mod) => mod.TikTokDanceStudio),
    'TikTok Dance Studio'
  ),
  {
    ssr: false,
    loading: () => (
      <div className="bg-[#0e1422] border border-[#1d273e] rounded-2xl p-8 text-center text-xs text-slate-400 animate-pulse">
        Memuat TikTok Dance Storyboard Studio...
      </div>
    ),
  }
);
const RateCardCalculator = dynamic(
  loadDynamicWithRetry(
    () => import('@/components/RateCardCalculator').then((mod) => mod.RateCardCalculator),
    'Rate Card Calculator'
  ),
  {
    ssr: false,
    loading: () => (
      <div className="bg-[#0e1422] border border-[#1d273e] rounded-2xl p-8 text-center text-xs text-slate-400 animate-pulse">
        Memuat Kalkulator Rate Card...
      </div>
    ),
  }
);
const MetaCleanerPro = dynamic(
  loadDynamicWithRetry(
    () => import('@/components/MetaCleanerPro').then((mod) => mod.MetaCleanerPro),
    'MetaCleaner AIO'
  ),
  {
    ssr: false,
    loading: () => (
      <div className="bg-[#0e1422] border border-[#1d273e] rounded-2xl p-10 text-center space-y-2 animate-pulse">
        <div className="text-sm font-bold text-white">Memuat MetaCleaner AIO...</div>
        <div className="text-xs text-slate-400">Menyiapkan ruang pembersihan metadata video...</div>
      </div>
    ),
  }
);
const AIGeneratorModal = dynamic(
  loadDynamicWithRetry(
    () => import('@/components/AIGeneratorModal').then((mod) => mod.AIGeneratorModal),
    'AI Generator'
  ),
  { ssr: false }
);
const HookGeneratorModal = dynamic(
  loadDynamicWithRetry(
    () => import('@/components/HookGeneratorModal').then((mod) => mod.HookGeneratorModal),
    'Hook Generator'
  ),
  { ssr: false }
);
const TeleprompterModal = dynamic(
  loadDynamicWithRetry(
    () => import('@/components/TeleprompterModal').then((mod) => mod.TeleprompterModal),
    'Teleprompter'
  ),
  { ssr: false }
);
const ExportModal = dynamic(
  loadDynamicWithRetry(
    () => import('@/components/ExportModal').then((mod) => mod.ExportModal),
    'Export Modal'
  ),
  { ssr: false }
);
const ProjectManagerModal = dynamic(
  loadDynamicWithRetry(
    () => import('@/components/ProjectManagerModal').then((mod) => mod.ProjectManagerModal),
    'Project Manager'
  ),
  { ssr: false }
);
import { UGC_CATEGORIES } from '@/data/categories';
import {
  Scene,
  StoryboardProject,
  UGCTemplateCategory,
  AIGenerateParams,
  AIHookOption,
  StoryboardViewMode,
  HookVariant,
  AutoDetectResult,
  StorageDeployAction,
  DanceStoryboardResult,
  ReferenceRole,
  VisualContinuityBible,
} from '@/types';
import { copyToClipboard, generateId, postJsonWithRetry, filesToReferenceImages } from '@/utils/helpers';
import {
  formatShortCaption,
  generateRichFallback,
  UGC_RD_HOOK_ARCHETYPES,
  REFERENCE_ROLE_OPTIONS,
  getReferenceRoleLabel,
  selectSceneReferenceIndexes,
  formatReferenceTagsForScene,
  POPULAR_SHOPEE_HASHTAGS,
  toggleHashtagInCaption,
  classifyVisionFallbackReason,
  buildConsistencyLockBlock,
  buildClipConsistencyPromptSnippet,
  CONSISTENCY_LOCK_NEGATIVE_TOKENS,
  isHandsOnlySelection,
  formatPromptForVideoGenerator,
} from '@/lib/ugc-client-helpers';
import {
  Plus,
  Sparkles,
  Flame,
  CheckCircle2,
  Film,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  Copy,
  Code,
  Check,
  Zap,
  Camera,
  Upload,
  Image as ImageIcon,
  X,
  Loader2,
  GripVertical,
  Clock,
  Lock,
  Link2,
  Wand2,
  Compass,
  AlertCircle,
} from 'lucide-react';

// Initial project matching UGC Before & After format with 6 rich scenes
const INITIAL_BEFORE_AFTER_PROJECT: StoryboardProject = {
  id: 'proj_before_after_sago',
  title: 'Storyboard Before & After',
  categoryId: 'before_after',
  productName: 'Sago Green Coffee',
  productUrl: 'https://vt.tiktok.com/ZS2mSagoDiet/',
  productDescription: 'Kopi hijau herbal penurun berat badan alami dengan ekstrak sago yang mengontrol nafsu makan seharian.',
  keySellingPoints: 'Rasa enak gak pahit, bikin kenyang lebih lama, aman lambung, BPOM & Halal.',
  persona: 'Pria',
  tone: 'Santai, Mengalir & Natural (Teman Curhat)',
  targetPlatform: 'TikTok Shop',
  targetAudience: 'Pria/wanita diet & sehat',
  caption: 'Cobain Sago Green Coffee! Bikin makin pede & hasil nyata. Klik keranjang di bawah mumpung promo! ✨ #fyp #viral',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  hookVariants: [
    {
      id: 'h_a',
      name: 'Hook A (Curhat Relatable)',
      type: 'Relatable Pain Point',
      dialogVO: 'Diet gagal mulu, kancing kemeja pada lepas, pusing!',
      visualAction: 'Bapak bertubuh buncit garuk kepala sambil nelpon di depan cermin, kancing baju meregang sempit.',
      popupText: 'DIET GAGAL MULU, BAJU GAK MUAT?! 😫',
      soundEffect: 'Phone ring & sigh',
      duration: 2,
    },
    {
      id: 'h_b',
      name: 'Hook B (Visual Shock)',
      type: 'Visual Shock',
      dialogVO: 'Sumpah kalian harus liat celana lama gue yang dulu gak muat ini!',
      visualAction: 'Bapak menarik celana jeans lama yang sekarang longgar hingga muat 2 kepalan tangan.',
      popupText: 'CELANA LAMA LANGSUNG KEDODORAN 😱',
      soundEffect: 'Vine boom / Bass drop & Gasp',
      duration: 2,
    },
    {
      id: 'h_c',
      name: 'Hook C (FOMO / Rahasia)',
      type: 'FOMO / Secret',
      dialogVO: 'Jangan skip dulu! Ini rahasia perut buncit kempes tanpa tersiksa diet ekstrem.',
      visualAction: 'Talent menunjuk ke kamera dengan tatapan serius, memegang sachet kopi hijau.',
      popupText: 'RAHASIA KEMPES 8 KG TANPA LEMAS 🤫',
      soundEffect: 'Whisper sound & Mystery chime',
      duration: 2,
    },
  ],
  scenes: [
    {
      id: 'sc_1',
      order: 1,
      cameraAngle: 'Medium Shot',
      visualAction: 'Bapak bertubuh buncit garuk kepala sambil nelpon di depan cermin, kancing baju meregang sempit.',
      popupText: 'DIET GAGAL MULU, BAJU GAK MUAT?! 😫',
      soundEffect: 'Phone ring & sigh',
      dialogVO: 'Diet gagal mulu, kancing kemeja pada lepas, pusing!',
      notesMood: 'Gaya teks: Chat Bubble. Pencahayaan redup dramatis.',
      duration: 2,
      googleFlowPrompt: '[Image 1 Reference: Sago Green Coffee] Medium shot of middle-aged creator scratching head in front of mirror with tight shirt, holding Sago Green Coffee sachet with natural hand grip biomechanics, realistic mass inertia, consistent directional bathroom mirror lighting with matching cast shadows, zero morphing - On-Screen Pop-up Text Overlay: "DIET GAGAL MULU, BAJU GAK MUAT?! 😫" - packaging branding adhering to reference image, 9:16 vertical UGC video, shot on raw smartphone camera 30fps.',
      imageReferenceNote: 'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
    },
    {
      id: 'sc_2',
      order: 2,
      cameraAngle: 'Close-up',
      visualAction: 'Bapak menyeduh sachet Sago Green Coffee ke cangkir bening, aroma uap mengepul.',
      popupText: 'UNTUNG KETEMU KOPI SAGO INI ☕✨',
      soundEffect: 'Water pouring & gentle stir',
      dialogVO: 'Untung nemu Sago Green Coffee, rasanya gak pahit sama sekali!',
      notesMood: 'Gaya teks: Clean Minimalist. Warm coffee morning aesthetic.',
      duration: 3,
      googleFlowPrompt: '[Image 1 Reference: Sago Green Coffee] Close-up shot pouring coffee powder from green sachet into clear glass mug, boiling water swirling with realistic fluid dynamics and gravity, authentic sachet color and typography matching reference image, directional morning sunlight with soft contact shadows, shot on raw smartphone camera 9:16 vertical 30fps.',
      imageReferenceNote: 'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
    },
    {
      id: 'sc_3',
      order: 3,
      cameraAngle: 'Over the Shoulder',
      visualAction: 'Bapak minum santai di sofa ruang tamu sambil cek jadwal kerja tanpa rasa lemas.',
      popupText: 'GA GAMPANG LAPER SEHARIAN 🔥',
      soundEffect: 'Clock ticking fast & soft chime',
      dialogVO: 'Biasanya jam 10 pagi udah nyari gorengan, sekarang kenyang sampai siang!',
      notesMood: 'Gaya teks: Headline Banner. Natural window light.',
      duration: 3,
      googleFlowPrompt: '[Image 1 Reference: Sago Green Coffee] Over-the-shoulder shot sipping hot coffee mug on cozy living room sofa, anatomically correct hand holding mug, Sago Green Coffee retail packaging visible on coffee table adhering to reference image, consistent directional window light with natural shadows, shot on raw smartphone camera 9:16 vertical 30fps.',
      imageReferenceNote: 'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
    },
    {
      id: 'sc_4',
      order: 4,
      cameraAngle: 'Eye Level Medium',
      visualAction: 'Transisi cepat side-by-side: Foto perut buncit kemeja sempit VS sekarang kancing rapi & perut rata.',
      popupText: '3 MINGGU TURUN 4.5 KG! 📉',
      soundEffect: 'Camera shutter & Cha-ching',
      dialogVO: 'Baru 3 minggu, celana lama udah pada kedodoran!',
      notesMood: 'Gaya teks: Bold Red/Green Before After. Split screen dynamic.',
      duration: 3,
      googleFlowPrompt: '[Image 1 Reference: Sago Green Coffee] Dynamic before-after reveal, creator showing loose waistline on trousers while smiling confidently with Sago Green Coffee box, authentic physics and mass, photorealistic lighting with consistent ambient occlusion, 9:16 vertical smartphone format.',
      imageReferenceNote: 'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
    },
    {
      id: 'sc_5',
      order: 5,
      cameraAngle: 'Macro / Detail',
      visualAction: 'Bapak memegang box produk dengan label BPOM & Halal terlihat jelas di kamera.',
      popupText: '100% HERBAL & BPOM AMAN 🌿',
      soundEffect: 'Glitter chime / Sparkle sound',
      dialogVO: 'Aman di lambung, herbal alami, udah BPOM & Halal pastinya.',
      notesMood: 'Gaya teks: Minimal White Outline. High sharpness focus.',
      duration: 2,
      googleFlowPrompt: '[Image 1 Reference: Sago Green Coffee] Macro close-up shot rotating box packaging in hands, solid 5-finger physical grip without clipping, crystal-clear focus on BPOM seal and green brand typography matching reference image, directional softbox illumination with matching shadows, shot on raw smartphone camera 9:16 vertical 30fps.',
      imageReferenceNote: 'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
    },
    {
      id: 'sc_6',
      order: 6,
      cameraAngle: 'Medium Close-up',
      visualAction: 'Bapak tersenyum segar mengacungkan jempol sambil menunjuk ke arah keranjang di bawah.',
      popupText: 'KLIK KERANJANG DI BAWAH SEKARANG! 🛒👇',
      soundEffect: 'Vine boom & Pop click',
      dialogVO: 'Mumpung lagi promo diskon bundle, langsung klik keranjang di bawah ya!',
      notesMood: 'Gaya teks: Neon Pulsing CTA. High energy closing CTA.',
      duration: 3,
      googleFlowPrompt: '[Image 1 Reference: Sago Green Coffee] Medium close-up closing shot, smiling creator pointing towards shopping cart icon below holding Sago Green Coffee packaging, natural biomechanical arm movement, unified key lighting with cast shadows, zero warp, crisp vertical 9:16 UGC video.',
      imageReferenceNote: 'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
    },
  ],
};

export function StudioWorkspace({ onLockStudio }: { onLockStudio: () => void }) {

  // Projects State (stored in browser Local Storage)
  const [projects, setProjects] = useState<StoryboardProject[]>([INITIAL_BEFORE_AFTER_PROJECT]);
  const [currentProjectId, setCurrentProjectId] = useState<string>(INITIAL_BEFORE_AFTER_PROJECT.id);

  // View Mode: 'cards' | 'table' | 'rate_card' | 'meta_cleaner'
  const [viewMode, setViewMode] = useState<StoryboardViewMode>('cards');

  const [copiedCaption, setCopiedCaption] = useState(false);
  const [isCaptionOpen, setIsCaptionOpen] = useState(true);
  const [isGeneratingCaption, setIsGeneratingCaption] = useState(false);
  const [captionVariations, setCaptionVariations] = useState<string[]>([]);
  const [captionHashtags, setCaptionHashtags] = useState<string[]>([]);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Active Hook variant index for Scene 1
  const [activeHookIndex, setActiveHookIndex] = useState(0);

  // Modals state
  const [isAIGeneratorOpen, setIsAIGeneratorOpen] = useState(false);
  const [aiGeneratorInitialInput, setAiGeneratorInitialInput] = useState('');
  const [aiGeneratorInitialProject, setAiGeneratorInitialProject] = useState<{
    productName?: string;
    brandName?: string;
    productUrl?: string;
    referenceImage?: string;
    referenceImages?: string[];
    referenceRoles?: ReferenceRole[];
    productDescription?: string;
    keySellingPoints?: string;
    targetAudience?: string;
    exactLabelText?: string;
    packagingColors?: string;
    productShapeMaterial?: string;
    productMotif?: string;
    talentOutfit?: string;
    roomLocation?: string;
    consistencyLockEnabled?: boolean;
    targetVideoGenerator?: 'google_flow' | 'kling' | 'runway';
    aiTextOverlayMode?: 'capcut_separate' | 'render_in_ai';
  } | undefined>(undefined);
  const [sidebarPreferCategory, setSidebarPreferCategory] = useState(false);
  const [isHooksModalOpen, setIsHooksModalOpen] = useState(false);
  const [isTeleprompterOpen, setIsTeleprompterOpen] = useState(false);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [exportModalInitialTab, setExportModalInitialTab] = useState<'table' | 'caption' | 'script' | 'capcut' | 'json' | 'googleflow'>('table');
  const [isProjectsModalOpen, setIsProjectsModalOpen] = useState(false);
  const [isJsonCopied, setIsJsonCopied] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);

  const [isGeneratingAI, setIsGeneratingAI] = useState(false);
  const [isAuditingContinuity, setIsAuditingContinuity] = useState(false);
  const [isRefineOpen, setIsRefineOpen] = useState(false);
  const [refinementInstruction, setRefinementInstruction] = useState('');
  const [refinementFocus, setRefinementFocus] = useState<'all' | 'hook_story' | 'visual_camera' | 'vo_cta' | 'pacing_duration' | 'prompts'>('all');
  const [isRefining, setIsRefining] = useState(false);
  const [refineError, setRefineError] = useState<string | null>(null);
  const [previousProjectSnapshot, setPreviousProjectSnapshot] = useState<StoryboardProject | null>(null);
  const [isCreativeDirectionOpen, setIsCreativeDirectionOpen] = useState(true);
  const [enhancingSceneId, setEnhancingSceneId] = useState<string | null>(null);
  const [activeDragSceneId, setActiveDragSceneId] = useState<string | null>(null);

  const sceneSensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 6,
      },
    }),
    useSensor(TouchSensor, {
      activationConstraint: {
        delay: 150,
        tolerance: 5,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  // Local Storage & 10-Second Auto-Save State
  const [isStorageLoaded, setIsStorageLoaded] = useState(false);
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving' | 'error' | 'pending'>('saved');
  const [lastSavedTime, setLastSavedTime] = useState<string | null>(null);
  const [autoSaveCountdown, setAutoSaveCountdown] = useState<number>(AUTO_SAVE_INTERVAL_SECONDS);
  const [deployLogsVersion, setDeployLogsVersion] = useState(0);

  const mainScrollRef = useRef<HTMLElement | null>(null);
  const projectsRef = useRef(projects);
  const currentProjectIdRef = useRef(currentProjectId);
  const hasUnsavedChangesRef = useRef(false);

  useEffect(() => {
    projectsRef.current = projects;
    currentProjectIdRef.current = currentProjectId;
  }, [projects, currentProjectId]);

  // Reset scroll position immediately when switching tabs so MetaCleaner / Studio always appears at the top
  useEffect(() => {
    if (mainScrollRef.current) {
      mainScrollRef.current.scrollTo({ top: 0, behavior: 'auto' });
    }
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [viewMode]);

  // Show temporary toast notification
  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage(null);
    }, 3000);
  }, []);

  // Hydrate projects from Local Storage + IndexedDB on mount
  useEffect(() => {
    let cancelled = false;

    let initialProjects: StoryboardProject[] | null = null;
    try {
      const loaded = loadProjectsFromLocalStorage();
      if (loaded.projects && loaded.projects.length > 0) {
        initialProjects = loaded.projects;
        setProjects(loaded.projects);
        if (
          loaded.currentProjectId &&
          loaded.projects.some((p) => p.id === loaded.currentProjectId)
        ) {
          setCurrentProjectId(loaded.currentProjectId);
        } else {
          setCurrentProjectId(loaded.projects[0].id);
        }
        setLastSavedTime(nowTimeId());
      }
    } catch {}

    setIsStorageLoaded(true);

    // Restore full high-res reference images from IndexedDB if Local Storage trimmed them for quota
    void loadProjectsFromIndexedDB().then((idb) => {
      if (cancelled || !idb.projects || idb.projects.length === 0) return;
      if (initialProjects && initialProjects.length > 0) {
        const localIds = new Set(initialProjects.map((p) => p.id));
        const idbOrphans = idb.projects.filter((p) => !localIds.has(p.id));
        if (idbOrphans.length > 0) {
          appendDeployLog({
            action: 'hydrate',
            status: 'warning',
            localCount: initialProjects.length,
            idbCount: idb.projects.length,
            memoryCount: initialProjects.length,
            ghostCount: idbOrphans.length,
            duplicateCount: 0,
            message: `Saat startup ditemukan ${idbOrphans.length} project tersangkut di IndexedDB yang tidak ada di LocalStorage.`,
            details: idbOrphans.map((o) => `Orphan IDB: "${o.title}" (${o.id})`),
          });
          setDeployLogsVersion((v) => v + 1);
        }
        setProjects((prev) => mergeIndexedDBImagesIntoProjects(prev, idb.projects!));
      } else {
        setProjects(idb.projects);
        if (idb.currentProjectId && idb.projects.some((p) => p.id === idb.currentProjectId)) {
          setCurrentProjectId(idb.currentProjectId);
        } else {
          setCurrentProjectId(idb.projects[0].id);
        }
        setLastSavedTime(nowTimeId());
        appendDeployLog({
          action: 'hydrate',
          status: 'warning',
          localCount: 0,
          idbCount: idb.projects.length,
          memoryCount: idb.projects.length,
          ghostCount: 0,
          duplicateCount: 0,
          message: `LocalStorage kosong; memulihkan ${idb.projects.length} project dari cadangan IndexedDB.`,
        });
        setDeployLogsVersion((v) => v + 1);
      }
    });

    return () => {
      cancelled = true;
    };
  }, []);

  // Core Local Storage Save Worker
  const performLocalSave = useCallback(
    (
      showFeedbackToast = false,
      overrideProjects?: StoryboardProject[],
      overrideProjectId?: string,
      logAction?: StorageDeployAction,
      logMessage?: string,
      logDetails?: string[]
    ) => {
      const list = overrideProjects ?? projectsRef.current;
      const activeId = overrideProjectId ?? currentProjectIdRef.current;
      if (!list || list.length === 0) return;

      setSaveStatus('saving');
      const res = saveProjectsToLocalStorage(list, activeId);
      if (res.success) {
        hasUnsavedChangesRef.current = false;
        setSaveStatus('saved');
        setLastSavedTime(res.timestamp);
        setAutoSaveCountdown(AUTO_SAVE_INTERVAL_SECONDS);
        if (showFeedbackToast) {
          showToast(
            res.trimmedLargeImages
              ? '💾 Tersimpan aman! Naskah di Local Storage & foto referensi di IndexedDB.'
              : '💾 Semua naskah berhasil disimpan ke Local Storage!'
          );
        }
      } else {
        setSaveStatus('error');
        if (showFeedbackToast) {
          showToast(res.error || 'Gagal menyimpan ke Local Storage.');
        }
      }

      const shouldRecordLog =
        Boolean(logAction) || showFeedbackToast || !res.success || Boolean(res.trimmedLargeImages);

      if (shouldRecordLog) {
        const effectiveAction: StorageDeployAction = logAction || 'save';
        void auditProjectStorage(list, activeId).then((audit) => {
          const status = !res.success
            ? 'error'
            : res.trimmedLargeImages || audit.totalGhostCount > 0 || audit.totalDuplicateCount > 0
            ? 'warning'
            : 'success';

          const details: string[] = [...(logDetails || [])];
          if (res.error) details.push(res.error);
          if (res.droppedCount && res.droppedCount > 0) {
            details.push(`${res.droppedCount} project lama terpotong dari LocalStorage karena batas quota.`);
          }
          if (audit.totalGhostCount > 0) {
            details.push(`Audit mendeteksi ${audit.totalGhostCount} sisa data ghost.`);
          }
          if (audit.totalDuplicateCount > 0) {
            details.push(`Audit mendeteksi ${audit.totalDuplicateCount} project ganda.`);
          }

          appendDeployLog({
            action: effectiveAction,
            status,
            tier: res.tier,
            localCount: res.savedCount,
            idbCount: audit.indexedDB.available ? audit.indexedDB.projectCount : null,
            memoryCount: list.length,
            ghostCount: audit.totalGhostCount,
            duplicateCount: audit.totalDuplicateCount,
            message:
              logMessage ||
              (res.success
                ? res.trimmedLargeImages
                  ? `Naskah disimpan (${res.tier || 'terkompresi'}), gambar penuh tetap di IndexedDB.`
                  : `Berhasil menyimpan ${list.length} naskah ke storage.`
                : res.error || 'Gagal menyimpan naskah ke LocalStorage.'),
            details: details.length > 0 ? details : undefined,
          });
          setDeployLogsVersion((v) => v + 1);
        });
      }
    },
    [showToast]
  );

  // 10-Second Auto-Save Interval to Local Storage
  useEffect(() => {
    if (!isStorageLoaded) {
      setAutoSaveCountdown(AUTO_SAVE_INTERVAL_SECONDS);
      return;
    }

    const timer = setInterval(() => {
      setAutoSaveCountdown((prev) => {
        if (prev <= 1) {
          performLocalSave(false);
          return AUTO_SAVE_INTERVAL_SECONDS;
        }
        return prev - 1;
      });
    }, 1000);

    return () => {
      clearInterval(timer);
    };
  }, [isStorageLoaded, performLocalSave]);

  // Flush unsaved changes immediately before tab hide / page unload
  useEffect(() => {
    if (!isStorageLoaded) return;

    const flushUnsaved = () => {
      if (hasUnsavedChangesRef.current && projectsRef.current.length > 0) {
        saveProjectsToLocalStorage(projectsRef.current, currentProjectIdRef.current);
        hasUnsavedChangesRef.current = false;
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushUnsaved();
      }
    };

    window.addEventListener('beforeunload', flushUnsaved);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('beforeunload', flushUnsaved);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [isStorageLoaded]);

  // Explicit manual save action
  const handleManualSave = () => {
    performLocalSave(true);
  };

  // Active Project
  const currentProject = projects.find((p) => p.id === currentProjectId) || projects[0] || INITIAL_BEFORE_AFTER_PROJECT;

  // Active Category
  const activeCategory =
    UGC_CATEGORIES.find((c) => c.id === currentProject?.categoryId) ||
    UGC_CATEGORIES[8]; // before_after default

  // Generate full comprehensive storyboard JSON object
  const getFullStoryboardJSON = () => {
    return JSON.stringify(
      {
        id: currentProject.id,
        title: currentProject.title,
        category: activeCategory.name,
        categoryId: currentProject.categoryId,
        productName: currentProject.productName || '',
        productUrl: currentProject.productUrl || '',
        productDescription: currentProject.productDescription || '',
        keySellingPoints: currentProject.keySellingPoints || '',
        persona: currentProject.persona || 'Wanita',
        tone: currentProject.tone || '',
        targetPlatform: currentProject.targetPlatform || 'TikTok Shop',
        totalDuration: currentProject.scenes.reduce((sum, sc) => sum + (Number(sc.duration) || 0), 0),
        caption: currentProject.caption || '',
        hookVariants: currentProject.hookVariants || [],
        scenes: currentProject.scenes,
        exportedAt: new Date().toISOString(),
      },
      null,
      2
    );
  };

  // 1-Click Copy Storyboard JSON to clipboard
  const handleCopyJSON = async () => {
    const jsonString = getFullStoryboardJSON();
    const ok = await copyToClipboard(jsonString);
    if (ok) {
      setIsJsonCopied(true);
      showToast('JSON Storyboard berhasil disalin ke clipboard! 📋');
      setTimeout(() => setIsJsonCopied(false), 2500);
    } else {
      showToast('Gagal menyalin JSON ke clipboard.');
    }
  };

  const handleOpenExportWithTab = (tab: 'table' | 'caption' | 'script' | 'capcut' | 'json' | 'googleflow' = 'table') => {
    setExportModalInitialTab(tab);
    setIsExportModalOpen(true);
  };

  const handleLogout = () => {
    if (projectsRef.current.length > 0) {
      saveProjectsToLocalStorage(projectsRef.current, currentProjectIdRef.current);
      hasUnsavedChangesRef.current = false;
    }
    try {
      localStorage.removeItem(AUTH_STORAGE_KEY);
      clearLegacyAdminStorageKeys();
    } catch {}
    onLockStudio();
    showToast('Studio telah dikunci');
  };

  // Update current project helper
  const updateCurrentProject = (updater: (prev: StoryboardProject) => StoryboardProject) => {
    hasUnsavedChangesRef.current = true;
    setSaveStatus('pending');
    setProjects((prev) => {
      const updatedList = prev.map((p) => {
        if (p.id === currentProjectId) {
          const updated = updater(p);
          return {
            ...updated,
            updatedAt: new Date().toISOString(),
          };
        }
        return p;
      });
      return updatedList;
    });
  };

  // Title change
  const handleTitleChange = (newTitle: string) => {
    updateCurrentProject((p) => ({ ...p, title: newTitle }));
    showToast('Judul naskah diperbarui!');
  };

  // Build initial Hook A (from Scene 1) + Hook B (viral alternative) so A/B Hook testing always works
  const buildInitialHookVariants = useCallback(
    (
      scenes: Scene[],
      productName = 'Produk',
      usp = '',
      categoryName = 'UGC',
      personaName = ''
    ): HookVariant[] => {
      if (!scenes || scenes.length === 0) return [];
      const first = scenes[0];
      const isHandsOnly = isHandsOnlySelection({ persona: personaName });
      const hookA: HookVariant = {
        id: generateId(),
        name: 'Hook A (Utama)',
        type: 'Utama',
        dialogVO: first.dialogVO,
        visualAction: first.visualAction,
        popupText: first.popupText,
        soundEffect: first.soundEffect,
        notesMood: first.notesMood,
        duration: Number(first.duration) || 3,
      };

      const candidateArch =
        UGC_RD_HOOK_ARCHETYPES.find(
          (a) =>
            ['reverse_psychology_warning', 'skeptic_turned_believer', 'social_spill_storytime', 'live_stress_test'].includes(a.id) &&
            !first.popupText?.toLowerCase().includes(a.name.split(' ')[0].toLowerCase())
        ) || UGC_RD_HOOK_ARCHETYPES[1];

      const altBuilt = candidateArch.buildSceneOne({
        productName: productName || 'Produk',
        usp: usp || 'kualitas terbaik dan praktis dipakai setiap hari',
        category: categoryName,
        isHandsOnly,
      });

      const shortType = candidateArch.name.split('/')[0].split('(')[0].trim().slice(0, 22);
      const hookB: HookVariant = {
        id: generateId(),
        name: `Hook B (${shortType})`,
        type: candidateArch.name,
        dialogVO: altBuilt.dialogVO,
        visualAction: altBuilt.visualAction,
        popupText: altBuilt.popupText,
        soundEffect: altBuilt.soundEffect,
        notesMood: altBuilt.notesMood,
        duration: Number(first.duration) || 3,
      };

      return [hookA, hookB];
    },
    []
  );

  // Select category
  const handleSelectCategory = (categoryOrId: UGCTemplateCategory | string) => {
    const categoryId = typeof categoryOrId === 'string' ? categoryOrId : categoryOrId.id;
    const cat = typeof categoryOrId === 'string' ? UGC_CATEGORIES.find((c) => c.id === categoryId) : categoryOrId;
    if (!cat) return;

    updateCurrentProject((p) => {
      const isAlreadySame = p.categoryId === cat.id;
      if (isAlreadySame) return p;

      const newScenes: Scene[] = cat.defaultScenes.map((sc, idx) => ({
        ...sc,
        id: generateId(),
        order: idx + 1,
        duration: Number(sc.duration) || 3,
      }));

      return {
        ...p,
        categoryId: cat.id,
        title: `Storyboard ${cat.name}`,
        scenes: newScenes,
        hookVariants: buildInitialHookVariants(
          newScenes,
          p.productName || 'Produk',
          p.keySellingPoints || '',
          cat.name,
          p.persona || ''
        ),
      };
    });
    setActiveHookIndex(0);

    showToast(`Format berganti ke: ${cat.name}`);
  };

  // Quick reset to default category scenes (uses ConfirmDialog instead of window.confirm)
  const handleResetToCategoryTemplate = (cat: UGCTemplateCategory) => {
    setConfirmDialog({
      isOpen: true,
      title: `Reset Adegan ke Template "${cat.name}"?`,
      description:
        'Semua adegan pada naskah aktif saat ini akan diganti dengan susunan template bawaan kategori ini.',
      confirmLabel: 'Reset Adegan',
      tone: 'warning',
      onConfirm: () => {
        setConfirmDialog(null);
        updateCurrentProject((p) => {
          const resetScenes: Scene[] = cat.defaultScenes.map((sc, idx) => {
            const popupText =
              sc.popupText && sc.popupText.trim()
                ? sc.popupText.trim()
                : idx === 0
                ? 'JANGAN SKIP DULU! 🔥'
                : 'SOLUSI TERBAIK ✨';
            return {
              ...sc,
              id: generateId(),
              order: idx + 1,
              duration: Number(sc.duration) || 3,
              popupText,
              imageReferenceNote:
                (sc as any).imageReferenceNote ||
                'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
              googleFlowPrompt:
                (sc as any).googleFlowPrompt ||
                `[Image 1 Reference: ${p.productName || 'Produk'}] Scene ${idx + 1} (${sc.cameraAngle}): ${sc.visualAction} - On-Screen Pop-up Text Overlay: "${popupText}" - strict physical laws, realistic gravity and mass inertia, natural hand biomechanics without clipping, consistent directional lighting with matching cast shadows, authentic camera motion, zero morphing, shot on raw smartphone camera 9:16 vertical 30fps.`,
            };
          });
          return {
            ...p,
            scenes: resetScenes,
            hookVariants: buildInitialHookVariants(
              resetScenes,
              p.productName || 'Produk',
              p.keySellingPoints || '',
              cat.name,
              p.persona || ''
            ),
          };
        });
        setActiveHookIndex(0);
        showToast(`Template di-reset ke default ${cat.name}`);
      },
    });
  };

  // Trigger AI modal prefilled with category
  const handleTriggerAICategory = (cat: UGCTemplateCategory) => {
    handleSelectCategory(cat.id);
    setSidebarPreferCategory(true);
    setIsAIGeneratorOpen(true);
  };

  // Update single scene (also keeps active Hook A/B variant synced when Scene 1 changes)
  const handleUpdateScene = (updatedScene: Scene) => {
    updateCurrentProject((p) => {
      const nextScenes = p.scenes.map((s) => (s.id === updatedScene.id ? updatedScene : s));
      const isFirstScene = p.scenes[0]?.id === updatedScene.id;
      if (!isFirstScene) {
        return { ...p, scenes: nextScenes };
      }

      const existingVariants =
        p.hookVariants && p.hookVariants.length > 0
          ? [...p.hookVariants]
          : [
              {
                id: generateId(),
                name: 'Hook A (Utama)',
                type: 'Utama',
                dialogVO: updatedScene.dialogVO,
                visualAction: updatedScene.visualAction,
                popupText: updatedScene.popupText,
                soundEffect: updatedScene.soundEffect,
                notesMood: updatedScene.notesMood,
                duration: Number(updatedScene.duration) || 3,
              },
            ];

      const safeIdx = Math.max(0, Math.min(activeHookIndex, existingVariants.length - 1));
      existingVariants[safeIdx] = {
        ...existingVariants[safeIdx],
        dialogVO: updatedScene.dialogVO,
        visualAction: updatedScene.visualAction,
        popupText: updatedScene.popupText,
        soundEffect: updatedScene.soundEffect,
        notesMood: updatedScene.notesMood,
        duration: Number(updatedScene.duration) || 3,
      };

      return {
        ...p,
        scenes: nextScenes,
        hookVariants: existingVariants,
      };
    });
  };

  // Delete scene
  const handleDeleteScene = (sceneId: string) => {
    if (currentProject.scenes.length <= 1) {
      showToast('Minimal harus ada 1 adegan dalam storyboard.');
      return;
    }

    updateCurrentProject((p) => {
      const filtered = p.scenes.filter((s) => s.id !== sceneId);
      const reordered = filtered.map((s, idx) => ({ ...s, order: idx + 1 }));
      return { ...p, scenes: reordered };
    });

    showToast('Adegan berhasil dihapus');
  };

  // Duplicate scene
  const handleDuplicateScene = (scene: Scene) => {
    updateCurrentProject((p) => {
      const index = p.scenes.findIndex((s) => s.id === scene.id);
      const newScene: Scene = {
        ...scene,
        id: generateId(),
        order: scene.order + 1,
        popupText: `${scene.popupText} (Copy)`,
      };

      const updated = [...p.scenes];
      updated.splice(index + 1, 0, newScene);
      return {
        ...p,
        scenes: updated.map((s, idx) => ({ ...s, order: idx + 1 })),
      };
    });

    showToast(`Adegan ${scene.order} berhasil diduplikasi!`);
  };

  // Move scene (button step)
  const handleMoveScene = (index: number, direction: 'up' | 'down') => {
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= currentProject.scenes.length) return;

    updateCurrentProject((p) => {
      const newScenes = arrayMove(p.scenes, index, targetIndex);
      return {
        ...p,
        scenes: newScenes.map((s, idx) => ({ ...s, order: idx + 1 })),
      };
    });
  };

  // Drag-and-drop reorder scenes via dnd-kit
  const handleReorderScenes = (activeId: string, overId: string) => {
    if (!activeId || !overId || activeId === overId) return;
    const oldIndex = currentProject.scenes.findIndex((s) => s.id === activeId);
    const newIndex = currentProject.scenes.findIndex((s) => s.id === overId);
    if (oldIndex === -1 || newIndex === -1 || oldIndex === newIndex) return;

    updateCurrentProject((p) => {
      const oIdx = p.scenes.findIndex((s) => s.id === activeId);
      const nIdx = p.scenes.findIndex((s) => s.id === overId);
      if (oIdx === -1 || nIdx === -1 || oIdx === nIdx) return p;
      const reordered = arrayMove(p.scenes, oIdx, nIdx).map((s, idx) => ({
        ...s,
        order: idx + 1,
      }));
      return {
        ...p,
        scenes: reordered,
      };
    });

    showToast(`Urutan adegan diperbarui: Adegan ${oldIndex + 1} → Adegan ${newIndex + 1}`);
  };

  const handleSceneDragStart = (event: DragStartEvent) => {
    setActiveDragSceneId(String(event.active.id));
  };

  const handleSceneDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    setActiveDragSceneId(null);
    if (over && active.id !== over.id) {
      handleReorderScenes(String(active.id), String(over.id));
    }
  };

  const handleSceneDragCancel = () => {
    setActiveDragSceneId(null);
  };

  // Add new scene
  const handleAddScene = () => {
    const newOrder = currentProject.scenes.length + 1;
    const isLocked = currentProject.consistencyLockEnabled === true;
    const prodLabel = currentProject.productName || 'Produk';
    const newScene: Scene = {
      id: generateId(),
      order: newOrder,
      cameraAngle: 'Medium Shot',
      visualAction: 'Kreator memperlihatkan manfaat produk secara natural dengan interaksi fisik tangan nyata tanpa clipping dan bayangan jatuh konsisten.',
      popupText: 'HASIL MAKSIMAL ✨',
      soundEffect: 'Swoosh',
      dialogVO: 'Gak nyangka hasilnya bisa sebagus ini.',
      notesMood: 'Gaya teks: Modern Yellow. Pencahayaan directional natural dengan bayangan nyata.',
      duration: 3,
      transitionBridge: isLocked
        ? `Melanjutkan langsung posisi terakhir adegan ${Math.max(1, newOrder - 1)} tanpa mengganti produk, talent, atau latar.`
        : undefined,
      negativePrompt: isLocked
        ? currentProject.visualBible?.negativePromptGlobal || CONSISTENCY_LOCK_NEGATIVE_TOKENS
        : undefined,
      googleFlowPrompt: isLocked
        ? `[Image 1 Reference: ${prodLabel}] Scene ${newOrder} (Medium Shot): Kreator memperlihatkan manfaat produk secara natural dengan kontak fisik solid 5 jari normal tanpa tembus - ${buildClipConsistencyPromptSnippet(
            { productName: prodLabel, persona: currentProject.persona, visualBible: currentProject.visualBible },
            newOrder - 1,
            newOrder
          )} - shot on raw smartphone camera 9:16 vertical 30fps.`
        : `[Image 1 Reference: ${prodLabel}] Scene ${newOrder} (Medium Shot): Kreator memperlihatkan manfaat produk secara natural dengan kontak fisik solid tanpa tembus - On-Screen Pop-up Text Overlay: "HASIL MAKSIMAL ✨" - strict physical laws, realistic gravity, natural hand biomechanics without clipping, consistent directional lighting with matching cast shadows, 9:16 TikTok UGC style, shot on raw smartphone camera 9:16 vertical 30fps.`,
      imageReferenceNote: 'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
    };

    updateCurrentProject((p) => ({
      ...p,
      scenes: [...p.scenes, newScene],
    }));

    showToast(`Adegan ${newOrder} ditambahkan!`);
  };

  // AI Enhance Scene (Contextual across full storyboard timeline)
  const handleEnhanceScene = async (targetScene: Scene) => {
    setEnhancingSceneId(targetScene.id);
    const sceneIdx = currentProject.scenes.findIndex((s) => s.id === targetScene.id);
    const resolvedIndex = sceneIdx >= 0 ? sceneIdx : Math.max(0, (targetScene.order || 1) - 1);

    try {
      const activeRefs =
        currentProject.referenceImages && currentProject.referenceImages.length > 0
          ? currentProject.referenceImages
          : currentProject.referenceImage
          ? [currentProject.referenceImage]
          : [];
      const data = await postJsonWithRetry<{ success?: boolean; scene?: Partial<Scene>; contextual?: boolean }>(
        '/api/enhance-scene',
        {
          scene: targetScene,
          sceneIndex: resolvedIndex,
          allScenes: currentProject.scenes.map((s) => ({
            order: s.order,
            cameraAngle: s.cameraAngle,
            visualAction: s.visualAction,
            popupText: s.popupText,
            soundEffect: s.soundEffect,
            dialogVO: s.dialogVO,
            notesMood: s.notesMood,
            duration: s.duration,
            transitionBridge: s.transitionBridge,
            referencedImageIndexes: s.referencedImageIndexes,
          })),
          category: activeCategory.name,
          productName: currentProject.productName,
          productDescription: currentProject.productDescription,
          keySellingPoints: currentProject.keySellingPoints,
          persona: currentProject.persona,
          tone: currentProject.tone,
          cameraAngleStyle: currentProject.cameraAngleStyle,
          targetPlatform: currentProject.targetPlatform,
          targetAudience: currentProject.targetAudience,
          physicsConsistencyCheck: currentProject.physicsConsistencyCheck,
          consistencyLockEnabled: currentProject.consistencyLockEnabled !== false,
          targetVideoGenerator: currentProject.targetVideoGenerator || 'google_flow',
          aiTextOverlayMode: currentProject.aiTextOverlayMode || 'capcut_separate',
          referenceImages: activeRefs,
          referenceRoles: currentProject.referenceRoles,
          visualBible: currentProject.visualBible,
          instruction:
            'Poles adegan ini dengan menjaga kesinambungan narasi dan visual dari adegan sebelum dan sesudahnya, mengunci Visual Continuity Bible & Consistency Lock (motif produk, outfit, ruangan), serta menggunakan gaya bahasa VO dan angle kamera yang segar.',
        }
      );

      if (data && data.success && data.scene) {
        handleUpdateScene({
          ...targetScene,
          ...data.scene,
          id: targetScene.id,
          order: targetScene.order,
          duration: targetScene.duration,
        });
        showToast(
          `✨ Adegan ${targetScene.order} berhasil di-polish & diselaraskan dengan alur cerita!`
        );
      } else {
        const prevScene = resolvedIndex > 0 ? currentProject.scenes[resolvedIndex - 1] : null;
        const nextScene =
          resolvedIndex < currentProject.scenes.length - 1
            ? currentProject.scenes[resolvedIndex + 1]
            : null;
        const bridgeHint = prevScene
          ? `Melanjutkan momen "${(prevScene.popupText || prevScene.cameraAngle || 'adegan sebelumnya').slice(0, 32)}", `
          : '';
        const leadHint = nextScene
          ? ` menuju transisi mulus ke adegan ${resolvedIndex + 2}.`
          : '.';
        const fallbackPopup = targetScene.popupText
          ? targetScene.popupText.toUpperCase()
          : 'BUKTI NYATA PALING VALID! ✨';

        handleUpdateScene({
          ...targetScene,
          visualAction: `${bridgeHint}${targetScene.visualAction} Gerakan tangan dan mimik dipertegas natural${leadHint}`,
          popupText: fallbackPopup,
          soundEffect: targetScene.soundEffect
            ? `${targetScene.soundEffect} + Fast whip whoosh`
            : 'Fast whip whoosh & Sparkle magic ting',
          imageReferenceNote: 'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
        });
        showToast(`✨ Adegan ${targetScene.order} berhasil ditingkatkan!`);
      }
    } catch (e) {
      console.error('Enhance scene error:', e);
      showToast('Gagal memproses AI enhance');
    } finally {
      setEnhancingSceneId(null);
    }
  };

  // Select Hook Variant for Scene 1 (snapshots active edits first and supports bootstrapped empty variants)
  const handleSelectHookVariant = (vIdx: number) => {
    const firstScene = currentProject.scenes[0];
    if (!firstScene) return;

    const existing = currentProject.hookVariants || [];
    const safeCurrentIdx = existing.length > 0 ? Math.max(0, Math.min(activeHookIndex, existing.length - 1)) : 0;
    const baseVariants: HookVariant[] =
      existing.length > 0
        ? existing.map((v, idx) =>
            idx === safeCurrentIdx
              ? {
                  ...v,
                  dialogVO: firstScene.dialogVO,
                  visualAction: firstScene.visualAction,
                  popupText: firstScene.popupText,
                  soundEffect: firstScene.soundEffect,
                  notesMood: firstScene.notesMood,
                  duration: Number(firstScene.duration) || v.duration || 3,
                }
              : v
          )
        : [
            {
              id: generateId(),
              name: 'Hook A (Utama)',
              type: 'Utama',
              dialogVO: firstScene.dialogVO,
              visualAction: firstScene.visualAction,
              popupText: firstScene.popupText,
              soundEffect: firstScene.soundEffect,
              notesMood: firstScene.notesMood,
              duration: Number(firstScene.duration) || 3,
            },
          ];

    const chosen = baseVariants[vIdx];
    if (!chosen) return;

    setActiveHookIndex(vIdx);
    updateCurrentProject((p) => {
      const scenes = [...p.scenes];
      if (scenes[0]) {
        scenes[0] = {
          ...scenes[0],
          dialogVO: chosen.dialogVO,
          visualAction: chosen.visualAction,
          popupText: chosen.popupText,
          soundEffect: chosen.soundEffect,
          notesMood: chosen.notesMood ?? scenes[0].notesMood,
          duration: Number(chosen.duration) || scenes[0].duration,
        };
      }
      return { ...p, scenes, hookVariants: baseVariants };
    });
    showToast(`Mengaktifkan ${chosen.name}!`);
  };

  // Directly add & activate a fresh A/B Hook variant (without losing Hook A)
  const handleAddHookVariant = () => {
    const firstScene = currentProject.scenes[0];
    if (!firstScene) return;

    const existing = currentProject.hookVariants || [];
    if (existing.length >= 5) {
      showToast('Maksimal 5 varian A/B Hook per project.');
      return;
    }

    const safeCurrentIdx = existing.length > 0 ? Math.max(0, Math.min(activeHookIndex, existing.length - 1)) : 0;
    const baseVariants: HookVariant[] =
      existing.length > 0
        ? existing.map((v, idx) =>
            idx === safeCurrentIdx
              ? {
                  ...v,
                  dialogVO: firstScene.dialogVO,
                  visualAction: firstScene.visualAction,
                  popupText: firstScene.popupText,
                  soundEffect: firstScene.soundEffect,
                  notesMood: firstScene.notesMood,
                  duration: Number(firstScene.duration) || v.duration || 3,
                }
              : v
          )
        : [
            {
              id: generateId(),
              name: 'Hook A (Utama)',
              type: 'Utama',
              dialogVO: firstScene.dialogVO,
              visualAction: firstScene.visualAction,
              popupText: firstScene.popupText,
              soundEffect: firstScene.soundEffect,
              notesMood: firstScene.notesMood,
              duration: Number(firstScene.duration) || 3,
            },
          ];

    const usedTypes = new Set(baseVariants.map((v) => (v.type || '').toLowerCase()));
    const nextArch =
      UGC_RD_HOOK_ARCHETYPES.find((a) => !usedTypes.has(a.name.toLowerCase())) ||
      UGC_RD_HOOK_ARCHETYPES[baseVariants.length % UGC_RD_HOOK_ARCHETYPES.length];

    const isHandsOnly =
      (currentProject.persona || '').toLowerCase().includes('faceless') ||
      (currentProject.persona || '').toLowerCase().includes('hanya tangan');
    const built = nextArch.buildSceneOne({
      productName: currentProject.productName || 'Produk',
      usp: currentProject.keySellingPoints || 'kualitas terbaik dan praktis dipakai',
      category: activeCategory.name,
      isHandsOnly,
    });

    const letter = String.fromCharCode(65 + baseVariants.length);
    const shortType = nextArch.name.split('/')[0].split('(')[0].trim().slice(0, 20);
    const newVariant: HookVariant = {
      id: generateId(),
      name: `Hook ${letter} (${shortType})`,
      type: nextArch.name,
      dialogVO: built.dialogVO,
      visualAction: built.visualAction,
      popupText: built.popupText,
      soundEffect: built.soundEffect,
      notesMood: built.notesMood,
      duration: Number(firstScene.duration) || 3,
    };

    const nextVariants = [...baseVariants, newVariant];
    const nextActiveIdx = nextVariants.length - 1;

    setActiveHookIndex(nextActiveIdx);
    updateCurrentProject((p) => {
      const scenes = [...p.scenes];
      if (scenes[0]) {
        scenes[0] = {
          ...scenes[0],
          dialogVO: newVariant.dialogVO,
          visualAction: newVariant.visualAction,
          popupText: newVariant.popupText,
          soundEffect: newVariant.soundEffect,
          notesMood: newVariant.notesMood ?? scenes[0].notesMood,
          duration: newVariant.duration,
        };
      }
      return { ...p, scenes, hookVariants: nextVariants };
    });

    showToast(`✨ ${newVariant.name} ditambahkan & diaktifkan!`);
  };

  // Delete an A/B Hook variant while keeping at least 1
  const handleDeleteHookVariant = (vIdx: number) => {
    const variants = currentProject.hookVariants || [];
    if (variants.length <= 1) {
      showToast('Minimal harus ada 1 varian Hook.');
      return;
    }

    const filtered = variants.filter((_, i) => i !== vIdx);
    const nextActiveIdx =
      vIdx < activeHookIndex
        ? activeHookIndex - 1
        : vIdx === activeHookIndex
        ? Math.max(0, Math.min(vIdx, filtered.length - 1))
        : activeHookIndex;
    const nextChosen = filtered[nextActiveIdx];

    setActiveHookIndex(nextActiveIdx);
    updateCurrentProject((p) => {
      const scenes = [...p.scenes];
      if (scenes[0] && nextChosen) {
        scenes[0] = {
          ...scenes[0],
          dialogVO: nextChosen.dialogVO,
          visualAction: nextChosen.visualAction,
          popupText: nextChosen.popupText,
          soundEffect: nextChosen.soundEffect,
          notesMood: nextChosen.notesMood ?? scenes[0].notesMood,
          duration: Number(nextChosen.duration) || scenes[0].duration,
        };
      }
      return { ...p, scenes, hookVariants: filtered };
    });
    showToast('Varian Hook dihapus.');
  };

  const workspaceRefInput = useRef<HTMLInputElement | null>(null);
  const [isUploadingWorkspaceRefs, setIsUploadingWorkspaceRefs] = useState(false);
  const [isVisualBibleOpen, setIsVisualBibleOpen] = useState(false);

  const handleWorkspaceUploadReferences = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setIsUploadingWorkspaceRefs(true);
    try {
      const dataUrls = await filesToReferenceImages(files, 8);
      if (dataUrls.length > 0) {
        updateCurrentProject((p) => {
          const existing = p.referenceImages || (p.referenceImage ? [p.referenceImage] : []);
          const combined = [...existing, ...dataUrls].slice(0, 8);
          const total = combined.length;
          const prevRoles = p.referenceRoles || [];
          const nextRoles: ReferenceRole[] = Array.from({ length: total }, (_, idx) => {
            if (prevRoles[idx]) return prevRoles[idx];
            return idx === 0 ? 'product' : 'detail';
          });
          const prodName = p.productName || 'Produk';
          const updatedScenes = p.scenes.map((sc, idx) => {
            const refIndexes = selectSceneReferenceIndexes(
              sc.cameraAngle,
              nextRoles,
              total,
              idx,
              p.scenes.length
            );
            const refTag = formatReferenceTagsForScene(refIndexes, nextRoles, prodName);
            const curPrompt = sc.googleFlowPrompt || '';
            const stripped = curPrompt.replace(/^(?:\[Image\s+\d+[^\]]*\]\s*)+/i, '').trim();
            const nextPrompt = `${refTag} ${stripped}`.trim();
            const refDesc = refIndexes
              .map((n) => `#${n} (${getReferenceRoleLabel(nextRoles[n - 1], true)})`)
              .join(', ');
            const nextNote =
              total > 1
                ? `Kunci visual mengikuti Gambar Referensi ${refDesc}`
                : 'Pastikan Produk sesuai Gambar referensi yang sudah di attached';
            return {
              ...sc,
              referencedImageIndexes: refIndexes,
              googleFlowPrompt: nextPrompt,
              imageReferenceNote: nextNote,
            };
          });
          return {
            ...p,
            referenceImages: combined,
            referenceRoles: nextRoles,
            referenceImage: combined[0] || p.referenceImage,
            scenes: updatedScenes,
          };
        });
        showToast(`📸 ${dataUrls.length} Foto referensi berhasil ditambahkan ke Storyboard & Google Flow!`);
      }
    } finally {
      setIsUploadingWorkspaceRefs(false);
      if (workspaceRefInput.current) workspaceRefInput.current.value = '';
    }
  };

  const handleWorkspaceRemoveReference = (removeIdx: number) => {
    updateCurrentProject((p) => {
      const existing = p.referenceImages || (p.referenceImage ? [p.referenceImage] : []);
      const next = existing.filter((_, i) => i !== removeIdx);
      const nextRoles = (p.referenceRoles || []).filter((_, i) => i !== removeIdx);
      const total = next.length;
      const prodName = p.productName || 'Produk';
      const updatedScenes =
        total > 0
          ? p.scenes.map((sc, idx) => {
              const refIndexes = selectSceneReferenceIndexes(
                sc.cameraAngle,
                nextRoles,
                total,
                idx,
                p.scenes.length
              );
              const refTag = formatReferenceTagsForScene(refIndexes, nextRoles, prodName);
              const curPrompt = sc.googleFlowPrompt || '';
              const stripped = curPrompt.replace(/^(?:\[Image\s+\d+[^\]]*\]\s*)+/i, '').trim();
              const refDesc = refIndexes
                .map((n) => `#${n} (${getReferenceRoleLabel(nextRoles[n - 1] || (n === 1 ? 'product' : 'detail'), true)})`)
                .join(', ');
              return {
                ...sc,
                referencedImageIndexes: refIndexes,
                googleFlowPrompt: `${refTag} ${stripped}`.trim(),
                imageReferenceNote:
                  total > 1
                    ? `Kunci visual mengikuti Gambar Referensi ${refDesc}`
                    : 'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
              };
            })
          : p.scenes;
      return {
        ...p,
        referenceImages: next,
        referenceRoles: nextRoles,
        referenceImage: next[0] || undefined,
        scenes: updatedScenes,
      };
    });
    showToast('Foto referensi dihapus');
  };

  const handleWorkspaceRoleChange = (roleIdx: number, nextRole: ReferenceRole) => {
    updateCurrentProject((p) => {
      const existing = p.referenceImages || (p.referenceImage ? [p.referenceImage] : []);
      const total = Math.max(1, existing.length);
      const nextRoles: ReferenceRole[] = Array.from({ length: total }, (_, idx) => {
        if (idx === roleIdx) return nextRole;
        return p.referenceRoles?.[idx] || (idx === 0 ? 'product' : 'detail');
      });
      const prodName = p.productName || 'Produk';
      const updatedScenes = p.scenes.map((sc, idx) => {
        const refIndexes = selectSceneReferenceIndexes(
          sc.cameraAngle,
          nextRoles,
          total,
          idx,
          p.scenes.length
        );
        const refTag = formatReferenceTagsForScene(refIndexes, nextRoles, prodName);
        const curPrompt = sc.googleFlowPrompt || '';
        const stripped = curPrompt.replace(/^(?:\[Image\s+\d+[^\]]*\]\s*)+/i, '').trim();
        const refDesc = refIndexes
          .map((n) => `#${n} (${getReferenceRoleLabel(nextRoles[n - 1], true)})`)
          .join(', ');
        return {
          ...sc,
          referencedImageIndexes: refIndexes,
          googleFlowPrompt: `${refTag} ${stripped}`.trim(),
          imageReferenceNote:
            total > 1
              ? `Kunci visual mengikuti Gambar Referensi ${refDesc}`
              : 'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
        };
      });
      return {
        ...p,
        referenceRoles: nextRoles,
        scenes: updatedScenes,
      };
    });
    showToast(`Peran Image #${roleIdx + 1} diubah ke "${getReferenceRoleLabel(nextRole)}" & disinkronkan!`);
  };

  const handleUpdateVisualBible = (field: keyof VisualContinuityBible, value: string) => {
    updateCurrentProject((p) => {
      const currentBible: VisualContinuityBible = p.visualBible || {
        packagingColors: `Warna kemasan asli ${p.productName || 'Produk'} persis sesuai gambar referensi`,
        exactLabelText: p.productName || 'Produk',
        productShapeMaterial: `Bentuk fisik asli ${p.productName || 'Produk'} persis sesuai gambar referensi`,
        productMotif: `Motif grafis asli ${p.productName || 'Produk'} tetap sama posisi & ukurannya, tanpa tambahan motif baru`,
        talentAppearance: `Talent ${p.persona || 'Kreator UGC'} sama persis di semua klip`,
        talentOutfit: 'Outfit talent yang sama persis seperti referensi di semua klip',
        roomLocation: 'Lokasi ruangan yang sama persis dengan latar & posisi furnitur konsisten',
        environmentLighting: 'Single unified natural indoor smartphone lighting, consistent across all clips',
        negativePromptGlobal: CONSISTENCY_LOCK_NEGATIVE_TOKENS,
      };
      return {
        ...p,
        visualBible: {
          ...currentBible,
          [field]: value,
        },
      };
    });
  };

  // AI Full Storyboard Generate
  const handleGenerateStoryboard = async (params: AIGenerateParams) => {
    setIsGeneratingAI(true);
    try {
      const allParamRefs =
        params.referenceImages && params.referenceImages.length > 0
          ? params.referenceImages.filter(Boolean)
          : params.referenceImage
          ? [params.referenceImage]
          : [];
      const refTotal = Math.max(1, allParamRefs.length);
      const paramRoles: ReferenceRole[] = Array.from({ length: allParamRefs.length }, (_, idx) => {
        const r = params.referenceRoles?.[idx];
        return r || (idx === 0 ? 'product' : 'detail');
      });
      const normalizedSceneRoles: ReferenceRole[] = Array.from({ length: refTotal }, (_, idx) => {
        const r = params.referenceRoles?.[idx];
        return r || (idx === 0 ? 'product' : 'detail');
      });

      const payloadToSend: AIGenerateParams = {
        ...params,
        referenceImage: allParamRefs[0] || params.referenceImage,
        referenceImages: allParamRefs.length > 0 ? allParamRefs : undefined,
        referenceRoles: allParamRefs.length > 0 ? paramRoles : undefined,
      };

      console.log('[Storyboard Debug] handleGenerateStoryboard outgoing payload:', {
        productName: payloadToSend.productName,
        category: payloadToSend.category,
        hasReferenceImage: Boolean(payloadToSend.referenceImage),
        referenceImagesCount: payloadToSend.referenceImages?.length || 0,
        referenceRoles: payloadToSend.referenceRoles || [],
        referenceImagesPreview: (payloadToSend.referenceImages || []).map((img, idx) => ({
          index: idx + 1,
          role: paramRoles[idx] || 'product',
          isDataUrl: typeof img === 'string' && img.startsWith('data:image/'),
          mimeType:
            typeof img === 'string'
              ? img.match(/^data:([^;]+);/)?.[1] || (img.startsWith('/') ? 'local-asset' : 'url')
              : typeof img,
          length: typeof img === 'string' ? img.length : 0,
          preview: typeof img === 'string' ? `${img.slice(0, 48)}...` : '',
        })),
        visualLockHints: {
          exactLabelText: payloadToSend.exactLabelText || null,
          packagingColors: payloadToSend.packagingColors || null,
          productShapeMaterial: payloadToSend.productShapeMaterial || null,
        },
      });

      const resData = await postJsonWithRetry<{
        success?: boolean;
        data?: any;
        source?: 'gemini' | 'smart-template';
        usedModel?: string;
        usedKeySlot?: number;
        usedKeySource?: string;
        rolledKey?: boolean;
        configuredKeyCount?: number;
        imagesStrippedInTransport?: boolean;
        apiKeyPresent?: boolean;
        aiError?: string;
        aiErrorCode?: number;
        aiAttempts?: Array<{
          model: string;
          keySlot?: number;
          keySource?: string;
          attempt: number;
          elapsedMs: number;
          status?: number;
          error?: string;
        }>;
      }>(
        '/api/generate-storyboard',
        payloadToSend as unknown as Record<string, any>
      );

      console.log('[Storyboard Debug] /api/generate-storyboard response check:', {
        success: Boolean(resData?.success),
        source: resData?.source || 'smart-template',
        usedModel: resData?.usedModel,
        usedKeySlot: resData?.usedKeySlot,
        rolledKey: Boolean(resData?.rolledKey),
        configuredKeyCount: resData?.configuredKeyCount,
        apiKeyPresent: resData?.apiKeyPresent,
        aiErrorCode: resData?.aiErrorCode,
        aiError: resData?.aiError,
        aiAttempts: resData?.aiAttempts,
        imagesStrippedInTransport: Boolean(resData?.imagesStrippedInTransport),
        sceneCount: resData?.data?.scenes?.length || 0,
        hasVisualBible: Boolean(resData?.data?.visualBible),
      });

      const enforcePhysicsCheck = payloadToSend.physicsConsistencyCheck !== false;
      const isConsistencyLocked = payloadToSend.consistencyLockEnabled !== false;
      const effectiveSource: 'gemini' | 'smart-template' =
        resData?.source === 'gemini' ? 'gemini' : 'smart-template';

      const resolvedData =
        resData && resData.success && resData.data && Array.isArray(resData.data.scenes) && resData.data.scenes.length > 0
          ? resData.data
          : generateRichFallback(
              payloadToSend.category,
              payloadToSend.productName,
              payloadToSend.targetDuration || 0,
              payloadToSend.targetAudience || '',
              payloadToSend.keySellingPoints || '',
              payloadToSend.targetSceneCount || 0,
              payloadToSend.cameraAngleStyle || '',
              payloadToSend.preferredCameraAngles || [],
              payloadToSend.referenceImage && !payloadToSend.referenceImage.startsWith('data:')
                ? payloadToSend.referenceImage
                : `Gambar Referensi Produk ${payloadToSend.productName}`,
              payloadToSend.targetPlatform || 'TikTok Shop',
              allParamRefs,
              enforcePhysicsCheck,
              payloadToSend.tone,
              normalizedSceneRoles,
              {
                videoGoal: payloadToSend.videoGoal,
                creativeBrief: payloadToSend.creativeBrief,
                autoCreativeMode: payloadToSend.autoCreativeMode,
                persona: payloadToSend.persona,
                brandName: payloadToSend.brandName,
                productDescription: payloadToSend.productDescription,
                exactLabelText: payloadToSend.exactLabelText,
                packagingColors: payloadToSend.packagingColors,
                productShapeMaterial: payloadToSend.productShapeMaterial,
                productMotif: payloadToSend.productMotif,
                talentOutfit: payloadToSend.talentOutfit,
                roomLocation: payloadToSend.roomLocation,
                consistencyLockEnabled: isConsistencyLocked,
              }
            );

      const defaultClosingPopup = 'KLIK KERANJANG DI BAWAH SEKARANG! 🛒👇';

      const resolvedVisualBible: VisualContinuityBible | undefined =
        resolvedData.visualBible && typeof resolvedData.visualBible === 'object'
          ? {
              packagingColors:
                resolvedData.visualBible.packagingColors ||
                payloadToSend.packagingColors ||
                `Warna & aksen asli ${payloadToSend.productName} sesuai foto referensi`,
              exactLabelText:
                resolvedData.visualBible.exactLabelText ||
                payloadToSend.exactLabelText ||
                payloadToSend.productName,
              productShapeMaterial:
                resolvedData.visualBible.productShapeMaterial ||
                payloadToSend.productShapeMaterial ||
                `Bentuk fisik & komponen asli ${payloadToSend.productName} sesuai foto referensi`,
              productMotif:
                resolvedData.visualBible.productMotif ||
                payloadToSend.productMotif ||
                `Motif utama ${payloadToSend.productName} persis sesuai gambar referensi (posisi & ukuran tetap, tanpa tambahan motif baru)`,
              talentAppearance:
                resolvedData.visualBible.talentAppearance ||
                `Talent ${payloadToSend.persona || 'Kreator'} sama persis di semua klip`,
              talentOutfit:
                resolvedData.visualBible.talentOutfit ||
                payloadToSend.talentOutfit ||
                `Outfit talent tetap sama persis di semua klip`,
              roomLocation:
                resolvedData.visualBible.roomLocation ||
                payloadToSend.roomLocation ||
                `Ruangan & tata letak latar konsisten persis antar-klip`,
              environmentLighting:
                resolvedData.visualBible.environmentLighting ||
                'Natural consistent indoor smartphone lighting without sudden shifts',
              negativePromptGlobal:
                resolvedData.visualBible.negativePromptGlobal ||
                CONSISTENCY_LOCK_NEGATIVE_TOKENS,
            }
          : isConsistencyLocked
          ? {
              packagingColors:
                payloadToSend.packagingColors ||
                `Warna asli ${payloadToSend.productName} persis sesuai gambar referensi`,
              exactLabelText: payloadToSend.exactLabelText || payloadToSend.productName,
              productShapeMaterial:
                payloadToSend.productShapeMaterial ||
                `Bentuk fisik, tekstur, jahitan & detail ${payloadToSend.productName} persis sesuai gambar referensi`,
              productMotif:
                payloadToSend.productMotif ||
                `Motif utama ${payloadToSend.productName} persis sesuai gambar referensi`,
              talentAppearance: `Talent ${payloadToSend.persona || 'Kreator'} sama persis di semua klip`,
              talentOutfit: payloadToSend.talentOutfit || 'Outfit talent tetap sama persis di semua klip',
              roomLocation: payloadToSend.roomLocation || 'Ruangan yang sama persis di semua klip',
              environmentLighting: 'Natural consistent indoor smartphone lighting without sudden shifts',
              negativePromptGlobal: CONSISTENCY_LOCK_NEGATIVE_TOKENS,
            }
          : undefined;

      const isHardwareOrNonContainer = /kipas|fan|turbo|angin|gadget|elektronik|charger|powerbank|tws|headset|kamera|keyboard|mouse|speaker|lampu|catokan|hairdryer|baju|gamis|hijab|sepatu|tas/.test(
        `${payloadToSend.productName} ${payloadToSend.category} ${payloadToSend.productDescription || ''}`.toLowerCase()
      );

      const scenesArray = resolvedData.scenes || [];
      const genScenes: Scene[] = scenesArray.map((sc: any, i: number) => {
        const angle = sc.cameraAngle || 'Medium Shot';
        const rawRefIdxs = Array.isArray(sc.referencedImageIndexes)
          ? sc.referencedImageIndexes
              .map((n: any) => Number(n))
              .filter((n: number, pos: number, arr: number[]) => Number.isInteger(n) && n >= 1 && n <= refTotal && arr.indexOf(n) === pos)
          : [];
        const referencedImageIndexes =
          rawRefIdxs.length > 0
            ? rawRefIdxs
            : selectSceneReferenceIndexes(angle, normalizedSceneRoles, refTotal, i, scenesArray.length);
        const refTag = formatReferenceTagsForScene(referencedImageIndexes, normalizedSceneRoles, payloadToSend.productName);

        const popupText =
          sc.popupText && typeof sc.popupText === 'string' && sc.popupText.trim() && sc.popupText.trim() !== '-'
            ? sc.popupText.trim()
            : (i === 0 ? ` FAKTA ${payloadToSend.productName.toUpperCase().slice(0, 20)} ✨` : (i === scenesArray.length - 1 ? defaultClosingPopup : `DETAIL: ${payloadToSend.productName.toUpperCase()}`));

        let flowPrompt = sc.googleFlowPrompt && typeof sc.googleFlowPrompt === 'string' ? sc.googleFlowPrompt.trim() : '';
        const physicsTokens = isHardwareOrNonContainer
          ? 'strict physical laws, realistic mass inertia, biomechanical constraint adherence, solid hand-to-object contact without clipping, natural indoor smartphone lighting with matching cast shadows, visible skin pores and natural texture, 9:16 TikTok UGC style, shot on raw smartphone camera 9:16 vertical 30fps, zero floaty motion, zero morphing'
          : 'strict physical laws, realistic mass inertia, biomechanical constraint adherence, solid hand-to-object contact without clipping, sealed container intact during operation, natural indoor smartphone lighting with matching cast shadows, visible skin pores and natural texture, 9:16 TikTok UGC style, shot on raw smartphone camera 9:16 vertical 30fps, zero floaty motion, zero morphing';
        const visualLockBlock = resolvedVisualBible
          ? `Visual Lock: exact shape & details (${resolvedVisualBible.productShapeMaterial}), locked motif (${resolvedVisualBible.productMotif || payloadToSend.productMotif || 'match reference'}), exact colors (${resolvedVisualBible.packagingColors}), exact printed label/mark "${resolvedVisualBible.exactLabelText}"`
          : '';
        const clipConsistencySnippet = isConsistencyLocked
          ? buildClipConsistencyPromptSnippet(
              {
                productName: payloadToSend.productName,
                brandName: payloadToSend.brandName,
                persona: payloadToSend.persona,
                visualBible: resolvedVisualBible,
                productMotif: payloadToSend.productMotif,
                talentOutfit: payloadToSend.talentOutfit,
                roomLocation: payloadToSend.roomLocation,
              },
              i,
              scenesArray.length
            )
          : '';

        const resolvedOverlayMode: 'capcut_separate' | 'render_in_ai' =
          payloadToSend.aiTextOverlayMode === 'render_in_ai' ? 'render_in_ai' : 'capcut_separate';
        const resolvedGenerator: 'google_flow' | 'kling' | 'runway' =
          payloadToSend.targetVideoGenerator === 'kling' || payloadToSend.targetVideoGenerator === 'runway'
            ? payloadToSend.targetVideoGenerator
            : 'google_flow';
        const isCapcutSeparate = resolvedOverlayMode !== 'render_in_ai';

        if (!flowPrompt) {
          if (isConsistencyLocked) {
            flowPrompt = `${refTag} Scene ${i + 1} (${angle}${sc.compositionFraming ? ` | ${sc.compositionFraming}` : ''}): ${sc.visualAction || ''} - ${clipConsistencySnippet}${enforcePhysicsCheck ? ` - ${physicsTokens}` : ' - shot on raw smartphone camera 9:16 vertical 30fps'}.`;
          } else {
            const overlayClause = isCapcutSeparate ? '' : ` - On-Screen Pop-up Text Overlay: "${popupText}"`;
            flowPrompt = enforcePhysicsCheck
              ? `${refTag} Scene ${i + 1} (${angle}${sc.compositionFraming ? ` | ${sc.compositionFraming}` : ''}): ${sc.visualAction || ''}${visualLockBlock ? ` - ${visualLockBlock}` : ''}${overlayClause} - ${physicsTokens}.`
              : `${refTag} Scene ${i + 1} (${angle}${sc.compositionFraming ? ` | ${sc.compositionFraming}` : ''}): ${sc.visualAction || ''}${visualLockBlock ? ` - ${visualLockBlock}` : ''}${overlayClause} - 9:16 TikTok UGC style, shot on raw smartphone camera 9:16 vertical 30fps.`;
          }
        } else {
          let cleanedExisting = flowPrompt.replace(/\[Image\s+\d+[^\]]*\]\s*/gi, '').trim();
          if (isConsistencyLocked || isCapcutSeparate) {
            cleanedExisting = cleanedExisting.replace(/\s*-\s*On-Screen Pop-up Text Overlay:\s*["'][^"']*["']/gi, '').trim();
          }
          flowPrompt = `${refTag} ${cleanedExisting}`;
          if (isConsistencyLocked && !/Consistency Lock:/i.test(flowPrompt)) {
            flowPrompt = `${flowPrompt} - ${clipConsistencySnippet}`;
          } else if (!isConsistencyLocked && visualLockBlock && !/visual lock\s*:/i.test(flowPrompt)) {
            flowPrompt = `${flowPrompt} - ${visualLockBlock}`;
          }
          if (!isConsistencyLocked) {
            if (!isCapcutSeparate && !/on-screen pop-up text overlay|text overlay|popup text/i.test(flowPrompt)) {
              flowPrompt = `${flowPrompt} - On-Screen Pop-up Text Overlay: "${popupText}"`;
            }
            if (!/tiktok ugc/i.test(flowPrompt)) {
              flowPrompt = `${flowPrompt} - 9:16 TikTok UGC style`;
            }
          }
          if (
            enforcePhysicsCheck &&
            (!/realistic mass inertia/i.test(flowPrompt) || !/biomechanical constraint adherence/i.test(flowPrompt))
          ) {
            flowPrompt = `${flowPrompt}, ${physicsTokens}`;
          }
        }

        flowPrompt = formatPromptForVideoGenerator(flowPrompt, resolvedGenerator, {
          aiTextOverlayMode: resolvedOverlayMode,
          popupText,
          soundEffect: sc.soundEffect,
        });

        const refDesc = referencedImageIndexes
          .map((n: number) => `#${n} (${getReferenceRoleLabel(normalizedSceneRoles[n - 1], true)})`)
          .join(', ');
        const defaultRefNote =
          refTotal > 1
            ? `Kunci visual mengikuti Gambar Referensi ${refDesc}`
            : 'Pastikan Produk sesuai Gambar referensi yang sudah di attached';

        return {
          id: generateId(),
          order: i + 1,
          cameraAngle: angle,
          compositionFraming: sc.compositionFraming || undefined,
          visualAction: sc.visualAction || '',
          popupText,
          soundEffect: sc.soundEffect || '',
          dialogVO: sc.dialogVO || '',
          notesMood: sc.notesMood || '',
          duration: Number(sc.duration) || 3,
          referencedImageIndexes,
          transitionBridge: sc.transitionBridge || undefined,
          negativePrompt: sc.negativePrompt || resolvedVisualBible?.negativePromptGlobal,
          googleFlowPrompt: flowPrompt,
          imageReferenceNote: sc.imageReferenceNote || defaultRefNote,
        };
      });

      console.log(
        '[Storyboard Debug] googleFlowPrompt reference tag verification:',
        genScenes.map((scene) => {
          const expectedRefTag = formatReferenceTagsForScene(
            scene.referencedImageIndexes || [1],
            normalizedSceneRoles,
            payloadToSend.productName
          );
          const promptText = scene.googleFlowPrompt || '';
          return {
            order: scene.order,
            referencedImageIndexes: scene.referencedImageIndexes,
            expectedRefTag,
            startsWithReferenceTag: promptText.startsWith(expectedRefTag),
            hasEmbeddedReferenceTag: /\[Image\s+\d+\s*\([^)]+\)\s*:/.test(promptText),
            hasVisualLock: /Visual Lock:/i.test(promptText),
            promptPreview: promptText.slice(0, 180),
          };
        })
      );

      const lookupCatName =
        params.category.toLowerCase().includes('auto') && typeof resolvedData.category === 'string' && resolvedData.category.trim()
          ? resolvedData.category
          : params.category;
      const matchedCat =
        UGC_CATEGORIES.find(
          (c) =>
            c.name.toLowerCase() === lookupCatName.toLowerCase() ||
            c.id.toLowerCase() === lookupCatName.toLowerCase()
        ) || activeCategory;

      const totalGeneratedDur = genScenes.reduce((s, x) => s + x.duration, 0);

      const newProj: StoryboardProject = {
        id: generateId(),
        title: resolvedData.title || `Storyboard ${params.category} - ${params.productName}`,
        categoryId: matchedCat.id,
        productName: params.productName,
        brandName: params.brandName,
        productUrl: params.productUrl,
        referenceImage: allParamRefs[0] || params.referenceImage,
        referenceImages: allParamRefs.length > 0 ? allParamRefs : undefined,
        referenceRoles: allParamRefs.length > 0 ? paramRoles : undefined,
        visualBible: resolvedVisualBible,
        creativeDirection: resolvedData.creativeDirection || undefined,
        generationSource: effectiveSource,
        generationUsedModel: effectiveSource === 'gemini' ? resData?.usedModel : undefined,
        usedKeySlot: effectiveSource === 'gemini' ? resData?.usedKeySlot : undefined,
        rolledKey: effectiveSource === 'gemini' ? Boolean(resData?.rolledKey) : undefined,
        configuredKeyCount: resData?.configuredKeyCount,
        generationSourceReason:
          effectiveSource === 'smart-template'
            ? resData?.imagesStrippedInTransport
              ? 'Foto referensi terpotong saat transfer ke server.'
              : resData?.aiError
            : undefined,
        generationErrorCode: effectiveSource === 'smart-template' ? resData?.aiErrorCode : undefined,
        apiKeyPresent: resData?.apiKeyPresent,
        productDescription: params.productDescription,
        keySellingPoints: params.keySellingPoints,
        videoGoal: params.videoGoal,
        creativeBrief: params.creativeBrief,
        autoCreativeMode: params.autoCreativeMode,
        persona: params.persona,
        personaExplanation: params.personaExplanation,
        tone: params.tone,
        cameraAngleStyle: params.cameraAngleStyle,
        cameraStyleExplanation: params.cameraStyleExplanation,
        preferredCameraAngles: params.preferredCameraAngles,
        targetPlatform: params.targetPlatform,
        targetAudience: resolvedData.targetAudienceSummary || params.targetAudience,
        targetDuration: params.targetDuration > 0 ? params.targetDuration : totalGeneratedDur,
        physicsConsistencyCheck: enforcePhysicsCheck,
        consistencyLockEnabled: isConsistencyLocked,
        targetVideoGenerator: payloadToSend.targetVideoGenerator || 'google_flow',
        aiTextOverlayMode: payloadToSend.aiTextOverlayMode || 'capcut_separate',
        caption:
          resolvedData.caption ||
          formatShortCaption(
            params.productName,
            params.category,
            params.keySellingPoints,
            params.targetPlatform,
            params.tone
          ),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        hookVariants: buildInitialHookVariants(
          genScenes,
          params.productName,
          params.keySellingPoints || '',
          params.category,
          params.persona || ''
        ),
        scenes: genScenes,
      };
      setPreviousProjectSnapshot(null);

      const nextList = [newProj, ...projectsRef.current];
      setProjects(nextList);
      setCurrentProjectId(newProj.id);
      setActiveHookIndex(0);
      setIsAIGeneratorOpen(false);
      setAiGeneratorInitialProject(undefined);
      performLocalSave(
        false,
        nextList,
        newProj.id,
        'create',
        `Storyboard AI "${newProj.title}" dibuat & dideploy ke storage.`
      );
      if (effectiveSource === 'smart-template' && allParamRefs.length > 0) {
        const notice = classifyVisionFallbackReason({
          apiKeyPresent: resData?.apiKeyPresent,
          configuredKeyCount: resData?.configuredKeyCount,
          errorCode: resData?.aiErrorCode,
          errorReason: resData?.aiError,
          imagesStrippedInTransport: resData?.imagesStrippedInTransport,
        });
        showToast(`⚠️ Mode Template Lokal (${notice.badge}): ${notice.headline}`);
      } else if (effectiveSource === 'smart-template') {
        const notice = classifyVisionFallbackReason({
          apiKeyPresent: resData?.apiKeyPresent,
          configuredKeyCount: resData?.configuredKeyCount,
          errorCode: resData?.aiErrorCode,
          errorReason: resData?.aiError,
        });
        showToast(`⚠️ Mode Template Lokal (${notice.badge}) aktif sementara.`);
      } else {
        const keyRollTag =
          resData?.rolledKey && resData?.usedKeySlot
            ? `, Auto-Roll Key #${resData.usedKeySlot}`
            : '';
        showToast(
          resData?.usedModel
            ? `🎉 Storyboard AI (${resData.usedModel}${keyRollTag}) berhasil dibuat & disimpan!`
            : '🎉 Storyboard AI berhasil dibuat & disimpan di Local Storage!'
        );
      }
    } catch (e) {
      console.error('Generate storyboard error:', e);
      showToast('Gagal terhubung ke generator AI.');
    } finally {
      setIsGeneratingAI(false);
    }
  };

  const handleRetryCurrentProjectAI = () => {
    const existingRefs =
      currentProject.referenceImages && currentProject.referenceImages.length > 0
        ? currentProject.referenceImages
        : currentProject.referenceImage
        ? [currentProject.referenceImage]
        : [];
    void handleGenerateStoryboard({
      category: activeCategory?.name || currentProject.categoryId || 'Auto (AI Tentukan)',
      productName: currentProject.productName || 'Produk Pilihan',
      brandName: currentProject.brandName,
      productUrl: currentProject.productUrl,
      referenceImage: existingRefs[0],
      referenceImages: existingRefs.length > 0 ? existingRefs : undefined,
      referenceRoles: currentProject.referenceRoles,
      exactLabelText: currentProject.visualBible?.exactLabelText,
      packagingColors: currentProject.visualBible?.packagingColors,
      productShapeMaterial: currentProject.visualBible?.productShapeMaterial,
      productMotif: currentProject.visualBible?.productMotif,
      talentOutfit: currentProject.visualBible?.talentOutfit,
      roomLocation: currentProject.visualBible?.roomLocation,
      productDescription: currentProject.productDescription,
      keySellingPoints: currentProject.keySellingPoints,
      videoGoal: currentProject.videoGoal || 'Auto (AI Tentukan)',
      creativeBrief: currentProject.creativeBrief,
      autoCreativeMode: currentProject.autoCreativeMode !== false,
      persona: currentProject.persona || 'Auto / Sesuai Produk',
      tone: currentProject.tone || 'Santai, Mengalir & Natural (Teman Curhat)',
      cameraAngleStyle: currentProject.cameraAngleStyle || 'Dinamis & Multi-Angle (Viral Fast-Cut)',
      preferredCameraAngles: currentProject.preferredCameraAngles || [],
      targetPlatform: currentProject.targetPlatform || 'TikTok Shop',
      targetDuration: currentProject.targetDuration || 0,
      targetSceneCount: currentProject.scenes?.length || 0,
      targetAudience: currentProject.targetAudience || '',
      language: 'id',
      physicsConsistencyCheck: currentProject.physicsConsistencyCheck !== false,
      consistencyLockEnabled: currentProject.consistencyLockEnabled !== false,
      targetVideoGenerator: currentProject.targetVideoGenerator || 'google_flow',
      aiTextOverlayMode: currentProject.aiTextOverlayMode || 'capcut_separate',
    });
  };

  // 1-Click Continuity Audit across all scenes
  const handleAuditContinuity = async () => {
    if (isAuditingContinuity || currentProject.scenes.length === 0) return;
    setIsAuditingContinuity(true);
    try {
      const refs =
        currentProject.referenceImages && currentProject.referenceImages.length > 0
          ? currentProject.referenceImages
          : currentProject.referenceImage
          ? [currentProject.referenceImage]
          : [];
      const resp = await postJsonWithRetry<{
        success?: boolean;
        auditSummary?: string;
        scenes?: Scene[];
        error?: string;
      }>('/api/audit-continuity', {
        scenes: currentProject.scenes,
        productName: currentProject.productName || 'Produk Unggulan',
        visualBible: currentProject.visualBible,
        consistencyLockEnabled: currentProject.consistencyLockEnabled !== false,
        targetVideoGenerator: currentProject.targetVideoGenerator || 'google_flow',
        aiTextOverlayMode: currentProject.aiTextOverlayMode || 'capcut_separate',
        referenceImages: refs.length > 0 ? refs : undefined,
        referenceRoles: currentProject.referenceRoles,
        persona: currentProject.persona,
        tone: currentProject.tone,
        targetPlatform: currentProject.targetPlatform,
      });

      if (resp?.success && Array.isArray(resp.scenes) && resp.scenes.length > 0) {
        updateCurrentProject((p) => ({
          ...p,
          scenes: resp.scenes!.map((sc, idx) => ({
            ...sc,
            id: p.scenes[idx]?.id || sc.id || generateId(),
            order: idx + 1,
          })),
        }));
        showToast(
          resp.auditSummary ||
            `Kontinuitas ${resp.scenes.length} adegan berhasil diselaraskan!`
        );
      } else {
        showToast(resp?.error || 'Gagal menyelaraskan kontinuitas adegan.');
      }
    } catch (err: any) {
      showToast(err?.message || 'Gagal menyelaraskan kontinuitas adegan.');
    } finally {
      setIsAuditingContinuity(false);
    }
  };

  // Holistic AI Refinement preserving Product Identity & Visual Reference Intent
  const handleRefineStoryboard = async (customInstruction?: string) => {
    const instructionToSend = (customInstruction ?? refinementInstruction).trim();
    if (!instructionToSend || isRefining || currentProject.scenes.length === 0) return;

    setIsRefining(true);
    setRefineError(null);
    const snapshotBeforeRefine: StoryboardProject = JSON.parse(JSON.stringify(currentProject));

    try {
      const resp = await postJsonWithRetry<{
        success?: boolean;
        error?: string;
        data?: {
          title?: string;
          targetAudienceSummary?: string;
          hookTip?: string;
          caption?: string;
          refinementSummary?: string;
          creativeDirection?: StoryboardProject['creativeDirection'];
          visualBible?: VisualContinuityBible;
          scenes?: Scene[];
        };
      }>('/api/refine-storyboard', {
        project: currentProject,
        refinementInstruction: instructionToSend,
        refinementFocus,
      });

      if (resp?.success && resp.data && Array.isArray(resp.data.scenes) && resp.data.scenes.length > 0) {
        setPreviousProjectSnapshot(snapshotBeforeRefine);
        const refinedData = resp.data;
        const refinedScenes = refinedData.scenes!.map((sc, idx) => ({
          ...sc,
          id: sc.id || currentProject.scenes[idx]?.id || generateId(),
          order: idx + 1,
          duration: Math.max(1, Number(sc.duration) || 3),
        }));
        const totalDur = refinedScenes.reduce((s, x) => s + x.duration, 0);

        updateCurrentProject((p) => ({
          ...p,
          title: refinedData.title || p.title,
          caption: refinedData.caption || p.caption,
          targetAudience: refinedData.targetAudienceSummary || p.targetAudience,
          targetDuration: totalDur,
          creativeDirection: refinedData.creativeDirection || p.creativeDirection,
          visualBible: refinedData.visualBible || p.visualBible,
          lastRefinementSummary: refinedData.refinementSummary || 'Storyboard berhasil disempurnakan.',
          scenes: refinedScenes,
          hookVariants: buildInitialHookVariants(
            refinedScenes,
            p.productName || 'Produk',
            p.keySellingPoints || '',
            activeCategory.name,
            p.persona || ''
          ),
        }));
        setActiveHookIndex(0);
        setRefinementInstruction('');
        showToast(refinedData.refinementSummary || '✨ Storyboard berhasil disempurnakan dengan AI Refinement!');
      } else {
        setRefineError(resp?.error || 'AI Refinement gagal diproses. Silakan coba lagi.');
      }
    } catch (err: any) {
      setRefineError(err?.message || 'Gagal menghubungi layanan AI Refinement.');
    } finally {
      setIsRefining(false);
    }
  };

  const handleUndoRefinement = () => {
    if (!previousProjectSnapshot) return;
    const restored = previousProjectSnapshot;
    updateCurrentProject(() => ({
      ...restored,
      updatedAt: new Date().toISOString(),
    }));
    setPreviousProjectSnapshot(null);
    setActiveHookIndex(0);
    showToast('↩️ Storyboard dikembalikan ke versi sebelum AI Refinement.');
  };

  // Generate Storyboard directly from extracted link data
  const handleGenerateFromExtracted = async (data: AutoDetectResult) => {
    const matchedCat =
      UGC_CATEGORIES.find(
        (c) =>
          c.name.toLowerCase() === data.category.toLowerCase() ||
          c.id.toLowerCase() === data.category.toLowerCase()
      ) || activeCategory;

    const painNote =
      Array.isArray(data.extractedPainPoints) && data.extractedPainPoints.length > 0
        ? ` • Solusi keluhan konsumen: ${data.extractedPainPoints.slice(0, 3).join(', ')}`
        : '';
    const enrichedSellingPoints =
      data.keySellingPoints && painNote && !data.keySellingPoints.includes(data.extractedPainPoints?.[0] || '')
        ? `${data.keySellingPoints}${painNote}`
        : data.keySellingPoints;

    const params: AIGenerateParams = {
      category: matchedCat.name,
      productName: data.productName,
      brandName: data.brandName,
      productUrl: data.productUrl,
      referenceImage: data.referenceImage || data.imageUrl,
      referenceImages: data.referenceImages || (data.referenceImage || data.imageUrl ? [data.referenceImage || data.imageUrl!] : undefined),
      referenceRoles: data.referenceRoles,
      exactLabelText: data.exactLabelText,
      packagingColors: data.packagingColors,
      productShapeMaterial: data.productShapeMaterial,
      productMotif: data.productMotif,
      talentOutfit: data.talentOutfit,
      roomLocation: data.roomLocation,
      consistencyLockEnabled: true,
      productDescription: data.productDescription,
      targetAudience: data.targetAudience,
      keySellingPoints: enrichedSellingPoints,
      persona: data.persona || 'Semua (Netral Universal)',
      personaExplanation: data.personaExplanation,
      tone: data.tone || 'Santai, Mengalir & Natural (Teman Curhat)',
      cameraAngleStyle: data.cameraAngleStyle,
      cameraStyleExplanation: data.cameraStyleExplanation,
      preferredCameraAngles: data.preferredCameraAngles,
      targetDuration: typeof data.targetDuration === 'number' ? data.targetDuration : 0,
      targetSceneCount: 0,
      targetPlatform: data.targetPlatform || 'TikTok Shop',
      videoGoal: 'Auto (AI Tentukan)',
      autoCreativeMode: true,
      language: 'id',
    };

    await handleGenerateStoryboard(params);

    if (data.exactLabelText || data.productMotif || data.talentOutfit || data.roomLocation) {
      updateCurrentProject((p) => ({
        ...p,
        visualBible: p.visualBible
          ? {
              ...p.visualBible,
              exactLabelText: data.exactLabelText || p.visualBible.exactLabelText,
              productMotif: data.productMotif || p.visualBible.productMotif,
              talentOutfit: data.talentOutfit || p.visualBible.talentOutfit,
              roomLocation: data.roomLocation || p.visualBible.roomLocation,
            }
          : undefined,
      }));
    }
  };

  // Apply extracted link data to current active project
  const handleApplyExtractedToCurrentProject = (data: AutoDetectResult) => {
    updateCurrentProject((p) => {
      const mergedRefs =
        data.referenceImages && data.referenceImages.length > 0
          ? data.referenceImages
          : data.referenceImage || data.imageUrl
          ? [data.referenceImage || data.imageUrl!]
          : p.referenceImages;
      const painNote =
        Array.isArray(data.extractedPainPoints) && data.extractedPainPoints.length > 0
          ? ` • Solusi keluhan: ${data.extractedPainPoints.slice(0, 3).join(', ')}`
          : '';
      const nextUsp = data.keySellingPoints
        ? `${data.keySellingPoints}${painNote && !data.keySellingPoints.includes(data.extractedPainPoints?.[0] || '') ? painNote : ''}`
        : p.keySellingPoints;

      const hasLockFields = Boolean(
        data.exactLabelText ||
          data.packagingColors ||
          data.productShapeMaterial ||
          data.productMotif ||
          data.talentOutfit ||
          data.roomLocation
      );
      const nextVisualBible: VisualContinuityBible | undefined = hasLockFields
        ? {
            packagingColors: data.packagingColors || p.visualBible?.packagingColors || `Warna asli ${data.productName}`,
            exactLabelText: data.exactLabelText || p.visualBible?.exactLabelText || data.productName,
            productShapeMaterial:
              data.productShapeMaterial ||
              p.visualBible?.productShapeMaterial ||
              `Bentuk kemasan ${data.productName}`,
            productMotif: data.productMotif || p.visualBible?.productMotif,
            talentAppearance:
              p.visualBible?.talentAppearance || `Talent ${data.persona || p.persona || 'Kreator'} konsisten`,
            talentOutfit: data.talentOutfit || p.visualBible?.talentOutfit,
            roomLocation: data.roomLocation || p.visualBible?.roomLocation,
            environmentLighting: p.visualBible?.environmentLighting || 'Natural consistent indoor lighting',
            negativePromptGlobal: p.visualBible?.negativePromptGlobal || CONSISTENCY_LOCK_NEGATIVE_TOKENS,
          }
        : p.visualBible;

      return {
        ...p,
        productName: data.productName,
        brandName: data.brandName || p.brandName,
        productUrl: data.productUrl || p.productUrl,
        referenceImage: mergedRefs?.[0] || data.referenceImage || data.imageUrl || p.referenceImage,
        referenceImages: mergedRefs,
        referenceRoles: data.referenceRoles || p.referenceRoles,
        visualBible: nextVisualBible,
        productDescription: data.productDescription || p.productDescription,
        keySellingPoints: nextUsp,
        persona: data.persona || p.persona,
        personaExplanation: data.personaExplanation || p.personaExplanation,
        tone: data.tone || p.tone,
        cameraAngleStyle: data.cameraAngleStyle || p.cameraAngleStyle,
        cameraStyleExplanation: data.cameraStyleExplanation || p.cameraStyleExplanation,
        preferredCameraAngles: data.preferredCameraAngles || p.preferredCameraAngles,
        targetPlatform: data.targetPlatform || p.targetPlatform,
        targetAudience: data.targetAudience || p.targetAudience,
        targetDuration: data.targetDuration || p.targetDuration,
      };
    });
    showToast(`✓ Data produk "${data.productName}" berhasil dipasang ke naskah aktif! ✨`);
  };

  const handleOpenGeneratorWithPrefilledInput = (
    input: string,
    prefillProject?: {
      productName?: string;
      brandName?: string;
      productUrl?: string;
      referenceImage?: string;
      referenceImages?: string[];
      referenceRoles?: ReferenceRole[];
      productDescription?: string;
      keySellingPoints?: string;
      targetAudience?: string;
      exactLabelText?: string;
      packagingColors?: string;
      productShapeMaterial?: string;
      productMotif?: string;
      talentOutfit?: string;
      roomLocation?: string;
      consistencyLockEnabled?: boolean;
    }
  ) => {
    setAiGeneratorInitialInput(input);
    setAiGeneratorInitialProject(prefillProject);
    setIsAIGeneratorOpen(true);
  };

  // Apply viral hook to Scene 1 (supports replacing active variant or adding new A/B variant while keeping Hook A)
  const handleApplyHook = (hook: AIHookOption, mode: 'replace' | 'add_variant' = 'replace') => {
    if (currentProject.scenes.length === 0) return;

    let resultingActiveIdx = activeHookIndex;

    updateCurrentProject((p) => {
      const firstScene = p.scenes[0];
      const newScenes = [...p.scenes];
      const updatedDuration = Math.max(2, Math.min(4, Number(firstScene.duration) || 3));
      const isLocked = p.consistencyLockEnabled === true;

      const refs =
        p.referenceImages && p.referenceImages.length > 0
          ? p.referenceImages
          : p.referenceImage
          ? [p.referenceImage]
          : [];
      const existingTags = firstScene.googleFlowPrompt?.match(/(?:\[Image\s+\d+[^\]]*\]\s*)+/i)?.[0]?.trim();
      const computedRefTag =
        existingTags ||
        (refs.length > 0
          ? formatReferenceTagsForScene(
              firstScene.referencedImageIndexes || [1],
              p.referenceRoles || [],
              p.productName || 'Produk'
            )
          : `[Image 1 Reference: ${p.productName || p.title}]`);
      const labelLock = p.visualBible?.exactLabelText
        ? ` - Visual Lock: exact label "${p.visualBible.exactLabelText}" (${p.visualBible.packagingColors || 'match reference'})`
        : '';
      const updatedFlowPrompt = isLocked
        ? `${computedRefTag} Scene 1 (${firstScene.cameraAngle || 'POV / Close-up'}): ${hook.visualAction} - ${buildClipConsistencyPromptSnippet(
            { productName: p.productName || p.title, persona: p.persona, visualBible: p.visualBible },
            0,
            newScenes.length
          )} - shot on raw smartphone camera 9:16 vertical 30fps.`
        : `${computedRefTag} Scene 1 (${firstScene.cameraAngle || 'POV / Close-up'}): ${hook.visualAction}${labelLock} - On-Screen Pop-up Text Overlay: "${hook.popupText}" - strict physical laws, realistic mass inertia, biomechanical constraint adherence, natural indoor smartphone lighting, visible skin texture, 9:16 TikTok UGC style, shot on raw smartphone camera 9:16 vertical 30fps.`;

      newScenes[0] = {
        ...firstScene,
        dialogVO: hook.hookDialog,
        visualAction: hook.visualAction,
        popupText: hook.popupText,
        soundEffect: hook.sfx,
        duration: updatedDuration,
        googleFlowPrompt: updatedFlowPrompt,
      };

      const existing =
        p.hookVariants && p.hookVariants.length > 0
          ? [...p.hookVariants]
          : [
              {
                id: generateId(),
                name: 'Hook A (Utama)',
                type: 'Utama',
                dialogVO: firstScene.dialogVO,
                visualAction: firstScene.visualAction,
                popupText: firstScene.popupText,
                soundEffect: firstScene.soundEffect,
                notesMood: firstScene.notesMood,
                duration: Number(firstScene.duration) || 3,
              },
            ];

      const shortType = (hook.type || 'Viral').split('/')[0].split('(')[0].trim().slice(0, 20);

      if (mode === 'add_variant' && existing.length < 5) {
        const letter = String.fromCharCode(65 + existing.length);
        const addedVariant: HookVariant = {
          id: generateId(),
          name: `Hook ${letter} (${shortType})`,
          type: hook.type,
          dialogVO: hook.hookDialog,
          visualAction: hook.visualAction,
          popupText: hook.popupText,
          soundEffect: hook.sfx,
          notesMood: firstScene.notesMood,
          duration: updatedDuration,
        };
        const nextVariants = [...existing, addedVariant];
        resultingActiveIdx = nextVariants.length - 1;
        return {
          ...p,
          scenes: newScenes,
          hookVariants: nextVariants,
        };
      }

      const safeIdx = Math.max(0, Math.min(activeHookIndex, existing.length - 1));
      const letter = String.fromCharCode(65 + safeIdx);
      existing[safeIdx] = {
        ...existing[safeIdx],
        name: `Hook ${letter} (${shortType})`,
        type: hook.type,
        dialogVO: hook.hookDialog,
        visualAction: hook.visualAction,
        popupText: hook.popupText,
        soundEffect: hook.sfx,
        duration: updatedDuration,
      };
      resultingActiveIdx = safeIdx;

      return {
        ...p,
        scenes: newScenes,
        hookVariants: existing,
      };
    });

    setActiveHookIndex(resultingActiveIdx);
    showToast(
      mode === 'add_variant'
        ? `Varian baru "${hook.type}" ditambahkan ke A/B Hook Testing!`
        : `Hook "${hook.type}" dipasang pada varian aktif!`
    );
  };

  // Import JSON
  const handleImportJSON = (importedScenes: Scene[], importedTitle?: string) => {
    updateCurrentProject((p) => ({
      ...p,
      title: importedTitle || p.title,
      scenes: importedScenes.map((sc, i) => ({
        ...sc,
        id: sc.id || generateId(),
        order: i + 1,
        duration: Number(sc.duration) || 3,
      })),
    }));
    showToast('Storyboard JSON berhasil di-import!');
  };

  // Copy caption & hashtags to clipboard
  const handleCopyCaption = async () => {
    const textToCopy = currentProject.caption || '';
    if (!textToCopy) return;
    const ok = await copyToClipboard(textToCopy);
    if (ok) {
      setCopiedCaption(true);
      showToast('📋 Auto Caption & Hashtags berhasil disalin!');
      setTimeout(() => setCopiedCaption(false), 2000);
    }
  };

  // Generate fresh caption under 150 chars with viral angle rotation & niche hashtags
  const handleGenerateNewCaption = async () => {
    setIsGeneratingCaption(true);
    try {
      const data = await postJsonWithRetry<{
        success?: boolean;
        caption?: string;
        hashtags?: string[];
        variations?: string[];
        angleUsed?: string;
      }>('/api/generate-caption', {
        productName: currentProject.productName || 'Produk Unggulan',
        category: activeCategory.name,
        keySellingPoints: currentProject.keySellingPoints || '',
        targetAudience: currentProject.targetAudience || '',
        targetPlatform: currentProject.targetPlatform || 'TikTok Shop',
        tone: currentProject.tone || '',
        hookDialog: currentProject.scenes[0]?.dialogVO || '',
      });
      const nextCaption =
        data && data.success && data.caption
          ? data.caption
          : formatShortCaption(
              currentProject.productName || 'Produk Unggulan',
              activeCategory.name,
              currentProject.keySellingPoints || '',
              currentProject.targetPlatform || 'TikTok Shop',
              currentProject.tone || ''
            );
      setCaptionVariations(
        Array.isArray(data?.variations) && data.variations.length > 0 ? data.variations : []
      );
      setCaptionHashtags(
        Array.isArray(data?.hashtags) && data.hashtags.length > 0 ? data.hashtags : []
      );
      updateCurrentProject((p) => ({ ...p, caption: nextCaption }));
      showToast(
        data?.angleUsed
          ? `✨ Caption viral (${data.angleUsed}) berhasil dibuat!`
          : '✨ Caption viral baru berhasil dibuat!'
      );
    } catch (e) {
      console.error('Caption generate error:', e);
      showToast('Gagal membuat caption');
    } finally {
      setIsGeneratingCaption(false);
    }
  };

  // Project management
  const handleCreateNewProject = () => {
    const starterScenes: Scene[] = [
      {
        id: generateId(),
        order: 1,
        cameraAngle: 'POV / Close-up',
        visualAction: 'Tangan dengan 5 jari alami mengangkat kemasan produk asli secara mantap di atas meja, melawan gravitasi dengan inersia nyata di bawah pencahayaan directional hangat.',
        popupText: 'PERNAH NGALAMIN INI JUGA? 🤔',
        soundEffect: 'Vine boom & Soft pop',
        dialogVO: 'Ternyata masih banyak yang belum tahu cara paling praktis buat hasil maksimal!',
        notesMood: 'Gaya teks: Bold Modern Tag. Pencahayaan natural realistis.',
        duration: 3,
        googleFlowPrompt: '[Image 1 Reference: Produk Baru] POV close-up creator holding product with anatomically realistic hand grip, authentic mass inertia, strict physical laws, matching cast shadows, consistent indoor smartphone lighting, zero morphing - On-Screen Pop-up Text Overlay: "PERNAH NGALAMIN INI JUGA? 🤔" - shot on raw smartphone camera 9:16 vertical 30fps.',
        imageReferenceNote: 'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
      },
      {
        id: generateId(),
        order: 2,
        cameraAngle: 'Medium Close-up',
        visualAction: 'Kreator memperagakan penggunaan produk dengan gerakan tangan biomekanik alami tanpa clipping di bawah pencahayaan directional yang serasi dengan bayangan jatuh nyata.',
        popupText: 'HASIL NYATA BANGET ✨',
        soundEffect: 'Swoosh & Chime',
        dialogVO: 'Ini dia produk yang bikin perubahan instan dan beneran terbukti efisien!',
        notesMood: 'Gaya teks: Clean Modern. Bayangan konsisten.',
        duration: 3,
        googleFlowPrompt: '[Image 1 Reference: Produk Baru] Medium close-up creator demonstrating product to camera with genuine excitement, realistic physical interaction without clipping, matching cast shadows, visible natural skin texture, zero glitch - On-Screen Pop-up Text Overlay: "HASIL NYATA BANGET ✨" - branding matching reference image, shot on raw smartphone camera 9:16 vertical 30fps.',
        imageReferenceNote: 'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
      },
    ];

    const newProj: StoryboardProject = {
      id: generateId(),
      title: 'Naskah Storyboard Baru',
      categoryId: 'before_after',
      productName: 'Produk Baru',
      persona: 'Wanita',
      tone: 'Santai, Mengalir & Natural (Teman Curhat)',
      targetPlatform: 'TikTok Shop',
      targetDuration: 30,
      keySellingPoints: 'Kualitas terbaik, hasil nyata, terjangkau.',
      caption: 'Wajib coba produk ini! Bikin takjub & super praktis. Klik keranjang di bawah ya! ✨ #fyp #viral',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      hookVariants: buildInitialHookVariants(
        starterScenes,
        'Produk Baru',
        'Kualitas terbaik, hasil nyata, terjangkau.',
        'Before & After',
        'Wanita'
      ),
      scenes: starterScenes,
    };

    const nextList = [newProj, ...projectsRef.current];
    setProjects(nextList);
    setCurrentProjectId(newProj.id);
    setActiveHookIndex(0);
    setIsProjectsModalOpen(false);
    performLocalSave(
      false,
      nextList,
      newProj.id,
      'create',
      `Naskah baru "${newProj.title}" (${newProj.id}) dibuat & disimpan.`
    );
    showToast('Naskah baru dibuat & tersimpan!');
  };

  const handleDuplicateProject = (proj: StoryboardProject) => {
    const duplicated: StoryboardProject = {
      ...proj,
      id: generateId(),
      title: `${proj.title} (Copy)`,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const nextList = [duplicated, ...projectsRef.current];
    setProjects(nextList);
    setCurrentProjectId(duplicated.id);
    performLocalSave(
      false,
      nextList,
      duplicated.id,
      'duplicate',
      `Naskah "${proj.title}" diduplikasi menjadi "${duplicated.title}".`,
      [`ID Baru: ${duplicated.id}`]
    );
    showToast(`Project "${proj.title}" berhasil diduplikasi!`);
  };

  const handleDeleteProject = (projId: string) => {
    if (projects.length <= 1) {
      showToast('Minimal harus ada 1 project naskah.');
      return;
    }
    const targetProj = projects.find((p) => p.id === projId);

    setConfirmDialog({
      isOpen: true,
      title: `Hapus Naskah "${targetProj?.title || projId}"?`,
      description:
        'Naskah ini akan dihapus permanen dari daftar "Naskah Saya" di Local Storage browser Anda.',
      details: [
        `Judul Naskah: ${targetProj?.title || '-'}`,
        'Penyimpanan: Local Storage Browser',
      ],
      confirmLabel: 'Ya, Hapus Naskah',
      tone: 'danger',
      onConfirm: () => {
        const filtered = projectsRef.current.filter((p) => p.id !== projId);
        const nextActiveId =
          currentProjectId === projId && filtered[0] ? filtered[0].id : currentProjectId;
        setProjects(filtered);
        if (nextActiveId !== currentProjectId) {
          setCurrentProjectId(nextActiveId);
        }
        performLocalSave(
          false,
          filtered,
          nextActiveId,
          'delete',
          `Naskah "${targetProj?.title || projId}" dihapus dari storage.`,
          [`ID Dihapus: ${projId}`]
        );
        setConfirmDialog(null);
        showToast('Project naskah berhasil dihapus');
      },
    });
  };

  const handleClearAllProjects = () => {
    setConfirmDialog({
      isOpen: true,
      title: 'Bersihkan Semua Naskah Storyboard?',
      description:
        'Semua project yang menumpuk di Local Storage akan dihapus dan direset menjadi 1 naskah default yang bersih agar tidak membebani browser.',
      details: [
        `Total Naskah Saat Ini: ${projects.length} Project`,
        'Hasil Akhir: 1 Naskah Default Baru di Local Storage',
      ],
      confirmLabel: 'Ya, Bersihkan Semua',
      tone: 'danger',
      onConfirm: () => {
        const prevCount = projectsRef.current.length;
        const freshDefault: StoryboardProject = {
          ...INITIAL_BEFORE_AFTER_PROJECT,
          id: generateId(),
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        const nextList = [freshDefault];
        setProjects(nextList);
        setCurrentProjectId(freshDefault.id);
        performLocalSave(
          false,
          nextList,
          freshDefault.id,
          'clear_all',
          `Reset semua naskah (${prevCount} project dibersihkan, disisakan 1 default baru).`
        );
        setConfirmDialog(null);
        setIsProjectsModalOpen(false);
        showToast('🧹 Semua naskah dibersihkan! Tersisa 1 naskah default di Local Storage.');
      },
    });
  };

  const handleClearOtherProjects = () => {
    if (projects.length <= 1) {
      showToast('Hanya ada 1 naskah aktif saat ini.');
      return;
    }

    setConfirmDialog({
      isOpen: true,
      title: 'Hapus Naskah Lain & Sisakan Naskah Aktif?',
      description:
        'Seluruh naskah lain yang menumpuk akan dihapus dari Local Storage, dan hanya naskah yang sedang dibuka saat ini yang dipertahankan.',
      details: [
        `Naskah Dipertahankan: ${currentProject.title}`,
        `Akan Dihapus: ${projects.length - 1} Naskah Lainnya`,
      ],
      confirmLabel: 'Ya, Sisakan Aktif',
      tone: 'warning',
      onConfirm: () => {
        const removedCount = Math.max(0, projectsRef.current.length - 1);
        const nextList = [currentProject];
        setProjects(nextList);
        setCurrentProjectId(currentProject.id);
        performLocalSave(
          false,
          nextList,
          currentProject.id,
          'clear_others',
          `Membersihkan ${removedCount} naskah lain & mempertahankan "${currentProject.title}".`
        );
        setConfirmDialog(null);
        showToast('🧹 Naskah lain dibersihkan! Hanya naskah aktif yang disimpan.');
      },
    });
  };

  const handleReplaceCleanedProjects = async (
    cleanedProjects: StoryboardProject[],
    nextActiveId: string,
    removedCount: number,
    details: string[]
  ) => {
    setProjects(cleanedProjects);
    setCurrentProjectId(nextActiveId);
    saveProjectsToLocalStorage(cleanedProjects, nextActiveId);
    const idbRes = await saveProjectsToIndexedDBWithStatus(cleanedProjects, nextActiveId);
    const auditAfter = await auditProjectStorage(cleanedProjects, nextActiveId);

    appendDeployLog({
      action: 'deduplicate',
      status: idbRes.success && auditAfter.totalGhostCount === 0 ? 'success' : 'warning',
      localCount: auditAfter.localStorage.projectCount,
      idbCount: auditAfter.indexedDB.available ? auditAfter.indexedDB.projectCount : null,
      memoryCount: cleanedProjects.length,
      ghostCount: auditAfter.totalGhostCount,
      duplicateCount: auditAfter.totalDuplicateCount,
      message: `Deduplikasi selesai: ${removedCount} project ganda dihapus, tersisa ${cleanedProjects.length} naskah unik.`,
      details: idbRes.success ? details : [...details, `IndexedDB warning: ${idbRes.error}`],
    });
    setDeployLogsVersion((v) => v + 1);
    showToast(`🧹 ${removedCount} project ganda berhasil dibersihkan!`);
  };

  const mapDanceScenesToStandard = (danceResult: DanceStoryboardResult): Scene[] =>
    danceResult.scenes.map((sc, idx) => ({
      id: sc.id || generateId(),
      order: idx + 1,
      cameraAngle: sc.cameraChoreo ? `${sc.cameraAngle} • ${sc.cameraChoreo}` : sc.cameraAngle,
      visualAction: sc.choreographyMove
        ? `[${sc.beatCue || `Bar ${idx + 1}`}] ${sc.choreographyMove}${
            sc.visualAction && sc.visualAction !== sc.choreographyMove ? ` — ${sc.visualAction}` : ''
          }`
        : sc.visualAction,
      popupText: '',
      soundEffect: sc.soundEffect,
      dialogVO: '',
      notesMood: `${sc.beatCue ? `${sc.beatCue} | ` : ''}${sc.notesMood || ''}`.trim(),
      duration: Math.max(1, Number(sc.duration) || 3),
      referencedImageIndexes: sc.referencedImageIndexes,
      transitionBridge: sc.transitionBridge,
      negativePrompt: sc.negativePrompt || currentProject.visualBible?.negativePromptGlobal,
      googleFlowPrompt: sc.googleFlowPrompt,
      imageReferenceNote: sc.imageReferenceNote,
      motionControl: sc.motionControl,
    }));

  const handleCreateProjectFromDance = (danceResult: DanceStoryboardResult) => {
    const mappedScenes = mapDanceScenesToStandard(danceResult);
    const totalDur = mappedScenes.reduce((sum, s) => sum + (Number(s.duration) || 0), 0);
    const matchedCat =
      UGC_CATEGORIES.find((c) => c.id === 'daily_vlog' || c.id === 'grwm') || activeCategory;

    const newProj: StoryboardProject = {
      id: generateId(),
      title: danceResult.title || 'TikTok Dance Storyboard',
      categoryId: matchedCat.id,
      productName: currentProject.productName || danceResult.danceStyle,
      brandName: currentProject.brandName,
      referenceImage: currentProject.referenceImage,
      referenceImages: currentProject.referenceImages,
      referenceRoles: currentProject.referenceRoles,
      visualBible: currentProject.visualBible,
      characterReferenceImage: currentProject.characterReferenceImage,
      characterReferenceName: currentProject.characterReferenceName,
      keySellingPoints: currentProject.keySellingPoints || danceResult.choreoConcept,
      persona: currentProject.persona || 'Wanita Muda / Gen Z',
      tone: 'Spill Racun Enerjik & Hype (Fast-Cut FYP)',
      cameraAngleStyle: 'Gen-Z 0.5x Ultra-Wide & Match-Cut Fast Pace',
      targetPlatform: currentProject.targetPlatform || 'TikTok Shop',
      targetDuration: totalDur,
      physicsConsistencyCheck: true,
      caption: danceResult.caption,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      hookVariants: [],
      scenes: mappedScenes,
    };

    const nextList = [newProj, ...projectsRef.current];
    setProjects(nextList);
    setCurrentProjectId(newProj.id);
    setActiveHookIndex(0);
    performLocalSave(
      false,
      nextList,
      newProj.id,
      'create',
      `Project TikTok Dance "${newProj.title}" disimpan ke Local Storage.`
    );
    setViewMode('cards');
    showToast(`💃 Project "${newProj.title}" dibuat (tanpa floating text & VO)!`);
  };

  const handleApplyDanceToCurrentProject = (danceResult: DanceStoryboardResult) => {
    const mappedScenes = mapDanceScenesToStandard(danceResult);
    const totalDur = mappedScenes.reduce((sum, s) => sum + (Number(s.duration) || 0), 0);
    updateCurrentProject((p) => ({
      ...p,
      title: danceResult.title || p.title,
      caption: danceResult.caption || p.caption,
      targetDuration: totalDur,
      scenes: mappedScenes,
      hookVariants: [],
    }));
    setActiveHookIndex(0);
    setViewMode('cards');
    showToast(`💃 Storyboard TikTok Dance dipasang ke naskah aktif (tanpa floating text & VO)!`);
  };



  return (
    <div className="min-h-screen bg-[#070a12] text-slate-100 flex flex-col font-sans">
      
      {/* Top Application Header */}
      <Header
        title={currentProject.title}
        categoryBadge={activeCategory.badgeText}
        scenes={currentProject.scenes}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        onTitleChange={handleTitleChange}
        onOpenAIGenerator={() => setIsAIGeneratorOpen(true)}
        onOpenHooksModal={() => setIsHooksModalOpen(true)}
        onOpenTeleprompter={() => setIsTeleprompterOpen(true)}
        onOpenExportModal={() => handleOpenExportWithTab('table')}
        onOpenProjectsModal={() => setIsProjectsModalOpen(true)}
        onAddScene={handleAddScene}
        onCopyJSON={handleCopyJSON}
        isJsonCopied={isJsonCopied}
        onLogout={handleLogout}
        saveStatus={saveStatus}
        lastSavedTime={lastSavedTime}
        onManualSave={handleManualSave}
        autoSaveCountdown={autoSaveCountdown}
      />

      {/* Main Workspace Layout */}
      <div className="flex-1 flex flex-col lg:flex-row overflow-hidden">
        
        {/* Left Sidebar: Formats & Saved Projects (hidden when MetaCleaner Pro active so it displays immediately at top) */}
        {viewMode !== 'meta_cleaner' && (
          <Sidebar
            selectedCategoryId={currentProject.categoryId}
            onSelectCategory={handleSelectCategory}
            onTriggerAICategory={handleTriggerAICategory}
            projects={projects}
            currentProjectId={currentProject.id}
            onSelectProject={(id) => {
              setCurrentProjectId(id);
              setActiveHookIndex(0);
              performLocalSave(false, projectsRef.current, id);
            }}
            onCreateNewProject={handleCreateNewProject}
            onClearProjects={handleClearAllProjects}
          />
        )}

        {/* Main Content Area */}
        <main
          ref={mainScrollRef}
          className={`flex-1 bg-[#070a12] overflow-y-auto custom-scrollbar ${
            viewMode === 'meta_cleaner'
              ? 'px-3 pt-3.5 pb-28 sm:p-5 lg:p-7'
              : 'p-4 md:p-6 lg:p-7'
          }`}
        >
          <div className={`${viewMode === 'meta_cleaner' ? 'max-w-7xl' : 'max-w-6xl'} mx-auto space-y-5`}>

            {/* Context Bar: Current Format, Summary & Quick Triggers (hidden on MetaCleaner tab) */}
            {viewMode !== 'meta_cleaner' && (
            <div className="bg-[#0e1422] border border-[#1d273e] rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 shadow-sm">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-purple-950/80 border border-purple-800/60 flex items-center justify-center text-purple-300">
                  <Film className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2 className="text-sm font-bold text-white tracking-tight">
                      {activeCategory.name}
                    </h2>
                    <span className="text-[10px] bg-purple-900/60 text-purple-200 border border-purple-700/40 px-2 py-0.5 rounded-full font-bold">
                      Target: {activeCategory.recommendedDuration}s
                    </span>
                    {currentProject.persona && (
                      <span className="text-[10px] bg-indigo-950 text-indigo-300 border border-indigo-700/50 px-2 py-0.5 rounded-full font-bold">
                        Persona: {currentProject.persona}
                      </span>
                    )}
                    {currentProject.cameraAngleStyle && (
                      <span className="text-[10px] bg-sky-950 text-sky-300 border border-sky-700/50 px-2 py-0.5 rounded-full font-bold flex items-center gap-1">
                        <Camera className="w-2.5 h-2.5" />
                        <span>{currentProject.cameraAngleStyle}</span>
                      </span>
                    )}
                    {currentProject.productName && (
                      <span className="text-[10px] bg-emerald-950/80 text-emerald-300 border border-emerald-700/50 px-2 py-0.5 rounded-full font-bold flex items-center gap-1">
                        <span>📦 {currentProject.productName}</span>
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-400 mt-0.5">
                    {activeCategory.description}
                  </p>
                </div>
              </div>

              <div className="flex items-center flex-wrap gap-2">
                <button
                  onClick={handleCopyJSON}
                  className={`flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1.5 rounded-xl transition-all active:scale-95 shadow-sm border ${
                    isJsonCopied
                      ? 'bg-emerald-950/80 border-emerald-500/80 text-emerald-300'
                      : 'bg-[#141b2c] hover:bg-purple-950/40 text-purple-300 hover:text-white border-purple-500/40'
                  }`}
                  title="Salin data JSON lengkap ke Clipboard"
                >
                  {isJsonCopied ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                      <span className="font-bold text-emerald-300">JSON Tersalin!</span>
                    </>
                  ) : (
                    <>
                      <Code className="w-3.5 h-3.5 text-purple-400" />
                      <span className="font-bold">Copy JSON</span>
                    </>
                  )}
                </button>

                <button
                  onClick={() => handleResetToCategoryTemplate(activeCategory)}
                  className="flex items-center gap-1 text-xs font-semibold px-2.5 py-1.5 rounded-xl bg-[#141b2c] hover:bg-[#1b253b] text-slate-300 border border-[#212d44] transition-all"
                  title="Muat ulang adegan default untuk kategori ini"
                >
                  <RotateCcw className="w-3 h-3 text-slate-400" />
                  <span>Reset Default</span>
                </button>

                <button
                  onClick={() => setIsHooksModalOpen(true)}
                  className="flex items-center gap-1.5 bg-[#141b2c] hover:bg-[#1b253b] text-amber-300 text-xs font-semibold px-3 py-1.5 rounded-xl border border-amber-500/30 transition-all shadow-sm active:scale-95"
                >
                  <Flame className="w-3.5 h-3.5 text-amber-400" />
                  <span>8 Hook Viral</span>
                </button>

                {/* Primary Button: Ekstrak Link Produk */}
                <button
                  onClick={() => setIsAIGeneratorOpen(true)}
                  className="flex items-center gap-1.5 bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white text-xs font-bold px-3.5 py-1.5 rounded-xl shadow-md transition-all active:scale-95 border border-purple-400/30"
                  title="Ekstrak produk dari link, upload foto referensi & buat storyboard otomatis"
                >
                  <Zap className="w-3.5 h-3.5 text-amber-300 fill-amber-300/30" />
                  <span>Ekstrak Link Produk</span>
                </button>
              </div>
            </div>
            )}

            {/* HERO DIRECT LINK EXTRACTOR BAR (TikTok, Tokopedia, Shopee + Multi-Image Reference Upload) */}
            {viewMode !== 'meta_cleaner' && (
              <DirectLinkExtractorBar
                onApplyToProject={handleApplyExtractedToCurrentProject}
                onGenerateWithData={handleGenerateFromExtracted}
                onOpenGeneratorModalWithInput={handleOpenGeneratorWithPrefilledInput}
                isGenerating={isGeneratingAI}
              />
            )}

            {/* Overview Ringkas Produk Terpilih + Multi-Image Reference Bar */}
            {viewMode !== 'meta_cleaner' && currentProject.productName && (
              <div className="bg-gradient-to-r from-purple-950/30 via-[#0d1624] to-[#090f1a] border border-purple-500/30 rounded-2xl p-3.5 text-xs text-slate-300 space-y-3 shadow-md">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <div className="w-7 h-7 rounded-lg bg-purple-900/60 border border-purple-500/60 flex items-center justify-center text-purple-300 shrink-0">
                      <Sparkles className="w-3.5 h-3.5" />
                    </div>
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-white text-xs">
                          Produk:
                        </span>
                        <span className="font-bold text-purple-200 bg-purple-950/80 px-2 py-0.5 rounded border border-purple-700/60 font-mono">
                          {currentProject.productName}
                        </span>
                        {currentProject.brandName && (
                          <span className="text-[11px] text-slate-400">
                            ({currentProject.brandName})
                          </span>
                        )}
                      </div>
                      {currentProject.keySellingPoints && (
                        <p className="text-[11px] text-slate-400 line-clamp-1">
                          <span className="font-semibold text-slate-300">USP:</span> {currentProject.keySellingPoints}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap shrink-0 self-end md:self-auto">
                    <input
                      ref={workspaceRefInput}
                      type="file"
                      accept="image/*"
                      multiple
                      onChange={(e) => handleWorkspaceUploadReferences(e.target.files)}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => workspaceRefInput.current?.click()}
                      disabled={isUploadingWorkspaceRefs}
                      className="text-[11px] font-bold text-cyan-200 hover:text-white px-2.5 py-1 rounded-lg bg-cyan-950/80 border border-cyan-600/50 hover:bg-cyan-900 transition-colors flex items-center gap-1.5 cursor-pointer"
                      title="Upload banyak foto produk sebagai referensi pembuatan Storyboard & Google Flow"
                    >
                      {isUploadingWorkspaceRefs ? (
                        <Loader2 className="w-3 h-3 animate-spin text-cyan-300" />
                      ) : (
                        <Upload className="w-3 h-3 text-cyan-400" />
                      )}
                      <span>Upload Referensi Image (Multi-Foto)</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        const existingRefs =
                          currentProject.referenceImages && currentProject.referenceImages.length > 0
                            ? currentProject.referenceImages
                            : currentProject.referenceImage
                            ? [currentProject.referenceImage]
                            : [];
                        setAiGeneratorInitialInput(
                          currentProject.productUrl || currentProject.productName || ''
                        );
                        setAiGeneratorInitialProject({
                          productName: currentProject.productName,
                          brandName: currentProject.brandName,
                          productUrl: currentProject.productUrl,
                          referenceImage: existingRefs[0],
                          referenceImages: existingRefs.length > 0 ? existingRefs : undefined,
                          referenceRoles: currentProject.referenceRoles,
                          productDescription: currentProject.productDescription,
                          keySellingPoints: currentProject.keySellingPoints,
                          targetAudience: currentProject.targetAudience,
                          exactLabelText: currentProject.visualBible?.exactLabelText,
                          packagingColors: currentProject.visualBible?.packagingColors,
                          productShapeMaterial: currentProject.visualBible?.productShapeMaterial,
                          productMotif: currentProject.visualBible?.productMotif,
                          talentOutfit: currentProject.visualBible?.talentOutfit,
                          roomLocation: currentProject.visualBible?.roomLocation,
                          consistencyLockEnabled: currentProject.consistencyLockEnabled !== false,
                          targetVideoGenerator: currentProject.targetVideoGenerator || 'google_flow',
                          aiTextOverlayMode: currentProject.aiTextOverlayMode || 'capcut_separate',
                        });
                        setIsAIGeneratorOpen(true);
                      }}
                      className="text-[11px] font-semibold text-purple-300 hover:text-white px-2.5 py-1 rounded-lg bg-purple-950/80 border border-purple-700/60 hover:bg-purple-900 transition-colors"
                    >
                      Generate Ulang AI
                    </button>
                  </div>
                </div>

                {/* Active Multi-Image References Gallery with Role Selector */}
                {((currentProject.referenceImages && currentProject.referenceImages.length > 0) ||
                  currentProject.referenceImage) && (
                  <div className="flex items-center gap-2 flex-wrap pt-2 border-t border-purple-900/30">
                    <span className="text-[10px] font-bold text-cyan-300 flex items-center gap-1">
                      <ImageIcon className="w-3.5 h-3.5 text-cyan-400" />
                      <span>Referensi Image &amp; Peran:</span>
                    </span>
                    {(currentProject.referenceImages && currentProject.referenceImages.length > 0
                      ? currentProject.referenceImages
                      : currentProject.referenceImage
                      ? [currentProject.referenceImage]
                      : []
                    ).map((src, idx) => {
                      const activeRole: ReferenceRole =
                        currentProject.referenceRoles?.[idx] || (idx === 0 ? 'product' : 'detail');
                      return (
                        <div
                          key={idx}
                          className="relative group flex items-center gap-1.5 bg-[#091220] border border-cyan-800/60 rounded-lg px-2 py-1"
                        >
                          <img
                            src={src}
                            alt={`Ref ${idx + 1}`}
                            className="w-6 h-6 rounded object-cover border border-cyan-600/50"
                          />
                          <span className="text-[10px] font-mono font-bold text-cyan-200">
                            #{idx + 1}
                          </span>
                          <select
                            value={activeRole}
                            onChange={(e) => handleWorkspaceRoleChange(idx, e.target.value as ReferenceRole)}
                            aria-label={`Peran referensi ${idx + 1}`}
                            className="bg-[#0d192d] border border-cyan-800/60 rounded px-1 py-0.5 text-[10px] font-semibold text-cyan-200 outline-none cursor-pointer"
                          >
                            {REFERENCE_ROLE_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.shortLabel}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => handleWorkspaceRemoveReference(idx)}
                            className="text-slate-400 hover:text-red-400 transition-colors ml-0.5"
                            title="Hapus foto referensi ini"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Collapsible Visual Continuity Bible (Kunci DNA Visual Produk & Talent) */}
                {currentProject.visualBible && (
                  <div className="pt-2 border-t border-purple-900/30 space-y-2">
                    {currentProject.generationSource === 'smart-template' &&
                      (() => {
                        const fallbackNotice = classifyVisionFallbackReason({
                          apiKeyPresent: currentProject.apiKeyPresent,
                          configuredKeyCount: currentProject.configuredKeyCount,
                          errorCode: currentProject.generationErrorCode,
                          errorReason: currentProject.generationSourceReason,
                        });
                        return (
                          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5 rounded-xl bg-amber-950/40 border border-amber-700/50 px-3 py-2.5 text-[11px] text-amber-100">
                            <div className="flex items-start gap-2">
                              <AlertCircle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                              <div className="space-y-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-bold text-amber-300">
                                    Template Lokal Aktif
                                  </span>
                                  <span className="text-[10px] font-mono bg-amber-900/60 border border-amber-600/40 text-amber-200 px-1.5 py-0.2 rounded">
                                    {fallbackNotice.badge}
                                  </span>
                                </div>
                                <p className="text-amber-100/95 leading-relaxed">
                                  {fallbackNotice.headline}
                                </p>
                                <p className="text-[10px] text-amber-200/80">
                                  {fallbackNotice.detail} {fallbackNotice.actionHint}
                                </p>
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0 self-end sm:self-center flex-wrap">
                              <button
                                type="button"
                                onClick={() => setIsVisualBibleOpen(true)}
                                className="text-[10px] font-semibold text-amber-200 hover:text-white bg-amber-900/50 hover:bg-amber-800/70 border border-amber-600/50 px-2 py-1 rounded-lg transition-colors cursor-pointer"
                              >
                                Isi Visual Bible
                              </button>
                              <button
                                type="button"
                                disabled={isGeneratingAI}
                                onClick={handleRetryCurrentProjectAI}
                                className="text-[10px] font-bold text-white bg-purple-700 hover:bg-purple-600 disabled:opacity-50 border border-purple-500/60 px-2.5 py-1 rounded-lg transition-colors cursor-pointer"
                              >
                                {isGeneratingAI ? 'Mencoba AI...' : 'Coba Ulang AI'}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  const existingRefs =
                                    currentProject.referenceImages && currentProject.referenceImages.length > 0
                                      ? currentProject.referenceImages
                                      : currentProject.referenceImage
                                      ? [currentProject.referenceImage]
                                      : [];
                                  setAiGeneratorInitialInput(
                                    currentProject.productUrl || currentProject.productName || ''
                                  );
                                  setAiGeneratorInitialProject({
                                    productName: currentProject.productName,
                                    brandName: currentProject.brandName,
                                    productUrl: currentProject.productUrl,
                                    referenceImage: existingRefs[0],
                                    referenceImages: existingRefs.length > 0 ? existingRefs : undefined,
                                    referenceRoles: currentProject.referenceRoles,
                                    productDescription: currentProject.productDescription,
                                    keySellingPoints: currentProject.keySellingPoints,
                                    targetAudience: currentProject.targetAudience,
                                    exactLabelText: currentProject.visualBible?.exactLabelText,
                                    packagingColors: currentProject.visualBible?.packagingColors,
                                    productShapeMaterial: currentProject.visualBible?.productShapeMaterial,
                                    productMotif: currentProject.visualBible?.productMotif,
                                    talentOutfit: currentProject.visualBible?.talentOutfit,
                                    roomLocation: currentProject.visualBible?.roomLocation,
                                    consistencyLockEnabled: currentProject.consistencyLockEnabled !== false,
                                    targetVideoGenerator: currentProject.targetVideoGenerator || 'google_flow',
                                    aiTextOverlayMode: currentProject.aiTextOverlayMode || 'capcut_separate',
                                  });
                                  setIsAIGeneratorOpen(true);
                                }}
                                className="text-[10px] font-semibold text-purple-200 hover:text-white bg-purple-950/60 hover:bg-purple-900/70 border border-purple-700/50 px-2 py-1 rounded-lg transition-colors cursor-pointer"
                              >
                                Edit Brief
                              </button>
                            </div>
                          </div>
                        );
                      })()}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-[#091220] border border-indigo-800/50 rounded-xl px-3 py-2">
                      <button
                        type="button"
                        onClick={() => setIsVisualBibleOpen(!isVisualBibleOpen)}
                        className="flex-1 flex items-center justify-between text-left hover:text-white transition-colors cursor-pointer"
                      >
                        <div className="flex items-center gap-2 flex-wrap">
                          <Lock className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                          <span className="text-[11px] font-bold text-indigo-200">
                            Visual Continuity Bible &amp; Consistency Lock
                          </span>
                          <span className="text-[10px] font-mono text-cyan-300 bg-cyan-950/70 border border-cyan-800/50 px-2 py-0.5 rounded">
                            Label: {currentProject.visualBible.exactLabelText}
                          </span>
                        </div>
                        {isVisualBibleOpen ? (
                          <ChevronUp className="w-3.5 h-3.5 text-indigo-300 shrink-0 ml-2" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5 text-indigo-300 shrink-0 ml-2" />
                        )}
                      </button>

                      <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                        <button
                          type="button"
                          onClick={() => {
                            const nextVal = currentProject.consistencyLockEnabled === false;
                            updateCurrentProject((p) => ({
                              ...p,
                              consistencyLockEnabled: nextVal,
                            }));
                            showToast(
                              nextVal
                                ? '🔒 Strict Consistency Lock diaktifkan (prompt video terkunci stabil).'
                                : '✨ Mode UGC Fast-Cut Bebas aktif.'
                            );
                          }}
                          className={`text-[10px] font-bold px-2 py-1 rounded-lg border transition-colors cursor-pointer flex items-center gap-1 ${
                            currentProject.consistencyLockEnabled !== false
                              ? 'bg-emerald-950/80 text-emerald-300 border-emerald-600/60 hover:bg-emerald-900/70'
                              : 'bg-cyan-950/70 text-cyan-300 border-cyan-700/60 hover:text-white'
                          }`}
                          title="Toggle Strict Consistency Lock (ON = produk/talent/ruangan terkunci ketat, OFF = fast-cut bebas)"
                        >
                          <Lock className="w-2.5 h-2.5" />
                          <span>
                            Strict Lock: {currentProject.consistencyLockEnabled !== false ? 'ON' : 'OFF (Bebas)'}
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={async () => {
                            const lockText = buildConsistencyLockBlock({
                              productName: currentProject.productName,
                              brandName: currentProject.brandName,
                              persona: currentProject.persona,
                              visualBible: currentProject.visualBible,
                            });
                            const ok = await copyToClipboard(lockText);
                            if (ok) {
                              showToast('🔒 Master Consistency Lock tersalin! Tempel di awal prompt video AI.');
                            }
                          }}
                          className="text-[10px] font-bold px-2 py-1 rounded-lg bg-indigo-950/80 hover:bg-indigo-900 text-indigo-200 border border-indigo-700/60 transition-colors cursor-pointer flex items-center gap-1"
                          title="Salin instruksi Master Consistency Lock lengkap (Bahasa Indonesia)"
                        >
                          <Copy className="w-2.5 h-2.5 text-indigo-300" />
                          <span>Salin Master Consistency Lock</span>
                        </button>
                      </div>
                    </div>

                    {isVisualBibleOpen && (
                      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2 bg-[#080e1a] border border-indigo-900/40 rounded-xl p-2.5">
                        <div>
                          <label className="block text-[9px] font-bold text-indigo-300 uppercase mb-0.5">
                            Teks Label Persis (Anti-Typo AI)
                          </label>
                          <input
                            type="text"
                            value={currentProject.visualBible.exactLabelText}
                            onChange={(e) => handleUpdateVisualBible('exactLabelText', e.target.value)}
                            className="w-full bg-[#0d1525] border border-indigo-900/50 focus:border-indigo-400 rounded-lg px-2 py-1 text-[11px] text-white outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-[9px] font-bold text-emerald-300 uppercase mb-0.5">
                            Motif Produk Terkunci (Anti-Geser/Hilang)
                          </label>
                          <input
                            type="text"
                            value={currentProject.visualBible.productMotif || ''}
                            onChange={(e) => handleUpdateVisualBible('productMotif', e.target.value)}
                            placeholder="Contoh: kelinci putih bermata tertutup, pipi pink, kaki kuning, tanpa hati"
                            className="w-full bg-[#0d1525] border border-emerald-900/50 focus:border-emerald-400 rounded-lg px-2 py-1 text-[11px] text-white placeholder-slate-600 outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-[9px] font-bold text-indigo-300 uppercase mb-0.5">
                            Warna Produk / Kemasan Persis
                          </label>
                          <input
                            type="text"
                            value={currentProject.visualBible.packagingColors}
                            onChange={(e) => handleUpdateVisualBible('packagingColors', e.target.value)}
                            className="w-full bg-[#0d1525] border border-indigo-900/50 focus:border-indigo-400 rounded-lg px-2 py-1 text-[11px] text-white outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-[9px] font-bold text-indigo-300 uppercase mb-0.5">
                            Bentuk, Jahitan &amp; Material
                          </label>
                          <input
                            type="text"
                            value={currentProject.visualBible.productShapeMaterial}
                            onChange={(e) => handleUpdateVisualBible('productShapeMaterial', e.target.value)}
                            className="w-full bg-[#0d1525] border border-indigo-900/50 focus:border-indigo-400 rounded-lg px-2 py-1 text-[11px] text-white outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-[9px] font-bold text-indigo-300 uppercase mb-0.5">
                            Konsistensi Talent / Wajah / Tangan
                          </label>
                          <input
                            type="text"
                            value={currentProject.visualBible.talentAppearance}
                            onChange={(e) => handleUpdateVisualBible('talentAppearance', e.target.value)}
                            className="w-full bg-[#0d1525] border border-indigo-900/50 focus:border-indigo-400 rounded-lg px-2 py-1 text-[11px] text-white outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-[9px] font-bold text-emerald-300 uppercase mb-0.5">
                            Outfit Talent Terkunci (Semua Klip)
                          </label>
                          <input
                            type="text"
                            value={currentProject.visualBible.talentOutfit || ''}
                            onChange={(e) => handleUpdateVisualBible('talentOutfit', e.target.value)}
                            placeholder="Contoh: kaos putih polos, kerudung pashmina cream"
                            className="w-full bg-[#0d1525] border border-emerald-900/50 focus:border-emerald-400 rounded-lg px-2 py-1 text-[11px] text-white placeholder-slate-600 outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-[9px] font-bold text-emerald-300 uppercase mb-0.5">
                            Lokasi Ruangan Terkunci (Latar &amp; Benda)
                          </label>
                          <input
                            type="text"
                            value={currentProject.visualBible.roomLocation || ''}
                            onChange={(e) => handleUpdateVisualBible('roomLocation', e.target.value)}
                            placeholder="Contoh: kamar tidur bernuansa cream, tirai kiri, rak putih di belakang"
                            className="w-full bg-[#0d1525] border border-emerald-900/50 focus:border-emerald-400 rounded-lg px-2 py-1 text-[11px] text-white placeholder-slate-600 outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-[9px] font-bold text-indigo-300 uppercase mb-0.5">
                            Pencahayaan Natural Konsisten
                          </label>
                          <input
                            type="text"
                            value={currentProject.visualBible.environmentLighting}
                            onChange={(e) => handleUpdateVisualBible('environmentLighting', e.target.value)}
                            className="w-full bg-[#0d1525] border border-indigo-900/50 focus:border-indigo-400 rounded-lg px-2 py-1 text-[11px] text-white outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-[9px] font-bold text-rose-300 uppercase mb-0.5">
                            Negative Prompt Global
                          </label>
                          <input
                            type="text"
                            value={currentProject.visualBible.negativePromptGlobal}
                            onChange={(e) => handleUpdateVisualBible('negativePromptGlobal', e.target.value)}
                            className="w-full bg-[#0d1525] border border-rose-900/50 focus:border-rose-400 rounded-lg px-2 py-1 text-[11px] text-rose-200 font-mono outline-none"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Collapsible AI Adaptive Creative Direction */}
                {currentProject.creativeDirection && (
                  <div className="pt-2 border-t border-purple-900/30 space-y-2">
                    <button
                      type="button"
                      onClick={() => setIsCreativeDirectionOpen(!isCreativeDirectionOpen)}
                      className="w-full flex items-center justify-between text-left bg-[#091220] hover:bg-[#0d192c] border border-purple-800/40 rounded-xl px-3 py-2 transition-colors cursor-pointer"
                    >
                      <div className="flex items-center gap-2 flex-wrap">
                        <Compass className="w-3.5 h-3.5 text-purple-400 shrink-0" />
                        <span className="text-[11px] font-bold text-purple-200">
                          Arahan Kreatif Adaptif AI
                        </span>
                        <span className="text-[10px] text-slate-300 truncate max-w-md">
                          {currentProject.creativeDirection.visualConcept}
                        </span>
                      </div>
                      {isCreativeDirectionOpen ? (
                        <ChevronUp className="w-3.5 h-3.5 text-purple-300 shrink-0" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5 text-purple-300 shrink-0" />
                      )}
                    </button>

                    {isCreativeDirectionOpen && (
                      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5 bg-[#080e1a] border border-purple-900/30 rounded-xl p-3 text-[11px]">
                        <div>
                          <div className="text-[10px] font-bold text-purple-300 uppercase mb-0.5">Analisis Kebutuhan</div>
                          <p className="text-slate-300 leading-relaxed">{currentProject.creativeDirection.contentNeedsAnalysis}</p>
                        </div>
                        <div>
                          <div className="text-[10px] font-bold text-purple-300 uppercase mb-0.5">Alur Storytelling</div>
                          <p className="text-slate-300 leading-relaxed">{currentProject.creativeDirection.storytellingArc}</p>
                        </div>
                        <div>
                          <div className="text-[10px] font-bold text-purple-300 uppercase mb-0.5">Gaya Visual &amp; Pacing</div>
                          <p className="text-slate-300 leading-relaxed">{currentProject.creativeDirection.visualStyle} — {currentProject.creativeDirection.pacingStrategy}</p>
                        </div>
                        <div>
                          <div className="text-[10px] font-bold text-purple-300 uppercase mb-0.5">Strategi CTA</div>
                          <p className="text-slate-300 leading-relaxed">{currentProject.creativeDirection.ctaStrategy}</p>
                        </div>
                        <div className="md:col-span-2">
                          <div className="text-[10px] font-bold text-purple-300 uppercase mb-0.5">
                            Rasional Struktur ({currentProject.creativeDirection.recommendedSceneCount} Adegan • {currentProject.creativeDirection.recommendedDuration}s)
                          </div>
                          <p className="text-slate-300 leading-relaxed">{currentProject.creativeDirection.rationale}</p>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* VIEW MODE 1: Interactive Scene Cards Editor */}
            {viewMode === 'cards' && (
              <>
                {/* Collapsible Auto Caption & Hashtags Bar */}
                <div className="bg-[#0e1320] border border-[#1c273e] rounded-2xl overflow-hidden shadow-md">
                  <div
                    onClick={() => setIsCaptionOpen(!isCaptionOpen)}
                    className="p-3.5 flex items-center justify-between cursor-pointer hover:bg-[#121929] transition-colors"
                  >
                    <div className="flex items-center gap-2.5">
                      <div className="w-6 h-6 rounded-lg bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-amber-300 shrink-0">
                        <Sparkles className="w-3.5 h-3.5" />
                      </div>
                      <span className="text-xs font-bold text-white uppercase tracking-wider">
                        Auto Caption &amp; Hashtags {currentProject.targetPlatform || 'Video'} (Maksimal 150 Karakter)
                      </span>
                      <span
                        className={`text-[10px] font-bold font-mono px-2 py-0.5 rounded-full border ${
                          (currentProject.caption || '').length <= 150
                            ? 'bg-emerald-950/80 text-emerald-300 border-emerald-700/50'
                            : 'bg-red-950/80 text-red-300 border-red-700/50'
                        }`}
                      >
                        {(currentProject.caption || '').length} / 150
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleCopyCaption();
                        }}
                        className="flex items-center gap-1 text-[11px] font-bold px-2.5 py-1 rounded-lg bg-purple-950/80 hover:bg-purple-900 text-purple-200 border border-purple-700/50 transition-colors"
                      >
                        {copiedCaption ? (
                          <>
                            <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                            <span>Tersalin!</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            <span>Salin Caption</span>
                          </>
                        )}
                      </button>

                      {isCaptionOpen ? (
                        <ChevronUp className="w-4 h-4 text-slate-400" />
                      ) : (
                        <ChevronDown className="w-4 h-4 text-slate-400" />
                      )}
                    </div>
                  </div>

                  {isCaptionOpen && (
                    <div className="p-3.5 pt-0 space-y-2.5 border-t border-[#1a2336] bg-[#0b0f1a]">
                      <textarea
                        rows={2}
                        value={currentProject.caption || ''}
                        onChange={(e) => updateCurrentProject((p) => ({ ...p, caption: e.target.value }))}
                        placeholder="Ketik caption video dan hashtags di sini..."
                        className="w-full bg-[#080c15] border border-[#1d273e] focus:border-purple-500 rounded-xl p-2.5 text-xs text-slate-100 placeholder-slate-500 outline-none leading-relaxed transition-all resize-y"
                      />
                      <div className="flex items-center justify-between text-[11px] text-slate-400">
                        <button
                          type="button"
                          onClick={handleGenerateNewCaption}
                          disabled={isGeneratingCaption}
                          className="text-purple-400 hover:text-purple-300 font-semibold flex items-center gap-1 transition-colors disabled:opacity-50 cursor-pointer"
                        >
                          <Sparkles className={`w-3 h-3 ${isGeneratingCaption ? 'animate-spin' : ''}`} />
                          <span>{isGeneratingCaption ? 'Membuat Caption...' : 'AI Buat Caption & Hashtag Baru'}</span>
                        </button>
                        <span className={(currentProject.caption || '').length > 150 ? 'text-red-400 font-bold' : 'text-emerald-400'}>
                          {(currentProject.caption || '').length <= 150 ? '✅ Sesuai batas posting' : '⚠️ Melebihi 150 karakter'}
                        </span>
                      </div>

                      {/* Quick-Toggle Popular Hashtags (Shopee & Viral) */}
                      <div className="pt-1 space-y-1 border-t border-[#151e32]">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="text-[10px] font-bold text-orange-300 uppercase tracking-wider">
                            Hashtag Populer Shopee &amp; Viral (Klik Tambah/Hapus):
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {Array.from(
                            new Set([...POPULAR_SHOPEE_HASHTAGS, ...captionHashtags])
                          ).map((tag) => {
                            const normalizedTag = tag.startsWith('#') ? tag : `#${tag}`;
                            const isUsed = new RegExp(
                              `(^|\\s)${normalizedTag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\s|$)`,
                              'i'
                            ).test(currentProject.caption || '');
                            return (
                              <button
                                key={normalizedTag}
                                type="button"
                                onClick={() =>
                                  updateCurrentProject((p) => ({
                                    ...p,
                                    caption: toggleHashtagInCaption(p.caption || '', normalizedTag, 150),
                                  }))
                                }
                                className={`text-[10px] font-mono px-2 py-0.5 rounded border transition-all cursor-pointer ${
                                  isUsed
                                    ? 'bg-orange-500/20 text-orange-200 border-orange-400/70 font-bold'
                                    : 'bg-[#080c15] text-sky-300 border-[#21304d] hover:border-orange-400/60 hover:text-orange-200'
                                }`}
                              >
                                {isUsed ? `✓ ${normalizedTag}` : `+ ${normalizedTag}`}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {captionVariations.length > 1 && (
                        <div className="pt-1 space-y-1.5 border-t border-[#151e32]">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <span className="text-[10px] font-bold text-amber-300 uppercase tracking-wider">
                              Pilih Angle Viral Lain ({captionVariations.length} Variasi):
                            </span>
                          </div>
                          <div className="grid grid-cols-1 md:grid-cols-3 gap-1.5">
                            {captionVariations.map((variant, idx) => (
                              <button
                                key={idx}
                                type="button"
                                onClick={() => updateCurrentProject((p) => ({ ...p, caption: variant }))}
                                className={`text-left p-2 rounded-xl border text-[11px] transition-all cursor-pointer ${
                                  currentProject.caption === variant
                                    ? 'bg-purple-950/70 border-purple-500 text-white'
                                    : 'bg-[#080c15] border-[#1d273e] text-slate-300 hover:border-purple-600/60'
                                }`}
                              >
                                <div className="flex items-center justify-between text-[10px] mb-0.5">
                                  <span className="font-bold text-amber-300">Angle {idx + 1}</span>
                                  <span className="font-mono text-slate-400">{variant.length}/150</span>
                                </div>
                                <p className="line-clamp-2 leading-snug">{variant}</p>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Scene Reorder Hint Bar + AI Refinement & Continuity Audit */}
                {currentProject.scenes.length > 0 && (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400 px-1">
                      {currentProject.scenes.length > 1 ? (
                        <span className="flex items-center gap-1.5">
                          <GripVertical className="w-3.5 h-3.5 text-purple-400 shrink-0" />
                          <span>Seret ikon pegangan di pojok kiri atas kartu untuk mengatur ulang urutan adegan</span>
                        </span>
                      ) : (
                        <span className="text-slate-500">1 adegan aktif</span>
                      )}
                      <div className="flex items-center flex-wrap gap-2 ml-auto">
                        {previousProjectSnapshot && (
                          <button
                            type="button"
                            onClick={handleUndoRefinement}
                            className="flex items-center gap-1.5 text-[11px] font-bold bg-[#141b2c] hover:bg-[#1e2840] text-amber-300 border border-amber-500/40 px-3 py-1.5 rounded-xl transition-all cursor-pointer"
                            title="Kembalikan storyboard ke versi sebelum AI Refinement terakhir"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>Undo Refinement</span>
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => {
                            setIsRefineOpen((prev) => !prev);
                            setRefineError(null);
                          }}
                          className={`flex items-center gap-1.5 text-[11px] font-bold px-3 py-1.5 rounded-xl border transition-all active:scale-95 cursor-pointer ${
                            isRefineOpen
                              ? 'bg-purple-600 text-white border-purple-400 shadow-md'
                              : 'bg-purple-950/80 hover:bg-purple-900/80 text-purple-200 border-purple-500/50'
                          }`}
                          title="Sempurnakan keseluruhan storyboard dengan AI tanpa mengubah identitas produk & referensi visual"
                        >
                          <Wand2 className="w-3.5 h-3.5" />
                          <span>AI Refinement</span>
                        </button>

                        <button
                          type="button"
                          onClick={handleAuditContinuity}
                          disabled={isAuditingContinuity}
                          className="flex items-center gap-1.5 text-[11px] font-bold bg-indigo-950/80 hover:bg-indigo-900/80 text-indigo-200 border border-indigo-500/40 px-3 py-1.5 rounded-xl transition-all active:scale-95 disabled:opacity-60 cursor-pointer"
                          title="Audit & selaraskan variasi kamera, transisi pose (Start → End), dan pengunci Visual Bible di seluruh adegan"
                        >
                          {isAuditingContinuity ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-300" />
                          ) : (
                            <Link2 className="w-3.5 h-3.5 text-indigo-400" />
                          )}
                          <span>
                            {isAuditingContinuity
                              ? 'Menyelaraskan Kontinuitas...'
                              : 'Selaraskan Kontinuitas Semua Adegan'}
                          </span>
                        </button>
                        <span className="font-mono tabular-nums text-slate-500 hidden sm:inline">
                          {currentProject.scenes.length} adegan
                        </span>
                      </div>
                    </div>

                    {/* AI Refinement Workspace Drawer */}
                    {isRefineOpen && (
                      <div className="bg-[#0e1422] border border-purple-500/50 rounded-2xl p-4 space-y-3 shadow-xl">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#1c273e] pb-2.5">
                          <div>
                            <h3 className="text-xs font-bold text-white flex items-center gap-1.5">
                              <Wand2 className="w-4 h-4 text-purple-400" />
                              <span>AI Refinement — Penyempurnaan Cerdas Storyboard</span>
                            </h3>
                            <p className="text-[11px] text-slate-400 mt-0.5">
                              Identitas produk ({currentProject.productName || 'Produk'}) dan maksud semua foto referensi visual dikunci otomatis selama penyempurnaan.
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setIsRefineOpen(false)}
                            className="self-end sm:self-auto text-slate-400 hover:text-white p-1 rounded-lg hover:bg-[#1a2338]"
                            aria-label="Tutup panel AI Refinement"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>

                        {/* Focus Tabs */}
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {(
                            [
                              { id: 'all', label: 'Menyeluruh' },
                              { id: 'hook_story', label: 'Hook & Storytelling' },
                              { id: 'visual_camera', label: 'Visual, Komposisi & Angle' },
                              { id: 'vo_cta', label: 'VO & CTA Natural' },
                              { id: 'pacing_duration', label: 'Pacing & Jumlah Adegan' },
                              { id: 'prompts', label: 'Prompt Video AI' },
                            ] as const
                          ).map((tab) => (
                            <button
                              key={tab.id}
                              type="button"
                              onClick={() => setRefinementFocus(tab.id)}
                              className={`text-[11px] font-semibold px-2.5 py-1 rounded-lg border transition-all cursor-pointer ${
                                refinementFocus === tab.id
                                  ? 'bg-purple-600 text-white border-purple-400'
                                  : 'bg-[#141b2b] text-slate-400 border-[#23304d] hover:text-slate-200'
                              }`}
                            >
                              {tab.label}
                            </button>
                          ))}
                        </div>

                        {/* Quick Prompt Suggestions */}
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-[10px] font-semibold text-slate-400">Ide Cepat:</span>
                          {[
                            'Pertajam hook Adegan 1 agar lebih emosional dan bikin penasaran',
                            'Buat dialog VO terasa seperti curhat sahabat, bukan iklan kaku',
                            'Perkaya komposisi kamera, transisi antar adegan, dan detail tekstur produk',
                            'Padatkan ritme jadi lebih cepat dan punchy tanpa memotong inti pesan',
                          ].map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => setRefinementInstruction(preset)}
                              className="text-[10px] text-purple-200 bg-purple-950/50 hover:bg-purple-900/60 border border-purple-700/40 px-2 py-1 rounded-lg transition-colors cursor-pointer text-left"
                            >
                              {preset}
                            </button>
                          ))}
                        </div>

                        {/* Instruction Input + Submit */}
                        <div className="flex flex-col sm:flex-row gap-2">
                          <textarea
                            rows={2}
                            value={refinementInstruction}
                            onChange={(e) => {
                              setRefinementInstruction(e.target.value);
                              if (refineError) setRefineError(null);
                            }}
                            placeholder="Tuliskan arahan penyempurnaan... (Misal: Ubah alur jadi lebih storytime hangat, pertegas detail kemasan di adegan tengah, perkuat CTA akhir)"
                            className="flex-1 bg-[#090d17] border border-[#23304d] focus:border-purple-500 rounded-xl px-3 py-2 text-xs text-slate-100 placeholder-slate-500 outline-none resize-y"
                          />
                          <button
                            type="button"
                            disabled={isRefining || !refinementInstruction.trim()}
                            onClick={() => void handleRefineStoryboard()}
                            className="sm:w-48 shrink-0 flex items-center justify-center gap-2 bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white text-xs font-bold px-4 py-2.5 rounded-xl shadow-md transition-all disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                          >
                            {isRefining ? (
                              <>
                                <Loader2 className="w-4 h-4 animate-spin" />
                                <span>Menyempurnakan...</span>
                              </>
                            ) : (
                              <>
                                <Sparkles className="w-4 h-4" />
                                <span>Sempurnakan AI</span>
                              </>
                            )}
                          </button>
                        </div>

                        {refineError && (
                          <div className="flex items-center gap-2 p-2.5 rounded-xl bg-rose-950/60 border border-rose-600/40 text-xs text-rose-200">
                            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                            <span>{refineError}</span>
                          </div>
                        )}

                        {currentProject.lastRefinementSummary && !refineError && (
                          <div className="flex items-center gap-2 p-2.5 rounded-xl bg-emerald-950/40 border border-emerald-700/40 text-[11px] text-emerald-200">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                            <span>Terakhir disempurnakan: {currentProject.lastRefinementSummary}</span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* List of Sortable Scene Cards (dnd-kit) */}
                <DndContext
                  id="scene-cards-dnd-context"
                  sensors={sceneSensors}
                  collisionDetection={closestCenter}
                  onDragStart={handleSceneDragStart}
                  onDragEnd={handleSceneDragEnd}
                  onDragCancel={handleSceneDragCancel}
                >
                  <SortableContext
                    items={currentProject.scenes.map((s) => s.id)}
                    strategy={verticalListSortingStrategy}
                  >
                    <div className="space-y-4">
                      {currentProject.scenes.map((scene, index) => (
                        <SortableSceneCard
                          key={scene.id}
                          scene={scene}
                          index={index}
                          totalScenes={currentProject.scenes.length}
                          productName={currentProject.productName}
                          targetPlatform={currentProject.targetPlatform}
                          referenceImages={
                            currentProject.referenceImages && currentProject.referenceImages.length > 0
                              ? currentProject.referenceImages
                              : currentProject.referenceImage
                              ? [currentProject.referenceImage]
                              : []
                          }
                          referenceRoles={currentProject.referenceRoles}
                          visualBible={currentProject.visualBible}
                          consistencyLockEnabled={currentProject.consistencyLockEnabled !== false}
                          targetVideoGenerator={currentProject.targetVideoGenerator || 'google_flow'}
                          aiTextOverlayMode={currentProject.aiTextOverlayMode || 'capcut_separate'}
                          onUpdate={handleUpdateScene}
                          onDelete={() => handleDeleteScene(scene.id)}
                          onDuplicate={() => handleDuplicateScene(scene)}
                          onMoveUp={() => handleMoveScene(index, 'up')}
                          onMoveDown={() => handleMoveScene(index, 'down')}
                          onEnhanceAI={handleEnhanceScene}
                          isEnhancing={enhancingSceneId === scene.id}
                          onOpenHooksModal={() => setIsHooksModalOpen(true)}
                          hookVariants={index === 0 ? currentProject.hookVariants : undefined}
                          activeHookIndex={activeHookIndex}
                          onSelectHookVariant={handleSelectHookVariant}
                          onAddHookVariant={handleAddHookVariant}
                          onDeleteHookVariant={index === 0 ? handleDeleteHookVariant : undefined}
                        />
                      ))}
                    </div>
                  </SortableContext>

                  <DragOverlay adjustScale={false}>
                    {activeDragSceneId ? (() => {
                      const dragIdx = currentProject.scenes.findIndex((s) => s.id === activeDragSceneId);
                      const dragScene = dragIdx >= 0 ? currentProject.scenes[dragIdx] : null;
                      if (!dragScene) return null;
                      return (
                        <div className="bg-[#131a2d] border-2 border-purple-500 rounded-2xl p-4 shadow-2xl shadow-purple-950/70 cursor-grabbing space-y-2">
                          <div className="flex items-center justify-between gap-3">
                            <div className="flex items-center gap-2 min-w-0">
                              <GripVertical className="w-4 h-4 text-purple-300 shrink-0" />
                              <span className="bg-gradient-to-r from-purple-700 to-indigo-700 text-white text-xs font-black px-2.5 py-0.5 rounded-lg uppercase tracking-wider tabular-nums shrink-0">
                                ADEGAN {dragIdx + 1}
                              </span>
                              {dragScene.cameraAngle && (
                                <span className="text-xs font-semibold text-purple-200 truncate">
                                  {dragScene.cameraAngle}
                                </span>
                              )}
                            </div>
                            <span className="flex items-center gap-1 font-mono font-bold text-xs text-emerald-400 tabular-nums shrink-0">
                              <Clock className="w-3 h-3" />
                              <span>{dragScene.duration}s</span>
                            </span>
                          </div>
                          {dragScene.popupText && (
                            <div className="text-xs font-bold text-sky-300 truncate">
                              {dragScene.popupText}
                            </div>
                          )}
                          <p className="text-xs text-slate-300 line-clamp-2">
                            {dragScene.visualAction || dragScene.dialogVO || 'Memindahkan posisi adegan...'}
                          </p>
                        </div>
                      );
                    })() : null}
                  </DragOverlay>
                </DndContext>

                {/* Bottom Add Scene Action Bar */}
                <div className="flex items-center justify-center pt-2">
                  <button
                    onClick={handleAddScene}
                    className="flex items-center gap-2 bg-[#121929] hover:bg-[#1a233a] text-purple-300 hover:text-white border border-[#222f4c] hover:border-purple-500/50 py-3 px-6 rounded-2xl text-xs font-bold shadow-md transition-all active:scale-98"
                  >
                    <Plus className="w-4 h-4 text-purple-400" />
                    <span>Tambah Adegan Baru ({currentProject.scenes.length + 1})</span>
                  </button>
                </div>
              </>
            )}

            {/* VIEW MODE 2: Comprehensive Table Script Breakdown */}
            {viewMode === 'table' && (
              <ScriptTableView
                scenes={currentProject.scenes}
                title={currentProject.title}
                categoryName={activeCategory.name}
                caption={currentProject.caption}
                onReorderScenes={handleReorderScenes}
              />
            )}

            {/* VIEW MODE 3: Motion Control & Choreography Studio */}
            {viewMode === 'motion_control' && (
              <MotionControlPanel
                scenes={currentProject.scenes}
                projectTitle={currentProject.title}
                productName={currentProject.productName}
                persona={currentProject.persona}
                referenceImages={
                  currentProject.referenceImages && currentProject.referenceImages.length > 0
                    ? currentProject.referenceImages
                    : currentProject.referenceImage
                    ? [currentProject.referenceImage]
                    : []
                }
                referenceRoles={currentProject.referenceRoles}
                visualBible={currentProject.visualBible}
                characterReferenceImage={currentProject.characterReferenceImage}
                characterReferenceName={currentProject.characterReferenceName}
                onChangeCharacterReference={(img, name) =>
                  updateCurrentProject((p) => ({
                    ...p,
                    characterReferenceImage: img || undefined,
                    characterReferenceName: name || undefined,
                  }))
                }
                onUpdateScene={handleUpdateScene}
                onBatchUpdateScenes={(updater) => {
                  updateCurrentProject((p) => ({
                    ...p,
                    scenes: updater(p.scenes),
                  }));
                }}
                onNotify={showToast}
              />
            )}

            {/* VIEW MODE 3B: TikTok Dance Storyboard Generator Studio */}
            {viewMode === 'tiktok_dance' && (
              <TikTokDanceStudio
                currentProjectTitle={currentProject.title}
                currentProductName={currentProject.productName}
                currentBrandName={currentProject.brandName}
                currentKeySellingPoints={currentProject.keySellingPoints}
                currentPersona={currentProject.persona}
                currentPlatform={currentProject.targetPlatform}
                referenceImages={
                  currentProject.referenceImages && currentProject.referenceImages.length > 0
                    ? currentProject.referenceImages
                    : currentProject.referenceImage
                    ? [currentProject.referenceImage]
                    : []
                }
                referenceRoles={currentProject.referenceRoles}
                visualBible={currentProject.visualBible}
                onCreateProjectFromDance={handleCreateProjectFromDance}
                onApplyToCurrentProject={handleApplyDanceToCurrentProject}
                onNotify={showToast}
              />
            )}

            {/* VIEW MODE 4: Kalkulator Rate Card & Penawaran Jasa */}
            {viewMode === 'rate_card' && (
              <RateCardCalculator
                projectTitle={currentProject.title}
                productName={currentProject.productName}
                categoryName={activeCategory.name}
              />
            )}

            {/* VIEW MODE 5: MetaCleaner Pro - FFmpeg.wasm Remux & SEI Stripper */}
            {viewMode === 'meta_cleaner' && <MetaCleanerPro />}

          </div>
        </main>
      </div>

      {/* Floating Toast Notification */}
      {toastMessage && (
        <div className="fixed bottom-6 right-6 z-50 bg-[#101726] border border-purple-500/80 text-white text-xs font-semibold px-4 py-3 rounded-xl shadow-2xl flex items-center gap-2.5 animate-bounce shadow-purple-950/80">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* MODALS */}
      {isAIGeneratorOpen && (
        <AIGeneratorModal
          isOpen={isAIGeneratorOpen}
          onClose={() => {
            setIsAIGeneratorOpen(false);
            setAiGeneratorInitialProject(undefined);
            setSidebarPreferCategory(false);
          }}
          currentCategoryName={activeCategory.name}
          onGenerate={handleGenerateStoryboard}
          isGenerating={isGeneratingAI}
          initialSmartInput={aiGeneratorInitialInput}
          initialProject={aiGeneratorInitialProject}
          preferInitialCategory={sidebarPreferCategory}
        />
      )}

      {isHooksModalOpen && (
        <HookGeneratorModal
          isOpen={isHooksModalOpen}
          onClose={() => setIsHooksModalOpen(false)}
          productName={currentProject.productName || 'Produk'}
          category={activeCategory.name}
          productDescription={currentProject.productDescription || ''}
          keySellingPoints={currentProject.keySellingPoints || ''}
          persona={currentProject.persona || ''}
          tone={currentProject.tone || ''}
          targetPlatform={currentProject.targetPlatform || 'TikTok Shop'}
          referenceImages={
            currentProject.referenceImages && currentProject.referenceImages.length > 0
              ? currentProject.referenceImages
              : currentProject.referenceImage
              ? [currentProject.referenceImage]
              : []
          }
          referenceRoles={currentProject.referenceRoles}
          visualBible={currentProject.visualBible}
          onSelectHook={handleApplyHook}
        />
      )}

      {isTeleprompterOpen && (
        <TeleprompterModal
          isOpen={isTeleprompterOpen}
          onClose={() => setIsTeleprompterOpen(false)}
          title={currentProject.title}
          scenes={currentProject.scenes}
        />
      )}

      {isExportModalOpen && (
        <ExportModal
          isOpen={isExportModalOpen}
          onClose={() => setIsExportModalOpen(false)}
          title={currentProject.title}
          categoryName={activeCategory.name}
          productName={currentProject.productName}
          keySellingPoints={currentProject.keySellingPoints}
          targetPlatform={currentProject.targetPlatform}
          tone={currentProject.tone}
          referenceImage={currentProject.referenceImage}
          referenceImages={
            currentProject.referenceImages && currentProject.referenceImages.length > 0
              ? currentProject.referenceImages
              : currentProject.referenceImage
              ? [currentProject.referenceImage]
              : []
          }
          referenceRoles={currentProject.referenceRoles}
          visualBible={currentProject.visualBible}
          consistencyLockEnabled={currentProject.consistencyLockEnabled !== false}
          caption={currentProject.caption}
          scenes={currentProject.scenes}
          hookVariants={currentProject.hookVariants}
          initialTab={exportModalInitialTab}
          onImportJSON={handleImportJSON}
        />
      )}

      {isProjectsModalOpen && (
        <ProjectManagerModal
          isOpen={isProjectsModalOpen}
          onClose={() => setIsProjectsModalOpen(false)}
          projects={projects}
          currentProjectId={currentProject.id}
          onSelectProject={(id) => {
            setCurrentProjectId(id);
            setActiveHookIndex(0);
            performLocalSave(false, projectsRef.current, id);
          }}
          onCreateNewProject={handleCreateNewProject}
          onDuplicateProject={handleDuplicateProject}
          onDeleteProject={handleDeleteProject}
          onClearAllProjects={handleClearAllProjects}
          onClearOtherProjects={handleClearOtherProjects}
          onReplaceProjects={handleReplaceCleanedProjects}
          deployLogsVersion={deployLogsVersion}
        />
      )}

      {confirmDialog && confirmDialog.isOpen && (
        <div className="fixed inset-0 z-[120] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#0e1525] border border-[#243250] rounded-2xl p-5 shadow-2xl space-y-4">
            <h3 className="text-base font-bold text-white">{confirmDialog.title}</h3>
            <p className="text-xs text-slate-300 leading-relaxed">{confirmDialog.description}</p>
            {confirmDialog.details && confirmDialog.details.length > 0 && (
              <ul className="bg-[#090d18] border border-[#1c273f] rounded-xl p-3 space-y-1 text-[11px] text-slate-400">
                {confirmDialog.details.map((d, idx) => (
                  <li key={idx} className="truncate">• {d}</li>
                ))}
              </ul>
            )}
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={confirmDialog.isProcessing}
                onClick={() => setConfirmDialog(null)}
                className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {confirmDialog.cancelLabel || 'Batal'}
              </button>
              <button
                type="button"
                disabled={confirmDialog.isProcessing}
                onClick={() => void confirmDialog.onConfirm()}
                className={`px-4 py-2 rounded-xl text-white text-xs font-bold cursor-pointer disabled:opacity-50 ${
                  confirmDialog.tone === 'danger'
                    ? 'bg-rose-600 hover:bg-rose-500'
                    : confirmDialog.tone === 'warning'
                    ? 'bg-amber-600 hover:bg-amber-500'
                    : 'bg-purple-600 hover:bg-purple-500'
                }`}
              >
                {confirmDialog.isProcessing ? 'Memproses...' : confirmDialog.confirmLabel || 'Konfirmasi'}
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
