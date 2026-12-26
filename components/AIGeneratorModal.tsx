import React, { useState, useRef, useEffect } from 'react';
import {
  Sparkles,
  X,
  Zap,
  Target,
  Clock,
  Smartphone,
  Check,
  Flame,
  ArrowRight,
  Link as LinkIcon,
  FileText,
  Loader2,
  Tag,
  CheckCircle2,
  AlertCircle,
  User,
  Camera,
  Layers,
  Video,
  Sliders,
  Eye,
  Info,
  Search,
  RotateCcw,
  Image as ImageIcon,
  Upload,
  Plus,
  Trash2,
  ShieldCheck,
  Bookmark,
  BookmarkPlus,
  Lock,
} from 'lucide-react';
import {
  UGC_CATEGORIES,
  CAMERA_ANGLE_STYLES,
  CAMERA_ANGLE_PRESETS,
  EXTENDED_PERSONAS,
  VOICE_TONE_OPTIONS,
  GMV_VIRAL_COMBO_PRESETS,
  GmvViralComboPreset,
  CameraAngleStyleOption,
  ExtendedPersonaOption
} from '../data/categories';
import {
  AIGenerateParams,
  AiTextOverlayMode,
  AutoDetectResult,
  ReferenceRole,
  TalentKitPreset,
  UGCPersona,
  VideoGeneratorTarget,
} from '../types';
import {
  postJsonWithRetry,
  filesToReferenceImages,
  buildAutoDetectCacheKey,
  getCachedAutoDetectResult,
  setCachedAutoDetectResult,
} from '../utils/helpers';
import {
  heuristicAutoDetect,
  REFERENCE_ROLE_OPTIONS,
  classifyVisionFallbackReason,
  VisionFallbackNotice,
  hasSmallLabelRisk,
  isHandsOnlyAngle,
  isHandsOnlySelection,
} from '../lib/ugc-client-helpers';
import { loadTalentKits, saveTalentKit, deleteTalentKit } from '../utils/talentKitStorage';
import { VideoSettingsPanel } from './ai-generator/VideoSettingsPanel';
import { ReferenceGalleryStrip } from './ai-generator/ReferenceGalleryStrip';

const GENERATOR_DRAFT_STORAGE_KEY = 'ugc_storyboard_generator_draft_v1';

export interface AIGeneratorInitialProject {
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
  targetVideoGenerator?: VideoGeneratorTarget;
  aiTextOverlayMode?: AiTextOverlayMode;
}

interface AIGeneratorModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentCategoryName: string;
  onGenerate: (params: AIGenerateParams) => Promise<void>;
  isGenerating: boolean;
  initialSmartInput?: string;
  initialProject?: AIGeneratorInitialProject;
  preferInitialCategory?: boolean;
}

export const AIGeneratorModal: React.FC<AIGeneratorModalProps> = ({
  isOpen,
  onClose,
  currentCategoryName,
  onGenerate,
  isGenerating,
  initialSmartInput,
  initialProject,
  preferInitialCategory = false,
}) => {
  const initialRefs =
    initialProject?.referenceImages && initialProject.referenceImages.length > 0
      ? initialProject.referenceImages.filter(Boolean)
      : initialProject?.referenceImage
      ? [initialProject.referenceImage]
      : [];
  const initialRoles: ReferenceRole[] =
    initialRefs.length > 0
      ? initialRefs.map((_, idx) => initialProject?.referenceRoles?.[idx] || (idx === 0 ? 'product' : 'detail'))
      : [];

  // Input states
  const [category, setCategory] = useState(currentCategoryName || 'Before & After');
  const [productName, setProductName] = useState(initialProject?.productName || '');
  const [brandName, setBrandName] = useState(initialProject?.brandName || '');
  const [productUrl, setProductUrl] = useState(initialProject?.productUrl || '');
  const [referenceImage, setReferenceImage] = useState(initialRefs[0] || '');
  const [referenceImages, setReferenceImages] = useState<string[]>(initialRefs);
  const [referenceRoles, setReferenceRoles] = useState<ReferenceRole[]>(initialRoles);
  const [isUploadingRefs, setIsUploadingRefs] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [productDescription, setProductDescription] = useState(initialProject?.productDescription || '');
  const [targetAudience, setTargetAudience] = useState(initialProject?.targetAudience || '');
  const [keySellingPoints, setKeySellingPoints] = useState(initialProject?.keySellingPoints || '');
  const [detectedPrice, setDetectedPrice] = useState<string | null>(null);
  const [detectedPlatformName, setDetectedPlatformName] = useState<string | null>(null);
  
  // Expanded Persona states
  const [persona, setPersona] = useState<UGCPersona>('Wanita Muda / Gen Z');
  const [detectedPersonaExplanation, setDetectedPersonaExplanation] = useState<string | null>(null);
  const [personaFilter, setPersonaFilter] = useState<'Semua' | 'Affiliate & Live' | 'Wanita' | 'Pria' | 'Niche & Profesi'>('Semua');
  const [personaSearch, setPersonaSearch] = useState('');
  const [isCustomPersonaOpen, setIsCustomPersonaOpen] = useState(false);
  const [customPersonaText, setCustomPersonaText] = useState('');

  // Camera Angle states
  const [cameraAngleStyle, setCameraAngleStyle] = useState<string>('Dinamis & Multi-Angle (Viral Fast-Cut)');
  const [detectedCameraExplanation, setDetectedCameraExplanation] = useState<string | null>(null);
  const [preferredCameraAngles, setPreferredCameraAngles] = useState<string[]>([
    'POV / Handheld (First-Person)',
    'Extreme Close-up / Macro (Tekstur & Detail)',
    'Over the Shoulder (OTS)',
    'Medium Shot (Setengah Badan)',
    'Front Camera / Selfie Mode (Curhat Langsung)',
  ]);
  const [angleFilter, setAngleFilter] = useState<'Semua' | 'Hanya Tangan / Faceless' | 'Close-up' | 'POV / Wide' | 'Gerak / Dinamis'>('Semua');

  const [tone, setTone] = useState('Santai, Mengalir & Natural (Teman Curhat)');
  const [videoGoal, setVideoGoal] = useState<string>('Auto (AI Tentukan)');
  const [creativeBrief, setCreativeBrief] = useState<string>('');
  const [autoCreativeMode, setAutoCreativeMode] = useState<boolean>(!preferInitialCategory);
  const [targetDuration, setTargetDuration] = useState<number>(0); // 0 = Auto (AI Tentukan)
  const [targetSceneCount, setTargetSceneCount] = useState<number>(0); // 0 = Auto, or 3-9
  const [targetPlatform, setTargetPlatform] = useState('TikTok Shop');
  const [language, setLanguage] = useState<'id' | 'en'>('id');
  const [physicsConsistencyCheck, setPhysicsConsistencyCheck] = useState<boolean>(true);
  const [consistencyLockEnabled, setConsistencyLockEnabled] = useState<boolean>(
    initialProject?.consistencyLockEnabled ?? true
  );
  const [targetVideoGenerator, setTargetVideoGenerator] = useState<VideoGeneratorTarget>(
    initialProject?.targetVideoGenerator ?? 'google_flow'
  );
  const [aiTextOverlayMode, setAiTextOverlayMode] = useState<AiTextOverlayMode>(
    initialProject?.aiTextOverlayMode ?? 'capcut_separate'
  );
  const [draftRestoredNotice, setDraftRestoredNotice] = useState(false);

  const [prevCategoryName, setPrevCategoryName] = useState(currentCategoryName);
  if (prevCategoryName !== currentCategoryName) {
    setPrevCategoryName(currentCategoryName);
    if (currentCategoryName && (!autoCreativeMode || preferInitialCategory)) {
      setCategory(currentCategoryName);
    }
  }

  // Auto-detect unified state
  const [smartInput, setSmartInput] = useState(initialSmartInput || '');
  const [prevInitialInput, setPrevInitialInput] = useState(initialSmartInput || '');
  if (initialSmartInput && initialSmartInput !== prevInitialInput) {
    setPrevInitialInput(initialSmartInput);
    setSmartInput(initialSmartInput);
  }
  const [isDetecting, setIsDetecting] = useState(false);
  const [detectStep, setDetectStep] = useState('Menganalisis...');
  const [detectSuccess, setDetectSuccess] = useState<string | null>(null);
  const [detectFallbackNotice, setDetectFallbackNotice] = useState<VisionFallbackNotice | null>(null);
  const [detectTags, setDetectTags] = useState<string[]>([]);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [highlightFields, setHighlightFields] = useState(false);
  const [detectedExactLabel, setDetectedExactLabel] = useState<string | null>(initialProject?.exactLabelText || null);
  const [detectedPackagingColors, setDetectedPackagingColors] = useState<string | null>(initialProject?.packagingColors || null);
  const [detectedShapeMaterial, setDetectedShapeMaterial] = useState<string | null>(initialProject?.productShapeMaterial || null);
  const [detectedProductMotif, setDetectedProductMotif] = useState<string | null>(initialProject?.productMotif || null);
  const [detectedTalentOutfit, setDetectedTalentOutfit] = useState<string | null>(initialProject?.talentOutfit || null);
  const [detectedRoomLocation, setDetectedRoomLocation] = useState<string | null>(initialProject?.roomLocation || null);
  const [detectedPainPoints, setDetectedPainPoints] = useState<string[]>([]);

  // Reusable Talent & Location Kit Presets
  const [talentKits, setTalentKits] = useState<TalentKitPreset[]>(() => loadTalentKits());
  const [showSaveKitForm, setShowSaveKitForm] = useState(false);
  const [kitNameInput, setKitNameInput] = useState('');

  // Restore saved text draft once when opening a fresh generator (not editing an existing project)
  useEffect(() => {
    if (!isOpen || initialProject?.productName) return;
    try {
      const raw = window.localStorage.getItem(GENERATOR_DRAFT_STORAGE_KEY);
      if (!raw) return;
      const draft = JSON.parse(raw);
      if (!draft || typeof draft !== 'object') return;
      let restoredAny = false;
      if (typeof draft.productName === 'string' && draft.productName.trim() && !productName) {
        setProductName(draft.productName);
        restoredAny = true;
      }
      if (typeof draft.brandName === 'string' && draft.brandName && !brandName) setBrandName(draft.brandName);
      if (typeof draft.productUrl === 'string' && draft.productUrl && !productUrl) setProductUrl(draft.productUrl);
      if (typeof draft.productDescription === 'string' && draft.productDescription && !productDescription) {
        setProductDescription(draft.productDescription);
      }
      if (typeof draft.targetAudience === 'string' && draft.targetAudience && !targetAudience) {
        setTargetAudience(draft.targetAudience);
      }
      if (typeof draft.keySellingPoints === 'string' && draft.keySellingPoints && !keySellingPoints) {
        setKeySellingPoints(draft.keySellingPoints);
      }
      if (typeof draft.creativeBrief === 'string' && draft.creativeBrief && !creativeBrief) {
        setCreativeBrief(draft.creativeBrief);
      }
      if (typeof draft.videoGoal === 'string' && draft.videoGoal) setVideoGoal(draft.videoGoal);
      if (typeof draft.targetPlatform === 'string' && draft.targetPlatform) setTargetPlatform(draft.targetPlatform);
      if (typeof draft.targetDuration === 'number') setTargetDuration(draft.targetDuration);
      if (typeof draft.targetSceneCount === 'number') setTargetSceneCount(draft.targetSceneCount);
      if (typeof draft.consistencyLockEnabled === 'boolean') {
        setConsistencyLockEnabled(draft.consistencyLockEnabled);
      }
      if (draft.targetVideoGenerator === 'kling' || draft.targetVideoGenerator === 'runway' || draft.targetVideoGenerator === 'google_flow') {
        setTargetVideoGenerator(draft.targetVideoGenerator);
      }
      if (draft.aiTextOverlayMode === 'render_in_ai' || draft.aiTextOverlayMode === 'capcut_separate') {
        setAiTextOverlayMode(draft.aiTextOverlayMode);
      }
      if (!preferInitialCategory && typeof draft.category === 'string' && draft.category) setCategory(draft.category);
      if (typeof draft.persona === 'string' && draft.persona) setPersona(draft.persona as UGCPersona);
      if (typeof draft.tone === 'string' && draft.tone) setTone(draft.tone);
      if (typeof draft.cameraAngleStyle === 'string' && draft.cameraAngleStyle) setCameraAngleStyle(draft.cameraAngleStyle);
      if (Array.isArray(draft.preferredCameraAngles) && draft.preferredCameraAngles.length > 0) {
        setPreferredCameraAngles(draft.preferredCameraAngles.filter((a: unknown) => typeof a === 'string'));
      }
      if (typeof draft.exactLabelText === 'string' && draft.exactLabelText) setDetectedExactLabel(draft.exactLabelText);
      if (typeof draft.packagingColors === 'string' && draft.packagingColors) setDetectedPackagingColors(draft.packagingColors);
      if (typeof draft.productShapeMaterial === 'string' && draft.productShapeMaterial) setDetectedShapeMaterial(draft.productShapeMaterial);
      if (typeof draft.productMotif === 'string' && draft.productMotif) setDetectedProductMotif(draft.productMotif);
      if (typeof draft.talentOutfit === 'string' && draft.talentOutfit) setDetectedTalentOutfit(draft.talentOutfit);
      if (typeof draft.roomLocation === 'string' && draft.roomLocation) setDetectedRoomLocation(draft.roomLocation);
      if (restoredAny) setDraftRestoredNotice(true);
    } catch {
      // Ignore malformed draft in localStorage
    }
  }, [isOpen]);

  // Auto-save form text & options draft (excludes large base64 images)
  useEffect(() => {
    if (!isOpen || initialProject?.productName) return;
    if (!productName.trim() && !productDescription.trim() && !keySellingPoints.trim() && !creativeBrief.trim()) {
      return;
    }
    try {
      const payload = {
        productName,
        brandName,
        productUrl,
        productDescription,
        targetAudience,
        keySellingPoints,
        creativeBrief,
        videoGoal,
        targetPlatform,
        targetDuration,
        targetSceneCount,
        consistencyLockEnabled,
        targetVideoGenerator,
        aiTextOverlayMode,
        category,
        persona,
        tone,
        cameraAngleStyle,
        preferredCameraAngles,
        exactLabelText: detectedExactLabel || '',
        packagingColors: detectedPackagingColors || '',
        productShapeMaterial: detectedShapeMaterial || '',
        productMotif: detectedProductMotif || '',
        talentOutfit: detectedTalentOutfit || '',
        roomLocation: detectedRoomLocation || '',
      };
      window.localStorage.setItem(GENERATOR_DRAFT_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota errors
    }
  }, [
    isOpen,
    initialProject?.productName,
    productName,
    brandName,
    productUrl,
    productDescription,
    targetAudience,
    keySellingPoints,
    creativeBrief,
    videoGoal,
    targetPlatform,
    targetDuration,
    targetSceneCount,
    consistencyLockEnabled,
    targetVideoGenerator,
    aiTextOverlayMode,
    category,
    persona,
    tone,
    cameraAngleStyle,
    preferredCameraAngles,
    detectedExactLabel,
    detectedPackagingColors,
    detectedShapeMaterial,
    detectedProductMotif,
    detectedTalentOutfit,
    detectedRoomLocation,
  ]);

  const handleResetDraft = () => {
    try {
      window.localStorage.removeItem(GENERATOR_DRAFT_STORAGE_KEY);
    } catch {
      // Ignore
    }
    setProductName('');
    setBrandName('');
    setProductUrl('');
    setProductDescription('');
    setTargetAudience('');
    setKeySellingPoints('');
    setCreativeBrief('');
    setDetectedExactLabel(null);
    setDetectedPackagingColors(null);
    setDetectedShapeMaterial(null);
    setDetectedProductMotif(null);
    setDetectedTalentOutfit(null);
    setDetectedRoomLocation(null);
    setDraftRestoredNotice(false);
  };

  const smallLabelRiskDetected = hasSmallLabelRisk(
    `${productName} ${detectedExactLabel || ''} ${detectedShapeMaterial || ''} ${productDescription}`
  );

  if (!isOpen) return null;

  // Handle camera style preset selection
  const handleSelectCameraStyle = (style: CameraAngleStyleOption) => {
    setCameraAngleStyle(style.name);
    setPreferredCameraAngles(style.recommendedAngles);
    setDetectedCameraExplanation(null);
  };

  // Apply 1-click Shopee/TikTok high-GMV viral combo preset
  const handleApplyGmvCombo = (preset: GmvViralComboPreset) => {
    setCategory(preset.category);
    setAutoCreativeMode(false);
    setTargetPlatform(preset.platform);
    setTargetDuration(preset.targetDuration);
    setVideoGoal(preset.videoGoal);
    setPersona(preset.persona as UGCPersona);
    setIsCustomPersonaOpen(false);
    setDetectedPersonaExplanation(null);
    setTone(preset.tone);
    setCameraAngleStyle(preset.cameraAngleStyle);
    setDetectedCameraExplanation(null);
    const camMatch = CAMERA_ANGLE_STYLES.find((s) => s.name === preset.cameraAngleStyle);
    if (camMatch) setPreferredCameraAngles(camMatch.recommendedAngles);
  };

  // Toggle specific camera angle chip
  const handleToggleCameraAngle = (angle: string) => {
    setPreferredCameraAngles((prev) => {
      if (prev.includes(angle)) {
        // Keep at least 1
        if (prev.length <= 1) return prev;
        return prev.filter((a) => a !== angle);
      } else {
        return [...prev, angle];
      }
    });
  };

  // Filtered personas with search & group categories
  const filteredPersonas = EXTENDED_PERSONAS.filter((p) => {
    if (personaFilter !== 'Semua' && p.genderGroup !== personaFilter) {
      return false;
    }
    if (personaSearch.trim()) {
      const q = personaSearch.toLowerCase().trim();
      return (
        p.name.toLowerCase().includes(q) ||
        p.badge.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.sampleGreeting.toLowerCase().includes(q)
      );
    }
    return true;
  });

  // Filtered camera angles by category
  const filteredAngles = CAMERA_ANGLE_PRESETS.filter((angle) => {
    if (angleFilter === 'Semua') return true;
    const lower = angle.toLowerCase();
    if (angleFilter === 'Hanya Tangan / Faceless') {
      return isHandsOnlyAngle(angle) || lower.includes('swatch') || lower.includes('unboxing');
    }
    if (angleFilter === 'Close-up') {
      return lower.includes('close') || lower.includes('macro') || lower.includes('detail');
    }
    if (angleFilter === 'POV / Wide') {
      return lower.includes('pov') || lower.includes('wide') || lower.includes('shoulder') || lower.includes('flat') || lower.includes('bird');
    }
    if (angleFilter === 'Gerak / Dinamis') {
      return (
        lower.includes('orbit') ||
        lower.includes('tracking') ||
        lower.includes('pan') ||
        lower.includes('zoom') ||
        lower.includes('dutch') ||
        lower.includes('low') ||
        lower.includes('split') ||
        lower.includes('worm') ||
        lower.includes('mirror')
      );
    }
    return true;
  });

  const handleUploadReferenceFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setIsUploadingRefs(true);
    try {
      const uploadedDataUrls = await filesToReferenceImages(files, 8);
      if (uploadedDataUrls.length > 0) {
        setReferenceImages((prev) => {
          const combined = [...prev, ...uploadedDataUrls].slice(0, 8);
          if (!referenceImage && combined[0]) {
            setReferenceImage(combined[0]);
          }
          setReferenceRoles((prevRoles) => {
            const nextRoles: ReferenceRole[] = Array.from({ length: combined.length }, (_, idx) => {
              if (prevRoles[idx]) return prevRoles[idx];
              return idx === 0 ? 'product' : 'detail';
            });
            return nextRoles;
          });
          return combined;
        });
      }
    } finally {
      setIsUploadingRefs(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleAddReferenceUrl = () => {
    const trimmed = referenceImage.trim();
    if (!trimmed) return;
    setReferenceImages((prev) => {
      if (prev.includes(trimmed)) return prev;
      const combined = [...prev, trimmed].slice(0, 8);
      setReferenceRoles((prevRoles) =>
        Array.from({ length: combined.length }, (_, idx) => prevRoles[idx] || (idx === 0 ? 'product' : 'detail'))
      );
      return combined;
    });
  };

  const handleRemoveReferenceImage = (idx: number) => {
    setReferenceImages((prev) => {
      const next = prev.filter((_, i) => i !== idx);
      if (referenceImage === prev[idx]) {
        setReferenceImage(next[0] || '');
      }
      setReferenceRoles((prevRoles) => prevRoles.filter((_, i) => i !== idx));
      return next;
    });
  };

  const handleRoleChange = (idx: number, nextRole: ReferenceRole) => {
    setReferenceRoles((prev) => {
      const updated = Array.from(
        { length: Math.max(prev.length, referenceImages.length) },
        (_, i) => prev[i] || (i === 0 ? 'product' : 'detail')
      );
      updated[idx] = nextRole;
      return updated;
    });
  };

  const handleSaveCurrentTalentKit = () => {
    const activePersona = isCustomPersonaOpen && customPersonaText.trim() ? customPersonaText.trim() : persona;
    const presetName = kitNameInput.trim() || `Kit ${activePersona.split('/')[0].trim().slice(0, 20)}`;
    const talentIdx = referenceRoles.findIndex((r) => r === 'talent');
    const envIdx = referenceRoles.findIndex((r) => r === 'environment');

    const nextKits = saveTalentKit({
      name: presetName,
      persona: activePersona,
      tone,
      talentAppearance: `${activePersona} dengan gaya ${tone}`,
      environmentLighting: 'Natural single-direction daylight / clean indoor aesthetic',
      talentImage: talentIdx >= 0 ? referenceImages[talentIdx] : undefined,
      environmentImage: envIdx >= 0 ? referenceImages[envIdx] : undefined,
    });
    setTalentKits(nextKits);
    setKitNameInput('');
    setShowSaveKitForm(false);
  };

  const handleApplyTalentKit = (kit: TalentKitPreset) => {
    setPersona(kit.persona);
    setIsCustomPersonaOpen(false);
    if (kit.tone) setTone(kit.tone);

    const injectedImgs: string[] = [...referenceImages];
    const injectedRoles: ReferenceRole[] = Array.from(
      { length: referenceImages.length },
      (_, i) => referenceRoles[i] || (i === 0 ? 'product' : 'detail')
    );

    if (kit.talentImage && !injectedImgs.includes(kit.talentImage) && injectedImgs.length < 8) {
      injectedImgs.push(kit.talentImage);
      injectedRoles.push('talent');
    }
    if (kit.environmentImage && !injectedImgs.includes(kit.environmentImage) && injectedImgs.length < 8) {
      injectedImgs.push(kit.environmentImage);
      injectedRoles.push('environment');
    }
    setReferenceImages(injectedImgs);
    setReferenceRoles(injectedRoles);
  };

  const handleDeleteTalentKit = (id: string) => {
    const next = deleteTalentKit(id);
    setTalentKits(next);
  };

  // Handle Smart AI Auto-Detection from 1 single input (link + notes + optional reference images)
  const handleAutoDetect = async (shouldAutoGenerateAfterDetect = false) => {
    const trimmedInput = smartInput.trim();
    if (!trimmedInput && !productName.trim() && referenceImages.length === 0) {
      setDetectError('Masukkan link produk, keterangan, atau upload foto referensi terlebih dahulu.');
      return;
    }

    // Extract URL if present in input
    const urlMatch = trimmedInput.match(/https?:\/\/[^\s]+/i);
    const extractedUrl = urlMatch ? urlMatch[0] : productUrl;
    if (extractedUrl) setProductUrl(extractedUrl);

    const detectInputText = trimmedInput || productName;
    const cacheKey = buildAutoDetectCacheKey(detectInputText, referenceImages);
    type AutoDetectApiResponse = {
      success?: boolean;
      data?: AutoDetectResult;
      source?: 'gemini' | 'smart-heuristic';
      apiKeyPresent?: boolean;
      configuredKeyCount?: number;
      aiError?: string;
      aiErrorCode?: number;
      error?: string;
    };
    const cachedResponse = getCachedAutoDetectResult<AutoDetectApiResponse>(cacheKey);

    setIsDetecting(true);
    const isTikTok = extractedUrl?.toLowerCase().includes('tiktok');
    const isTokopedia = extractedUrl?.toLowerCase().includes('tokopedia') || extractedUrl?.toLowerCase().includes('tkp.me');
    const isShopee = extractedUrl?.toLowerCase().includes('shopee') || extractedUrl?.toLowerCase().includes('shope.ee');

    setDetectStep(
      cachedResponse
        ? '⚡ Memakai hasil deteksi produk tersimpan dari cache lokal (hemat kuota AI)...'
        : isTikTok
        ? '🔍 Mengakses link affiliate TikTok Shop & scraping info produk...'
        : isTokopedia
        ? '🔍 Mengakses link Tokopedia & scraping info produk...'
        : isShopee
        ? '🔍 Mengakses link Shopee & scraping info produk...'
        : '🔍 Menganalisis link, teks & foto referensi produk...'
    );
    setDetectError(null);
    setDetectSuccess(null);
    setDetectFallbackNotice(null);

    const stepTimer1 = setTimeout(() => {
      setDetectStep('⚡ Mengekstrak Nama Produk, USP, & Spesifikasi...');
    }, 600);

    const stepTimer2 = setTimeout(() => {
      setDetectStep('✨ Menyiapkan Rekomendasi Sudut Kamera & Alur UGC...');
    }, 1400);

    try {
      const skipDetectForSingleShot =
        shouldAutoGenerateAfterDetect &&
        !urlMatch?.[0] &&
        !productUrl.trim() &&
        referenceImages.length > 0 &&
        (productName.trim().length >= 3 || trimmedInput.length >= 6) &&
        !cachedResponse;

      const resData: AutoDetectApiResponse | null = skipDetectForSingleShot
        ? null
        : cachedResponse ||
          (await postJsonWithRetry<AutoDetectApiResponse>(
            '/api/auto-detect-product',
            {
              input: detectInputText,
              referenceImages: referenceImages.length > 0 ? referenceImages : undefined,
              referenceRoles: referenceImages.length > 0 ? referenceRoles : undefined,
            }
          ));

      clearTimeout(stepTimer1);
      clearTimeout(stepTimer2);

      if (resData && resData.source === 'gemini' && resData.data && !cachedResponse) {
        setCachedAutoDetectResult(cacheKey, {
          success: true,
          data: resData.data,
          source: resData.source,
        });
      }

      if (resData?.source === 'smart-heuristic') {
        setDetectFallbackNotice(
          classifyVisionFallbackReason({
            apiKeyPresent: resData.apiKeyPresent,
            configuredKeyCount: resData.configuredKeyCount,
            errorCode: resData.aiErrorCode,
            errorReason: resData.aiError,
          })
        );
      } else {
        setDetectFallbackNotice(null);
      }

      const detected: AutoDetectResult =
        resData && resData.data
          ? resData.data
          : (heuristicAutoDetect(
              detectInputText,
              extractedUrl || '',
              detectInputText
            ) as unknown as AutoDetectResult);

      // Apply detected values and track resolved local copies so handleAutoDetect(true) never passes stale state
      let resolvedCategory = category;
      let resolvedPersona: string = isCustomPersonaOpen && customPersonaText.trim() ? customPersonaText.trim() : persona;
      let resolvedTone = tone;
      let resolvedCameraStyle = cameraAngleStyle;
      let resolvedAngles = [...preferredCameraAngles];

      if (detected.productName) setProductName(detected.productName);
      if (detected.brandName) setBrandName(detected.brandName);
      if (detected.productUrl || extractedUrl) setProductUrl(detected.productUrl || extractedUrl);
      if (detected.category && !preferInitialCategory) {
        const catMatch = UGC_CATEGORIES.find(
          (c) =>
            c.name.toLowerCase() === detected.category?.toLowerCase() ||
            c.id.toLowerCase() === detected.category?.toLowerCase() ||
            c.badgeText.toLowerCase() === detected.category?.toLowerCase()
        );
        resolvedCategory = catMatch ? catMatch.name : detected.category;
        setCategory(resolvedCategory);
      }
      if (detected.productDescription) setProductDescription(detected.productDescription);
      if (detected.targetAudience) setTargetAudience(detected.targetAudience);

      let resolvedSellingPoints = (detected.keySellingPoints || keySellingPoints || '').trim();
      if (detected.keySellingPoints) setKeySellingPoints(detected.keySellingPoints);

      if (detected.persona) {
        const personaMatch = EXTENDED_PERSONAS.find(
          (p) => p.name.toLowerCase() === detected.persona?.toLowerCase()
        );
        resolvedPersona = personaMatch ? personaMatch.name : detected.persona;
        setPersona(resolvedPersona as UGCPersona);
        setIsCustomPersonaOpen(false);
      }
      if (detected.personaExplanation) setDetectedPersonaExplanation(detected.personaExplanation);
      if (detected.tone) {
        const toneMatch = VOICE_TONE_OPTIONS.find(
          (v) =>
            v.name.toLowerCase() === detected.tone?.toLowerCase() ||
            v.name.toLowerCase().includes(detected.tone?.toLowerCase() || '')
        );
        resolvedTone = toneMatch ? toneMatch.name : detected.tone;
        setTone(resolvedTone);
      }
      if (detected.cameraAngleStyle) {
        const styleMatch = CAMERA_ANGLE_STYLES.find(
          (s) => s.name.toLowerCase() === detected.cameraAngleStyle?.toLowerCase()
        );
        resolvedCameraStyle = styleMatch ? styleMatch.name : detected.cameraAngleStyle;
        setCameraAngleStyle(resolvedCameraStyle);
        if (styleMatch) {
          resolvedAngles = styleMatch.recommendedAngles;
          setPreferredCameraAngles(resolvedAngles);
        }
      }
      if (detected.cameraStyleExplanation) setDetectedCameraExplanation(detected.cameraStyleExplanation);
      if ((detected as any).preferredCameraAngles && Array.isArray((detected as any).preferredCameraAngles) && (detected as any).preferredCameraAngles.length > 0) {
        resolvedAngles = (detected as any).preferredCameraAngles;
        setPreferredCameraAngles(resolvedAngles);
      }
      if (detected.targetPlatform) setTargetPlatform(detected.targetPlatform);
      if (detected.targetDuration && !autoCreativeMode) setTargetDuration(detected.targetDuration);
      if (detected.detectedTags && Array.isArray(detected.detectedTags)) {
        setDetectTags(detected.detectedTags);
      }
      let resolvedDetectedRefs = [...referenceImages];
      let resolvedDetectedRoles: ReferenceRole[] = [...referenceRoles];
      if (detected.referenceImage || detected.imageUrl) {
        const detImg = detected.referenceImage || detected.imageUrl || '';
        setReferenceImage(detImg);
        if (detImg && !resolvedDetectedRefs.includes(detImg)) {
          resolvedDetectedRefs = [detImg, ...resolvedDetectedRefs].slice(0, 8);
          resolvedDetectedRoles = (['product', ...resolvedDetectedRoles] as ReferenceRole[]).slice(0, 8);
          setReferenceImages(resolvedDetectedRefs);
          setReferenceRoles(resolvedDetectedRoles);
        }
      }
      if (detected.price) setDetectedPrice(detected.price);
      if (detected.platform) setDetectedPlatformName(detected.platform);
      setDetectedExactLabel(detected.exactLabelText || null);
      setDetectedPackagingColors(detected.packagingColors || null);
      setDetectedShapeMaterial(detected.productShapeMaterial || null);
      if (detected.productMotif) setDetectedProductMotif(detected.productMotif);
      if (detected.talentOutfit) setDetectedTalentOutfit(detected.talentOutfit);
      if (detected.roomLocation) setDetectedRoomLocation(detected.roomLocation);
      setDetectedPainPoints(
        Array.isArray(detected.extractedPainPoints) ? detected.extractedPainPoints : []
      );
      if (
        Array.isArray(detected.extractedPainPoints) &&
        detected.extractedPainPoints.length > 0 &&
        (!resolvedSellingPoints || !resolvedSellingPoints.includes(detected.extractedPainPoints[0]))
      ) {
        const painSnippet = detected.extractedPainPoints.slice(0, 2).join(', ');
        resolvedSellingPoints = resolvedSellingPoints
          ? `${resolvedSellingPoints} • Solusi keluhan: ${painSnippet}`
          : `Mengatasi keluhan: ${painSnippet}`;
        setKeySellingPoints(resolvedSellingPoints);
      }

      setDetectSuccess(detected.detectionSummary || `Berhasil mendeteksi "${detected.productName}"`);
      setHighlightFields(true);
      setTimeout(() => setHighlightFields(false), 2500);

      // Auto-generate directly if requested
      if (shouldAutoGenerateAfterDetect && detected.productName) {
        const primaryRef = (detected.referenceImage || detected.imageUrl || resolvedDetectedRefs[0] || referenceImage).trim() || undefined;
        const allRefs =
          resolvedDetectedRefs.length > 0
            ? resolvedDetectedRefs
            : primaryRef
            ? [primaryRef]
            : undefined;
        const alignedRoles = allRefs
          ? allRefs.map((_, i) => resolvedDetectedRoles[i] || (i === 0 ? 'product' : 'detail'))
          : undefined;

        await onGenerate({
          category: autoCreativeMode && !preferInitialCategory ? 'Auto (AI Tentukan)' : resolvedCategory,
          productName: detected.productName.trim(),
          brandName: (detected.brandName || brandName).trim(),
          productUrl: extractedUrl,
          referenceImage: primaryRef,
          referenceImages: allRefs,
          referenceRoles: alignedRoles,
          exactLabelText: (detected.exactLabelText || detectedExactLabel || '').trim() || undefined,
          packagingColors: (detected.packagingColors || detectedPackagingColors || '').trim() || undefined,
          productShapeMaterial: (detected.productShapeMaterial || detectedShapeMaterial || '').trim() || undefined,
          productMotif: (detected.productMotif || detectedProductMotif || '').trim() || undefined,
          talentOutfit: (detected.talentOutfit || detectedTalentOutfit || '').trim() || undefined,
          roomLocation: (detected.roomLocation || detectedRoomLocation || '').trim() || undefined,
          productDescription: (detected.productDescription || '').trim(),
          targetAudience: (detected.targetAudience || '').trim(),
          keySellingPoints: resolvedSellingPoints,
          videoGoal,
          creativeBrief: creativeBrief.trim() || undefined,
          autoCreativeMode: preferInitialCategory ? false : autoCreativeMode,
          persona: resolvedPersona as UGCPersona,
          tone: resolvedTone,
          cameraAngleStyle: resolvedCameraStyle,
          preferredCameraAngles: resolvedAngles,
          targetDuration: autoCreativeMode && targetDuration === 0 ? 0 : (targetDuration || detected.targetDuration || 0),
          targetSceneCount: targetSceneCount > 0 ? targetSceneCount : 0,
          targetPlatform: detected.targetPlatform || targetPlatform,
          language,
          physicsConsistencyCheck,
          consistencyLockEnabled,
          targetVideoGenerator,
          aiTextOverlayMode,
        });
        try {
          window.localStorage.removeItem(GENERATOR_DRAFT_STORAGE_KEY);
        } catch {
          // Ignore
        }
        onClose();
      }
    } catch (err: any) {
      console.error('Auto detect error:', err);
      setDetectError(err.message || 'Gagal mengekstrak data dari link.');
    } finally {
      setIsDetecting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!productName.trim()) {
      setDetectError('Nama produk wajib diisi.');
      return;
    }

    let activeUrl = productUrl;
    if (!activeUrl && smartInput.trim()) {
      const match = smartInput.match(/https?:\/\/[^\s]+/i);
      if (match) activeUrl = match[0];
    }

    const finalPersona = isCustomPersonaOpen && customPersonaText.trim()
      ? customPersonaText.trim()
      : persona;

    const mergedRefs =
      referenceImages.length > 0
        ? referenceImages
        : referenceImage.trim()
        ? [referenceImage.trim()]
        : undefined;
    const alignedRoles = mergedRefs
      ? mergedRefs.map((_, i) => referenceRoles[i] || (i === 0 ? 'product' : 'detail'))
      : undefined;

    await onGenerate({
      category,
      productName: productName.trim() || 'Produk Unggulan',
      brandName: brandName.trim(),
      productUrl: activeUrl,
      referenceImage: mergedRefs?.[0] || referenceImage.trim() || undefined,
      referenceImages: mergedRefs,
      referenceRoles: alignedRoles,
      exactLabelText: detectedExactLabel?.trim() || undefined,
      packagingColors: detectedPackagingColors?.trim() || undefined,
      productShapeMaterial: detectedShapeMaterial?.trim() || undefined,
      productMotif: detectedProductMotif?.trim() || undefined,
      talentOutfit: detectedTalentOutfit?.trim() || undefined,
      roomLocation: detectedRoomLocation?.trim() || undefined,
      productDescription: productDescription.trim(),
      targetAudience: targetAudience.trim(),
      keySellingPoints: keySellingPoints.trim(),
      videoGoal,
      creativeBrief: creativeBrief.trim() || undefined,
      autoCreativeMode,
      persona: finalPersona,
      personaExplanation: detectedPersonaExplanation || undefined,
      tone,
      cameraAngleStyle,
      cameraStyleExplanation: detectedCameraExplanation || undefined,
      preferredCameraAngles,
      targetDuration,
      targetSceneCount: targetSceneCount > 0 ? targetSceneCount : 0,
      targetPlatform,
      language,
      physicsConsistencyCheck,
      consistencyLockEnabled,
      targetVideoGenerator,
      aiTextOverlayMode,
    });
    try {
      window.localStorage.removeItem(GENERATOR_DRAFT_STORAGE_KEY);
    } catch {
      // Ignore
    }
    onClose();
  };

  const handlePasteClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        setSmartInput(text);
        setDetectError(null);
      }
    } catch (err) {
      console.warn('Clipboard read failed:', err);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 md:p-6 bg-black/80 backdrop-blur-md animate-fadeIn font-sans">
      <div className="bg-[#0f1422] border border-[#23304d] rounded-3xl w-full max-w-4xl max-h-[94vh] flex flex-col shadow-2xl overflow-hidden">
        
        {/* Modal Header */}
        <div className="p-4 md:p-5 border-b border-[#1f2a42] flex items-center justify-between bg-gradient-to-r from-[#141b2e] via-[#111728] to-[#101625]">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-tr from-purple-600 to-indigo-600 border border-purple-400/40 flex items-center justify-center text-white shadow-lg shadow-purple-900/40">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-extrabold text-white tracking-tight flex items-center gap-2">
                <span>Studio Deteksi & Generator Naskah UGC</span>
                <span className="text-[10px] bg-purple-950 text-purple-300 border border-purple-700/50 px-2 py-0.5 rounded-full font-bold">
                  AI PRO
                </span>
              </h2>
              <p className="text-xs text-slate-400">
                Deteksi otomatis link & produk, pilih sudut kamera (termasuk mode Hands-Only), dan sesuaikan persona talent.
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-[#1a2338] transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-4 md:p-6 space-y-6 custom-scrollbar">
          
          {/* UNIFIED INPUT BOX: Link & Keterangan Produk */}
          <div className="p-4 rounded-2xl bg-gradient-to-br from-[#121929] to-[#0e1322] border border-purple-500/40 shadow-lg relative overflow-hidden">
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <div className="w-6 h-6 rounded-lg bg-purple-600/30 border border-purple-500/50 flex items-center justify-center text-purple-300">
                    <Zap className="w-3.5 h-3.5" />
                  </div>
                  <label className="text-xs font-bold text-white uppercase tracking-wider">
                    Input Link / Keterangan Produk (Deteksi Otomatis)
                  </label>
                </div>
                
                <button
                  type="button"
                  onClick={handlePasteClipboard}
                  className="text-[11px] font-semibold text-purple-300 hover:text-purple-200 bg-purple-950/60 hover:bg-purple-900/60 border border-purple-700/40 px-2.5 py-1 rounded-lg transition-colors flex items-center gap-1"
                >
                  <span>Tempel Clipboard</span>
                </button>
              </div>

              <div className="relative">
                <textarea
                  rows={2}
                  value={smartInput}
                  onChange={(e) => {
                    setSmartInput(e.target.value);
                    if (detectError) setDetectError(null);
                  }}
                  placeholder="Paste link TikTok Shop, Shopee Video, Tokopedia, atau ketik nama & manfaat produk di sini..."
                  className="w-full bg-[#090d17] border border-[#212c44] focus:border-purple-500 rounded-xl p-3 text-xs text-slate-100 placeholder-slate-500 outline-none leading-relaxed transition-all resize-y"
                />
              </div>

              {/* Quick Sample Link Pills */}
              <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                <span className="text-[10px] text-slate-500 font-semibold">Contoh Link:</span>
                <button
                  type="button"
                  onClick={() => {
                    setSmartInput('https://vt.tiktok.com/ZS2mSagoDiet/ - Sago Slimming Green Coffee diet sehat');
                    if (detectError) setDetectError(null);
                  }}
                  className="text-[10px] text-slate-300 hover:text-purple-200 bg-[#141b2b] hover:bg-purple-950/60 border border-[#23304d] px-2 py-0.5 rounded-lg transition-colors"
                >
                  🎬 TikTok: Sago Coffee
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSmartInput('https://tokopedia.link/somethinc-serum - Somethinc Niacinamide 10% Barrier Serum');
                    if (detectError) setDetectError(null);
                  }}
                  className="text-[10px] text-slate-300 hover:text-purple-200 bg-[#141b2b] hover:bg-purple-950/60 border border-[#23304d] px-2 py-0.5 rounded-lg transition-colors"
                >
                  🛍️ Tokopedia: Somethinc Serum
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSmartInput('https://s.shopee.co.id/skintific-gel - Skintific 5X Ceramide Barrier Moisture Gel');
                    if (detectError) setDetectError(null);
                  }}
                  className="text-[10px] text-slate-300 hover:text-purple-200 bg-[#141b2b] hover:bg-purple-950/60 border border-[#23304d] px-2 py-0.5 rounded-lg transition-colors"
                >
                  💄 Shopee: Skintific Gel
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="text-[11px] text-slate-400 flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-ping" />
                  <span>Mengekstrak otomatis: Nama, USP, Persona, Target Durasi, dan Angle Kamera.</span>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleAutoDetect(false)}
                    disabled={isDetecting || isGenerating}
                    className="flex items-center gap-1.5 bg-[#172033] hover:bg-[#1f2b45] text-purple-200 border border-purple-500/40 text-xs font-bold px-3 py-1.5 rounded-xl transition-all active:scale-95 disabled:opacity-50"
                  >
                    {isDetecting ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-purple-400" />
                    ) : (
                      <Zap className="w-3.5 h-3.5 text-amber-400" />
                    )}
                    <span>{isDetecting ? 'Menganalisis...' : 'Deteksi Otomatis'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleAutoDetect(true)}
                    disabled={isDetecting || isGenerating}
                    className="flex items-center gap-1.5 bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white text-xs font-bold px-3.5 py-1.5 rounded-xl shadow-md transition-all active:scale-95 disabled:opacity-50 border border-purple-400/40"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-purple-200" />
                    <span>Deteksi & Langsung Generate</span>
                  </button>
                </div>
              </div>

              {/* Status / Feedback Banner */}
              {isDetecting && (
                <div className="flex items-center gap-2 p-2.5 rounded-xl bg-purple-950/40 border border-purple-500/30 text-xs text-purple-200 animate-pulse">
                  <Loader2 className="w-4 h-4 animate-spin text-purple-400 shrink-0" />
                  <span>{detectStep}</span>
                </div>
              )}

              {detectSuccess && (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 rounded-xl bg-emerald-950/60 border border-emerald-600/40 text-xs text-emerald-200">
                  <div className="flex items-center gap-2 flex-1 truncate">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    <div className="truncate">
                      <span className="font-bold">Berhasil: </span>
                      <span>{detectSuccess}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                    {detectedExactLabel && (
                      <span className="text-[10px] bg-indigo-900/70 text-indigo-200 px-1.5 py-0.5 rounded border border-indigo-600/50 font-mono font-bold">
                        OCR: {detectedExactLabel}
                      </span>
                    )}
                    {detectedPlatformName && (
                      <span className="text-[10px] bg-purple-900/60 text-purple-200 px-1.5 py-0.5 rounded border border-purple-700/50 font-bold">
                        {detectedPlatformName}
                      </span>
                    )}
                    {detectedPrice && (
                      <span className="text-[10px] bg-amber-900/60 text-amber-200 px-1.5 py-0.5 rounded border border-amber-700/50 font-bold">
                        💰 {detectedPrice}
                      </span>
                    )}
                    {detectedPainPoints.slice(0, 2).map((pain, idx) => (
                      <span key={`pain_${idx}`} className="text-[10px] bg-amber-950/70 text-amber-200 px-1.5 py-0.5 rounded border border-amber-700/50">
                        Pain: {pain}
                      </span>
                    ))}
                    {detectTags.length > 0 && (
                      <>
                        {detectTags.map((tag, i) => (
                          <span key={i} className="text-[10px] bg-emerald-900/60 text-emerald-300 px-1.5 py-0.2 rounded border border-emerald-700/50">
                            #{tag}
                          </span>
                        ))}
                      </>
                    )}
                  </div>
                </div>
              )}

              {detectFallbackNotice && (
                <div className="flex items-start gap-2 p-2.5 rounded-xl bg-amber-950/50 border border-amber-600/40 text-xs text-amber-100">
                  <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <div className="font-semibold text-amber-200">
                      Analisis Heuristik Lokal ({detectFallbackNotice.badge}): {detectFallbackNotice.headline}
                    </div>
                    <div className="text-[11px] text-amber-200/80">
                      {detectFallbackNotice.detail} {detectFallbackNotice.actionHint}
                    </div>
                  </div>
                </div>
              )}

              {detectError && (
                <div className="flex items-center gap-2 p-2.5 rounded-xl bg-rose-950/60 border border-rose-600/40 text-xs text-rose-200">
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                  <span>{detectError}</span>
                </div>
              )}
            </div>
          </div>

          {/* PARAMETERS FORM SECTION */}
          <form onSubmit={handleSubmit} className="space-y-5">
            {draftRestoredNotice && (
              <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-indigo-950/50 border border-indigo-500/40 text-[11px] text-indigo-200">
                <span>Draf form sebelumnya dipulihkan otomatis dari penyimpanan lokal.</span>
                <button
                  type="button"
                  onClick={handleResetDraft}
                  className="shrink-0 px-2 py-1 rounded-lg bg-indigo-900/70 hover:bg-indigo-800 text-indigo-100 font-semibold transition-colors cursor-pointer"
                >
                  Reset Draf
                </button>
              </div>
            )}

            {/* LANGKAH 1: INFORMASI PRODUK & IDENTITAS VISUAL */}
            <div className="p-4 rounded-2xl bg-[#111726] border border-[#1e2940] space-y-3.5">
              <div className="flex items-center justify-between border-b border-[#1c273e] pb-2.5">
                <div className="flex items-center gap-2">
                  <div className="w-7 h-7 rounded-lg bg-purple-950/80 border border-purple-600/50 flex items-center justify-center text-purple-300">
                    <FileText className="w-4 h-4" />
                  </div>
                  <div>
                    <span className="text-xs font-bold text-white uppercase tracking-wider flex items-center gap-1.5">
                      <span className="text-[10px] font-mono bg-purple-900/70 text-purple-200 px-1.5 py-0.5 rounded border border-purple-500/40">1</span>
                      <span>Informasi Produk (Hasil Deteksi / Input Manual)</span>
                    </span>
                    <p className="text-[11px] text-slate-400">
                      Tinjau data produk, foto referensi, deskripsi, dan keunggulan utama sebelum memilih strategi konten.
                    </p>
                  </div>
                </div>
              </div>

              <div className="space-y-3">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  {/* Nama Produk */}
                  <div className="md:col-span-1">
                    <label className="block text-[11px] font-bold text-slate-300 uppercase tracking-wider mb-1">
                      Nama Produk <span className="text-rose-400">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      value={productName}
                      onChange={(e) => setProductName(e.target.value)}
                      placeholder="e.g. Somethinc Niacinamide Serum"
                      className={`w-full bg-[#141b2b] border rounded-xl px-3 py-2 text-sm text-slate-100 outline-none font-medium transition-all ${
                        highlightFields ? 'border-purple-400 bg-purple-950/30' : 'border-[#23304d] focus:border-purple-500'
                      }`}
                    />
                  </div>

                  {/* Brand / Merk Resmi */}
                  <div className="md:col-span-1">
                    <label className="block text-[11px] font-bold text-slate-300 uppercase tracking-wider mb-1">
                      Brand / Merk Resmi (Opsional)
                    </label>
                    <input
                      type="text"
                      value={brandName}
                      onChange={(e) => setBrandName(e.target.value)}
                      placeholder="e.g. Somethinc, Scarlett, Erigo"
                      className="w-full bg-[#141b2b] border border-[#23304d] focus:border-purple-500 rounded-xl px-3 py-2 text-xs text-slate-100 outline-none transition-all"
                    />
                  </div>

                  {/* Link Asal Produk */}
                  <div className="md:col-span-1">
                    <label className="block text-[11px] font-bold text-slate-300 uppercase tracking-wider mb-1">
                      Link Rujukan / Asal Produk (Opsional)
                    </label>
                    <input
                      type="url"
                      value={productUrl}
                      onChange={(e) => setProductUrl(e.target.value)}
                      placeholder="https://tiktok.com/... atau https://shopee.co.id/..."
                      className="w-full bg-[#141b2b] border border-[#23304d] focus:border-purple-500 rounded-xl px-3 py-2 text-xs text-purple-300 outline-none transition-all font-mono"
                    />
                  </div>
                </div>

                {/* Multi-Image Reference Uploader (Storyboard & Google Flow Video UGC) */}
                <div className="bg-[#0b101c] border border-cyan-900/50 rounded-2xl p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="text-[11px] font-bold text-cyan-300 uppercase tracking-wider flex items-center gap-1.5">
                      <ImageIcon className="w-3.5 h-3.5 text-cyan-400" />
                      <span>Upload Gambar Referensi Produk (Multi-Image untuk Storyboard & Google Flow)</span>
                    </label>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[9px] bg-cyan-950 text-cyan-300 border border-cyan-800/80 px-2 py-0.5 rounded font-mono font-bold">
                        {referenceImages.length > 0 ? `${referenceImages.length} Foto Referensi Aktif` : 'Multi-Upload Ready'}
                      </span>
                      {referenceImages.length > 0 && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleAutoDetect(false)}
                            disabled={isDetecting}
                            className="text-[10px] font-bold text-indigo-200 hover:text-white bg-indigo-950/80 hover:bg-indigo-800 border border-indigo-600/60 px-2 py-0.5 rounded flex items-center gap-1 transition-colors cursor-pointer"
                            title="Baca warna, bentuk, tombol & logo dari foto referensi dengan Vision AI"
                          >
                            <Sparkles className="w-2.5 h-2.5 text-indigo-300" />
                            <span>{isDetecting ? 'Menganalisis...' : 'Analisis Foto (Vision AI)'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setReferenceImages([]);
                              setReferenceRoles([]);
                              setReferenceImage('');
                              setDetectedExactLabel(null);
                              setDetectedPackagingColors(null);
                              setDetectedShapeMaterial(null);
                            }}
                            className="text-[10px] text-red-300 hover:text-red-200 bg-red-950/50 border border-red-800/50 px-2 py-0.5 rounded flex items-center gap-1 transition-colors"
                          >
                            <Trash2 className="w-2.5 h-2.5" />
                            <span>Reset</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Upload Multi-File Button + URL Input */}
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/*"
                      multiple
                      onChange={(e) => handleUploadReferenceFiles(e.target.files)}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={isUploadingRefs}
                      className="flex items-center justify-center gap-1.5 bg-gradient-to-r from-cyan-600 to-teal-600 hover:from-cyan-500 hover:to-teal-500 text-white text-xs font-bold px-3.5 py-2 rounded-xl shadow-sm transition-all shrink-0 cursor-pointer"
                    >
                      {isUploadingRefs ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>Memproses Foto...</span>
                        </>
                      ) : (
                        <>
                          <Upload className="w-3.5 h-3.5" />
                          <span>Upload Foto Referensi (Bisa Banyak)</span>
                        </>
                      )}
                    </button>

                    <div className="flex-1 flex items-center gap-1.5">
                      <input
                        type="text"
                        value={referenceImage.startsWith('data:') ? '' : referenceImage}
                        onChange={(e) => setReferenceImage(e.target.value)}
                        placeholder="Atau tempel URL Gambar Produk (https://...)"
                        className="flex-1 bg-[#121929] border border-cyan-950 focus:border-cyan-500 rounded-xl px-3 py-2 text-xs text-cyan-200 placeholder-slate-500 outline-none transition-all font-mono"
                      />
                      {referenceImage && !referenceImage.startsWith('data:') && (
                        <button
                          type="button"
                          onClick={handleAddReferenceUrl}
                          className="bg-cyan-950 hover:bg-cyan-900 text-cyan-300 border border-cyan-700/60 px-2.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1 shrink-0 transition-colors"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>Tambah</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Multi-Image Thumbnails Gallery with Role Selector & Active AI Priority Badge */}
                  <ReferenceGalleryStrip
                    referenceImages={referenceImages}
                    referenceRoles={referenceRoles}
                    onRoleChange={handleRoleChange}
                    onRemoveImage={handleRemoveReferenceImage}
                    onAddMoreClick={() => fileInputRef.current?.click()}
                    maxAiSlots={4}
                  />

                  {referenceImages.length > 0 && (
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-2 pt-2 border-t border-cyan-900/40">
                      <div>
                        <label className="block text-[9px] font-bold text-cyan-300 uppercase mb-0.5">
                          Kunci Warna &amp; Aksen Foto
                        </label>
                        <input
                          type="text"
                          value={detectedPackagingColors || ''}
                          onChange={(e) => setDetectedPackagingColors(e.target.value)}
                          placeholder="mis. pink pastel konsisten / navy doff"
                          className="w-full bg-[#080d17] border border-cyan-900/60 focus:border-cyan-400 rounded-lg px-2 py-1 text-[11px] text-cyan-100 placeholder-slate-500 outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[9px] font-bold text-cyan-300 uppercase mb-0.5">
                          Kunci Bentuk, Bahan &amp; Detail
                        </label>
                        <input
                          type="text"
                          value={detectedShapeMaterial || ''}
                          onChange={(e) => setDetectedShapeMaterial(e.target.value)}
                          placeholder="mis. daster kaos lengan pendek leher bulat"
                          className="w-full bg-[#080d17] border border-cyan-900/60 focus:border-cyan-400 rounded-lg px-2 py-1 text-[11px] text-cyan-100 placeholder-slate-500 outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[9px] font-bold text-cyan-300 uppercase mb-0.5">
                          Kunci Teks / Logo / Label Persis
                        </label>
                        <input
                          type="text"
                          value={detectedExactLabel || ''}
                          onChange={(e) => setDetectedExactLabel(e.target.value)}
                          placeholder="mis. label asli produk tanpa teks tambahan"
                          className="w-full bg-[#080d17] border border-cyan-900/60 focus:border-cyan-400 rounded-lg px-2 py-1 text-[11px] text-cyan-100 placeholder-slate-500 outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[9px] font-bold text-cyan-300 uppercase mb-0.5">
                          Kunci Motif Utama (Anti-Berubah)
                        </label>
                        <input
                          type="text"
                          value={detectedProductMotif || ''}
                          onChange={(e) => setDetectedProductMotif(e.target.value)}
                          placeholder="mis. kelinci putih bermata tertutup, pipi pink, kaki kuning, tanpa hati"
                          className="w-full bg-[#080d17] border border-cyan-900/60 focus:border-cyan-400 rounded-lg px-2 py-1 text-[11px] text-cyan-100 placeholder-slate-500 outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[9px] font-bold text-cyan-300 uppercase mb-0.5">
                          Kunci Outfit Talent
                        </label>
                        <input
                          type="text"
                          value={detectedTalentOutfit || ''}
                          onChange={(e) => setDetectedTalentOutfit(e.target.value)}
                          placeholder="mis. tunik beige + hijab senada di semua klip"
                          className="w-full bg-[#080d17] border border-cyan-900/60 focus:border-cyan-400 rounded-lg px-2 py-1 text-[11px] text-cyan-100 placeholder-slate-500 outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[9px] font-bold text-cyan-300 uppercase mb-0.5">
                          Kunci Ruangan / Lokasi
                        </label>
                        <input
                          type="text"
                          value={detectedRoomLocation || ''}
                          onChange={(e) => setDetectedRoomLocation(e.target.value)}
                          placeholder="mis. kamar tidur gorden krem & cahaya jendela natural"
                          className="w-full bg-[#080d17] border border-cyan-900/60 focus:border-cyan-400 rounded-lg px-2 py-1 text-[11px] text-cyan-100 placeholder-slate-500 outline-none"
                        />
                      </div>
                    </div>
                  )}

                  <p className="text-[11px] text-cyan-200/80 italic">
                    ✨ Klik <strong>Analisis Foto (Vision AI)</strong> untuk membaca warna, bentuk, tombol &amp; logo otomatis dari foto, atau isi manual di atas agar tiap adegan &amp; prompt Google Flow 100% identik dengan foto Anda!
                  </p>
                </div>

                {/* Deskripsi & USP */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-300 uppercase tracking-wider mb-1">
                      Deskripsi Ringkas Produk
                    </label>
                    <textarea
                      rows={2}
                      value={productDescription}
                      onChange={(e) => setProductDescription(e.target.value)}
                      placeholder="Jelaskan produk secara ringkas, manfaat atau fungsinya..."
                      className={`w-full bg-[#141b2b] border rounded-xl px-3 py-2 text-xs text-slate-100 outline-none transition-all ${
                        highlightFields ? 'border-purple-400 bg-purple-950/30' : 'border-[#23304d] focus:border-purple-500'
                      }`}
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-300 uppercase tracking-wider mb-1">
                      Poin Penjualan Utama (USP / Keunggulan)
                    </label>
                    <textarea
                      rows={2}
                      value={keySellingPoints}
                      onChange={(e) => setKeySellingPoints(e.target.value)}
                      placeholder="e.g. Hasil cepat 7 hari, diskon 50%, BPOM & Halal, praktis..."
                      className={`w-full bg-[#141b2b] border rounded-xl px-3 py-2 text-xs text-slate-100 outline-none transition-all ${
                        highlightFields ? 'border-purple-400 bg-purple-950/30' : 'border-[#23304d] focus:border-purple-500'
                      }`}
                    />
                  </div>
                </div>

              </div>
            </div>

            {/* LANGKAH 2: STRATEGI KONTEN & PRESET KOMBO GMV VIRAL */}
            <div className="p-4 rounded-2xl bg-[#111726] border border-[#1e2940] space-y-3.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#1c273e] pb-2.5">
                <div className="flex items-center gap-2">
                  <div className="w-7 h-7 rounded-lg bg-rose-950/80 border border-rose-500/50 flex items-center justify-center text-rose-300">
                    <Target className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="text-xs font-bold text-white uppercase tracking-wider flex items-center gap-1.5">
                      <span className="text-[10px] font-mono bg-rose-900/70 text-rose-200 px-1.5 py-0.5 rounded border border-rose-500/40">2</span>
                      <span>Strategi Konten &amp; Preset Kombo GMV Viral</span>
                    </h3>
                    <p className="text-[11px] text-slate-400">
                      Tentukan tujuan video atau pilih 1 kombo Shopee &amp; TikTok untuk menyinkronkan format, kamera, persona, tone &amp; durasi.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={autoCreativeMode}
                  onClick={() => setAutoCreativeMode((prev) => !prev)}
                  className={`shrink-0 px-3 py-1.5 rounded-xl text-[11px] font-bold border transition-all cursor-pointer ${
                    autoCreativeMode
                      ? 'bg-purple-600/25 border-purple-400/60 text-purple-200'
                      : 'bg-[#141b2b] border-[#23304d] text-slate-400'
                  }`}
                >
                  {autoCreativeMode ? 'Mode Adaptif AI: Aktif' : 'Mode Adaptif AI: Manual'}
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-300 uppercase tracking-wider mb-1">
                    Tujuan Video (Video Goal)
                  </label>
                  <select
                    value={videoGoal}
                    onChange={(e) => setVideoGoal(e.target.value)}
                    className="w-full bg-[#141b2b] border border-[#23304d] focus:border-purple-500 rounded-xl px-3 py-2 text-xs text-slate-100 outline-none transition-all"
                  >
                    <option value="Auto (AI Tentukan)">Auto — Biarkan AI Tentukan Strategi Terbaik</option>
                    <option value="Konversi Checkout Cepat">Konversi Checkout Cepat (Hard/Urgent Proof)</option>
                    <option value="Edukasi & Bangun Kepercayaan">Edukasi &amp; Bangun Kepercayaan (Problem-Proof)</option>
                    <option value="Soft Selling Storytelling">Soft Selling Storytelling (Curhat / Daily Life)</option>
                    <option value="Demo Tekstur / ASMR">Demo Tekstur &amp; Detail Sensorik (ASMR / Visual)</option>
                    <option value="FYP Viral / Awareness">FYP Viral / Awareness (Hook Penasaran &amp; Shareable)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-300 uppercase tracking-wider mb-1">
                    Brief Bebas / Konsep Khusus (Opsional)
                  </label>
                  <textarea
                    rows={2}
                    value={creativeBrief}
                    onChange={(e) => setCreativeBrief(e.target.value)}
                    placeholder="Contoh: Fokus ke ibu kerja yang buru-buru pagi, tone hangat jujur, hindari gaya jualan keras, sorot detail label..."
                    className="w-full bg-[#141b2b] border border-[#23304d] focus:border-purple-500 rounded-xl px-3 py-2 text-xs text-slate-100 placeholder-slate-500 outline-none transition-all"
                  />
                </div>
              </div>

              {/* Pintasan 1-Klik Kombo GMV Viral */}
              <div className="pt-2.5 border-t border-[#1c273e] space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5">
                    <Flame className="w-3.5 h-3.5 text-rose-400" />
                    <span className="text-[11px] font-bold text-slate-200 uppercase tracking-wider">
                      Preset Kombo GMV Viral (Shopee &amp; TikTok) — Opsional 1 Klik
                    </span>
                  </div>
                  <span className="text-[10px] text-rose-200 bg-rose-950/80 border border-rose-500/40 px-2 py-0.5 rounded-full font-semibold">
                    Format aktif: {category}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                  {GMV_VIRAL_COMBO_PRESETS.map((preset) => {
                    const isActive =
                      category === preset.category &&
                      cameraAngleStyle === preset.cameraAngleStyle &&
                      persona === preset.persona;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => handleApplyGmvCombo(preset)}
                        className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                          isActive
                            ? 'bg-rose-950/70 border-rose-400/80 text-white shadow-md shadow-rose-950/50'
                            : 'bg-[#0f1523]/90 border-[#24304b] text-slate-300 hover:border-rose-400/50 hover:bg-[#161e31]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5 mb-0.5">
                          <span className="text-[11px] font-bold text-white leading-tight truncate">{preset.label}</span>
                          <span className="text-[9px] font-mono font-semibold text-amber-300 bg-amber-950/70 border border-amber-500/30 px-1.5 py-0.5 rounded shrink-0">
                            {preset.badge}
                          </span>
                        </div>
                        <p className="text-[10px] text-slate-400 line-clamp-2 leading-snug">{preset.description}</p>
                      </button>
                    );
                  })}
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400 bg-[#0d1320] border border-[#1a243a] rounded-xl px-2.5 py-1.5">
                  <span className="text-slate-300 font-semibold">Konfigurasi aktif:</span>
                  <span className="text-purple-200">{targetPlatform}</span>
                  <span>•</span>
                  <span className="text-amber-200">{targetDuration > 0 ? `${targetDuration}s` : 'Durasi Auto'}</span>
                  <span>•</span>
                  <span className="text-sky-200 truncate max-w-[210px]">{cameraAngleStyle}</span>
                  <span>•</span>
                  <span className="text-emerald-200 truncate max-w-[210px]">{persona}</span>
                </div>
              </div>
            </div>

            {/* LANGKAH 3: OPSI SUDUT KAMERA (CAMERA ANGLES) DALAM PEMBUATAN STORYBOARD OTOMATIS */}
            <div className="p-4 rounded-2xl bg-[#111726] border border-[#1e2940] space-y-3.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#1c273e] pb-2.5">
                <div className="flex items-center gap-2">
                  <div className="w-7 h-7 rounded-lg bg-sky-950/80 border border-sky-600/50 flex items-center justify-center text-sky-300">
                    <Camera className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="text-xs font-bold text-white uppercase tracking-wider flex items-center gap-1.5">
                      <span className="text-[10px] font-mono bg-sky-900/70 text-sky-200 px-1.5 py-0.5 rounded border border-sky-500/40">3</span>
                      <span>Opsi Sudut Kamera Storyboard (Camera Angles)</span>
                      <span className="text-[10px] bg-sky-900/60 text-sky-300 px-1.5 py-0.5 rounded font-mono font-semibold">
                        {CAMERA_ANGLE_STYLES.length} Gaya & {CAMERA_ANGLE_PRESETS.length} Sudut
                      </span>
                    </h3>
                    <p className="text-[11px] text-slate-400">
                      Pilih gaya komposisi kamera otomatis untuk video vertikal TikTok/Reels 9:16
                    </p>
                  </div>
                </div>

                <span className="text-[10px] bg-sky-950 text-sky-300 border border-sky-700/50 px-2.5 py-0.5 rounded-full font-bold self-start sm:self-auto">
                  {cameraAngleStyle}
                </span>
              </div>

              {/* Preset Gaya Kamera */}
              <div>
                {detectedCameraExplanation && (
                  <div className="mb-2.5 p-2.5 rounded-xl bg-sky-950/60 border border-sky-500/50 flex items-center gap-2 text-xs text-sky-200">
                    <span className="text-[10px] bg-sky-900 text-sky-200 font-bold px-1.5 py-0.5 rounded border border-sky-700 shrink-0">
                      Auto-Terdeteksi
                    </span>
                    <span className="text-[11px] text-sky-200 font-medium">{detectedCameraExplanation}</span>
                  </div>
                )}
                <label className="text-[11px] font-bold text-slate-300 uppercase tracking-wider block mb-1.5">
                  1. Pilih Gaya Sinematik Kamera Utama:
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
                  {CAMERA_ANGLE_STYLES.map((style) => {
                    const isSelected = cameraAngleStyle === style.name;
                    return (
                      <button
                        key={style.id}
                        type="button"
                        onClick={() => handleSelectCameraStyle(style)}
                        className={`p-2.5 rounded-xl border text-left transition-all ${
                          isSelected
                            ? 'bg-sky-950/80 border-sky-500 text-white shadow-md shadow-sky-950/60 ring-1 ring-sky-500/40'
                            : 'bg-[#141b2b] border-[#222e47] text-slate-400 hover:text-slate-200 hover:bg-[#1a2338]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1 mb-1">
                          <span className="text-xs font-bold text-white leading-tight">{style.name}</span>
                          <span className="text-[9px] bg-sky-900/60 text-sky-300 px-1.5 py-0.5 rounded font-mono font-semibold shrink-0">
                            {style.badge}
                          </span>
                        </div>
                        <p className="text-[10px] text-slate-400 line-clamp-2 leading-relaxed">
                          {style.description}
                        </p>
                      </button>
                    );
                  })}
                </div>

                {/* Banner Hands-Only / Faceless Mode & Cross-Control Conflict Sync */}
                {isHandsOnlySelection({ cameraAngleStyle, persona, preferredCameraAngles, creativeBrief }) && (
                  <div className="mt-2 p-2.5 rounded-xl bg-amber-950/40 border border-amber-500/50 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-amber-200 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="text-base shrink-0">🤲</span>
                      <div>
                        <span className="font-bold text-amber-300">Mode Kamera Hanya Tangan (Faceless UGC Aktif):</span>{' '}
                        <span className="text-amber-200/90 text-[11px]">
                          AI akan merancang seluruh adegan 100% tanpa wajah/muka, fokus penuh pada interaksi tangan memegang produk, unboxing, dan demo tekstur.
                        </span>
                      </div>
                    </div>
                  </div>
                )}

                {(() => {
                  const camFaceless = isHandsOnlyAngle(cameraAngleStyle);
                  const personaFaceless = isHandsOnlyAngle(persona);
                  if (camFaceless && !personaFaceless) {
                    return (
                      <div className="mt-2 p-2.5 rounded-xl bg-rose-950/40 border border-rose-500/40 flex flex-wrap items-center justify-between gap-2 text-[11px] text-rose-200">
                        <span>
                          <strong>Kontrol kurang sinkron:</strong> Gaya kamera <em>Hands-Only</em> aktif, namun persona masih <em>{persona}</em>.
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setPersona('Kreator Faceless / Hanya Tangan (Tanpa Muka)');
                              setIsCustomPersonaOpen(false);
                              setDetectedPersonaExplanation(null);
                            }}
                            className="px-2 py-1 rounded-lg bg-rose-600/30 hover:bg-rose-600/50 border border-rose-400/50 text-rose-100 font-semibold cursor-pointer"
                          >
                            Set Persona Faceless
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const checkout = CAMERA_ANGLE_STYLES.find((s) => s.id === 'affiliate_checkout_zoom');
                              if (checkout) handleSelectCameraStyle(checkout);
                            }}
                            className="px-2 py-1 rounded-lg bg-[#182238] hover:bg-[#22304d] border border-slate-600/60 text-slate-200 font-semibold cursor-pointer"
                          >
                            Pakai Kamera Wajah
                          </button>
                        </div>
                      </div>
                    );
                  }
                  if (!camFaceless && personaFaceless) {
                    return (
                      <div className="mt-2 p-2.5 rounded-xl bg-rose-950/40 border border-rose-500/40 flex flex-wrap items-center justify-between gap-2 text-[11px] text-rose-200">
                        <span>
                          <strong>Kontrol kurang sinkron:</strong> Persona <em>Faceless</em> aktif, namun gaya kamera masih <em>{cameraAngleStyle}</em>.
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            const hands = CAMERA_ANGLE_STYLES.find((s) => isHandsOnlyAngle(s.name));
                            if (hands) handleSelectCameraStyle(hands);
                          }}
                          className="px-2 py-1 rounded-lg bg-rose-600/30 hover:bg-rose-600/50 border border-rose-400/50 text-rose-100 font-semibold cursor-pointer"
                        >
                          Sinkronkan Kamera Hands-Only
                        </button>
                      </div>
                    );
                  }
                  return null;
                })()}
              </div>

              {/* Angle Multi-Select Chips with Quick Filters */}
              <div className="pt-2 border-t border-[#1a2338] space-y-2">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px]">
                  <div className="flex items-center gap-2">
                    <span className="text-slate-300 font-semibold">2. Sudut Kamera Spesifik per Adegan:</span>
                    <span className="text-sky-400 font-mono text-[10px] font-bold bg-sky-950 px-2 py-0.5 rounded-full border border-sky-800">
                      {preferredCameraAngles.length} sudut aktif
                    </span>
                  </div>

                  {/* Quick Filter Buttons */}
                  <div className="flex items-center gap-1 flex-wrap">
                    <button
                      type="button"
                      onClick={() => setPreferredCameraAngles([...CAMERA_ANGLE_PRESETS])}
                      className="text-[10px] font-semibold text-sky-300 hover:text-white px-2 py-0.5 rounded bg-sky-950 border border-sky-800 hover:bg-sky-900 transition-colors"
                      title="Pilih semua variasi sudut untuk video multi-angle dinamis"
                    >
                      Pilih Semua
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const styleMatch = CAMERA_ANGLE_STYLES.find((s) => s.name === cameraAngleStyle);
                        if (styleMatch) setPreferredCameraAngles(styleMatch.recommendedAngles);
                      }}
                      className="text-[10px] font-semibold text-slate-300 hover:text-white px-2 py-0.5 rounded bg-[#141b2c] border border-[#212d44] hover:bg-[#1b253b] transition-colors flex items-center gap-1"
                      title="Kembalikan ke rekomendasi sudut untuk gaya kamera ini"
                    >
                      <RotateCcw className="w-2.5 h-2.5" />
                      <span>Sesuai Gaya</span>
                    </button>
                  </div>
                </div>

                {/* Filter Category Chips for angles */}
                <div className="flex items-center gap-1.5 flex-wrap">
                  {(['Semua', 'Hanya Tangan / Faceless', 'Close-up', 'POV / Wide', 'Gerak / Dinamis'] as const).map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setAngleFilter(cat)}
                      className={`text-[10px] font-medium px-2 py-0.5 rounded-lg border transition-all ${
                        angleFilter === cat
                          ? 'bg-sky-600 text-white border-sky-400 shadow-sm'
                          : 'bg-[#121827] text-slate-400 border-[#202b40] hover:text-slate-200'
                      }`}
                    >
                      {cat}
                    </button>
                  ))}
                </div>

                {/* Angle Chips */}
                <div className="flex flex-wrap gap-1.5 max-h-48 overflow-y-auto custom-scrollbar p-1 bg-[#0b0f19] rounded-xl border border-[#182337]">
                  {filteredAngles.map((angle) => {
                    const isChecked = preferredCameraAngles.includes(angle);
                    return (
                      <button
                        key={angle}
                        type="button"
                        onClick={() => handleToggleCameraAngle(angle)}
                        className={`text-[11px] font-medium px-2.5 py-1 rounded-lg border transition-all active:scale-95 flex items-center gap-1 ${
                          isChecked
                            ? 'bg-sky-900/60 text-sky-200 border-sky-500/60 shadow-sm ring-1 ring-sky-500/30'
                            : 'bg-[#131a29] text-slate-400 border-[#202c44] hover:text-slate-300 hover:bg-[#192236]'
                        }`}
                      >
                        {isChecked && <Check className="w-3 h-3 text-sky-400" />}
                        <span>{angle}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* LANGKAH 4: PERLUAS PERSONA TALENT KREATOR */}
            <div className="p-4 rounded-2xl bg-[#111726] border border-[#1e2940] space-y-3.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#1c273e] pb-2.5">
                <div className="flex items-center gap-2">
                  <div className="w-7 h-7 rounded-lg bg-purple-950/80 border border-purple-600/50 flex items-center justify-center text-purple-300">
                    <User className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="text-xs font-bold text-white uppercase tracking-wider flex items-center gap-1.5">
                      <span className="text-[10px] font-mono bg-purple-900/70 text-purple-200 px-1.5 py-0.5 rounded border border-purple-500/40">4</span>
                      <span>Persona Karakter Talent Kreator ({EXTENDED_PERSONAS.length} Pilihan Diperluas)</span>
                    </h3>
                    <p className="text-[11px] text-slate-400">
                      Sesuaikan gaya bicara, emosi, diksi gaul/santai, dan penampilan talent dengan produk
                    </p>
                  </div>
                </div>

                <span className="text-[10px] bg-purple-950 text-purple-300 border border-purple-700/50 px-2.5 py-0.5 rounded-full font-bold self-start sm:self-auto">
                  Aktif: {persona}
                </span>
              </div>

              {/* Talent & Lokasi Kit (Reusable Presets) */}
              <div className="p-3 rounded-xl bg-[#0b101d] border border-indigo-800/40 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-bold text-indigo-200">
                    <Bookmark className="w-3.5 h-3.5 text-indigo-400" />
                    <span>Talent &amp; Lokasi Kit ({talentKits.length} Preset Tersimpan)</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowSaveKitForm((prev) => !prev)}
                    className="flex items-center gap-1 text-[10px] font-bold text-indigo-200 hover:text-white bg-indigo-950 hover:bg-indigo-900 border border-indigo-600/50 px-2.5 py-1 rounded-lg transition-colors cursor-pointer"
                  >
                    <BookmarkPlus className="w-3 h-3" />
                    <span>{showSaveKitForm ? 'Tutup' : 'Simpan Talent & Lokasi Saat Ini'}</span>
                  </button>
                </div>

                {showSaveKitForm && (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <input
                      type="text"
                      value={kitNameInput}
                      onChange={(e) => setKitNameInput(e.target.value)}
                      placeholder="Nama Kit (e.g. Studio Kamar Estetik / Dapur Ibu Muda)"
                      className="flex-1 min-w-[200px] bg-[#121929] border border-indigo-700/50 focus:border-indigo-400 rounded-lg px-2.5 py-1.5 text-xs text-white outline-none"
                    />
                    <button
                      type="button"
                      onClick={handleSaveCurrentTalentKit}
                      className="text-xs font-bold bg-indigo-600 hover:bg-indigo-500 text-white px-3 py-1.5 rounded-lg cursor-pointer"
                    >
                      Simpan Preset
                    </button>
                  </div>
                )}

                {talentKits.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {talentKits.map((kit) => (
                      <div
                        key={kit.id}
                        className="inline-flex items-center gap-1.5 bg-[#12192b] border border-indigo-700/50 rounded-lg pl-2.5 pr-1 py-1 text-[11px]"
                      >
                        <button
                          type="button"
                          onClick={() => handleApplyTalentKit(kit)}
                          className="text-indigo-200 hover:text-white font-semibold flex items-center gap-1.5 cursor-pointer"
                          title={`Terapkan persona "${kit.persona}"${kit.talentImage ? ' + Foto Talent' : ''}${kit.environmentImage ? ' + Foto Lokasi' : ''}`}
                        >
                          <Lock className="w-2.5 h-2.5 text-indigo-400" />
                          <span>{kit.name}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteTalentKit(kit.id)}
                          className="text-slate-500 hover:text-rose-400 p-0.5 rounded"
                          title="Hapus preset ini"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-[10px] text-slate-400">
                    Simpan kombinasi persona, tone suara, foto Talent, dan foto Lokasi studio Anda untuk sekali klik dipakai ulang di produk berikutnya.
                  </p>
                )}
              </div>

              {detectedPersonaExplanation && (
                <div className="p-2.5 rounded-xl bg-purple-950/60 border border-purple-500/50 flex items-center gap-2 text-xs text-purple-200">
                  <span className="text-[10px] bg-purple-900 text-purple-200 font-bold px-1.5 py-0.5 rounded border border-purple-700 shrink-0">
                    Auto-Terdeteksi
                  </span>
                  <span className="text-[11px] text-purple-200 font-medium">{detectedPersonaExplanation}</span>
                </div>
              )}

              {/* Search Bar & Category Filter */}
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2">
                {/* Search Box */}
                <div className="relative flex-1">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={personaSearch}
                    onChange={(e) => setPersonaSearch(e.target.value)}
                    placeholder="Cari persona (e.g. dokter, busui, kosan, gym, tech)..."
                    className="w-full bg-[#141b2b] border border-[#222e47] focus:border-purple-500 rounded-xl pl-8 pr-7 py-1.5 text-xs text-white placeholder-slate-500 outline-none"
                  />
                  {personaSearch && (
                    <button
                      type="button"
                      onClick={() => setPersonaSearch('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white text-xs"
                    >
                      ✕
                    </button>
                  )}
                </div>

                {/* Group Filter Tabs */}
                <div className="flex items-center gap-1 flex-wrap">
                  {(['Semua', 'Affiliate & Live', 'Wanita', 'Pria', 'Niche & Profesi'] as const).map((group) => (
                    <button
                      key={group}
                      type="button"
                      onClick={() => setPersonaFilter(group)}
                      className={`text-[10px] font-bold px-2.5 py-1 rounded-lg border transition-all ${
                        personaFilter === group
                          ? 'bg-purple-600 text-white border-purple-400 shadow-sm'
                          : 'bg-[#141b2a] text-slate-400 border-[#222e47] hover:text-slate-200'
                      }`}
                    >
                      {group}
                    </button>
                  ))}
                </div>
              </div>

              {/* Grid Persona Pilihan */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-80 overflow-y-auto pr-1 custom-scrollbar">
                {filteredPersonas.map((item) => {
                  const isSelected = persona === item.name && !isCustomPersonaOpen;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setPersona(item.name);
                        setIsCustomPersonaOpen(false);
                        setDetectedPersonaExplanation(null);
                      }}
                      className={`p-2.5 rounded-xl border text-left transition-all relative ${
                        isSelected
                          ? 'bg-purple-950/80 border-purple-500 text-white shadow-md shadow-purple-950/60 ring-1 ring-purple-500/40'
                          : 'bg-[#141b2b] border-[#222e47] text-slate-400 hover:text-slate-200 hover:bg-[#1a2338]'
                      }`}
                    >
                      <div className="flex items-start gap-2 mb-1.5">
                        <span className="text-xl shrink-0">{item.icon}</span>
                        <div className="flex-1 min-w-0">
                          <div className="text-xs font-bold text-white truncate">{item.name}</div>
                          <span className="text-[9px] bg-purple-900/60 text-purple-300 px-1.5 py-0.2 rounded font-mono font-semibold">
                            {item.badge}
                          </span>
                        </div>
                      </div>
                      <p className="text-[10px] text-slate-400 line-clamp-2 leading-relaxed">
                        {item.description}
                      </p>
                      <p className="text-[10px] text-purple-300/90 italic mt-1.5 line-clamp-2 border-t border-[#1a243a] pt-1">
                        &ldquo;{item.sampleGreeting}&rdquo;
                      </p>
                    </button>
                  );
                })}
              </div>

              {/* Custom Persona Toggle Option */}
              <div className="pt-2 border-t border-[#1a2338] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setIsCustomPersonaOpen(!isCustomPersonaOpen)}
                  className="text-xs font-semibold text-purple-400 hover:text-purple-300 flex items-center gap-1.5 self-start"
                >
                  <span>{isCustomPersonaOpen ? '− Gunakan Persona Pilihan Di Atas' : '+ Ketik Persona Kustom Sendiri...'}</span>
                </button>

                {isCustomPersonaOpen && (
                  <input
                    type="text"
                    value={customPersonaText}
                    onChange={(e) => setCustomPersonaText(e.target.value)}
                    placeholder="e.g. Dokter Kulit Spesialis, Barista Kopi Hits, Ibu Mertua Cerewet..."
                    className="flex-1 bg-[#141b2b] border border-purple-500 rounded-xl px-3 py-1.5 text-xs text-white outline-none"
                  />
                )}
              </div>
            </div>

            {/* Row: Category & Target Platform */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                  Format / Kategori UGC
                </label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className={`w-full bg-[#141b2b] border rounded-xl px-3 py-2 text-xs text-slate-100 outline-none transition-all ${
                    highlightFields ? 'border-purple-400 bg-purple-950/30' : 'border-[#23304d] focus:border-purple-500'
                  }`}
                >
                  <option value="Auto (AI Tentukan)">Auto (AI Tentukan Format Terbaik)</option>
                  {UGC_CATEGORIES.map((cat) => (
                    <option key={cat.id} value={cat.name}>
                      {cat.name} ({cat.recommendedDuration}s)
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                  Target Platform
                </label>
                <select
                  value={targetPlatform}
                  onChange={(e) => setTargetPlatform(e.target.value)}
                  className="w-full bg-[#141b2b] border border-[#23304d] focus:border-purple-500 rounded-xl px-3 py-2 text-xs text-slate-100 outline-none transition-all"
                >
                  <option value="TikTok Shop">TikTok Shop (Rasio 9:16)</option>
                  <option value="Shopee Video">Shopee Video (Rasio 9:16)</option>
                  <option value="Instagram Reels">Instagram Reels (Rasio 9:16)</option>
                  <option value="YouTube Shorts">YouTube Shorts (Rasio 9:16)</option>
                </select>
              </div>
            </div>

            {/* Row: Target Audience & Voice Tone */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                  Target Audiens
                </label>
                <input
                  type="text"
                  value={targetAudience}
                  onChange={(e) => setTargetAudience(e.target.value)}
                  placeholder="e.g. Mahasiswa, Ibu muda, Pekerja kantoran"
                  className={`w-full bg-[#141b2b] border rounded-xl px-3 py-2 text-xs text-slate-100 outline-none transition-all ${
                    highlightFields ? 'border-purple-400 bg-purple-950/30' : 'border-[#23304d] focus:border-purple-500'
                  }`}
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-300 uppercase tracking-wider mb-1.5 flex items-center justify-between">
                  <span>Voice Tone (Gaya Bicara Kreator)</span>
                  <span className="text-[10px] bg-purple-950 text-purple-300 border border-purple-700/50 px-1.5 py-0.5 rounded font-mono font-semibold">
                    {VOICE_TONE_OPTIONS.length} Gaya Suara
                  </span>
                </label>
                <select
                  value={tone}
                  onChange={(e) => setTone(e.target.value)}
                  className={`w-full bg-[#141b2b] border rounded-xl px-3 py-2 text-xs text-slate-100 outline-none transition-all ${
                    highlightFields ? 'border-purple-400 bg-purple-950/30' : 'border-[#23304d] focus:border-purple-500'
                  }`}
                >
                  {!VOICE_TONE_OPTIONS.some((tOpt) => tOpt.name === tone) && tone && (
                    <option value={tone}>{tone}</option>
                  )}
                  {VOICE_TONE_OPTIONS.map((tOpt) => (
                    <option key={tOpt.id} value={tOpt.name}>
                      {tOpt.name} — [{tOpt.pacing}]
                    </option>
                  ))}
                </select>
                {(() => {
                  const activeToneObj = VOICE_TONE_OPTIONS.find((tOpt) => tOpt.name === tone);
                  if (!activeToneObj) return null;
                  return (
                    <div className="mt-1.5 p-2 rounded-lg bg-[#111726] border border-[#1f2b44] text-[10px] space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-purple-300">{activeToneObj.badge}</span>
                        <span className="text-slate-400 font-mono">{activeToneObj.pacing}</span>
                      </div>
                      <p className="text-slate-400 leading-snug">{activeToneObj.description}</p>
                      <p className="text-amber-300/90 italic leading-snug">
                        Contoh VO: &ldquo;{activeToneObj.sampleOpener}&rdquo;
                      </p>
                    </div>
                  );
                })()}
              </div>
            </div>

            <VideoSettingsPanel
              targetDuration={targetDuration}
              setTargetDuration={setTargetDuration}
              targetSceneCount={targetSceneCount}
              setTargetSceneCount={setTargetSceneCount}
              targetVideoGenerator={targetVideoGenerator}
              setTargetVideoGenerator={setTargetVideoGenerator}
              aiTextOverlayMode={aiTextOverlayMode}
              setAiTextOverlayMode={setAiTextOverlayMode}
              consistencyLockEnabled={consistencyLockEnabled}
              setConsistencyLockEnabled={setConsistencyLockEnabled}
              physicsConsistencyCheck={physicsConsistencyCheck}
              setPhysicsConsistencyCheck={setPhysicsConsistencyCheck}
              detectedProductMotif={detectedProductMotif}
              setDetectedProductMotif={setDetectedProductMotif}
              detectedTalentOutfit={detectedTalentOutfit}
              setDetectedTalentOutfit={setDetectedTalentOutfit}
              detectedRoomLocation={detectedRoomLocation}
              setDetectedRoomLocation={setDetectedRoomLocation}
              smallLabelRiskDetected={smallLabelRiskDetected}
            />

            {/* Bottom Submit Action */}
            <div className="pt-4 border-t border-[#1c273e] flex flex-col sm:flex-row items-center justify-between gap-3">
              <div className="text-xs text-slate-400 flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 text-purple-400 shrink-0" />
                <span>Format storyboard lengkap dengan visual, VO dialog, SFX, dan pop-up text.</span>
              </div>

              <div className="flex items-center gap-2 w-full sm:w-auto">
                <button
                  type="button"
                  onClick={onClose}
                  className="flex-1 sm:flex-none px-4 py-2.5 rounded-xl border border-[#23304d] text-slate-400 hover:text-white text-xs font-semibold hover:bg-[#161f33] transition-colors"
                >
                  Batal
                </button>

                <button
                  type="submit"
                  disabled={isGenerating || !productName.trim()}
                  className="flex-1 sm:flex-none flex items-center justify-center gap-2 px-6 py-2.5 rounded-xl bg-gradient-to-r from-purple-600 via-indigo-600 to-purple-600 hover:from-purple-500 hover:to-indigo-500 text-white text-xs font-bold shadow-lg shadow-purple-950/60 transition-all active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isGenerating ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin text-purple-200" />
                      <span>Merancang Storyboard...</span>
                    </>
                  ) : (
                    <>
                      <span>Generate Storyboard Sekarang</span>
                      <ArrowRight className="w-4 h-4" />
                    </>
                  )}
                </button>
              </div>
            </div>

          </form>

        </div>
      </div>
    </div>
  );
};
