export type ReferenceRole = 'product' | 'detail' | 'talent' | 'environment' | 'style';
export type VideoGeneratorTarget = 'google_flow' | 'kling' | 'runway';
export type AiTextOverlayMode = 'capcut_separate' | 'render_in_ai';

export interface VisualContinuityBible {
  packagingColors: string;
  exactLabelText: string;
  productShapeMaterial: string;
  productMotif?: string;
  talentAppearance: string;
  talentOutfit?: string;
  roomLocation?: string;
  environmentLighting: string;
  negativePromptGlobal: string;
}

export interface SceneMotionControl {
  danceStyle?: string;
  cameraMovement?: string;
  aestheticEffect?: string;
  motionIntensity?: 'Subtle' | 'Medium' | 'Dynamic' | 'High Energy';
  beatTempo?: 'Slow (70-90 BPM)' | 'Medium (100-120 BPM)' | 'Fast (125-140 BPM)';
  aspectRatio?: '9:16' | '16:9' | '1:1';
  customMotionNotes?: string;
  characterRefName?: string;
  motionVideoAnalyzed?: boolean;
}

export interface TalentKitPreset {
  id: string;
  name: string;
  persona: UGCPersona;
  tone: string;
  talentAppearance: string;
  environmentLighting: string;
  talentImage?: string;
  environmentImage?: string;
  createdAt: string;
}

export interface CreativeDirection {
  contentNeedsAnalysis: string;
  visualConcept: string;
  storytellingArc: string;
  pacingStrategy: string;
  visualStyle: string;
  ctaStrategy: string;
  recommendedDuration: number;
  recommendedSceneCount: number;
  rationale: string;
}

export interface Scene {
  id: string;
  order: number;
  cameraAngle: string;
  compositionFraming?: string;
  visualAction: string;
  popupText: string;
  soundEffect: string;
  dialogVO: string;
  notesMood: string;
  duration: number; // in seconds
  googleFlowPrompt?: string; // Prompt Google Flow Video UGC yang selalu mengikuti referensi image
  imageReferenceNote?: string; // Catatan kepatuhan visual terhadap referensi image
  referencedImageIndexes?: number[]; // 1-based indexes dari referenceImages yang dikunci untuk adegan ini
  transitionBridge?: string; // Pose awal -> Pose akhir untuk transisi mulus antar adegan
  negativePrompt?: string; // Negative constraints agar kemasan/teks/tangan tidak terdistorsi
  motionControl?: SceneMotionControl;
}

export interface UGCTemplateCategory {
  id: string;
  name: string;
  iconName: string;
  badgeText: string;
  description: string;
  recommendedDuration: number;
  categoryHashtags?: string[];
  defaultScenes: Omit<Scene, 'id' | 'order'>[];
}

export interface VoiceToneOption {
  id: string;
  name: string;
  badge: string;
  pacing: string;
  description: string;
  directive: string;
  sampleOpener: string;
}

export interface HookVariant {
  id: string;
  name: string; // e.g. "Hook A (Utama)", "Hook B (Visual Shock)"
  type: string;
  dialogVO: string;
  visualAction: string;
  popupText: string;
  soundEffect: string;
  notesMood?: string;
  duration: number;
}

export interface ShotItem {
  id: string;
  type: 'A-Roll (Talent/Muka)' | 'B-Roll (Produk/Tangan)' | 'Detail Tekstur/Unboxing' | 'Audio Foley/SFX';
  description: string;
  sceneRef: number; // e.g. Adegan 1
  propsNeeded?: string;
  isCompleted: boolean;
}

export type UGCPersona =
  | 'Wanita Muda / Gen Z'
  | 'Hijaber Trendy / Muslimah Modern'
  | 'Ibu Muda / Mama Hemat Cerdas'
  | 'Wanita Karir / Corporate Office'
  | 'Beauty & Skincare Junkie'
  | 'Ibu Hamil & Menyusui (Busui)'
  | 'Fashion Stylist / OOTD Enthusiast'
  | 'Gadis Desa / Hidup Asri & Alami'
  | 'Pria Dewasa / Bapak Relatable'
  | 'Pria Muda / Gen Z Bro'
  | 'Pria Grooming & Maskulin'
  | 'Cowok Gym & Fitness Bro'
  | 'Otomotif & Bikers / Car Enthusiast'
  | 'Dokter / Tenaga Medis / Ahli Edukasi'
  | 'Mahasiswa Hemat / Anak Kosan'
  | 'Tech & Gadget Enthusiast'
  | 'Gamer & Streamer'
  | 'UMKM / Owner Brand & Pejuang Usaha'
  | 'Foodie & Kuliner / Home Chef'
  | 'Traveler / Backpacker & Petualang'
  | 'Pet Parent / Pecinta Hewan'
  | 'Minimalis & Eco-Friendly Lifestyle'
  | 'Host Live Commerce Enerjik (Flash Sale Closer)'
  | 'Affiliator Racun Shopee Video (Ratu Voucher)'
  | 'Reviewer Jujur Anti-Endorse (Brutal Honest)'
  | 'Pemburu Promo & Tanggal Kembar (Smart Buyer)'
  | 'Kakak Spill Barang Viral (FYP Trendsetter)'
  | 'Bunda Review Dapur & Rumah Tangga (Best Seller)'
  | 'Kreator Unboxing & Try-On Cepat (Multi-Varian)'
  | 'Expert Perbandingan & Edukasi Bahan (Trust Closer)'
  | 'Kreator Faceless / Hanya Tangan (Tanpa Muka)'
  | 'Semua (Netral Universal)'
  | (string & {});

export interface StoryboardProject {
  id: string;
  title: string;
  categoryId: string;
  productName?: string;
  brandName?: string;
  productUrl?: string; // Link hasil ekstraksi produk
  referenceImage?: string; // Gambar referensi utama Google Flow
  referenceImages?: string[]; // Multi-gambar referensi visual (untuk pembuatan storyboard & Google Flow)
  referenceRoles?: ReferenceRole[]; // Peran masing-masing gambar referensi sejajar index
  visualBible?: VisualContinuityBible; // DNA visual tetap (warna, label, talent, lighting) pengunci konsistensi
  creativeDirection?: CreativeDirection; // Arahan konsep visual, storytelling, pacing & strategi CTA adaptif AI
  generationSource?: 'gemini' | 'smart-template';
  generationSourceReason?: string;
  generationErrorCode?: number;
  apiKeyPresent?: boolean;
  configuredKeyCount?: number;
  usedKeySlot?: number;
  rolledKey?: boolean;
  generationUsedModel?: string;
  lastRefinementSummary?: string;
  characterReferenceImage?: string; // Foto karakter tersimpan di Motion Control
  characterReferenceName?: string;
  productDescription?: string; // Deskripsi produk
  keySellingPoints?: string; // Parameter UGC / USP
  videoGoal?: string; // Tujuan video (konversi, edukasi, awareness, soft selling, demo, dll)
  creativeBrief?: string; // Brief bebas atau arahan khusus pengguna
  autoCreativeMode?: boolean; // Mode keputusan kreatif adaptif AI tanpa terpaku template
  persona?: UGCPersona; // Persona talent
  personaExplanation?: string; // Penjelasan alasan pemilihan persona talent
  tone?: string; // Voice tone
  cameraAngleStyle?: string; // Gaya angle kamera pilihan
  cameraStyleExplanation?: string; // Penjelasan alasan pemilihan sudut kamera
  preferredCameraAngles?: string[]; // Daftar sudut kamera spesifik
  targetAudience?: string;
  targetPlatform?: string;
  targetDuration?: number; // Target durasi video (detik)
  caption?: string; // Auto caption & hashtags (max 150 chars)
  physicsConsistencyCheck?: boolean;
  consistencyLockEnabled?: boolean;
  targetVideoGenerator?: VideoGeneratorTarget;
  aiTextOverlayMode?: AiTextOverlayMode;
  scenes: Scene[];
  hookVariants?: HookVariant[];
  shotList?: ShotItem[];
  createdAt: string;
  updatedAt: string;
}

export interface AIGenerateParams {
  category: string;
  productName: string;
  brandName?: string;
  productUrl?: string;
  referenceImage?: string;
  referenceImages?: string[];
  referenceRoles?: ReferenceRole[];
  exactLabelText?: string;
  packagingColors?: string;
  productShapeMaterial?: string;
  productMotif?: string;
  talentOutfit?: string;
  roomLocation?: string;
  productDescription?: string;
  targetAudience?: string;
  keySellingPoints?: string;
  videoGoal?: string;
  creativeBrief?: string;
  autoCreativeMode?: boolean;
  persona?: UGCPersona;
  personaExplanation?: string;
  tone: string;
  cameraAngleStyle?: string;
  cameraStyleExplanation?: string;
  preferredCameraAngles?: string[];
  targetDuration: number; // 0 = AI tentukan otomatis
  targetSceneCount?: number; // 0 = AI tentukan otomatis
  targetPlatform: string;
  language: 'id' | 'en';
  physicsConsistencyCheck?: boolean;
  consistencyLockEnabled?: boolean;
  targetVideoGenerator?: VideoGeneratorTarget;
  aiTextOverlayMode?: AiTextOverlayMode;
}

export interface AutoDetectResult {
  productName: string;
  brandName?: string;
  productUrl?: string;
  referenceImage?: string;
  referenceImages?: string[];
  referenceRoles?: ReferenceRole[];
  exactLabelText?: string;
  packagingColors?: string;
  productShapeMaterial?: string;
  productMotif?: string;
  talentOutfit?: string;
  roomLocation?: string;
  extractedPainPoints?: string[];
  category: string;
  productDescription: string;
  targetAudience: string;
  keySellingPoints: string;
  persona?: UGCPersona;
  personaExplanation?: string;
  tone: string;
  cameraAngleStyle?: string;
  cameraStyleExplanation?: string;
  preferredCameraAngles?: string[];
  targetPlatform: string;
  targetDuration: number;
  suggestedCaption?: string;
  detectedTags?: string[];
  detectionSummary?: string;
  price?: string;
  imageUrl?: string;
  platform?: string;
}

export interface AIHookOption {
  type: string;
  formulaGroup?:
    | 'Visual & Proof'
    | 'Psikologi & FOMO'
    | 'Cerita & Relatable'
    | 'Edukasi & Twist'
    | 'Interaktif & Tren';
  hookDialog: string;
  visualAction: string;
  popupText: string;
  sfx: string;
}

export interface RateCardConfig {
  creatorTier: 'Pemula (1k-10k)' | 'Nano (10k-50k)' | 'Micro (50k-250k)' | 'Mid-Tier (250k+)';
  basePrice: number;
  videoCount: number;
  hookCount: number; // extra hook variants
  hasRawFootage: boolean;
  usageRightsDays: 0 | 30 | 60 | 90 | 180 | 365;
  hasSparkCode: boolean;
  fastDelivery: boolean;
  notes?: string;
}

export type StoryboardViewMode =
  | 'cards'
  | 'table'
  | 'motion_control'
  | 'tiktok_dance'
  | 'rate_card'
  | 'meta_cleaner';

export interface DanceStoryboardScene extends Scene {
  beatCue?: string;
  choreographyMove?: string;
  cameraChoreo?: string;
}

export interface DanceStoryboardResult {
  title: string;
  danceStyle: string;
  bpmRange: string;
  choreoConcept: string;
  soundRecommendation: string;
  outfitNotes: string;
  loopAnchorNote?: string;
  caption: string;
  hashtags?: string[];
  scenes: DanceStoryboardScene[];
}

export type StorageDeployAction =
  | 'save'
  | 'hydrate'
  | 'create'
  | 'duplicate'
  | 'delete'
  | 'clear_all'
  | 'clear_others'
  | 'cleanup_ghosts'
  | 'deduplicate'
  | 'sync_repair';

export type StorageDeployStatus = 'success' | 'warning' | 'error';

export interface StorageDeployLogEntry {
  id: string;
  timestamp: string;
  action: StorageDeployAction;
  status: StorageDeployStatus;
  tier?: string;
  localCount: number;
  idbCount: number | null;
  memoryCount: number;
  ghostCount: number;
  duplicateCount: number;
  message: string;
  details?: string[];
}

export type GhostDataType =
  | 'legacy_key'
  | 'idb_orphan'
  | 'ls_orphan'
  | 'memory_orphan'
  | 'dangling_active_pointer'
  | 'broken_payload';

export interface GhostDataItem {
  id: string;
  type: GhostDataType;
  layer: 'localStorage' | 'indexedDB' | 'memory';
  keyOrProjectId: string;
  title: string;
  reason: string;
  sizeBytes?: number;
}

export interface DuplicateProjectMember {
  id: string;
  title: string;
  productName?: string;
  updatedAt?: string;
  createdAt?: string;
  sceneCount: number;
  source: 'memory' | 'localStorage' | 'indexedDB';
}

export interface DuplicateProjectGroup {
  signature: string;
  reason: 'duplicate_id' | 'identical_title_product' | 'copy_clone';
  label: string;
  keepProjectId: string;
  duplicateProjects: DuplicateProjectMember[];
}

export interface StorageLayerSnapshot {
  available: boolean;
  projectCount: number;
  activeProjectId: string | null;
  bytesUsed: number;
  updatedAt?: string | null;
  projectIds: string[];
  error?: string;
}

export interface StorageAuditReport {
  auditedAt: string;
  health: 'healthy' | 'warning' | 'critical';
  memory: StorageLayerSnapshot;
  localStorage: StorageLayerSnapshot;
  indexedDB: StorageLayerSnapshot;
  legacyKeys: string[];
  ghostItems: GhostDataItem[];
  duplicateGroups: DuplicateProjectGroup[];
  totalGhostCount: number;
  totalDuplicateCount: number;
  isSynced: boolean;
}

