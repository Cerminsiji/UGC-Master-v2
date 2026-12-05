'use client';

import React, { useState, useRef } from 'react';
import { motion } from 'motion/react';
import {
  Music,
  Sparkles,
  Flame,
  Camera,
  Shirt,
  Clock,
  Copy,
  Check,
  PlusCircle,
  ArrowRightCircle,
  Loader2,
  Volume2,
  Zap,
  Users,
  CheckCircle2,
  Layers,
  EyeOff,
  Upload,
  FileVideo,
  X,
  Link2,
  Lock,
} from 'lucide-react';
import type {
  DanceStoryboardResult,
  DanceStoryboardScene,
  ReferenceRole,
  VisualContinuityBible,
} from '@/types';
import { copyToClipboard, postJsonWithRetry } from '@/utils/helpers';
import { POPULAR_SHOPEE_HASHTAGS, toggleHashtagInCaption } from '@/lib/ugc-client-helpers';

interface TikTokDanceStudioProps {
  currentProjectTitle: string;
  currentProductName?: string;
  currentBrandName?: string;
  currentKeySellingPoints?: string;
  currentPersona?: string;
  currentPlatform?: string;
  referenceImages?: string[];
  referenceRoles?: ReferenceRole[];
  visualBible?: VisualContinuityBible;
  onCreateProjectFromDance: (result: DanceStoryboardResult) => void;
  onApplyToCurrentProject: (result: DanceStoryboardResult) => void;
  onNotify?: (msg: string) => void;
}

const DANCE_MODES = [
  {
    id: 'Dance + Soft-Sell Produk',
    label: 'Dance + Soft-Sell Produk',
    desc: 'Koreografi viral sambil memamerkan produk secara visual tanpa teks layar maupun voice over.',
  },
  {
    id: 'Outfit / Fit-Check Transition',
    label: 'Outfit / Fit-Check Transition',
    desc: 'Dance ringan + transisi match-cut ganti gaya/OOTD tepat di beat drop (100% visual).',
  },
  {
    id: 'Pure Viral Dance Trend',
    label: 'Pure Viral Dance Trend',
    desc: 'Fokus 100% koreografi FYP, gerak tubuh & kamera murni untuk duet/stitch tanpa VO.',
  },
];

const BACKGROUND_OPTIONS = [
  'Kamar Tidur Lived-In Pencahayaan Lampu Kamar & Jendela Natural (Anti-AI Look)',
  'Ruang Tamu Minimalis Pencahayaan Siang Natural',
  'Kamar Mandi / Vanity Mirror TikTok Style',
  'Studio Minimalis Modern (White/Grey Clean)',
  'Panggung LED / Concert Stage Club Neon',
  'Kamar Estetik Lampu Sunset & RGB Neon',
  'Kafe / Outdoor Daylight Candid',
];

const TIKTOK_DANCE_PRESETS = [
  {
    name: 'Sexy Hip-Sway & Body Wave Vibe',
    bpm: '95-110 BPM',
    level: 'Sensual & Groovy',
    desc: 'Alunan pinggul lembut (hip-sway), body wave memukau, dan tatapan percaya diri menawan.',
  },
  {
    name: 'Twerk & Bounce Hype Beat',
    bpm: '125-138 BPM',
    level: 'High Energy Body',
    desc: 'Bounce pinggul bertenaga, footwork lincah, dan gerakan tubuh dinamis menonjolkan lekuk tubuh.',
  },
  {
    name: 'Viral TikTok Hand-Sync & Bounce',
    bpm: '105-120 BPM',
    level: 'Pemula Ramah',
    desc: 'Fokus gerakan tangan presisi, finger tutting ringan & bounce bahu di depan kamera.',
  },
  {
    name: 'Jedag-Jedug Beat Drop & Pointing',
    bpm: '130-142 BPM',
    level: 'High Hype',
    desc: 'Pukulan bass cepat, head-nod tegas, crash zoom & transisi match-cut ekspresif.',
  },
  {
    name: 'K-Pop / Pop Chorus Choreography',
    bpm: '118-130 BPM',
    level: 'Enerjik',
    desc: 'Koreo chorus penuh energi dengan koordinasi lengan, footwork & ekspresi stage.',
  },
  {
    name: 'Afrobeats / Groovy Hip-Sway Showcase',
    bpm: '98-112 BPM',
    level: 'Groovy Santai',
    desc: 'Alunan pinggul & langkah kaki santai yang bikin video super replayable.',
  },
  {
    name: 'OOTD Runway Walk & 360° Spin',
    bpm: '110-124 BPM',
    level: 'Fashion Fit',
    desc: 'Jalan percaya diri ke lensa, putaran 360° pamer siluet outfit & hair flip.',
  },
  {
    name: 'Chair / Desk Seated TikTok Dance',
    bpm: '95-115 BPM',
    level: 'Tanpa Berdiri',
    desc: 'Koreo duduk di meja/kursi, cocok untuk review desk setup, skincare, atau unboxing.',
  },
  {
    name: 'Match-Cut Hand-Cover Glow Up',
    bpm: '115-128 BPM',
    level: 'Transisi Viral',
    desc: 'Tangan menutup kamera lalu reveal transformasi look/produk tepat saat beat pecah.',
  },
  {
    name: 'Duo / Bestie Mirror Sync Dance',
    bpm: '105-125 BPM',
    level: 'Collab Duet',
    desc: 'Gerakan serempak berdua atau gaya cermin, memancing penonton untuk stitch/duet.',
  },
];

const MUSIC_VIBES = [
  'Upbeat Viral FYP (120-130 BPM)',
  'Jedag-Jedug Remix / Bass Drop (135-145 BPM)',
  'Sensual R&B / Slow Jam Groovy (85-105 BPM)',
  'Latin / Reggaeton Hype Beat (115-128 BPM)',
  'Groovy Pop / R&B Chill (95-115 BPM)',
  'Slow Aesthetic / Acoustic Groove (75-90 BPM)',
];

const CAMERA_CHOREO_OPTIONS = [
  '0.5x Ultra-Wide Dynamic Follow',
  'Low-Angle Curve Tracking (Hero / Curvy Focus)',
  'Crash Zoom / Beat Drop Punch-In',
  'Match-Cut Lens Cover & Whip Pan',
  'Static Tripod Clean Full-Body',
  'POV Mirror Reflection Sync',
];

const DANCER_PERSONAS = [
  'Wanita Sexy & Curvy / Montok (Confident & Body Goals)',
  'Wanita Muda / Gen Z (Lincah & Ekspresif)',
  'Hijaber Trendy / Modis (Anggun & Enerjik)',
  'Cowok Streetwear / Gen Z Bro (Cool & Santai)',
  'Duo Bestie / Pasangan Serempak',
  'Fashion Stylist / OOTD Model',
];

export const TikTokDanceStudio: React.FC<TikTokDanceStudioProps> = ({
  currentProjectTitle,
  currentProductName = '',
  currentBrandName = '',
  currentKeySellingPoints = '',
  currentPersona = '',
  currentPlatform = 'TikTok Shop',
  referenceImages = [],
  referenceRoles = [],
  visualBible,
  onCreateProjectFromDance,
  onApplyToCurrentProject,
  onNotify,
}) => {
  const [danceMode, setDanceMode] = useState<string>(DANCE_MODES[0].id);
  const [danceStyle, setDanceStyle] = useState<string>(TIKTOK_DANCE_PRESETS[0].name);
  const [musicVibe, setMusicVibe] = useState<string>(MUSIC_VIBES[0]);
  const [cameraDynamic, setCameraDynamic] = useState<string>(CAMERA_CHOREO_OPTIONS[0]);
  const [productName, setProductName] = useState<string>(currentProductName || '');
  const [outfitWardrobe, setOutfitWardrobe] = useState<string>(
    'Streetwear kasual cerah / clean aesthetic'
  );
  const [backgroundSetting, setBackgroundSetting] = useState<string>(BACKGROUND_OPTIONS[0]);
  const [talentPersona, setTalentPersona] = useState<string>(
    currentPersona || DANCER_PERSONAS[0]
  );
  const [targetPlatform, setTargetPlatform] = useState<string>(currentPlatform || 'TikTok Shop');
  const [targetDuration, setTargetDuration] = useState<number>(20);
  const [targetSceneCount, setTargetSceneCount] = useState<number>(6);
  const [physicsConsistencyCheck, setPhysicsConsistencyCheck] = useState<boolean>(true);
  const [antiAiRealism, setAntiAiRealism] = useState<boolean>(true);
  const [includeProjectVisualLock, setIncludeProjectVisualLock] = useState<boolean>(
    referenceImages.length > 0 || Boolean(visualBible)
  );

  // Video Dance Reference upload + AI Analysis
  const [danceVideoDataUrl, setDanceVideoDataUrl] = useState<string | null>(null);
  const [danceVideoName, setDanceVideoName] = useState<string>('');
  const [isAnalyzingVideo, setIsAnalyzingVideo] = useState<boolean>(false);
  const [videoAnalysisSummary, setVideoAnalysisSummary] = useState<string>('');
  const danceVideoInputRef = useRef<HTMLInputElement | null>(null);

  const [isGenerating, setIsGenerating] = useState(false);
  const [result, setResult] = useState<DanceStoryboardResult | null>(null);
  const [sourceTag, setSourceTag] = useState<string>('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleUseCurrentProduct = () => {
    if (currentProductName) {
      setProductName(currentProductName);
      onNotify?.(`Produk aktif "${currentProductName}" dimuat ke Dance Studio.`);
    } else {
      setProductName(currentProjectTitle || 'Produk Viral');
      onNotify?.(`Judul proyek aktif dimuat ke kolom produk.`);
    }
  };

  const handleUploadDanceVideo = (fileList: FileList | null) => {
    const file = fileList?.[0];
    if (!file) return;
    const maxBytes = 12 * 1024 * 1024;
    if (file.size > maxBytes) {
      onNotify?.('Ukuran video referensi maksimal 12MB agar analisis cepat & akurat.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setDanceVideoDataUrl(reader.result);
        setDanceVideoName(file.name);
        setVideoAnalysisSummary('');
        onNotify?.(`Video referensi "${file.name}" dimuat. Klik "Analisis Video Referensi" untuk mengekstrak beat & pose.`);
      }
    };
    reader.readAsDataURL(file);
    if (danceVideoInputRef.current) danceVideoInputRef.current.value = '';
  };

  const handleAnalyzeDanceVideo = async () => {
    if (!danceVideoDataUrl) return;
    setIsAnalyzingVideo(true);
    try {
      const resp = await postJsonWithRetry<{
        success?: boolean;
        error?: string;
        analysis?: {
          danceStyle?: string;
          cameraMovement?: string;
          beatTempo?: string;
          customMotionNotes?: string;
          loopNote?: string;
          segments?: Array<{ beatCue?: string; choreographyMove?: string; cameraChoreo?: string; duration?: number }>;
        };
        data?: {
          danceStyle?: string;
          cameraMovement?: string;
          beatTempo?: string;
          customMotionNotes?: string;
          loopNote?: string;
          segments?: Array<{ beatCue?: string; choreographyMove?: string; move?: string; transitionBridge?: string }>;
        };
      }>('/api/analyze-motion-video', {
        videoDataUrl: danceVideoDataUrl,
        productName: productName.trim() || currentProductName || '',
        sceneCount: targetSceneCount,
      });

      const d = resp?.analysis || resp?.data;
      if (!resp?.success || !d) {
        onNotify?.(resp?.error || 'Analisis video belum tersedia saat ini.');
        return;
      }

      if (d.danceStyle) setDanceStyle(d.danceStyle);
      if (d.beatTempo) {
        const lowerTempo = d.beatTempo.toLowerCase();
        if (lowerTempo.includes('fast')) setMusicVibe(MUSIC_VIBES[1]);
        else if (lowerTempo.includes('slow')) setMusicVibe(MUSIC_VIBES[2]);
        else setMusicVibe(MUSIC_VIBES[0]);
      }
      if (d.cameraMovement) {
        const matchedCam = CAMERA_CHOREO_OPTIONS.find((opt) =>
          opt.toLowerCase().includes(d.cameraMovement!.toLowerCase().split(' ')[0])
        );
        if (matchedCam) setCameraDynamic(matchedCam);
      }

      const segmentSummary = Array.isArray(d.segments)
        ? d.segments
            .map((seg: any, i: number) => `Bar ${i + 1} (${seg.beatCue || ''}): ${seg.choreographyMove || seg.move || ''}${seg.cameraChoreo ? ` [${seg.cameraChoreo}]` : ''}`)
            .join(' | ')
        : '';
      const compiledSummary = [
        d.customMotionNotes || '',
        d.loopNote ? `Loop Anchor: ${d.loopNote}` : '',
        segmentSummary,
      ]
        .filter(Boolean)
        .join(' — ');
      setVideoAnalysisSummary(compiledSummary);
      onNotify?.('Analisis video referensi dance selesai! Beat, gaya koreo & loop anchor siap dipakai generate.');
    } catch (err: any) {
      onNotify?.(err?.message || 'Gagal menganalisis video referensi dance.');
    } finally {
      setIsAnalyzingVideo(false);
    }
  };

  const handleGenerate = async () => {
    setIsGenerating(true);
    try {
      const response = await postJsonWithRetry<{
        success?: boolean;
        data?: DanceStoryboardResult;
        source?: string;
      }>('/api/generate-dance-storyboard', {
        danceMode,
        danceStyle,
        musicVibe,
        cameraDynamic,
        productName: productName.trim() || currentProductName || 'Produk Pilihan',
        brandName: currentBrandName,
        keySellingPoints: currentKeySellingPoints,
        outfitWardrobe,
        backgroundSetting,
        talentPersona,
        targetPlatform,
        targetDuration,
        targetSceneCount,
        physicsConsistencyCheck,
        antiAiRealism,
        referenceImages: includeProjectVisualLock && referenceImages.length > 0 ? referenceImages : undefined,
        referenceRoles: includeProjectVisualLock && referenceRoles.length > 0 ? referenceRoles : undefined,
        visualBible: includeProjectVisualLock ? visualBible : undefined,
        videoAnalysisSummary: videoAnalysisSummary || undefined,
      });

      if (response?.success && response.data) {
        setResult(response.data);
        setSourceTag(response.source || 'ai');
        onNotify?.(`💃 Storyboard TikTok Dance (${response.data.scenes.length} segmen beat, tanpa floating text & VO) berhasil dibuat!`);
      }
    } catch (err) {
      console.error('Dance storyboard error:', err);
      onNotify?.('Gagal membuat storyboard dance. Coba lagi sebentar.');
    } finally {
      setIsGenerating(false);
    }
  };

  const handleCopy = async (text: string, id: string, label: string) => {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedId(id);
      onNotify?.(`📋 ${label} berhasil disalin!`);
      setTimeout(() => setCopiedId(null), 2000);
    }
  };

  const handleEditSceneField = (
    idx: number,
    field: keyof DanceStoryboardScene,
    value: string
  ) => {
    if (!result) return;
    const nextScenes = result.scenes.map((sc, i) =>
      i === idx ? { ...sc, [field]: value } : sc
    );
    setResult({ ...result, scenes: nextScenes });
  };

  const getAllChoreoSheetText = () => {
    if (!result) return '';
    let out = `# ${result.title.toUpperCase()}\n`;
    out += `Gaya: ${result.danceStyle} | Tempo: ${result.bpmRange}\n`;
    out += `Mode Visual: Pure Visual Dance (Tanpa Floating Text & Tanpa Voice Over)\n`;
    out += `Sound: ${result.soundRecommendation}\n`;
    out += `OOTD & Setting: ${result.outfitNotes}\n`;
    if (result.loopAnchorNote) out += `Seamless Loop Lock: ${result.loopAnchorNote}\n`;
    out += `\n`;
    let acc = 0;
    result.scenes.forEach((sc, i) => {
      const s = acc;
      const e = acc + (Number(sc.duration) || 3);
      acc = e;
      out += `[00:${String(s).padStart(2, '0')} - 00:${String(e).padStart(2, '0')}] SEGMEN ${i + 1} (${sc.beatCue || ''})\n`;
      out += `  • Koreo Tubuh: ${sc.choreographyMove || sc.visualAction}\n`;
      out += `  • Kamera: ${sc.cameraChoreo || sc.cameraAngle}\n`;
      if (sc.transitionBridge) out += `  • Transisi Pose: ${sc.transitionBridge}\n`;
      out += `  • SFX/Beat Cue: ${sc.soundEffect}\n`;
      if (sc.notesMood) out += `  • Mood/Lighting: ${sc.notesMood}\n`;
      out += `\n`;
    });
    if (result.caption) {
      out += `CAPTION: ${result.caption}\n`;
    }
    return out;
  };

  const getAllFlowPromptsText = () => {
    if (!result) return '';
    return result.scenes
      .map(
        (sc, i) =>
          `=== SEGMEN ${i + 1} (${sc.duration}s | ${sc.beatCue || ''}) ===\n${sc.googleFlowPrompt || ''}`
      )
      .join('\n\n');
  };

  const totalResultDuration = result
    ? result.scenes.reduce((sum, sc) => sum + (Number(sc.duration) || 0), 0)
    : 0;

  return (
    <div className="space-y-5 animate-fadeIn">
      {/* Studio Banner & Controls */}
      <div className="bg-[#0e1422] border border-pink-500/30 rounded-2xl p-5 shadow-xl relative overflow-hidden">
        <div className="absolute -right-24 -top-24 w-64 h-64 bg-pink-600/10 blur-3xl rounded-full pointer-events-none" />
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-[#1c273e]">
          <div className="flex items-start gap-3">
            <div className="w-11 h-11 rounded-2xl bg-gradient-to-tr from-pink-600 via-fuchsia-600 to-amber-500 flex items-center justify-center text-white shadow-lg shadow-pink-950/60 shrink-0">
              <Music className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base md:text-lg font-extrabold text-white tracking-tight">
                  TikTok Dance Storyboard Generator
                </h2>
                <span className="text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-md bg-pink-950 text-pink-300 border border-pink-700/50">
                  Beat-Synced Studio
                </span>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-emerald-950/80 text-emerald-300 border border-emerald-700/50 flex items-center gap-1">
                  <EyeOff className="w-3 h-3" />
                  <span>Tanpa Floating Text &amp; VO</span>
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                Buat naskah koreografi dance ala TikTok per bar/ketukan (1–8 count), gerakan kamera, transisi match-cut, dan prompt video AI murni tanpa narasi floating text maupun voice over.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleGenerate}
            disabled={isGenerating}
            className="flex items-center justify-center gap-2 bg-gradient-to-r from-pink-600 via-fuchsia-600 to-purple-600 hover:from-pink-500 hover:to-purple-500 text-white text-xs font-extrabold px-5 py-2.5 rounded-xl shadow-lg shadow-pink-950/60 transition-all active:scale-95 disabled:opacity-60 cursor-pointer shrink-0"
          >
            {isGenerating ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Menyusun Koreo &amp; Beat...</span>
              </>
            ) : (
              <>
                <Sparkles className="w-4 h-4 text-amber-300" />
                <span>Generate Storyboard Dance</span>
              </>
            )}
          </button>
        </div>

        {/* Mode Selector */}
        <div className="pt-4 space-y-4">
          <div>
            <label className="text-[11px] font-bold text-slate-300 uppercase tracking-wider mb-2 block">
              1. Pilih Mode Konten Dance
            </label>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
              {DANCE_MODES.map((m) => {
                const active = danceMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setDanceMode(m.id)}
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                      active
                        ? 'bg-pink-950/60 border-pink-500 text-white ring-1 ring-pink-500/40'
                        : 'bg-[#121929] border-[#212d47] text-slate-300 hover:border-pink-500/40'
                    }`}
                  >
                    <div className="text-xs font-bold text-white mb-0.5">{m.label}</div>
                    <p className="text-[11px] text-slate-400 leading-snug">{m.desc}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 8 TikTok Dance Presets */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-[11px] font-bold text-slate-300 uppercase tracking-wider">
                2. Gaya Koreografi TikTok Style ({TIKTOK_DANCE_PRESETS.length} Preset Viral)
              </label>
              <span className="text-[10px] font-mono text-pink-300 bg-pink-950/70 border border-pink-700/40 px-2 py-0.5 rounded">
                {danceStyle}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
              {TIKTOK_DANCE_PRESETS.map((preset) => {
                const selected = danceStyle === preset.name;
                return (
                  <button
                    key={preset.name}
                    type="button"
                    onClick={() => setDanceStyle(preset.name)}
                    className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                      selected
                        ? 'bg-fuchsia-950/70 border-fuchsia-400 text-white shadow-md shadow-fuchsia-950/40'
                        : 'bg-[#121929] border-[#212d47] text-slate-300 hover:bg-[#161f33]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1 mb-1">
                      <span className="text-[11px] font-bold text-white leading-tight line-clamp-1">
                        {preset.name}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 mb-1">
                      <span className="text-[9px] font-mono bg-amber-950/80 text-amber-300 border border-amber-700/40 px-1.5 py-0.2 rounded">
                        {preset.bpm}
                      </span>
                      <span className="text-[9px] font-semibold text-fuchsia-300">
                        {preset.level}
                      </span>
                    </div>
                    <p className="text-[10px] text-slate-400 line-clamp-2 leading-snug">
                      {preset.desc}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Detail Parameters Row */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5 pt-1">
            {danceMode !== 'Pure Viral Dance Trend' && (
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-bold text-slate-300 uppercase tracking-wider">
                    Produk / Outfit yang Ditampilkan
                  </label>
                  <button
                    type="button"
                    onClick={handleUseCurrentProduct}
                    className="text-[10px] text-pink-300 hover:text-pink-200 font-semibold cursor-pointer"
                  >
                    Pakai Produk Aktif
                  </button>
                </div>
                <input
                  type="text"
                  value={productName}
                  onChange={(e) => setProductName(e.target.value)}
                  placeholder="Contoh: Setelan Linen Arsyilla, Lip Tint..."
                  className="w-full bg-[#131a2b] border border-[#23304d] focus:border-pink-500 rounded-xl px-3 py-2 text-xs text-white outline-none"
                />
              </div>
            )}

            <div>
              <label className="text-[11px] font-bold text-slate-300 uppercase tracking-wider mb-1 block">
                Vibe Musik &amp; Tempo Beat
              </label>
              <select
                value={musicVibe}
                onChange={(e) => setMusicVibe(e.target.value)}
                className="w-full bg-[#131a2b] border border-[#23304d] focus:border-pink-500 rounded-xl px-3 py-2 text-xs text-white outline-none"
              >
                {MUSIC_VIBES.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-[11px] font-bold text-slate-300 uppercase tracking-wider mb-1 block">
                Gaya Kamera Koreografi
              </label>
              <select
                value={cameraDynamic}
                onChange={(e) => setCameraDynamic(e.target.value)}
                className="w-full bg-[#131a2b] border border-[#23304d] focus:border-pink-500 rounded-xl px-3 py-2 text-xs text-white outline-none"
              >
                {CAMERA_CHOREO_OPTIONS.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-[11px] font-bold text-slate-300 uppercase tracking-wider mb-1 block">
                Persona Penari
              </label>
              <select
                value={talentPersona}
                onChange={(e) => setTalentPersona(e.target.value)}
                className="w-full bg-[#131a2b] border border-[#23304d] focus:border-pink-500 rounded-xl px-3 py-2 text-xs text-white outline-none"
              >
                {!DANCER_PERSONAS.includes(talentPersona) && (
                  <option value={talentPersona}>{talentPersona}</option>
                )}
                {DANCER_PERSONAS.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-[11px] font-bold text-slate-300 uppercase tracking-wider mb-1 block">
                Latar Belakang / Background Studio
              </label>
              <select
                value={backgroundSetting}
                onChange={(e) => setBackgroundSetting(e.target.value)}
                className="w-full bg-[#131a2b] border border-[#23304d] focus:border-pink-500 rounded-xl px-3 py-2 text-xs text-white outline-none"
              >
                {!BACKGROUND_OPTIONS.includes(backgroundSetting) && (
                  <option value={backgroundSetting}>{backgroundSetting}</option>
                )}
                {BACKGROUND_OPTIONS.map((bg) => (
                  <option key={bg} value={bg}>
                    {bg}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-[11px] font-bold text-slate-300 uppercase tracking-wider mb-1 block">
                OOTD / Outfit Talent
              </label>
              <input
                type="text"
                value={outfitWardrobe}
                onChange={(e) => setOutfitWardrobe(e.target.value)}
                placeholder="Misal: Crop top & high-waist jeans / Oversized hoodie"
                className="w-full bg-[#131a2b] border border-[#23304d] focus:border-pink-500 rounded-xl px-3 py-2 text-xs text-white outline-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[11px] font-bold text-slate-300 uppercase tracking-wider mb-1 block">
                  Durasi Video
                </label>
                <select
                  value={targetDuration}
                  onChange={(e) => setTargetDuration(Number(e.target.value))}
                  className="w-full bg-[#131a2b] border border-[#23304d] focus:border-pink-500 rounded-xl px-2.5 py-2 text-xs text-white outline-none"
                >
                  <option value={15}>15 Detik (Snappy)</option>
                  <option value={20}>20 Detik (Ideal Dance)</option>
                  <option value={30}>30 Detik (Full Chorus)</option>
                  <option value={45}>45 Detik (Story + Dance)</option>
                </select>
              </div>
              <div>
                <label className="text-[11px] font-bold text-slate-300 uppercase tracking-wider mb-1 block">
                  Jumlah Bar Beat
                </label>
                <select
                  value={targetSceneCount}
                  onChange={(e) => setTargetSceneCount(Number(e.target.value))}
                  className="w-full bg-[#131a2b] border border-[#23304d] focus:border-pink-500 rounded-xl px-2.5 py-2 text-xs text-white outline-none"
                >
                  <option value={4}>4 Segmen Beat</option>
                  <option value={5}>5 Segmen Beat</option>
                  <option value={6}>6 Segmen Beat</option>
                  <option value={7}>7 Segmen Beat</option>
                  <option value={8}>8 Segmen Beat</option>
                </select>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[11px] font-bold text-slate-400">Target Platform:</span>
              {['TikTok Shop', 'TikTok FYP', 'Shopee Video', 'Instagram Reels', 'YouTube Shorts'].map((plat) => (
                <button
                  key={plat}
                  type="button"
                  onClick={() => setTargetPlatform(plat)}
                  className={`text-[11px] font-bold px-2.5 py-1 rounded-lg border transition-all cursor-pointer ${
                    targetPlatform === plat
                      ? 'bg-pink-600 text-white border-pink-400'
                      : 'bg-[#131a2b] text-slate-400 border-[#23304d] hover:text-slate-200'
                  }`}
                >
                  {plat}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-4">
              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={physicsConsistencyCheck}
                  onChange={(e) => setPhysicsConsistencyCheck(e.target.checked)}
                  className="accent-pink-500 rounded"
                />
                <span>Physics &amp; Biomechanical Joint Check (Anti-Morphing AI Video)</span>
              </label>

              <label className="flex items-center gap-2 text-xs text-emerald-200 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={antiAiRealism}
                  onChange={(e) => setAntiAiRealism(e.target.checked)}
                  className="accent-emerald-500 rounded"
                />
                <span>Anti-AI Realism Lock (Kamera HP Asli 30fps, Pori Kulit Alami, Tanpa Sunset Glow)</span>
              </label>

              <label
                className={`flex items-center gap-2 text-xs select-none ${
                  referenceImages.length > 0 || visualBible
                    ? 'text-cyan-200 cursor-pointer'
                    : 'text-slate-500 cursor-not-allowed'
                }`}
              >
                <input
                  type="checkbox"
                  checked={includeProjectVisualLock}
                  disabled={referenceImages.length === 0 && !visualBible}
                  onChange={(e) => setIncludeProjectVisualLock(e.target.checked)}
                  className="accent-cyan-500 rounded"
                />
                <Lock className="w-3.5 h-3.5 text-cyan-400" />
                <span>
                  Sertakan Foto Referensi &amp; Visual Bible Proyek ({referenceImages.length} foto)
                </span>
              </label>
            </div>
          </div>

          {/* Upload & Analisis Video Referensi Dance (<= 12MB) */}
          <div className="bg-[#0a0f1c] border border-fuchsia-800/40 rounded-xl p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FileVideo className="w-4 h-4 text-fuchsia-400 shrink-0" />
                <span className="text-xs font-bold text-fuchsia-200">
                  Video Referensi Dance (Opsional, Maks 12MB MP4/WebM)
                </span>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <input
                  ref={danceVideoInputRef}
                  type="file"
                  accept="video/*"
                  onChange={(e) => handleUploadDanceVideo(e.target.files)}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => danceVideoInputRef.current?.click()}
                  className="flex items-center gap-1.5 text-[11px] font-bold bg-[#141c30] hover:bg-[#1d2842] text-fuchsia-200 border border-fuchsia-700/50 px-2.5 py-1.5 rounded-lg transition-colors cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>{danceVideoDataUrl ? 'Ganti Video Referensi' : 'Upload Video Referensi'}</span>
                </button>
                {danceVideoDataUrl && (
                  <>
                    <button
                      type="button"
                      onClick={handleAnalyzeDanceVideo}
                      disabled={isAnalyzingVideo}
                      className="flex items-center gap-1.5 text-[11px] font-bold bg-gradient-to-r from-fuchsia-600 to-purple-600 hover:from-fuchsia-500 hover:to-purple-500 text-white px-3 py-1.5 rounded-lg transition-all cursor-pointer disabled:opacity-60"
                    >
                      {isAnalyzingVideo ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                      )}
                      <span>{isAnalyzingVideo ? 'Menganalisis Beat...' : 'Analisis Video Referensi'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDanceVideoDataUrl(null);
                        setDanceVideoName('');
                        setVideoAnalysisSummary('');
                      }}
                      className="text-slate-400 hover:text-rose-400 p-1"
                      title="Hapus video referensi"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </>
                )}
              </div>
            </div>

            {danceVideoDataUrl && (
              <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3 pt-1">
                <video
                  src={danceVideoDataUrl}
                  controls
                  muted
                  className="w-full sm:w-44 h-24 rounded-lg object-cover bg-black border border-fuchsia-700/40 shrink-0"
                />
                <div className="flex-1 min-w-0 space-y-1 text-[11px]">
                  <div className="font-semibold text-white truncate">{danceVideoName}</div>
                  {videoAnalysisSummary ? (
                    <p className="text-emerald-300 bg-emerald-950/40 border border-emerald-700/40 rounded-lg p-2 leading-relaxed line-clamp-3">
                      {videoAnalysisSummary}
                    </p>
                  ) : (
                    <p className="text-slate-400">
                      Klik &quot;Analisis Video Referensi&quot; untuk mengekstrak gaya koreo, tempo BPM, dan pola transisi otomatis sebelum generate.
                    </p>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Empty State Prompt */}
      {!result && !isGenerating && (
        <div className="bg-[#0d121f] border border-dashed border-[#243250] rounded-2xl p-8 text-center space-y-2.5">
          <div className="w-12 h-12 rounded-2xl bg-pink-950/70 border border-pink-700/40 flex items-center justify-center text-pink-300 mx-auto">
            <Flame className="w-6 h-6" />
          </div>
          <h3 className="text-sm font-bold text-white">
            Siap Merancang Koreografi Dance TikTok Style?
          </h3>
          <p className="text-xs text-slate-400 max-w-xl mx-auto leading-relaxed">
            Pilih mode konten dan gaya dance di atas lalu klik <strong className="text-pink-300">Generate Storyboard Dance</strong>. Hasilnya murni visual koreografi per ketukan musik (tanpa narasi floating text maupun narasi voice over) lengkap dengan arahan kamera, transisi match-cut, serta prompt Google Flow &amp; Motion Control.
          </p>
        </div>
      )}

      {/* Result Area */}
      {result && (
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          className="space-y-4"
        >
          {/* Result Header & Studio Sync Bar */}
          <div className="bg-[#0e1422] border border-fuchsia-500/40 rounded-2xl p-4 md:p-5 space-y-4 shadow-lg">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-[#1c273e] pb-3.5">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-base font-extrabold text-white">{result.title}</h3>
                  <span className="text-[10px] font-mono font-bold bg-amber-950 text-amber-300 border border-amber-700/50 px-2 py-0.5 rounded">
                    {result.bpmRange}
                  </span>
                  <span className="text-[10px] font-mono font-bold bg-emerald-950 text-emerald-300 border border-emerald-700/50 px-2 py-0.5 rounded">
                    {result.scenes.length} Segmen • {totalResultDuration}s
                  </span>
                  <span className="text-[10px] font-bold bg-slate-900 text-slate-300 border border-slate-700 px-2 py-0.5 rounded">
                    No Floating Text • No VO
                  </span>
                  {sourceTag === 'gemini' && (
                    <span className="text-[10px] font-bold bg-purple-950 text-purple-300 border border-purple-700/50 px-2 py-0.5 rounded">
                      AI Choreo Director
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-300 mt-1 leading-relaxed">{result.choreoConcept}</p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => onApplyToCurrentProject(result)}
                  className="flex items-center gap-1.5 text-xs font-bold bg-[#172138] hover:bg-[#1f2c4a] text-sky-300 border border-sky-500/40 px-3 py-2 rounded-xl transition-all cursor-pointer"
                >
                  <ArrowRightCircle className="w-3.5 h-3.5" />
                  <span>Pasang ke Naskah Aktif</span>
                </button>
                <button
                  type="button"
                  onClick={() => onCreateProjectFromDance(result)}
                  className="flex items-center gap-1.5 text-xs font-bold bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white px-3.5 py-2 rounded-xl shadow-md transition-all cursor-pointer"
                >
                  <PlusCircle className="w-3.5 h-3.5" />
                  <span>Simpan Jadi Project Baru</span>
                </button>
              </div>
            </div>

            {/* Seamless Loop Frame Lock Banner */}
            {result.loopAnchorNote && (
              <div className="p-2.5 rounded-xl bg-indigo-950/50 border border-indigo-500/40 flex items-center gap-2 text-xs text-indigo-200">
                <Link2 className="w-4 h-4 text-indigo-400 shrink-0" />
                <div>
                  <span className="font-bold text-indigo-300 mr-1.5">Seamless Loop Lock:</span>
                  <span>{result.loopAnchorNote}</span>
                </div>
              </div>
            )}

            {/* Production Brief Grid */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-[#0a0f1c] border border-[#1d273e] space-y-1">
                <div className="flex items-center gap-1.5 font-bold text-pink-300 text-[11px] uppercase tracking-wider">
                  <Volume2 className="w-3.5 h-3.5" />
                  <span>Rekomendasi Sound &amp; Tempo</span>
                </div>
                <p className="text-slate-300 leading-snug">{result.soundRecommendation}</p>
              </div>

              <div className="p-3 rounded-xl bg-[#0a0f1c] border border-[#1d273e] space-y-1">
                <div className="flex items-center gap-1.5 font-bold text-amber-300 text-[11px] uppercase tracking-wider">
                  <Shirt className="w-3.5 h-3.5" />
                  <span>Wardrobe &amp; Lighting Cue</span>
                </div>
                <p className="text-slate-300 leading-snug">{result.outfitNotes}</p>
              </div>

              <div className="p-3 rounded-xl bg-[#0a0f1c] border border-[#1d273e] space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 font-bold text-emerald-300 text-[11px] uppercase tracking-wider">
                    <Zap className="w-3.5 h-3.5" />
                    <span>Auto Caption ({result.caption.length}/150)</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => handleCopy(result.caption, 'dance_caption', 'Caption Dance')}
                    className="text-[10px] font-bold text-purple-300 hover:text-white flex items-center gap-1 cursor-pointer"
                  >
                    {copiedId === 'dance_caption' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    <span>Salin</span>
                  </button>
                </div>
                <p className="text-slate-200 leading-snug">{result.caption}</p>
                <div className="flex items-center gap-1 flex-wrap pt-1 border-t border-[#182136]">
                  {Array.from(
                    new Set([...POPULAR_SHOPEE_HASHTAGS, ...(result.hashtags || [])])
                  ).map((tag) => {
                    const normalizedTag = tag.startsWith('#') ? tag : `#${tag}`;
                    const isUsed = new RegExp(
                      `(^|\\s)${normalizedTag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\s|$)`,
                      'i'
                    ).test(result.caption || '');
                    return (
                      <button
                        key={normalizedTag}
                        type="button"
                        onClick={() =>
                          setResult((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  caption: toggleHashtagInCaption(prev.caption || '', normalizedTag, 150),
                                }
                              : prev
                          )
                        }
                        className={`text-[9px] font-mono px-1.5 py-0.5 rounded border transition-all cursor-pointer ${
                          isUsed
                            ? 'bg-orange-500/20 text-orange-200 border-orange-400/70 font-bold'
                            : 'bg-[#101626] text-sky-300 border-[#21304d] hover:border-orange-400/60'
                        }`}
                      >
                        {isUsed ? `✓ ${normalizedTag}` : `+ ${normalizedTag}`}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Proportional Beat Timeline Strip + Quick Export Copies */}
            <div className="space-y-2">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-fuchsia-400" />
                  <span>Timeline Segmen Beat ({totalResultDuration} Detik)</span>
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleCopy(getAllChoreoSheetText(), 'choreo_sheet', 'Choreo Cue Sheet')}
                    className="flex items-center gap-1 text-[11px] font-bold bg-[#141c2f] hover:bg-[#1b2640] text-slate-200 border border-[#243250] px-2.5 py-1 rounded-lg cursor-pointer"
                  >
                    {copiedId === 'choreo_sheet' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    <span>Salin Choreo Cue</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCopy(getAllFlowPromptsText(), 'flow_all', 'Semua Prompt Google Flow')}
                    className="flex items-center gap-1 text-[11px] font-bold bg-[#141c2f] hover:bg-[#1b2640] text-cyan-300 border border-cyan-800/50 px-2.5 py-1 rounded-lg cursor-pointer"
                  >
                    {copiedId === 'flow_all' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    <span>Salin Semua Prompt Flow</span>
                  </button>
                </div>
              </div>

              <div className="flex items-stretch gap-1 w-full overflow-x-auto pb-1">
                {result.scenes.map((sc, i) => (
                  <div
                    key={sc.id}
                    style={{ flexGrow: Math.max(1, Number(sc.duration) || 2) }}
                    className="min-w-[95px] p-2 rounded-xl bg-[#12192b] border border-[#222f4d] flex flex-col justify-between"
                  >
                    <div className="flex items-center justify-between gap-1 text-[10px]">
                      <span className="font-extrabold text-pink-300">Bar {i + 1}</span>
                      <span className="font-mono text-emerald-300">{sc.duration}s</span>
                    </div>
                    <div className="text-[10px] text-slate-300 line-clamp-1 mt-0.5 font-semibold">
                      {sc.beatCue || sc.cameraAngle}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Per-Segment Choreo Cards (Pure Visual — Zero Floating Text & Zero VO) */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {result.scenes.map((sc, idx) => (
              <div
                key={sc.id}
                className="bg-[#0e1422] border border-[#1f2b44] hover:border-pink-500/40 rounded-2xl p-4 space-y-3 transition-all shadow-md"
              >
                <div className="flex items-center justify-between gap-2 border-b border-[#1a2338] pb-2.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="w-6 h-6 rounded-lg bg-gradient-to-tr from-pink-600 to-purple-600 text-white text-xs font-extrabold flex items-center justify-center">
                      {idx + 1}
                    </span>
                    <span className="text-xs font-bold text-amber-300">
                      {sc.beatCue || `Segmen ${idx + 1}`}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] font-mono bg-[#141d31] text-sky-300 border border-sky-800/40 px-2 py-0.5 rounded">
                      {sc.cameraAngle}
                    </span>
                    <span className="text-[10px] font-mono font-bold bg-emerald-950 text-emerald-300 border border-emerald-800/40 px-2 py-0.5 rounded flex items-center gap-1">
                      <Clock className="w-3 h-3" />
                      {sc.duration}s
                    </span>
                  </div>
                </div>

                <div className="space-y-2.5 text-xs">
                  <div>
                    <label className="text-[10px] font-bold text-pink-300 uppercase tracking-wider flex items-center gap-1 mb-1">
                      <Users className="w-3 h-3" />
                      <span>Gerakan Koreografi (Tubuh &amp; Tangan)</span>
                    </label>
                    <textarea
                      rows={2}
                      value={sc.choreographyMove || sc.visualAction}
                      onChange={(e) => handleEditSceneField(idx, 'choreographyMove', e.target.value)}
                      className="w-full bg-[#090d17] border border-[#1d273e] focus:border-pink-500 rounded-xl p-2 text-xs text-slate-100 outline-none resize-y leading-relaxed"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="text-[10px] font-bold text-sky-300 uppercase tracking-wider flex items-center gap-1 mb-1">
                        <Camera className="w-3 h-3" />
                        <span>Koreo Kamera &amp; Transisi</span>
                      </label>
                      <input
                        type="text"
                        value={sc.cameraChoreo || sc.cameraAngle}
                        onChange={(e) => handleEditSceneField(idx, 'cameraChoreo', e.target.value)}
                        className="w-full bg-[#090d17] border border-[#1d273e] focus:border-sky-500 rounded-xl px-2.5 py-1.5 text-xs text-slate-200 outline-none"
                      />
                    </div>

                    <div>
                      <label className="text-[10px] font-bold text-emerald-300 uppercase tracking-wider mb-1 block">
                        SFX &amp; Beat Drop Cue
                      </label>
                      <input
                        type="text"
                        value={sc.soundEffect}
                        onChange={(e) => handleEditSceneField(idx, 'soundEffect', e.target.value)}
                        className="w-full bg-[#090d17] border border-[#1d273e] focus:border-emerald-500 rounded-xl px-2.5 py-1.5 text-xs text-slate-300 italic outline-none"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="text-[10px] font-bold text-purple-300 uppercase tracking-wider mb-1 block">
                      Mood, Pencahayaan &amp; Timing Cut
                    </label>
                    <input
                      type="text"
                      value={sc.notesMood}
                      onChange={(e) => handleEditSceneField(idx, 'notesMood', e.target.value)}
                      className="w-full bg-[#090d17] border border-[#1d273e] focus:border-purple-500 rounded-xl px-2.5 py-1.5 text-xs text-slate-300 outline-none"
                    />
                  </div>

                  {sc.transitionBridge && (
                    <div>
                      <label className="text-[10px] font-bold text-indigo-300 uppercase tracking-wider mb-1 block">
                        Transisi Pose (Start → End)
                      </label>
                      <input
                        type="text"
                        value={sc.transitionBridge}
                        onChange={(e) => handleEditSceneField(idx, 'transitionBridge', e.target.value)}
                        className="w-full bg-[#090d17] border border-indigo-900/50 focus:border-indigo-500 rounded-xl px-2.5 py-1.5 text-xs text-indigo-200 outline-none"
                      />
                    </div>
                  )}

                  <div className="pt-1 border-t border-[#182135] flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1 flex-wrap">
                      {sc.referencedImageIndexes?.map((refIdx) => (
                        <span
                          key={refIdx}
                          className="text-[9px] font-mono font-bold bg-cyan-950/70 text-cyan-300 border border-cyan-800/50 px-1.5 py-0.5 rounded"
                        >
                          Ref #{refIdx}
                        </span>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        handleCopy(
                          sc.googleFlowPrompt || '',
                          `flow_${sc.id}`,
                          `Prompt Flow Segmen ${idx + 1}`
                        )
                      }
                      className="flex items-center gap-1 text-[10px] font-bold text-cyan-300 hover:text-white bg-cyan-950/50 border border-cyan-800/50 px-2.5 py-1 rounded-lg shrink-0 cursor-pointer ml-auto"
                    >
                      {copiedId === `flow_${sc.id}` ? (
                        <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                      <span>Salin Prompt AI Video (Pure Visual)</span>
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </motion.div>
      )}
    </div>
  );
};
