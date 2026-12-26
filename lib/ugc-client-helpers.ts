import type { CreativeDirection, ReferenceRole, VisualContinuityBible } from '../types';
import {
  detectKnownBrand,
  isGenericMarketplaceFallback,
  isLikelyShortcodeOrHash,
  cleanMarketplaceProductName,
  extractShareTextIntelligence,
  inferProductBrandOrCollection,
  extractPainPointsFromText,
} from './link-extractor';
import {
  buildClipConsistencyPromptSnippet,
  CONSISTENCY_LOCK_NEGATIVE_TOKENS,
} from './consistency-lock';
export * from './consistency-lock';

export const REFERENCE_ROLE_OPTIONS: Array<{
  value: ReferenceRole;
  label: string;
  shortLabel: string;
  promptHint: string;
}> = [
  {
    value: 'product',
    label: 'Produk Utama',
    shortLabel: 'Produk',
    promptHint: 'Main Product Packaging & Silhouette (exact colors, proportions, cap & branding)',
  },
  {
    value: 'detail',
    label: 'Detail / Label / Tekstur',
    shortLabel: 'Detail',
    promptHint: 'Close-Up Label Typography, Texture, Applicator & Ingredients Seal',
  },
  {
    value: 'talent',
    label: 'Karakter / Talent',
    shortLabel: 'Talent',
    promptHint: 'Consistent Creator Face, Hair/Hijab & Wardrobe Identity',
  },
  {
    value: 'environment',
    label: 'Lokasi / Setting',
    shortLabel: 'Lokasi',
    promptHint: 'Consistent Room Backdrop, Desk Props & Directional Lighting Temperature',
  },
  {
    value: 'style',
    label: 'Gaya / Komposisi',
    shortLabel: 'Gaya',
    promptHint: 'Visual Framing, Color Grade & Camera Aesthetic Reference',
  },
];

export function getReferenceRoleLabel(role?: ReferenceRole, short = false): string {
  const found = REFERENCE_ROLE_OPTIONS.find((r) => r.value === role) || REFERENCE_ROLE_OPTIONS[0];
  return short ? found.shortLabel : found.label;
}

const HANDS_ONLY_STRICT_REGEX =
  /hands?[-_\s]*only|hand[-_\s]*only|hanya\s+tangan|tangan\s+saja|tanpa\s+(wajah|muka)|faceless/i;

export function isHandsOnlyAngle(angle?: string): boolean {
  if (!angle) return false;
  return HANDS_ONLY_STRICT_REGEX.test(angle);
}

export function isHandsOnlySelection(input: {
  cameraAngleStyle?: string;
  persona?: string;
  preferredCameraAngles?: string[];
  creativeBrief?: string;
}): boolean {
  if (input.cameraAngleStyle && HANDS_ONLY_STRICT_REGEX.test(input.cameraAngleStyle)) return true;
  if (input.persona && HANDS_ONLY_STRICT_REGEX.test(input.persona)) return true;
  if (input.creativeBrief && HANDS_ONLY_STRICT_REGEX.test(input.creativeBrief)) return true;
  if (Array.isArray(input.preferredCameraAngles) && input.preferredCameraAngles.some((a) => HANDS_ONLY_STRICT_REGEX.test(a))) {
    return true;
  }
  return false;
}

export function selectSceneReferenceIndexes(
  cameraAngle: string,
  roles: ReferenceRole[] = [],
  totalRefs: number,
  sceneIndex: number,
  totalScenes: number
): number[] {
  if (totalRefs <= 0) return [1];
  if (totalRefs === 1) return [1];

  const normalizedRoles: ReferenceRole[] = Array.from({ length: totalRefs }, (_, idx) => {
    const r = roles[idx];
    return r || (idx === 0 ? 'product' : 'detail');
  });

  const angleLower = (cameraAngle || '').toLowerCase();
  const isMacroOrDetail =
    angleLower.includes('macro') ||
    angleLower.includes('detail') ||
    angleLower.includes('swatch') ||
    angleLower.includes('unboxing') ||
    angleLower.includes('pour') ||
    angleLower.includes('flat lay') ||
    angleLower.includes('top-down');
  const isHandsOnlyShot = isHandsOnlyAngle(cameraAngle);
  const isTalentShot =
    !isHandsOnlyShot &&
    (angleLower.includes('selfie') ||
      angleLower.includes('face') ||
      angleLower.includes('medium') ||
      angleLower.includes('shoulder') ||
      angleLower.includes('ots') ||
      angleLower.includes('mirror') ||
      angleLower.includes('eye') ||
      angleLower.includes('walk') ||
      sceneIndex === 0 ||
      sceneIndex === totalScenes - 1);

  const picked = new Set<number>();

  // Always include primary product reference(s) (or fallback Image 1)
  const productIdx = normalizedRoles.findIndex((r) => r === 'product');
  picked.add(productIdx >= 0 ? productIdx + 1 : 1);

  if (isMacroOrDetail) {
    normalizedRoles.forEach((r, idx) => {
      if (r === 'detail' || r === 'product') picked.add(idx + 1);
    });
  }

  if (isTalentShot) {
    normalizedRoles.forEach((r, idx) => {
      if (r === 'talent') picked.add(idx + 1);
    });
  }

  // Always anchor room lighting if environment image is provided
  normalizedRoles.forEach((r, idx) => {
    if (r === 'environment' && (sceneIndex === 0 || isTalentShot || totalRefs <= 3)) {
      picked.add(idx + 1);
    }
  });

  if (picked.size === 1 && totalRefs > 1) {
    // Include either style or next complementary product/detail image
    const extraIdx = normalizedRoles.findIndex(
      (r, idx) => idx + 1 !== Array.from(picked)[0] && (r === 'detail' || r === 'style' || r === 'product')
    );
    if (extraIdx >= 0) picked.add(extraIdx + 1);
    else picked.add(((sceneIndex % totalRefs) + 1));
  }

  return Array.from(picked).sort((a, b) => a - b);
}

export function formatReferenceTagsForScene(
  indexes: number[],
  roles: ReferenceRole[] = [],
  productName: string
): string {
  const cleanIndexes = (indexes && indexes.length > 0 ? indexes : [1]).filter(
    (n, i, arr) => Number.isFinite(n) && n >= 1 && arr.indexOf(n) === i
  );
  return cleanIndexes
    .map((n) => {
      const role = roles[n - 1] || (n === 1 ? 'product' : 'detail');
      const roleLabel = getReferenceRoleLabel(role, true);
      return `[Image ${n} (${roleLabel}): ${productName}]`;
    })
    .join(' ');
}

import { getPacificDayInfo } from './pacific-time';
export { getPacificDayInfo };

export interface VisionFallbackNotice {
  badge: string;
  headline: string;
  detail: string;
  actionHint: string;
  kind: 'missing-key' | 'auth-error' | 'quota-429' | 'high-demand-503' | 'transport-stripped' | 'unknown';
}

export function classifyVisionFallbackReason(params: {
  apiKeyPresent?: boolean;
  configuredKeyCount?: number;
  errorCode?: number;
  errorReason?: string;
  imagesStrippedInTransport?: boolean;
}): VisionFallbackNotice {
  const {
    apiKeyPresent,
    configuredKeyCount,
    errorCode,
    errorReason = '',
    imagesStrippedInTransport,
  } = params;
  const lower = errorReason.toLowerCase();
  const hasMultipleKeys = typeof configuredKeyCount === 'number' && configuredKeyCount > 1;
  const keyCountLabel =
    typeof configuredKeyCount === 'number' && configuredKeyCount > 0
      ? ` (${configuredKeyCount} API key terdeteksi)`
      : '';

  if (imagesStrippedInTransport) {
    return {
      kind: 'transport-stripped',
      badge: 'Transfer Foto Terpotong',
      headline: 'Foto referensi gagal ikut terkirim ke server karena ukuran payload terlalu besar.',
      detail: 'Gunakan foto berukuran lebih ringkas atau klik Upload Referensi Image ulang.',
      actionHint: 'Lalu klik Generate Ulang AI atau lengkapi Visual Continuity Bible di bawah.',
    };
  }

  if (apiKeyPresent === false) {
    return {
      kind: 'missing-key',
      badge: 'API Key Belum Aktif',
      headline: 'Vision AI server (GEMINI_API_KEY) belum terkonfigurasi di environment server.',
      detail: 'Piksel foto belum dianalisis otomatis oleh AI.',
      actionHint: 'Atur GEMINI_API_KEY / GEMINI_API_KEYS di Settings > Secrets, atau isi Visual Continuity Bible di bawah.',
    };
  }

  if (
    errorCode === 401 ||
    errorCode === 403 ||
    lower.includes('api_key_invalid') ||
    lower.includes('permission_denied') ||
    lower.includes('ditolak')
  ) {
    return {
      kind: 'auth-error',
      badge: 'API Key Ditolak',
      headline: `GEMINI_API_KEY aktif di server${keyCountLabel}, tetapi ditolak oleh Google Gemini API (401/403).`,
      detail: errorReason ? `Detail: ${errorReason.slice(0, 180)}` : 'Pastikan key valid dan Gemini API aktif.',
      actionHint: 'Periksa/pilih ulang GEMINI_API_KEY di Settings > Secrets, lalu klik Generate Ulang AI.',
    };
  }

  const has429 = errorCode === 429 || lower.includes('429') || lower.includes('quota') || lower.includes('resource_exhausted');
  const has503 = errorCode === 503 || errorCode === 504 || lower.includes('503') || lower.includes('504') || lower.includes('high demand') || lower.includes('unavailable') || lower.includes('timeout') || lower.includes('deadline');

  const ptReset = getPacificDayInfo();

  if (has429 && has503) {
    return {
      kind: 'quota-429',
      badge: hasMultipleKeys ? `Auto-Roll ${configuredKeyCount} Key Habis/Padat` : 'Kuota 429 & Server Padat 503',
      headline: hasMultipleKeys
        ? `Server sudah melakukan auto-rolling di seluruh ${configuredKeyCount} API key, namun terkena batas kuota (429) dan beban tinggi sementara (503). Reset harian otomatis pukul ${ptReset.nextDailyResetWib} (${ptReset.resetsIn} lagi).`
        : `GEMINI_API_KEY sudah aktif (1 key), tetapi terkena batas kuota (429) dan beban tinggi (503). Reset harian pukul ${ptReset.nextDailyResetWib} (${ptReset.resetsIn} lagi).`,
      detail: errorReason ? `Log server: ${errorReason.slice(0, 180)}` : 'Template Lokal dipakai agar proses tidak macet.',
      actionHint: hasMultipleKeys
        ? `Tunggu beberapa detik atau hingga reset harian (${ptReset.nextDailyResetWib}) lalu klik Generate Ulang AI, atau gunakan key dari project Google Cloud lain / billing aktif di Settings > Secrets.`
        : 'Tambahkan key cadangan dari project berbeda di Settings > Secrets agar auto-rolling aktif, atau klik Generate Ulang AI beberapa detik lagi.',
    };
  }

  if (has429) {
    return {
      kind: 'quota-429',
      badge: hasMultipleKeys ? `Semua ${configuredKeyCount} Key Limit (429)` : 'Kuota API Habis (429)',
      headline: hasMultipleKeys
        ? `Server sudah otomatis mencoba rolling di semua ${configuredKeyCount} API key, namun seluruh key mencapai batas kuota (HTTP 429). Reset harian otomatis pukul ${ptReset.nextDailyResetWib} (${ptReset.resetsIn} lagi).`
        : `GEMINI_API_KEY sudah aktif (1 key), tetapi kuota Vision AI sedang habis (HTTP 429). Reset harian otomatis pukul ${ptReset.nextDailyResetWib} (${ptReset.resetsIn} lagi).`,
      detail: errorReason ? `Detail: ${errorReason.slice(0, 180)}` : 'Template Lokal dipakai sementara.',
      actionHint: hasMultipleKeys
        ? `Key dari 1 project berbagi kuota yang sama; tunggu reset harian (${ptReset.nextDailyResetWib}) atau tambahkan key dari project Google Cloud lain / billing di Settings > Secrets.`
        : 'Tambahkan key dari project lain di Settings > Secrets untuk auto-rolling otomatis, atau tunggu beberapa saat lalu klik Generate Ulang AI.',
    };
  }

  const compactDetail = (reason: string, maxLen = 220): string => {
    const clean = reason.replace(/\s+/g, ' ').trim();
    if (clean.length <= maxLen) return clean;
    const sliced = clean.slice(0, maxLen);
    const lastSep = Math.max(sliced.lastIndexOf(' | '), sliced.lastIndexOf(' '));
    return (lastSep > 80 ? sliced.slice(0, lastSep) : sliced).trim() + '…';
  };

  if (has503) {
    return {
      kind: 'high-demand-503',
      badge: 'Server AI Padat (503)',
      headline: `GEMINI_API_KEY sudah aktif${keyCountLabel}, tetapi server model Gemini Vision sedang mengalami lonjakan trafik sementara (503/Timeout).`,
      detail: errorReason ? `Detail: ${compactDetail(errorReason)}` : 'Template Lokal dipakai sementara.',
      actionHint: 'Klik Coba Ulang AI untuk mencoba lagi dengan key/model tercepat, atau lengkapi Visual Continuity Bible di bawah.',
    };
  }

  return {
    kind: 'unknown',
    badge: 'Fallback Template Lokal',
    headline: `GEMINI_API_KEY sudah aktif${keyCountLabel}, tetapi permintaan ke Vision AI gagal diselesaikan sehingga Template Lokal digunakan.`,
    detail: errorReason ? `Penyebab: ${compactDetail(errorReason)}` : 'Piksel foto belum dianalisis otomatis.',
    actionHint: 'Klik Coba Ulang AI atau lengkapi Visual Continuity Bible di bawah.',
  };
}

function pickRandom<T>(items: T[]): T {
  return items[Math.floor(Math.random() * items.length)] || items[0];
}

export interface UgcHookArchetype {
  id: string;
  name: string;
  psychology: string;
  promptDirective: string;
  buildSceneOne: (params: {
    productName: string;
    usp: string;
    category: string;
    isHandsOnly: boolean;
    tone?: string;
  }) => {
    cameraAngle: string;
    visualAction: string;
    popupText: string;
    soundEffect: string;
    dialogVO: string;
    notesMood: string;
  };
}

export const UGC_RD_HOOK_ARCHETYPES: UgcHookArchetype[] = [
  {
    id: 'relatable_micro_pain',
    name: 'Micro-Problem & Empati Spesifik',
    psychology: 'Membuka dengan situasi masalah mikro sehari-hari yang sangat spesifik dan langsung dirasakan audiens tanpa kesan iklan.',
    promptDirective:
      'Buka Adegan 1 dengan situasi masalah mikro yang sangat spesifik dan relatable dengan keseharian target audiens, lalu perlihatkan produk sebagai jawaban praktisnya.',
    buildSceneOne: ({ productName, isHandsOnly }) => ({
      cameraAngle: isHandsOnly ? 'POV Hands-Only (Hanya Tangan & Produk)' : 'Front Camera / Selfie Mode (Curhat Langsung)',
      visualAction: isHandsOnly
        ? `Kamera POV menyorot tangan talent yang langsung mengambil kemasan ${productName} di meja kerja saat menghadapi masalah harian, sesuai gambar referensi.`
        : `Kreator membuka video dengan ekspresi jujur saat mengalami masalah sehari-hari, lalu mengangkat ${productName} ke dekat lensa kamera sesuai gambar referensi.`,
      popupText: pickRandom([
        'PERNAH NGALAMIN INI JUGA? 🤔',
        'YANG SERING RIBET TIAP PAGI MERAPAT! ⏰',
        'MASALAH SEPELE TAPI BIKIN BADMOOD 😤',
      ]),
      soundEffect: pickRandom(['Camera shutter & Soft pop', 'Skeptical eyebrow pop & Notification ping', 'Fast whip whoosh & Heartbeat thud']),
      dialogVO: pickRandom([
        `Siapa di sini yang sering ngalamin hal sama pas lagi buru-buru? Semenjak sedia ${productName}, urusan langsung beres.`,
        `Kenapa ya baru sekarang kepikiran buat nyetok ${productName}? Padahal masalah ini tuh kejadian hampir tiap hari.`,
        `Kalau pagi-pagi kamu masih suka keteteran soal ini, cobain deh trik simpel pakai ${productName}.`,
      ]),
      notesMood: pickRandom([
        'Gaya teks: Chat Bubble Relatable. Pencahayaan natural realistis.',
        'Gaya teks: TikTok Question Sticker. Raw iPhone handheld natural.',
        'Gaya teks: Minimalist Warm Tag. Cahaya jendela pagi realistis.',
      ]),
    }),
  },
  {
    id: 'sensory_macro_first_frame',
    name: 'Sensory Macro / ASMR First-Frame',
    psychology: 'Memikat mata & telinga di detik ke-1 lewat detail fisik/tekstur produk sebelum penonton sempat berpikir.',
    promptDirective:
      'Buka Adegan 1 langsung dengan Extreme Macro Close-up tekstur, detail fisik, atau bunyi ASMR produk yang sangat memuaskan mata (satisfying visual first-frame).',
    buildSceneOne: ({ productName, isHandsOnly }) => ({
      cameraAngle: 'Extreme Close-up / Macro (Tekstur & Detail)',
      visualAction: isHandsOnly
        ? `Sorotan super makro jari tangan membuka dan memperlihatkan tekstur serta detail fisik ${productName} di bawah cahaya jernih sesuai gambar referensi.`
        : `Kamera langsung fokus makro ke detail fisik dan tekstur ${productName} saat dibuka pertama kali, memperlihatkan kualitas aslinya sesuai gambar referensi.`,
      popupText: 'LIHAT DETAIL & TEKSTURNYA! ✨',
      soundEffect: 'Crisp plastic peel & Sparkle magic ting',
      dialogVO: `Lihat sendiri deh detail dan kualitas fisik ${productName} dari dekat, pantesan review-nya rata-rata bintang lima.`,
      notesMood: 'Gaya teks: Minimalist Clean. Fokus makro tajam 30fps smartphone natural.',
    }),
  },
  {
    id: 'skeptic_turned_believer',
    name: 'Skeptic-Turned-Believer (Review Jujur Eksperimen)',
    psychology: 'Membangun kredibilitas instan dengan mengakui rasa skeptis di awal sebelum membuktikan hasilnya.',
    promptDirective:
      'Buka Adegan 1 dengan sudut pandang orang yang awalnya ragu/skeptis karena produk ini sering lewat di FYP, lalu memutuskan membuktikan sendiri.',
    buildSceneOne: ({ productName, isHandsOnly }) => ({
      cameraAngle: isHandsOnly ? 'Top-Down Hands-Only (Tangan di Atas Meja)' : 'Medium Close-up (Dada ke Atas)',
      visualAction: isHandsOnly
        ? `Tangan meletakkan ${productName} di atas meja estetik sambil memutar kemasannya untuk mengecek detail label dan kualitas asli sesuai referensi image.`
        : `Kreator menatap kamera dengan raut wajah jujur dan objektif sambil memutar kemasan ${productName} di tangan sesuai gambar referensi.`,
      popupText: 'AWALNYA KIRA CUMA GIMMICK... 🤨',
      soundEffect: 'Ding notification & Fast whip whoosh',
      dialogVO: `Jujur awalnya aku kira ${productName} ini cuma viral sesaat doang, sampai akhirnya aku buktiin sendiri selama seminggu penuh.`,
      notesMood: 'Gaya teks: Honest Review Tag. Tone bicara tenang & meyakinkan.',
    }),
  },
  {
    id: 'instant_proof_comparison',
    name: 'Instant Visual Proof / Side-by-Side Reveal',
    psychology: 'Memberikan bukti hasil nyata di detik pertama untuk memicu rasa ingin tahu bagaimana caranya.',
    promptDirective:
      'Buka Adegan 1 dengan langsung memamerkan hasil akhir atau perbandingan nyata sebelum vs sesudah memakai produk di detik pertama.',
    buildSceneOne: ({ productName, usp, isHandsOnly }) => ({
      cameraAngle: isHandsOnly ? 'Hand Swatch & Application (Tangan Mengoles Produk)' : 'Close-up (Face / Ekspresi)',
      visualAction: isHandsOnly
        ? `Tangan langsung memperlihatkan perbandingan nyata area yang sudah memakai ${productName} vs yang belum, dengan kemasan produk tampak jelas sesuai gambar referensi.`
        : `Kreator langsung menunjukkan bukti hasil pemakaian ${productName} di depan kamera dengan pencahayaan jernih, memegang kemasan sesuai gambar referensi.`,
      popupText: 'BEDANYA KELIHATAN JELAS! 📈',
      soundEffect: 'Finger snap click & Level up victory chime',
      dialogVO: `Bandingin deh bedanya sebelum dan sesudah pakai ${productName}. ${usp.split(',')[0] || 'Hasilnya langsung kelihatan nyata'}.`,
      notesMood: 'Gaya teks: Split Comparison Badge. Visual kontras terang.',
    }),
  },
  {
    id: 'social_spill_storytime',
    name: 'Social Curiosity / "Ditanyain Teman" Storytime',
    psychology: 'Menggunakan validasi sosial (ditanya orang sekitar) untuk memicu efek ingin punya.',
    promptDirective:
      'Buka Adegan 1 dengan cerita singkat kejadian nyata saat teman/rekan kerja menanyakan rahasia produk yang dipakai.',
    buildSceneOne: ({ productName, isHandsOnly }) => ({
      cameraAngle: isHandsOnly ? 'POV Hands-Only (Hanya Tangan & Produk)' : 'POV / Handheld (First-Person)',
      visualAction: isHandsOnly
        ? `Tangan mengeluarkan ${productName} dari dalam tas kerja estetik di atas meja sambil memperlihatkan kemasannya ke kamera sesuai referensi image.`
        : `Kreator merekam secara handheld sambil mengeluarkan ${productName} dari tas dengan senyum antusias seperti sedang bercerita ke sahabat dekat.`,
      popupText: 'DITANYAIN TEMEN SEKANTOR TERUS! 💬',
      soundEffect: 'Bag zipper & Ding notification',
      dialogVO: `Kemarin sampai ditanyain tiga orang di kantor gara-gara pakai ${productName} ini, akhirnya aku spill di sini ya.`,
      notesMood: 'Gaya teks: Storytime Pill. Suasana akrab dan natural.',
    }),
  },
  {
    id: 'live_stress_test',
    name: 'Live Stress-Test / Uji Klaim Ekstrem',
    psychology: 'Menguji klaim terkuat produk secara langsung di depan kamera tanpa rekayasa.',
    promptDirective:
      'Buka Adegan 1 dengan langsung menguji klaim utama produk secara ekstrem atau real-time di depan kamera tanpa basa-basi.',
    buildSceneOne: ({ productName, usp, isHandsOnly }) => ({
      cameraAngle: isHandsOnly ? 'Hand Swatch & Application (Tangan Mengoles Produk)' : 'Over the Shoulder (OTS)',
      visualAction: isHandsOnly
        ? `Tangan langsung melakukan uji coba nyata pada ${productName} dari jarak dekat untuk membuktikan klaim produk sesuai gambar referensi.`
        : `Kreator langsung melakukan tes pembuktian klaim ${productName} dari jarak dekat di depan lensa kamera sesuai gambar referensi.`,
      popupText: 'KITA TES LANGSUNG SEKARANG! 🔍',
      soundEffect: 'Heavy cinematic swoosh & Camera flash click',
      dialogVO: `Katanya ${productName} ini punya keunggulan ${usp.split(',')[0]?.toLowerCase() || 'kualitas juara'}? Yuk kita tes langsung di kamera tanpa cut!`,
      notesMood: 'Gaya teks: Live Test Lab. Fokus tajam tanpa filter.',
    }),
  },
  {
    id: 'mistake_correction_hack',
    name: 'Pro-Tip & Kesalahan Umum (Educational Hack)',
    psychology: 'Memberikan edukasi bernilai tinggi sehingga penonton merasa mendapatkan trik cerdas yang belum diketahui.',
    promptDirective:
      'Buka Adegan 1 dengan membongkar kebiasaan atau kesalahan umum yang sering bikin rugi, dan bagaimana produk ini menyelesaikannya dengan cerdas.',
    buildSceneOne: ({ productName, isHandsOnly }) => ({
      cameraAngle: isHandsOnly ? 'Top-Down Hands-Only (Tangan di Atas Meja)' : 'Eye-Level (Natural Eye)',
      visualAction: isHandsOnly
        ? `Tangan menunjuk detail fitur unggulan pada kemasan ${productName} di atas meja dengan gerakan edukatif yang rapi sesuai referensi image.`
        : `Kreator berbicara ramah namun informatif sambil menunjuk fitur utama pada kemasan ${productName} sesuai gambar referensi.`,
      popupText: 'CARA CERDAS BIAR MAKSIMAL 💡',
      soundEffect: 'Sparkle magic ting & Bubble pop sound',
      dialogVO: `Ternyata masih banyak yang belum tahu kalau ${productName} ini bisa bikin rutinitas harian jadi dua kali lebih efisien.`,
      notesMood: 'Gaya teks: Pro-Tip Card. Pencahayaan bersih profesional.',
    }),
  },
  {
    id: 'smart_buyer_value_math',
    name: 'Smart Buyer Math / Rasio Kualitas vs Harga',
    psychology: 'Menyentuh logika penghematan uang dan waktu dibanding alternatif yang mahal atau boros.',
    promptDirective:
      'Buka Adegan 1 dengan perbandingan penghematan biaya atau waktu yang cerdas ketika beralih menggunakan produk ini.',
    buildSceneOne: ({ productName, isHandsOnly }) => ({
      cameraAngle: isHandsOnly ? 'POV Hands-Only (Hanya Tangan & Produk)' : 'Medium Shot (Setengah Badan)',
      visualAction: isHandsOnly
        ? `Tangan mengetuk kemasan ${productName} dengan mantap di atas meja rapi, menampilkan proporsi produk sesuai gambar referensi.`
        : `Kreator memegang ${productName} sambil tersenyum cerdas dan menatap kamera dengan percaya diri.`,
      popupText: 'SOLUSI HEMAT KUALITAS JUARA 💎',
      soundEffect: 'Cha-ching cash register & Fast whip whoosh',
      dialogVO: `Daripada keluar biaya mahal berkali-kali tapi hasilnya biasa aja, mending beralih ke ${productName} yang udah jelas terbukti.`,
      notesMood: 'Gaya teks: Smart Value Badge. Tone warna hangat.',
    }),
  },
  {
    id: 'unboxing_first_impression',
    name: 'POV First-Touch Unboxing & Seal Break',
    psychology: 'Memicu dopamin penonton lewat momen membuka kemasan/segel barang baru yang memuaskan.',
    promptDirective:
      'Buka Adegan 1 dengan momen memuaskan saat membuka segel produk pertama kali dan reaksi spontan terhadap build quality aslinya.',
    buildSceneOne: ({ productName, isHandsOnly }) => ({
      cameraAngle: isHandsOnly ? 'Unboxing Hands-Only (Buka Paket Tangan Saja)' : 'Flat Lay / Top-down (Meja Estetik)',
      visualAction: isHandsOnly
        ? `Tangan membuka kotak kemasan dan mengangkat fisik asli ${productName} ke arah cahaya, memperlihatkan detail presisi sesuai gambar referensi.`
        : `Kamera menyorot momen kreator membuka box dan mengangkat ${productName} dengan ekspresi puas melihat kemasan aslinya.`,
      popupText: `UNBOXING ${productName.toUpperCase().slice(0, 22)} 📦✨`,
      soundEffect: 'Tape slicing crisp & Paper crinkle ASMR',
      dialogVO: `Paket ${productName} yang paling aku tunggu akhirnya sampai! Pas pertama kali dipegang langsung kerasa build quality-nya niat banget.`,
      notesMood: 'Gaya teks: Aesthetic Unboxing. Cahaya pagi natural.',
    }),
  },
  {
    id: 'reverse_psychology_warning',
    name: 'Reverse Psychology / Peringatan Anti-Nyesel',
    psychology: 'Memicu rasa penasaran tinggi dengan peringatan provokatif yang menantang rasa ingin tahu penonton.',
    promptDirective:
      'Buka Adegan 1 dengan gaya reverse psychology (misal: "Jangan buru-buru beli produk ini kalau kamu belum siap dengan efeknya...").',
    buildSceneOne: ({ productName, isHandsOnly }) => ({
      cameraAngle: isHandsOnly ? 'POV Hands-Only (Hanya Tangan & Produk)' : 'Front Camera / Selfie Mode (Curhat Langsung)',
      visualAction: isHandsOnly
        ? `Tangan memegang kemasan ${productName} dengan latar belakang gelap elegan, lalu mencondongkan produk ke arah kamera sesuai referensi image.`
        : `Kreator menatap kamera dengan ekspresi serius dan menggelengkan kepala pelan sambil memegang kemasan ${productName} sesuai referensi image.`,
      popupText: 'JANGAN BURU-BURU BELI DULU! ⚠️',
      soundEffect: 'Record scratch & Warning buzzer',
      dialogVO: `Jangan buru-buru beli ${productName} ini kalau kalian belum siap rutinitas harian kalian berubah jadi jauh lebih praktis.`,
      notesMood: 'Gaya teks: Warning Sign Pill. Pencahayaan kontras dramatis.',
    }),
  },
  {
    id: 'confession_late_adopter',
    name: 'Late-Adopter Confession / Penyesalan Baru Tahu',
    psychology: 'Menyentuh empati dan FOMO penonton lewat pengakuan rasa penyesalan kenapa baru memakai produk ini sekarang.',
    promptDirective:
      'Buka Adegan 1 dengan pengakuan jujur bahwa kreator merasa menyesal kenapa baru menemukan produk ini setelah sekian lama mencoba cara yang merepotkan.',
    buildSceneOne: ({ productName, isHandsOnly }) => ({
      cameraAngle: isHandsOnly ? 'Top-Down Hands-Only (Tangan di Atas Meja)' : 'Medium Close-up (Dada ke Atas)',
      visualAction: isHandsOnly
        ? `Tangan menepuk meja pelan di samping kemasan ${productName} seolah mengekspresikan rasa geregetan kenapa baru memilikinya sekarang.`
        : `Kreator memegang kening dengan ekspresi geregetan sambil memegang ${productName} menghadap ke kamera sesuai referensi image.`,
      popupText: 'NYESEL BANGET BARU NEMU SEKARANG! 🤦‍♂️',
      soundEffect: 'Ding notification & Deep bass boom',
      dialogVO: `Asli nyesel banget kenapa baru tahu ada ${productName} ini sekarang, padahal kalau dari dulu udah hemat banyak waktu dan tenaga.`,
      notesMood: 'Gaya teks: Relatable Confession Card. Nada bicara bersahabat.',
    }),
  },
  {
    id: 'blind_comparison_battle',
    name: 'Head-to-Head Battle / Uji Nyata vs Produk Serupa',
    psychology: 'Menyajikan perbandingan langsung yang objektif untuk membuktikan keunggulan produk di hadapan kompetitor.',
    promptDirective:
      'Buka Adegan 1 dengan tantangan perbandingan langsung antara produk ini dengan produk sejenis di pasaran tanpa menyebut merek lain.',
    buildSceneOne: ({ productName, isHandsOnly }) => ({
      cameraAngle: isHandsOnly ? 'Top-Down Hands-Only (Tangan di Atas Meja)' : 'Over the Shoulder (OTS)',
      visualAction: isHandsOnly
        ? `Tangan meletakkan ${productName} berdampingan dengan wadah alternatif netral di meja, menunjuk langsung keunggulan fisik produk sesuai gambar referensi.`
        : `Kreator memegang ${productName} di satu tangan dan produk pembanding netral di tangan lain, menatap kamera dengan ekspresi penasaran.`,
      popupText: 'BATTLE PRODUK: WORTH IT MANA? ⚖️',
      soundEffect: 'Boxing bell ring & Whoosh transition',
      dialogVO: `Banyak yang penasaran apa bener ${productName} ini sebanding sama produk yang harganya jauh lebih mahal? Yuk kita bandingin langsung!`,
      notesMood: 'Gaya teks: Battle Split Card. Visual dinamis.',
    }),
  },
  {
    id: 'viral_fomo_restock',
    name: 'Restock Alert & Perburuan Barang Viral',
    psychology: 'Memanfaatkan social proof dan rasa takut ketinggalan (FOMO) terhadap barang yang cepat habis.',
    promptDirective:
      'Buka Adegan 1 dengan momen kebahagiaan akhirnya berhasil mengamankan stok produk yang selama berminggu-minggu selalu ludes.',
    buildSceneOne: ({ productName, isHandsOnly }) => ({
      cameraAngle: isHandsOnly ? 'POV Hands-Only (Hanya Tangan & Produk)' : 'Front Camera / Selfie Mode (Curhat Langsung)',
      visualAction: isHandsOnly
        ? `Tangan memegang erat kemasan ${productName} yang baru tiba, mengarahkannya ke kamera dengan gerakan gembira sesuai gambar referensi.`
        : `Kreator tersenyum lebar dengan mata berbinar sambil memeluk kemasan ${productName} di depan kamera dengan penuh rasa syukur.`,
      popupText: 'AKHIRNYA KEBAGIAN RESTOCK! 😭🎉',
      soundEffect: 'Level up victory chime & Sparkle magic ting',
      dialogVO: `Setelah bolak-balik ngecek tiap hari gara-gara kehabisan terus, akhirnya ${productName} ini berhasil aku amankan juga!`,
      notesMood: 'Gaya teks: Bouncy Glow Celebration. Nada bicara ceria & antusias.',
    }),
  },
  {
    id: 'extreme_curiosity_gap',
    name: 'Extreme Curiosity Gap / Rahasia Detail Tersembunyi',
    psychology: 'Membuka celah informasi misterius yang memicu otak penonton harus bertahan menonton sampai tahu jawabannya.',
    promptDirective:
      'Buka Adegan 1 dengan mengungkap detail rahasia atau fakta unik yang jarang disadari orang di balik produk ini.',
    buildSceneOne: ({ productName, isHandsOnly }) => ({
      cameraAngle: 'Extreme Close-up / Macro (Tekstur & Detail)',
      visualAction: isHandsOnly
        ? `Tangan menunjuk bagian detail tersembunyi pada fisik kemasan ${productName} dari jarak sangat dekat dengan pencahayaan dramatis.`
        : `Kreator memegang ${productName} sambil berbisik ke arah mikrofon dan mengarahkan perhatian penonton ke detail produk sesuai referensi image.`,
      popupText: 'RAHASIA YANG JARANG DISADARI 🤫',
      soundEffect: 'Mystery ambient shimmer & Soft tick',
      dialogVO: `Ternyata ada satu alasan kenapa ${productName} ini selalu dapat respon positif, dan hampir gak ada yang ngeh soal detail ini.`,
      notesMood: 'Gaya teks: Mystery Glow. Nuansa penasaran & eksklusif.',
    }),
  },
  {
    id: 'problem_breakthrough_moment',
    name: 'The "Aha!" Breakthrough / Solusi Masalah Menahun',
    psychology: 'Menyajikan momen pencerahan instan saat sebuah masalah yang mengganggu akhirnya selesai.',
    promptDirective:
      'Buka Adegan 1 dengan momen kelegaan menemukan solusi nyata setelah sekian lama frustrasi dengan metode lama.',
    buildSceneOne: ({ productName, isHandsOnly }) => ({
      cameraAngle: isHandsOnly ? 'POV Hands-Only (Hanya Tangan & Produk)' : 'Medium Close-up (Dada ke Atas)',
      visualAction: isHandsOnly
        ? `Tangan mengangkat ${productName} dari atas meja dengan percaya diri, menonjolkan fitur produk sesuai gambar referensi.`
        : `Kreator menghela napas lega dengan senyum puas sambil menunjukkan ${productName} ke arah lensa kamera sesuai gambar referensi.`,
      popupText: 'AKHIRNYA NEMU YANG BENERAN AMPUH! 💡',
      soundEffect: 'Lightbulb click & Soft atmospheric swell',
      dialogVO: `Udah coba berbagai cara tapi hasilnya nihil, sampai akhirnya nemu ${productName} yang beneran ngasih solusi instan.`,
      notesMood: 'Gaya teks: Clean Bright Badge. Transisi cerah melegakan.',
    }),
  },
  {
    id: 'daily_routine_lifesaver',
    name: 'Daily Lifesaver / Penyelamat Hari Sibuk',
    psychology: 'Menghubungkan produk langsung ke skenario nyata hari yang sibuk sebagai kebutuhan esensial.',
    promptDirective:
      'Buka Adegan 1 dengan momen hari sibuk di mana produk ini menjadi penyelamat utama yang mempermudah hidup.',
    buildSceneOne: ({ productName, isHandsOnly }) => ({
      cameraAngle: isHandsOnly ? 'POV Hands-Only (Hanya Tangan & Produk)' : 'POV / Handheld (First-Person)',
      visualAction: isHandsOnly
        ? `Tangan meraih ${productName} di meja yang rapi di tengah aktivitas padat harian, memperlihatkan kemasan asli sesuai referensi image.`
        : `Kreator merekam handheld dengan latar suasana rutinitas harian yang dinamis, menunjukkan ${productName} sebagai perlengkapan wajib.`,
      popupText: 'PENYELAMAT RUTINITAS HARIAN! ⏰⚡',
      soundEffect: 'Fast whip whoosh & Snap click',
      dialogVO: `Kalau lagi jadwal padat dan butuh serba cepat, ${productName} ini bener-bener jadi penyelamat yang gak boleh ketinggalan.`,
      notesMood: 'Gaya teks: Fast Action Pill. Tempo enerjik dan produktif.',
    }),
  },
  {
    id: 'spontaneous_reaction_first_try',
    name: 'Raw First-Try Spontaneous Reaction',
    psychology: 'Menampilkan reaksi spontan dan ekspresi alami saat mencoba produk untuk pertama kalinya.',
    promptDirective:
      'Buka Adegan 1 dengan reaksi spontan takjub saat pertama kali mencoba produk secara langsung di depan kamera.',
    buildSceneOne: ({ productName, isHandsOnly }) => ({
      cameraAngle: isHandsOnly ? 'Hand Swatch & Application (Tangan Mengoles Produk)' : 'Close-up (Face / Ekspresi)',
      visualAction: isHandsOnly
        ? `Tangan langsung mengaplikasikan atau mencoba ${productName} di depan kamera, memperlihatkan hasil instan dengan kemasan terlihat jelas.`
        : `Kreator mencoba ${productName} di depan lensa dan matanya melebar takjub melihat hasilnya seketika tanpa rekayasa.`,
      popupText: pickRandom(['REAKSI ASLI FIRST TRY! 🤯', 'DETIK KE-1 LANGSUNG KAGET 😳', 'REAL REACTION NO SCRIPT ⚡']),
      soundEffect: pickRandom(['Vine boom & Sparkle magic ting', 'Anime gasp & Bubble pop', 'Snap-zoom bass hit & Chime']),
      dialogVO: pickRandom([
        `Tunggu dulu... ini beneran? Baru pertama kali nyoba ${productName} langsung kelihatan sejelas ini bedanya!`,
        `Bentar deh, kok bisa ya ${productName} langsung ngasih hasil senyata ini padahal baru sekali coba?`,
        `Reaksi jujur pas pertama pegang dan tes ${productName}: oke, ini di luar ekspektasi sih!`,
      ]),
      notesMood: 'Gaya teks: Spontaneous Reaction Bubble. Momen asli tanpa skrip kaku.',
    }),
  },
  {
    id: 'comment_reply_spill',
    name: 'Balas Komentar Netizen ("Kak Spill Dong!")',
    psychology: 'Memanfaatkan format reply komentar TikTok yang terasa sangat organik, personal, dan membangun bukti ketertarikan audiens.',
    promptDirective:
      'Buka Adegan 1 seolah sedang membalas langsung pertanyaan spesifik netizen di kolom komentar video sebelumnya sambil langsung menyorot produk.',
    buildSceneOne: ({ productName, isHandsOnly }) => ({
      cameraAngle: isHandsOnly ? 'POV Hands-Only (Hanya Tangan & Produk)' : '0.5x Ultra-Wide Gen-Z Selfie (Ekspresif & Dekat)',
      visualAction: isHandsOnly
        ? `Tangan talent mengangkat kemasan ${productName} di dekat stiker balasan komentar atas layar dengan pencahayaan kamar estetik.`
        : `Kreator menunjuk stiker komentar netizen di bagian atas frame lalu langsung memperlihatkan fisik ${productName} ke arah lensa.`,
      popupText: pickRandom([
        'BALAS KOMEN: "KAK SPILL DONG!" 💬',
        'YANG KEMARIN NANYAIN INI MERAPAT 👇',
        'JAWABAN JUJUR BUAT KOLOM KOMENTAR ✍️',
      ]),
      soundEffect: pickRandom(['Comment pop-up bloop & iPhone ping', 'Ding notification & Fast whip whoosh', 'Bubble pop sound & Click snap']),
      dialogVO: pickRandom([
        `Buat yang kemarin ramai nanyain ${productName} ini di komentar awet atau gak, sini aku buktiin langsung!`,
        `Akhirnya ku-spill juga nih ${productName} yang dari kemarin ditanyain terus di DM dan kolom komentar.`,
        `Biar gak penasaran lagi buat kakak yang komen kemarin, kita cek langsung hasil aslinya bareng-bareng.`,
      ]),
      notesMood: 'Gaya teks: TikTok Reply Comment Sticker. Raw natural lighting.',
    }),
  },
  {
    id: 'unpopular_opinion_hot_take',
    name: 'Unpopular Opinion / Hot Take Berani',
    psychology: 'Opini jujur yang sedikit menantang tren umum memicu rasa ingin tahu sekaligus diskusi aktif di kolom komentar.',
    promptDirective:
      'Buka Adegan 1 dengan opini jujur yang menantang kebiasaan umum pembeli (unpopular opinion), lalu tunjukkan kenapa produk ini pilihan yang lebih masuk akal.',
    buildSceneOne: ({ productName, isHandsOnly }) => ({
      cameraAngle: isHandsOnly ? 'Top-Down Hands-Only (Tangan di Atas Meja)' : 'Medium Close-up (Dada ke Atas)',
      visualAction: isHandsOnly
        ? `Tangan meletakkan ${productName} secara tegas di atas meja bersih lalu memutar label ke arah kamera sesuai referensi.`
        : `Kreator menatap kamera dengan ekspresi jujur sedikit skeptis sambil memegang ${productName} di depan dada.`,
      popupText: pickRandom([
        'OPINI JUJUR YANG JARANG ORANG BILANG 🔥',
        'MAAF NIH, TAPI INI FAKTANYA... 👀',
        'STOP FOMO PRODUK MAHAL DULU! ✋',
      ]),
      soundEffect: pickRandom(['Record scratch freeze & Bass drop', 'Skeptical eyebrow pop & Camera shutter', 'Dramatic dun dun dun']),
      dialogVO: pickRandom([
        `Maaf ya, tapi menurutku gak perlu beli yang ratusan ribu kalau ${productName} aja udah nyelesain masalah yang sama.`,
        `Opini jujur: kebanyakan produk viral cuma menang kemasan, kecuali ${productName} satu ini yang beneran kepake.`,
        `Jangan asal ikut tren dulu—dengerin dulu review objektifku soal ${productName} sebelum kamu checkout.`,
      ]),
      notesMood: 'Gaya teks: Bold Editorial Contrast. Tone bicara tegas & jujur.',
    }),
  },
  {
    id: 'price_shock_dupe_alert',
    name: 'Price Shock & Dupe Alert (Murah Rasa Mewah)',
    psychology: 'Kontras antara harga terjangkau dan performa/tampilan premium memicu dorongan beli instan.',
    promptDirective:
      'Buka Adegan 1 dengan momen kaget membandingkan kualitas mewah produk dengan harganya yang jauh lebih hemat dibanding ekspektasi.',
    buildSceneOne: ({ productName, isHandsOnly }) => ({
      cameraAngle: isHandsOnly ? 'Split-Screen Multi-Angle (Dua Sudut Sekaligus)' : 'Close-up (Face / Ekspresi)',
      visualAction: isHandsOnly
        ? `Tangan menyorot detail finishing ${productName} dari dekat untuk memamerkan kesan premiumnya di atas meja estetik.`
        : `Kreator memperlihatkan ${productName} ke kamera dengan ekspresi kaget senang karena detailnya terasa jauh lebih mahal dari harganya.`,
      popupText: pickRandom([
        'HARGA SEGINI DAPET KUALITAS BEGINI?! 💸',
        'DUPE ALERT: HEMAT 70% TAPI MIRIP! 💎',
        'SERIUS INI UNDER HARGA PASARAN? 😱',
      ]),
      soundEffect: pickRandom(['Cha-ching cash register & Anime gasp', 'Cashier barcode beep & Sparkle ting', 'Sub-bass beat drop hit']),
      dialogVO: pickRandom([
        `Masih gak percaya ${productName} dengan kualitas finishing serapi ini harganya semasuk akal itu!`,
        `Kalau tahu dari awal ada ${productName} yang kualitasnya setara versi mahal, udah hemat banyak dari kemarin.`,
        `Coba tebak harganya sebelum aku spill—beneran kaget pas tahu ${productName} ini ramah banget di kantong.`,
      ]),
      notesMood: 'Gaya teks: Price Tag Pop & Luxury Gold. Visual tajam menyorot detail.',
    }),
  },
  {
    id: 'time_lapse_progress_diary',
    name: 'Catatan Progres Harian (Hari ke-1 vs ke-14)',
    psychology: 'Dokumentasi timeline progres memberi bukti kredibilitas jangka waktu nyata yang jauh lebih dipercaya daripada klaim instan kosong.',
    promptDirective:
      'Buka Adegan 1 dengan format catatan progres nyata pemakaian dari hari pertama hingga beberapa hari kemudian.',
    buildSceneOne: ({ productName, isHandsOnly }) => ({
      cameraAngle: isHandsOnly ? 'Time-Lapse Transformation Cut (Harian / Progres)' : 'Mirror Reflection Shot (Kaca GRWM)',
      visualAction: isHandsOnly
        ? `Tangan menunjukkan produk ${productName} berdampingan dengan catatan progres harian di atas meja terang.`
        : `Kreator merekam update kondisi nyata hari pertama dan membandingkannya dengan kondisi terbaru sambil memegang ${productName}.`,
      popupText: pickRandom([
        'UPDATE HARI KE-1 VS KE-14 📅📈',
        'HASIL PEMAKAIAN RUTIN 2 MINGGU! ✨',
        'DIARY JUJUR TANPA FILTER 🔍',
      ]),
      soundEffect: pickRandom(['Camera shutter click & Level up chime', 'Clock tick riser & Sparkle ting', 'Match-cut hand slap whoosh']),
      dialogVO: pickRandom([
        `Ini catatan jujur pemakaian ${productName} dari hari pertama sampai minggu kedua—lihat sendiri perubahannya.`,
        `Biar adil, aku dokumentasiin langsung progres pakai ${productName} selama beberapa hari berturut-turut.`,
        `Banyak yang nanya efek jangka pendek vs rutinnya ${productName}, nah ini bukti dokumentasiku sendiri.`,
      ]),
      notesMood: 'Gaya teks: Step Progress Timeline & Date Stamp.',
    }),
  },
  {
    id: 'emergency_last_minute_save',
    name: 'Penyelamat Momen Genting (5 Menit Sebelum Acara)',
    psychology: 'Situasi mendesak sebelum rapat, kencan, atau pergi menciptakan urgensi emosional dan memamerkan kepraktisan instan.',
    promptDirective:
      'Buka Adegan 1 dengan skenario genting saat waktu mepet sebelum berangkat atau acara penting, lalu produk menyelamatkan keadaan dalam hitungan detik.',
    buildSceneOne: ({ productName, isHandsOnly }) => ({
      cameraAngle: isHandsOnly ? 'Match-Cut Hand Transition (Tutup Lensa & Reveal)' : 'Walk-and-Talk Gimbal Follow (Jalan Santai Estetik)',
      visualAction: isHandsOnly
        ? `Tangan buru-buru meraih ${productName} di atas meja persiapan dengan gerakan cepat bertenaga namun tetap solid.`
        : `Kreator bersiap-siap dengan tempo cepat sebelum keluar rumah sambil langsung menyambar ${productName}.`,
      popupText: pickRandom([
        '5 MENIT LAGI BERANGKAT, UNTUNG ADA INI! ⚡',
        'PENYELAMAT SAAT WAKTU MEPET 🚨',
        'SAT-SET ANTI PANIK SEBELUM KELUAR 🏃‍♀️',
      ]),
      soundEffect: pickRandom(['Clock alarm beep & Fast whip whoosh', 'Finger snap click & Heroic fanfare', 'Sub-bass beat drop hit']),
      dialogVO: pickRandom([
        `Tinggal lima menit lagi jalan tapi persiapan belum kelar? Untung selalu sedia ${productName} di meja!`,
        `Kalau lagi mepet waktu sebelum meeting atau ketemu orang, ${productName} ini beneran penyelamat hidup.`,
        `Gak perlu panik lagi pas telat bangun—cukup andalin ${productName} dalam hitungan detik langsung beres.`,
      ]),
      notesMood: 'Gaya teks: Fast-Cut Kinetic Timer. Ritme cepat enerjik.',
    }),
  },
];

export function pickDynamicHookArchetype(category: string = '', _productName: string = ''): UgcHookArchetype {
  const normCat = (category || '').toLowerCase();
  let preferredPool = UGC_RD_HOOK_ARCHETYPES;

  if (normCat.includes('unboxing')) {
    preferredPool = UGC_RD_HOOK_ARCHETYPES.filter((a) =>
      [
        'unboxing_first_impression',
        'sensory_macro_first_frame',
        'viral_fomo_restock',
        'confession_late_adopter',
        'skeptic_turned_believer',
        'extreme_curiosity_gap',
        'spontaneous_reaction_first_try',
        'price_shock_dupe_alert',
      ].includes(a.id)
    );
  } else if (normCat.includes('before') || normCat.includes('problem')) {
    preferredPool = UGC_RD_HOOK_ARCHETYPES.filter((a) =>
      [
        'instant_proof_comparison',
        'relatable_micro_pain',
        'problem_breakthrough_moment',
        'live_stress_test',
        'confession_late_adopter',
        'smart_buyer_value_math',
        'time_lapse_progress_diary',
        'emergency_last_minute_save',
      ].includes(a.id)
    );
  } else if (normCat.includes('tutorial') || normCat.includes('hack') || normCat.includes('edukasi') || normCat.includes('mitos')) {
    preferredPool = UGC_RD_HOOK_ARCHETYPES.filter((a) =>
      [
        'mistake_correction_hack',
        'extreme_curiosity_gap',
        'live_stress_test',
        'instant_proof_comparison',
        'daily_routine_lifesaver',
        'unpopular_opinion_hot_take',
        'comment_reply_spill',
      ].includes(a.id)
    );
  } else if (normCat.includes('asmr') || normCat.includes('sensory') || normCat.includes('routine')) {
    preferredPool = UGC_RD_HOOK_ARCHETYPES.filter((a) =>
      [
        'sensory_macro_first_frame',
        'unboxing_first_impression',
        'daily_routine_lifesaver',
        'extreme_curiosity_gap',
        'spontaneous_reaction_first_try',
      ].includes(a.id)
    );
  } else if (normCat.includes('review') || normCat.includes('ulasan') || normCat.includes('testimoni') || normCat.includes('battle') || normCat.includes('dupe')) {
    preferredPool = UGC_RD_HOOK_ARCHETYPES.filter((a) =>
      [
        'skeptic_turned_believer',
        'blind_comparison_battle',
        'live_stress_test',
        'social_spill_storytime',
        'reverse_psychology_warning',
        'unpopular_opinion_hot_take',
        'price_shock_dupe_alert',
        'time_lapse_progress_diary',
      ].includes(a.id)
    );
  } else if (normCat.includes('komentar') || normCat.includes('q&a') || normCat.includes('story')) {
    preferredPool = UGC_RD_HOOK_ARCHETYPES.filter((a) =>
      [
        'comment_reply_spill',
        'social_spill_storytime',
        'confession_late_adopter',
        'relatable_micro_pain',
        'emergency_last_minute_save',
      ].includes(a.id)
    );
  } else if (normCat.includes('lifestyle') || normCat.includes('daily') || normCat.includes('vlog') || normCat.includes('grwm')) {
    preferredPool = UGC_RD_HOOK_ARCHETYPES.filter((a) =>
      [
        'social_spill_storytime',
        'daily_routine_lifesaver',
        'emergency_last_minute_save',
        'relatable_micro_pain',
        'viral_fomo_restock',
        'price_shock_dupe_alert',
      ].includes(a.id)
    );
  }

  const pool = preferredPool.length > 0 ? preferredPool : UGC_RD_HOOK_ARCHETYPES;
  const randomIndex = Math.floor(Math.random() * pool.length);
  return pool[randomIndex] || UGC_RD_HOOK_ARCHETYPES[0];
}

export function sanitizeClicheSceneOne(
  scenes: any[],
  productName: string,
  usp: string,
  category: string,
  isHandsOnly: boolean
): any[] {
  if (!Array.isArray(scenes) || scenes.length === 0) return scenes;

  const first = scenes[0];
  const vo = String(first?.dialogVO || '');
  const popup = String(first?.popupText || '');
  const visual = String(first?.visualAction || '');
  const combined = `${vo} ${popup} ${visual}`;

  const hasStopScrollCliche =
    /stop\s*scrolling|jangan\s*skip|jangan\s*di[\s-]*skip|tunggu\s*dulu\s*jangan\s*scroll|menyetop\s*scroll|menghentikan\s*scroll/i.test(
      combined
    );

  const hasThreeReasonsCliche =
    /(^|\b)(3|tiga)\s*alasan(\s*wajib|\s*kenapa|\s*utama|\s*harus|\s*penting)?/i.test(
      `${vo} ${popup}`
    );

  if (!hasStopScrollCliche && !hasThreeReasonsCliche) {
    return scenes;
  }

  const replacementArchetype = pickDynamicHookArchetype(category, productName);
  const freshSceneOne = replacementArchetype.buildSceneOne({
    productName: productName || 'Produk Pilihan',
    usp: usp || 'Kualitas premium terbukti nyata',
    category,
    isHandsOnly,
  });

  const updatedFirst = {
    ...first,
    cameraAngle: first.cameraAngle || freshSceneOne.cameraAngle,
    visualAction:
      /menyetop\s*scroll|menghentikan\s*scroll|stop\s*scrolling|tiga\s*jari|3\s*jari/i.test(visual)
        ? freshSceneOne.visualAction
        : visual,
    popupText:
      /jangan\s*skip|stop\s*scroll|(3|tiga)\s*alasan/i.test(popup) ? freshSceneOne.popupText : popup,
    dialogVO:
      /stop\s*scrolling|jangan\s*skip|(3|tiga)\s*alasan/i.test(vo) ? freshSceneOne.dialogVO : vo,
    soundEffect: first.soundEffect || freshSceneOne.soundEffect,
    notesMood: first.notesMood || freshSceneOne.notesMood,
  };

  return [updatedFirst, ...scenes.slice(1)];
}

export function ensureVariedStoryboardScenes(
  scenes: any[],
  productName: string,
  usp: string = '',
  _platform: string = 'TikTok Shop'
): any[] {
  if (!Array.isArray(scenes) || scenes.length === 0) return scenes;

  const shortProd = (productName || 'Produk Ini').trim().slice(0, 22).toUpperCase();
  const uspChunk = (usp || '').split(/[,.;]/)[0]?.trim().slice(0, 26).toUpperCase();

  const isGadgetProduct = /kipas|fan|turbo|angin|gadget|elektronik|blender|juicer|charger|powerbank|tws|headset|kamera|keyboard|mouse|speaker|vacuum|lampu|mesin|catokan|hairdryer/.test(
    `${productName} ${usp}`.toLowerCase()
  );

  const middlePopupPool = [
    `DETAIL ASLI ${shortProd} 🔍`,
    '10 DETIK LANGSUNG TERASA ⚡',
    isGadgetProduct ? 'RINGKAS & PRAKTIS DIBAWA ✨' : 'TEKSTUR RINGAN & GAK RIBET ✨',
    'BUKTI NYATA TANPA FILTER 📈',
    uspChunk ? `${uspChunk} ✅` : 'KUALITAS JUARA DI KELASNYA 💎',
    'JUJUR INI WORTH IT BANGET 💯',
    'YANG LAIN KALAH AWET! 🏆',
    'PRAKTIS BUAT TIAP HARI 🌿',
  ];

  const ctaPopupPool = [
    'KLIK KERANJANG DI BAWAH SEKARANG! 🛒👇',
    'CEK PROMO DI KERANJANG BAWAH! 🔥🛒',
    'AMANKAN STOK DI KERANJANG ⏳',
    'VOUCHER GRATIS ONGKIR DI BAWAH 🏷️🛒',
    'TAP KERANJANG / LINK DI BAWAH 👇🔥',
  ];

  const fallbackSfxPool = isGadgetProduct
    ? [
        'Fast whip whoosh & Crisp click',
        'Camera shutter click & Subtle electronic chime',
        'Sub-bass beat drop hit & Ting',
        'Match-cut hand slap whoosh & Chime',
        'Crisp button click & Soft pop',
        'Level up victory chime & Swoosh',
        'Crisp ASMR tapping & Bell counter ding',
      ]
    : [
        'Fast whip whoosh & Sparkle magic ting',
        'Camera shutter click & Bubble pop sound',
        'Sub-bass beat drop hit & Ting',
        'Match-cut hand slap whoosh & Chime',
        'Magnetic lid snap click & Soft pop',
        'Level up victory chime & Swoosh',
        'Crisp ASMR tapping & Bell counter ding',
      ];

  const usedPopups = new Set<string>();
  const usedSfx = new Set<string>();

  return scenes.map((sc, idx) => {
    const isFirst = idx === 0;
    const isLast = idx === scenes.length - 1;
    let popup = String(sc?.popupText || '').trim();

    const isGenericMiddlePopup =
      !popup ||
      popup === '-' ||
      /^KEUNGGULAN\s*:/i.test(popup) ||
      /^SOLUSI\s*:/i.test(popup) ||
      usedPopups.has(popup.toUpperCase());

    if (isGenericMiddlePopup) {
      if (isLast) {
        popup = pickRandom(ctaPopupPool);
      } else if (isFirst) {
        popup = `JUJUR NEMU ${shortProd} SEBAGUS INI! 🤯`;
      } else {
        const candidates = middlePopupPool.filter((p) => !usedPopups.has(p.toUpperCase()));
        popup = candidates.length > 0 ? pickRandom(candidates) : middlePopupPool[idx % middlePopupPool.length];
      }
    }
    usedPopups.add(popup.toUpperCase());

    let sfx = String(sc?.soundEffect || '').trim();
    if (!sfx || sfx === '-' || usedSfx.has(sfx.toLowerCase())) {
      const sfxCandidates = fallbackSfxPool.filter((s) => !usedSfx.has(s.toLowerCase()));
      sfx = sfxCandidates.length > 0 ? pickRandom(sfxCandidates) : fallbackSfxPool[idx % fallbackSfxPool.length];
    }
    usedSfx.add(sfx.toLowerCase());

    return {
      ...sc,
      popupText: popup,
      soundEffect: sfx,
    };
  });
}

export const POPULAR_SHOPEE_HASHTAGS = [
  '#RacunShopee',
  '#gaknyeselbeliini',
  '#DiskonRacunShopee',
  '#TermurahDiShopee',
  '#ViralDiShopeeVideo',
  '#ShopeeCOD',
] as const;

export const POPULAR_UNIVERSAL_HASHTAGS = ['#gaknyeselbeliini'] as const;

export function buildNicheHashtags(
  productName: string = '',
  category: string = '',
  usp: string = '',
  platform: string = 'TikTok Shop',
  extraTags: string[] = []
): string[] {
  const lowerAll = `${productName} ${category} ${usp}`.toLowerCase();
  const isShopee = (platform || '').toLowerCase().includes('shopee');
  const isTikTok = (platform || '').toLowerCase().includes('tiktok');
  const isReels = (platform || '').toLowerCase().includes('instagram') || (platform || '').toLowerCase().includes('reels');
  const isShorts = (platform || '').toLowerCase().includes('youtube') || (platform || '').toLowerCase().includes('shorts');

  const platformPool = isShopee
    ? [
        '#RacunShopee',
        '#ViralDiShopeeVideo',
        '#DiskonRacunShopee',
        '#TermurahDiShopee',
        '#ShopeeCOD',
        '#gaknyeselbeliini',
        '#ShopeeVideo',
        '#ShopeeHaul',
        '#SpillRacunShopee',
      ]
    : isTikTok
    ? ['#TikTokShop', '#RacunTikTok', '#fyp', '#FYPIndonesia', '#gaknyeselbeliini']
    : isReels
    ? ['#ReelsViral', '#RacunBelanja', '#RekomendasiProduk', '#UGCCreator', '#gaknyeselbeliini']
    : isShorts
    ? ['#ShortsViral', '#ReviewJujur', '#RekomendasiProduk', '#BelanjaHemat', '#gaknyeselbeliini']
    : ['#fyp', '#RacunBelanja', '#ReviewJujur', '#ViralIndonesia', '#gaknyeselbeliini'];

  const nicheTags: string[] = [];
  if (!isShopee) {
    nicheTags.push('#gaknyeselbeliini');
  }
  if (/serum|skincare|moisturizer|sunscreen|jerawat|acne|lip|glowing|ceramide|toner/.test(lowerAll)) {
    nicheTags.push('#SkincareViral', '#TipsGlowing', '#ReviewSkincare');
  } else if (/setelan|gamis|hijab|kaos|hoodie|sepatu|outfit|ootd|fashion|dress|baju|celana/.test(lowerAll)) {
    nicheTags.push('#OOTDIndonesia', '#FashionViral', '#SpillOutfit');
  } else if (/kopi|diet|slimming|whey|protein|gym|vitamin|suplemen/.test(lowerAll)) {
    nicheTags.push('#HidupSehat', '#DietSehat', '#PejuangDiet');
  } else if (/parfum|fragrance|wangi|bodymist|cologne/.test(lowerAll)) {
    nicheTags.push('#ParfumViral', '#WangiTahanLama', '#RekomendasiParfum');
  } else if (/keyboard|mouse|tws|headset|gadget|gaming|laptop|charger|desk/.test(lowerAll)) {
    nicheTags.push('#TechReview', '#DeskSetup', '#GadgetViral');
  } else if (/snack|camilan|makanan|pedas|sambal|mie|kuliner/.test(lowerAll)) {
    nicheTags.push('#KulinerViral', '#JajanEnak', '#ASMRMakanan');
  } else if (/bayi|anak|busui|mama|ibu/.test(lowerAll)) {
    nicheTags.push('#PerlengkapanBayi', '#TipsIbu', '#MomLife');
  } else if (/kucing|anjing|anabul|pet/.test(lowerAll)) {
    nicheTags.push('#AnabulGemas', '#PecintaKucing', '#PetCare');
  } else if (/motor|mobil|helm|otomotif/.test(lowerAll)) {
    nicheTags.push('#OtomotifViral', '#PerawatanMotor', '#AnakMotor');
  }

  if (lowerAll.includes('unboxing')) nicheTags.push('#UnboxingTime');
  if (lowerAll.includes('asmr')) nicheTags.push('#ASMRIndonesia');
  if (lowerAll.includes('dupe')) nicheTags.push('#DupeAlert', '#HematCerdas');
  if (lowerAll.includes('mitos')) nicheTags.push('#MitosVsFakta');
  if (lowerAll.includes('routine')) nicheTags.push('#DailyRoutine');
  if (lowerAll.includes('battle')) nicheTags.push('#BattleProduk');

  for (const tag of extraTags) {
    if (tag && typeof tag === 'string') {
      const normalized = tag.trim().replace(/^#+/, '').replace(/[^\w]/g, '');
      if (normalized.length >= 2) nicheTags.push(`#${normalized}`);
    }
  }

  if (isShopee) {
    const coreShopeeRotated = [...POPULAR_SHOPEE_HASHTAGS].sort(() => Math.random() - 0.5);
    const pickedPlatform = Array.from(
      new Set(['#RacunShopee', ...coreShopeeRotated.slice(0, 3), platformPool[6]])
    ).slice(0, 4);
    const uniqueNiche = Array.from(new Set(nicheTags)).filter((t) => !pickedPlatform.includes(t));
    const pickedNiche = uniqueNiche.sort(() => Math.random() - 0.5).slice(0, 2);
    return Array.from(new Set([...pickedPlatform, ...pickedNiche])).slice(0, 6);
  }

  const pickedPlatform = [
    platformPool[0],
    platformPool[1 + Math.floor(Math.random() * Math.max(1, platformPool.length - 1))],
  ];
  const uniqueNiche = Array.from(new Set(nicheTags)).filter((t) => !pickedPlatform.includes(t));
  const pickedNiche = uniqueNiche.sort(() => Math.random() - 0.5).slice(0, 2);

  return Array.from(new Set([...pickedNiche, ...pickedPlatform])).slice(0, 5);
}

export function fitCaptionWithHashtags(
  body: string,
  hashtags: string[],
  maxLen: number = 150
): string {
  const cleanBody = (body || '').replace(/\s+/g, ' ').trim();
  const cleanTags = Array.from(
    new Set(
      (hashtags || [])
        .map((t) => (t.startsWith('#') ? t : `#${t}`).replace(/\s+/g, ''))
        .filter((t) => t.length > 1)
    )
  );

  let selectedTags = [...cleanTags];
  while (selectedTags.length > 1) {
    const tagStr = selectedTags.join(' ');
    const full = `${cleanBody} ${tagStr}`.trim();
    if (full.length <= maxLen) return full;
    if (selectedTags.length > 2) {
      selectedTags.pop();
    } else {
      break;
    }
  }

  const tagStr = selectedTags.join(' ');
  const availableBodyLen = maxLen - tagStr.length - 1;
  if (availableBodyLen >= 25) {
    const trimmedBody =
      cleanBody.length > availableBodyLen
        ? cleanBody.slice(0, availableBodyLen - 3).replace(/\s+\S*$/, '') + '...'
        : cleanBody;
    return `${trimmedBody} ${tagStr}`.trim();
  }

  const fallbackTag = selectedTags[0] || '#fyp';
  const maxBodyOnly = maxLen - fallbackTag.length - 1;
  const shortened =
    cleanBody.length > maxBodyOnly
      ? cleanBody.slice(0, Math.max(10, maxBodyOnly - 3)).replace(/\s+\S*$/, '') + '...'
      : cleanBody;
  return `${shortened} ${fallbackTag}`.trim().slice(0, maxLen);
}

export function toggleHashtagInCaption(
  currentCaption: string,
  rawTag: string,
  maxLen: number = 150
): string {
  const normalizedTag = rawTag.startsWith('#') ? rawTag.trim() : `#${rawTag.trim()}`;
  const cleanCurrent = (currentCaption || '').replace(/\s+/g, ' ').trim();
  const existingTags = cleanCurrent.match(/#[a-zA-Z0-9_]+/g) || [];
  const hasTag = existingTags.some((t) => t.toLowerCase() === normalizedTag.toLowerCase());

  if (hasTag) {
    const withoutTag = cleanCurrent
      .replace(new RegExp(`(^|\\s)${normalizedTag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\s|$)`, 'gi'), ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return withoutTag;
  }

  const bodyOnly = cleanCurrent.replace(/#[a-zA-Z0-9_]+/g, '').replace(/\s+/g, ' ').trim();
  const direct = `${cleanCurrent} ${normalizedTag}`.trim();
  if (direct.length <= maxLen) return direct;
  return fitCaptionWithHashtags(bodyOnly || cleanCurrent, [normalizedTag, ...existingTags], maxLen);
}

export function formatShortCaption(
  productName: string,
  category: string = '',
  usp: string = '',
  platform: string = 'TikTok Shop',
  tone: string = ''
): string {
  const cleanName = (productName || 'Produk Ini').replace(/\s+/g, ' ').trim().slice(0, 26);
  const uspShort = (usp || '')
    .split(/[,.;]/)[0]
    ?.replace(/\s+/g, ' ')
    .trim()
    .slice(0, 32);
  const cartTerm = pickRandom(['keranjang di bawah', 'keranjang', 'link keranjang di bawah']);

  const hashtags = buildNicheHashtags(productName, category, usp, platform);
  const toneLower = (tone || '').toLowerCase();

  const bodyTemplates = [
    `Nyesel baru nemu ${cleanName} sekarang 😭 ${uspShort ? uspShort + '!' : 'Hasilnya nyata banget.'} Cek ${cartTerm}!`,
    `Awalnya kira gimmick, eh ${cleanName} beneran kepake tiap hari ✨ Amankan di ${cartTerm} mumpung promo!`,
    `Ditanyain terus pakai apa—nih ku-spill ${cleanName} langsung di ${cartTerm} 👇🔥`,
    `Bandingin sendiri deh kualitas ${cleanName} ini! Stok cepat ludes, buruan cek ${cartTerm} 🛒`,
    `Lagi cari yang praktis & awet? ${cleanName} jawabannya 💡 Klik ${cartTerm} sebelum kehabisan!`,
    `Review jujur ${cleanName}: bukan kaleng-kaleng! Cek harga promonya di ${cartTerm} ⚡`,
    `Balas komen yang nanyain ${cleanName} kemarin 👇 Udah ku-sematin di ${cartTerm} ya!`,
    `Jangan checkout ${cleanName} kalau belum siap repeat order 😆 Cek ${cartTerm} sekarang!`,
  ];

  if (toneLower.includes('asmr') || toneLower.includes('aesthetic') || toneLower.includes('soft')) {
    bodyTemplates.unshift(
      `Detail kecil yang bikin hari lebih tenang ✨ ${cleanName} ready di ${cartTerm} ya 🌿`,
      `Pakai headset buat dengerin ASMR ${cleanName} 🎧 Cek produk aslinya di ${cartTerm}`
    );
  } else if (toneLower.includes('edukatif') || toneLower.includes('expert') || toneLower.includes('dokter')) {
    bodyTemplates.unshift(
      `Bedah fakta ${cleanName}: ${uspShort || 'kualitas teruji nyata'} 🔍 Cek detail di ${cartTerm}`,
      `Biar gak salah pilih, ini alasan ${cleanName} layak dicoba ✅ Link resmi di ${cartTerm}`
    );
  }

  const chosenBody = pickRandom(bodyTemplates);
  return fitCaptionWithHashtags(chosenBody, hashtags, 150);
}

export interface AdaptiveCreativeOptions {
  videoGoal?: string;
  creativeBrief?: string;
  autoCreativeMode?: boolean;
  persona?: string;
  brandName?: string;
  productDescription?: string;
  exactLabelText?: string;
  packagingColors?: string;
  productShapeMaterial?: string;
  productMotif?: string;
  talentOutfit?: string;
  roomLocation?: string;
  consistencyLockEnabled?: boolean;
}

export function resolveAdaptiveCreativeMetrics(params: {
  category?: string;
  videoGoal?: string;
  creativeBrief?: string;
  keySellingPoints?: string;
  targetDuration?: number;
  requestedSceneCount?: number;
  tone?: string;
}): {
  duration: number;
  sceneCount: number;
  visualConcept: string;
  storytellingArc: string;
  pacingStrategy: string;
  visualStyle: string;
} {
  const catLower = (params.category || '').toLowerCase();
  const goalLower = (params.videoGoal || '').toLowerCase();
  const briefLower = (params.creativeBrief || '').toLowerCase();
  const toneLower = (params.tone || '').toLowerCase();
  const combined = `${catLower} ${goalLower} ${briefLower} ${(params.keySellingPoints || '').toLowerCase()}`;

  const isQuickGmvFormat =
    catLower.includes('keranjang') ||
    catLower.includes('harga coret') ||
    catLower.includes('payday') ||
    catLower.includes('bundle') ||
    catLower.includes('flash') ||
    catLower.includes('cek_keranjang') ||
    catLower.includes('shopee_racun');
  const isProofBattleFormat =
    catLower.includes('battle') ||
    catLower.includes('worth it') ||
    catLower.includes('stress test') ||
    catLower.includes('ketahanan') ||
    catLower.includes('anti-gimmick') ||
    catLower.includes('anti gimmick') ||
    catLower.includes('brutal honest') ||
    catLower.includes('jujur') ||
    catLower.includes('sebelum checkout') ||
    catLower.includes('buyer guide');

  let duration = Number(params.targetDuration) || 0;
  if (duration <= 0) {
    if (
      goalLower.includes('asmr') ||
      goalLower.includes('demo cepat') ||
      goalLower.includes('awareness') ||
      goalLower.includes('fyp') ||
      catLower.includes('asmr')
    ) {
      duration = 18;
    } else if (isQuickGmvFormat) {
      duration = 22;
    } else if (isProofBattleFormat) {
      duration = 28;
    } else if (
      goalLower.includes('edukasi') ||
      catLower.includes('tutorial') ||
      catLower.includes('mitos') ||
      combined.includes('cara pakai')
    ) {
      duration = 36;
    } else if (
      goalLower.includes('konversi') ||
      goalLower.includes('checkout') ||
      toneLower.includes('hard-selling')
    ) {
      duration = 24;
    } else if (
      goalLower.includes('storytelling') ||
      goalLower.includes('soft') ||
      catLower.includes('before')
    ) {
      duration = 32;
    } else {
      duration = 26;
    }
  }

  let sceneCount = Number(params.requestedSceneCount) || 0;
  if (sceneCount < 2 || sceneCount > 9) {
    if (duration <= 15) sceneCount = 4;
    else if (duration <= 22) sceneCount = isQuickGmvFormat ? 4 : 5;
    else if (duration <= 34) sceneCount = isProofBattleFormat ? 5 : 6;
    else if (duration <= 48) sceneCount = 7;
    else sceneCount = 8;
  }

  const visualConcept = goalLower.includes('asmr') || catLower.includes('asmr')
    ? 'Eksplorasi Tekstur Sensorik & Foley Natural (First-Frame Tactile Hook)'
    : isQuickGmvFormat
    ? 'Pattern-Interrupt Harga Coret & Value Anchor → Micro-Proof Cepat → Checkout Rush CTA'
    : catLower.includes('stress test') || catLower.includes('ketahanan')
    ? 'Raw Uncut Stress Test: Uji Ekstrem Tanpa Filter → Bukti Fisik Real-Time → Keputusan Checkout'
    : catLower.includes('battle') || catLower.includes('worth it') || catLower.includes('anti-gimmick') || catLower.includes('brutal honest')
    ? 'Comparison & Brutal Honest Verdict: Klaim vs Realita → Pro-Kontra Jujur → Smart Buyer CTA'
    : catLower.includes('sebelum checkout') || catLower.includes('buyer guide')
    ? 'Buyer Checklist Terstruktur: Kesalahan Umum → Detail Wajib Cek → Rekomendasi Aman Checkout'
    : goalLower.includes('edukasi') || catLower.includes('tutorial')
    ? 'Demonstrasi Terstruktur & Pembuktian Fakta Produk Secara Transparan'
    : goalLower.includes('storytelling') || goalLower.includes('soft')
    ? 'Narasi Pengalaman Nyata Sehari-hari yang Empatik & Natural'
    : goalLower.includes('konversi') || goalLower.includes('checkout')
    ? 'Problem-Proof-Payoff Cepat Berbasis Urgensi Nilai & Trust'
    : 'Visual Hybrid Review Organik: Hook Penghenti Scroll Alami → Bukti Pakai → CTA Halus';

  const storytellingArc = isQuickGmvFormat
    ? 'Hook Harga Coret / Spill Cepat → Bukti Fisik Instan → Bonus/Alasan Worth It → CTA Keranjang Bawah'
    : isProofBattleFormat
    ? 'Hook Skeptis / Tantangan Nyata → Uji & Bukti Visual Tanpa Filter → Pro/Kontra Singkat → Verdict & CTA'
    : sceneCount <= 4
      ? 'Hook Intrigue → Micro-Proof Fisik → Manfaat Inti → CTA Platform'
      : sceneCount <= 6
      ? 'Situasi/Pain Spesifik → Reveal Produk & Detail Fisik → Demo Nyata → Hasil/Validasi → CTA'
      : 'Hook Empatik → Eskalasi Masalah → Unboxing/Inspeksi Detail → Demo Pemakaian → Bukti Hasil → Trust & Value → CTA';

  const pacingStrategy =
    duration <= 22
      ? `Ritme fast-cut ${sceneCount} adegan padat (~${Math.max(2, Math.round(duration / sceneCount))}s/adegan) untuk retensi 3 detik pertama & dorongan klik keranjang cepat.`
      : `Ritme dinamis bertahap (${sceneCount} adegan dalam ${duration}s): pembukaan cepat 2-3s, pendalaman bukti 4-6s, penutup persuasif 3s.`;

  const visualStyle = isHandsOnlySelection({ creativeBrief: combined })
    ? 'Faceless Hands-Only 9:16 TikTok UGC Style (cahaya jendela searah, meja rapi lived-in)'
    : '9:16 TikTok UGC Style (Raw Authentic Smartphone, pencahayaan indoor tunggal natural, fast-cut dinamis 30fps)';

  return { duration, sceneCount, visualConcept, storytellingArc, pacingStrategy, visualStyle };
}

export function generateRichFallback(
  category: string,
  productName: string,
  targetDuration: number = 30,
  targetAudience: string = '',
  keySellingPoints: string = '',
  requestedSceneCount: number = 0,
  cameraAngleStyle: string = '',
  preferredCameraAngles: string[] = [],
  referenceImage: string = '',
  platform: string = 'TikTok Shop',
  referenceImages: string[] = [],
  physicsConsistencyCheck: boolean = true,
  tone: string = 'Santai, Mengalir & Natural (Teman Curhat)',
  referenceRoles: ReferenceRole[] = [],
  adaptiveOptions: AdaptiveCreativeOptions = {}
) {
  const normCat = (category || '').toLowerCase();
  const safeName = productName || 'Produk Pilihan';
  const safeUSP = keySellingPoints || 'Hasil terbukti nyata, praktis & kualitas terjamin';
  const uspLead = safeUSP.split(/[,.;]/)[0]?.trim() || 'kualitasnya nyata banget';
  const validRefs = Array.isArray(referenceImages) && referenceImages.length > 0
    ? referenceImages.filter(Boolean)
    : (referenceImage ? [referenceImage] : []);
  const refCount = Math.max(1, validRefs.length);

  const combinedDomainText = `${safeName} ${normCat} ${adaptiveOptions.productDescription || ''} ${adaptiveOptions.creativeBrief || ''} ${safeUSP}`.toLowerCase();
  const isHardwareOrGadget = /kipas|fan|turbo|angin|gadget|elektronik|blender|juicer|charger|powerbank|tws|headset|kamera|keyboard|mouse|speaker|vacuum|lampu|mesin|catokan|hairdryer/.test(combinedDomainText);
  const isFanProduct = /kipas|fan|pendingin|angin|turbo/.test(combinedDomainText);

  const cartName = pickRandom(['keranjang di bawah', 'keranjang belanja di bawah', 'link keranjang di bawah']);
  const cartIconPrompt = 'shopping cart icon at the bottom-left';
  const cartPopupText = pickRandom([
    'KLIK KERANJANG DI BAWAH SEKARANG! 🛒👇',
    'CEK PROMO DI KERANJANG BAWAH! 🔥🛒',
    'AMANKAN STOK DI KERANJANG! 🏷️🛒',
  ]);

  const isHandsOnly = isHandsOnlySelection({
    cameraAngleStyle,
    persona: adaptiveOptions.persona,
    preferredCameraAngles,
    creativeBrief: adaptiveOptions.creativeBrief,
  });

  const toneLower = (tone || '').toLowerCase();
  const isAsmrTone = toneLower.includes('asmr') || toneLower.includes('bisik');
  const isHypeTone = toneLower.includes('enerjik') || toneLower.includes('hype') || toneLower.includes('live') || toneLower.includes('fomo');
  const isExpertTone = toneLower.includes('edukatif') || toneLower.includes('expert') || toneLower.includes('dokter');

  const chosenArchetype = pickDynamicHookArchetype(category, safeName);
  const dynamicScene1 = chosenArchetype.buildSceneOne({
    productName: safeName,
    usp: safeUSP,
    category,
    isHandsOnly,
    tone,
  });

  const shortUpper = safeName.toUpperCase().slice(0, 22);
  const enforceConsistencyLock = adaptiveOptions.consistencyLockEnabled === true;
  const lockColorsText =
    adaptiveOptions.packagingColors?.trim() ||
    `exact colors, metallic accents & surface finish of ${safeName} strictly matching attached reference image (never brighter, darker, or shifted)`;
  const lockLabelText =
    adaptiveOptions.exactLabelText?.trim() ||
    (adaptiveOptions.brandName ? `${adaptiveOptions.brandName} ${safeName}` : safeName);
  const lockShapeText =
    adaptiveOptions.productShapeMaterial?.trim() ||
    (adaptiveOptions.productDescription?.trim()
      ? `${adaptiveOptions.productDescription.trim()} strictly matching attached reference image`
      : `exact physical body silhouette, stitching/collar/sleeves/buttons/controls & proportions of ${safeName} from attached reference image`);
  const lockMotifText =
    adaptiveOptions.productMotif?.trim() ||
    `motif utama ${safeName} persis seperti gambar referensi (posisi & ukuran tetap, tanpa menambah/mengubah motif baru)`;
  const lockOutfitText =
    adaptiveOptions.talentOutfit?.trim() ||
    (isHandsOnly
      ? 'hanya tangan normal 5 jari dengan lengan outfit tetap konsisten di semua klip'
      : `outfit talent sama persis seperti referensi di semua klip`);
  const lockRoomText =
    adaptiveOptions.roomLocation?.trim() ||
    'ruangan yang sama persis antar-klip: latar, furnitur, warna dinding, dan pencahayaan natural konsisten';

  const detailActionLine = isFanProduct
    ? `Sorotan makro memperlihatkan detail bodi, tombol kontrol, layar/gril kepala, dan logo persis pada ${safeName} sesuai gambar referensi tanpa mengubah bentuk atau warna, dengan genggaman tangan solid dan bayangan jatuh konsisten.`
    : isHardwareOrGadget
    ? `Sorotan makro memperlihatkan detail material bodi, tombol fungsi, port/indikator, dan logo resmi ${safeName} persis seperti gambar referensi, dengan pegangan mantap tanpa clipping.`
    : `Sorotan makro memperlihatkan detail masalah yang sering dialami lalu beralih mulus ke detail fisik ${safeName} persis seperti gambar referensi, dengan interaksi tangan solid tanpa clipping dan bayangan jatuh konsisten di atas meja.`;

  const demoActionLine = isFanProduct
    ? `Demonstrasi langsung menekan tombol power dan menyalakan ${safeName} untuk menunjukkan embusan angin kencang ke arah rambut/kertas/wajah tanpa efek melayang, menjaga bentuk bodi, warna, dan tampilan layar persis seperti gambar referensi.`
    : isHardwareOrGadget
    ? `Demonstrasi langsung mengoperasikan ${safeName} dalam skenario harian nyata, memperlihatkan fitur utama bekerja stabil dengan kontak genggaman lima jari normal dan fisik sesuai referensi gambar.`
    : `Demonstrasi langsung menggunakan atau mengaplikasikan ${safeName} secara rapi dengan viskositas/gesekan fisik nyata, warna konsisten terhadap referensi image, dan micro-jitter kamera handheld yang realistis.`;

  const demoVoLine = isFanProduct
    ? `Tinggal pencet tombolnya, embusan angin ${safeName} langsung kencang dan adem banget pas lagi gerah di luar.`
    : isHardwareOrGadget
    ? `Cara pakainya simpel banget—sekali aktifin, performa ${safeName} langsung kerasa stabil dan praktis.`
    : `Cara pakainya praktis banget, nyaman digunakan, dan langsung kerasa bedanya sejak detik pertama.`;

  const handsDetailAction = isFanProduct
    ? `Tangan talent memutar perlahan bodi ${safeName} di atas meja untuk memamerkan lekukan bodi, tombol kontrol, indikator, dan logo persis seperti foto referensi.`
    : isHardwareOrGadget
    ? `Tangan talent menekan tombol & menunjukkan build quality ${safeName} secara dekat tanpa mengubah bentuk, warna, atau posisi logo dari foto referensi.`
    : `Tangan talent mengaplikasikan ${safeName} langsung di punggung tangan dengan kontak kulit realistis dan viskositas alami.`;

  const full9Scenes = [
    {
      ...dynamicScene1,
      googleFlowPrompt: `[Image 1 Reference: ${safeName}] ${dynamicScene1.cameraAngle}, ${dynamicScene1.visualAction}, strict physical silhouette, colorway, and exact branding matching reference image (${lockShapeText}; colors: ${lockColorsText}; label/mark: "${lockLabelText}"), strict physical laws, realistic gravity and mass inertia, natural hand biomechanics without clipping, consistent indoor smartphone lighting with matching cast shadows, visible natural skin texture, 9:16 TikTok UGC style, shot on raw smartphone camera 9:16 vertical 30fps, zero morphing.`,
      imageReferenceNote: 'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
    },
    {
      cameraAngle: 'Extreme Close-up / Macro (Tekstur & Detail)',
      visualAction: detailActionLine,
      popupText: pickRandom([
        'DETAIL FISIKNYA NIAT BANGET 🔍',
        'CEK BUILD QUALITY ASLINYA ✨',
        'PRESISI & KOKOH BANGET 👀',
      ]),
      soundEffect: isHardwareOrGadget
        ? pickRandom(['Crisp mechanical button click & Soft swoosh', 'Camera shutter click & Subtle electronic chime'])
        : pickRandom(['Dramatic swoosh & Sparkle magic ting', 'Camera shutter click & Crisp pop']),
      dialogVO: isAsmrTone
        ? `(Bisik pelan) Coba perhatiin dari dekat... detail ${safeName} serapi dan sekokoh ini.`
        : isExpertTone
        ? `Kalau dicek dari detail komponennya, ${safeName} memang dirancang presisi buat mengatasi kendala itu.`
        : pickRandom([
            `Padahal kuncinya ada di detail desain ${safeName} yang memang dibuat praktis buat dipakai seharian.`,
            `Nah, pas dicek dari dekat ternyata finishing ${safeName} ini rapi dan kerasa kokoh banget.`,
            `Bedanya kerasa di sini: ${safeName} gak asal bikin, detail bodinya beneran fungsional.`,
          ]),
      notesMood: 'Gaya teks: Clean Modern Card. Pencahayaan directional konsisten dengan bayangan tajam natural.',
      googleFlowPrompt: `[Image 1 Reference: ${safeName}] Extreme macro close-up slow push-in on the exact physical body, buttons, indicator/display, and printed mark of ${safeName} matching reference image (${lockShapeText}; colors: ${lockColorsText}; label: "${lockLabelText}"), realistic solid-body contact without clipping, natural indoor lighting with matching cast shadows, zero morphing, shot on raw smartphone camera 9:16 vertical 30fps.`,
      imageReferenceNote: 'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
    },
    {
      cameraAngle: 'Medium Shot (Setengah Badan)',
      visualAction: `Kreator tersenyum puas sambil mengangkat unit asli ${safeName} sejajar bahu dengan akselerasi dan inersia massa wajar, bentuk fisik, warna bodi, dan posisi tombol 100% sesuai gambar referensi di bawah pencahayaan ruangan serasi.`,
      popupText: pickRandom([
        `KENALIN: ${shortUpper} 🌟`,
        `ANDALAN BARU DI TAS! 💼`,
        `GAK HERAN JADI FAVORIT 🔥`,
      ]),
      soundEffect: pickRandom(['Sparkle chime & Ding', 'Match-cut hand slap whoosh', 'Bubble pop sound & Ting']),
      dialogVO: isHypeTone
        ? `Ini dia ${safeName} yang bikin aktivitas di luar ruangan tetap nyaman dan gak gerah lagi!`
        : pickRandom([
            `Ini dia ${safeName}, salah satu barang yang beneran ngebantu aktivitasku jadi jauh lebih nyaman.`,
            `Kenalin ${safeName}—semenjak rutin kubawa ke mana-mana, urusan harian jadi jauh lebih aman.`,
            `Yang bikin beda, ${safeName} ini langsung kerasa praktis bahkan pas pertama kali dibawa beraktivitas.`,
          ]),
      notesMood: 'Gaya teks: Bouncy Glow. Transisi cerah dengan bayangan natural.',
      googleFlowPrompt: `[Image 1 Reference: ${safeName}] Medium shot of relatable creator holding up the exact ${safeName} unit beside their shoulder with authentic 5-finger grip biomechanics, exact colorway and hardware shape matching reference image (${lockShapeText}; colors: ${lockColorsText}; label: "${lockLabelText}"), consistent directional key light, vertical 9:16 30fps.`,
      imageReferenceNote: 'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
    },
    {
      cameraAngle: 'Close-up (Face / Ekspresi)',
      visualAction: `Sorotan tajam bodi, detail finishing, dan ciri visual khas ${safeName} dalam genggaman lima jari proporsional, mempertahankan warna, aksen, dan logo persis seperti foto referensi.`,
      popupText: pickRandom([
        'BUILD QUALITY 10/10 NIAT POL 💎',
        'FINISHING HALUS & ELEGAN ⭐',
        'DETAIL SESUAI FOTO ASLI ✅',
      ]),
      soundEffect: isHardwareOrGadget
        ? pickRandom(['Camera shutter & Crisp click', 'Smooth mechanical hum & Ting'])
        : pickRandom(['Camera shutter & Pop', 'Crisp plastic peel sound']),
      dialogVO: pickRandom([
        `Dari desain bodi dan finishing ${safeName} aja udah kelihatan kalau produk ini digarap serius.`,
        `Pegang langsung deh—bobot solid dan detail ${safeName} nunjukin kualitas aslinya gak main-main.`,
        `Satu hal yang langsung ku-notice: material ${safeName} ini rapi, nyaman digenggam, dan gak ringkih.`,
      ]),
      notesMood: 'Gaya teks: Gold Badge. Detail produk tajam tanpa distorsi bentuk atau warna.',
      googleFlowPrompt: `[Image 1 Reference: ${safeName}] Close-up hero shot rotating ${safeName} slightly in creator's hand, anatomically correct 5 fingers with realistic mass inertia, exact silhouette, accents, and logo matching reference image (${lockShapeText}; colors: ${lockColorsText}; label: "${lockLabelText}"), 9:16 TikTok UGC style.`,
      imageReferenceNote: 'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
    },
    {
      cameraAngle: 'POV / Handheld (First-Person)',
      visualAction: demoActionLine,
      popupText: pickRandom([
        'TES PEMAKAIAN REAL-TIME ⚡',
        'SAT-SET GAK PAKE LAMA! ⏱️',
        'PERFORMA STABIL BANGET 🔥',
      ]),
      soundEffect: isFanProduct
        ? pickRandom(['Crisp button click & Steady airflow turbine whoosh', 'Soft click & Natural wind breeze hum'])
        : pickRandom(['ASMR Crisp & Smooth Whoosh', 'Clean mechanical click & Pop']),
      dialogVO: isAsmrTone
        ? `(Bisik halus) Tinggal dinyalakan pelan... performanya langsung kerasa mulus dan nyaman.`
        : demoVoLine,
      notesMood: 'Gaya teks: Minimalist Subtitle. Lighting jernih searah.',
      googleFlowPrompt: `[Image 1 Reference: ${safeName}] Handheld POV real-time demonstration using exact ${safeName} from reference image (${lockShapeText}; colors: ${lockColorsText}; label: "${lockLabelText}"), authentic solid hand contact, zero morphing, natural lived-in setup, real camera micro-jitter, shot on raw smartphone camera 9:16 vertical 30fps.`,
      imageReferenceNote: 'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
    },
    {
      cameraAngle: 'Side Profile 45° (Angle Samping)',
      visualAction: `Aksi pemakaian ${safeName} dari sudut 45° dengan gestur santai, memperlihatkan ketebalan bodi, proporsi nyata, dan bayangan jatuh realistis dari sumber cahaya jendela samping.`,
      popupText: pickRandom([
        `${uspLead.toUpperCase().slice(0, 28)} ⚡`,
        'BUKAN GIMMICK: INI BUKTINYA ✅',
        'AWET DIPAKAI SEHARIAN 💯',
      ]),
      soundEffect: pickRandom(['Ting sparkle', 'Level up victory chime', 'Gentle wind gust & Chime']),
      dialogVO: isExpertTone
        ? `Poin unggul utamanya ada di ${uspLead.toLowerCase()}, makanya performanya tetap stabil dipakai berjam-jam.`
        : pickRandom([
            `Keunggulan yang paling berasa itu ${uspLead.toLowerCase()}. Jadi beneran terbukti kerja nyata.`,
            `Jujur bagian terbaiknya ya ${uspLead.toLowerCase()}—itu yang bikin aku susah pindah ke lain hati.`,
            `Yang bikin makin yakin, soal ${uspLead.toLowerCase()} beneran konsisten dipakai dari pagi sampai sore.`,
          ]),
      notesMood: 'Gaya teks: Clean bullet points. Natural smile & directional light.',
      googleFlowPrompt: `[Image 1 Reference: ${safeName}] 45-degree side profile angle, creator actively using exact ${safeName} (${lockShapeText}; colors: ${lockColorsText}; label: "${lockLabelText}") with effortless biomechanics and realistic deceleration, natural directional daylight, photorealistic 30fps UGC video.`,
      imageReferenceNote: 'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
    },
    {
      cameraAngle: 'Front Camera / Selfie Mode (Curhat Langsung)',
      visualAction: `Reaksi wajah puas setelah memakai ${safeName}, memegang unit produk tetap terlihat jelas di dekat kamera dengan kontak telapak tangan mantap dan pencahayaan searah alami.`,
      popupText: pickRandom([
        'HASILNYA DILUAR EKSPEKTASI! 😍',
        'NYAMAN DIBAWA KE MANA-MANA ✨',
        'AUTO JADI BARANG WAJIB DI TAS 🔁',
      ]),
      soundEffect: pickRandom(['Cheer & Success chime', 'Subtle positive chime', 'iPhone notification ping']),
      dialogVO: pickRandom([
        `Sejak rutin bawa ${safeName}, aktivitas harian rasanya jauh lebih nyaman dan bebas gerah.`,
        `Pantesan banyak yang rekomendasiin, fungsi nyatanya emang konsisten dan gak mengecewakan.`,
        `Sekarang udah gak pernah ketinggalan di tas karena bentuknya ringkas tapi tenaganya kerasa banget.`,
      ]),
      notesMood: 'Gaya teks: Heart pop emoji. Warm studio tone dengan bayangan realistis.',
      googleFlowPrompt: `[Image 1 Reference: ${safeName}] Front selfie camera perspective, creator smiling admiringly while holding the exact ${safeName} unit (${lockShapeText}; colors: ${lockColorsText}; label: "${lockLabelText}") close to camera with solid hand contact, unified warm key lighting, zero morphing.`,
      imageReferenceNote: 'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
    },
    {
      cameraAngle: 'Over the Shoulder (OTS)',
      visualAction: `Kreator memegang ${safeName} dengan gestur jempol mantap dan bodi produk tampak jelas menghadap kamera sesuai gambar referensi, menapak stabil tanpa efek melayang.`,
      popupText: pickRandom([
        'RATING JUJUR: 9.7 / 10 ⭐',
        'RINGKAS & BENERAN KEPAKE 💸',
        'WORTH IT BUAT DICOBA 💯',
      ]),
      soundEffect: pickRandom(['Cha-ching cash register', 'Bell counter ding', 'Heroic fanfare / Tadaa']),
      dialogVO: pickRandom([
        `Buat kalian yang lagi cari ${safeName} berkualitas, menurutku ini pilihan yang paling layak dicoba.`,
        `Daripada coba-coba yang belum jelas, mending langsung pilih ${safeName} yang udah kebukti awet.`,
        `Kalau dihitung sama manfaat yang didapat, ${safeName} ini jelas menang telak di kelas harganya.`,
      ]),
      notesMood: 'Gaya teks: Green verified badge. Pencahayaan konsisten.',
      googleFlowPrompt: `[Image 1 Reference: ${safeName}] Over-the-shoulder perspective, creator giving thumbs-up while clearly presenting exact ${safeName} (${lockShapeText}; colors: ${lockColorsText}; label: "${lockLabelText}") to camera, anatomically accurate fingers, consistent directional lighting.`,
      imageReferenceNote: 'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
    },
    {
      cameraAngle: 'Low Angle (Hero / Powerful)',
      visualAction: `Kreator tersenyum antusias menunjuk ke pojok kiri bawah layar ke arah ${cartName} sambil memegang ${safeName} secara stabil melawan gravitasi dengan bentuk & warna persis gambar referensi.`,
      popupText: cartPopupText,
      soundEffect: pickRandom(['Bell ring & Cha-ching', 'Cashier barcode beep & Sparkle', 'Applause & Cha-ching cash register']),
      dialogVO: pickRandom([
        `Mumpung ${safeName} lagi ada voucher promo dan gratis ongkir, langsung cek di ${cartName} sekarang ya!`,
        `Sebelum stok warnanya habis lagi kayak kemarin, langsung amankan ${safeName} lewat ${cartName}!`,
        `Link produk aslinya udah ku-sematin di ${cartName}, tinggal klik mumpung diskon masih nyala!`,
      ]),
      notesMood: `Gaya teks: Pulsing CTA Button. Urgent offer menunjuk ${cartName}.`,
      googleFlowPrompt: `[Image 1 Reference: ${safeName}] Low-angle dynamic hero shot, creator smiling invitingly and pointing down toward ${cartIconPrompt} while holding exact ${safeName} (${lockShapeText}; colors: ${lockColorsText}; label: "${lockLabelText}"), natural arm biomechanics, directional key light with matching cast shadows, vertical 9:16 30fps UGC video.`,
      imageReferenceNote: 'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
    },
  ];

  const handsOnly9Scenes = [
    {
      ...dynamicScene1,
      googleFlowPrompt: `[Image 1 Reference: ${safeName}] Faceless UGC ${dynamicScene1.cameraAngle}, neat hands on lived-in desk, ${dynamicScene1.visualAction}, exact visual fidelity (${lockShapeText}; colors: ${lockColorsText}; label: "${lockLabelText}"), strict physical laws, realistic gravity and mass inertia, natural hand biomechanics without clipping, consistent natural indoor lighting with cast shadows, 9:16 raw smartphone camera 30fps.`,
      imageReferenceNote: 'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
    },
    {
      cameraAngle: 'Top-Down Hands-Only (Tangan di Atas Meja)',
      visualAction: `Sudut kamera 90° tegak lurus ke meja. Dua tangan talent dengan 5 jari proporsional mengeluarkan ${safeName} dan meletakkannya mantap di permukaan kayu dengan bentuk, warna, dan aksen persis seperti gambar referensi.`,
      popupText: pickRandom([`FIRST LOOK: ${shortUpper} ✨`, 'UNBOXING RAPI & ESTETIK 📦', 'DESAINNYA ELEGAN BANGET! 👌']),
      soundEffect: pickRandom(['ASMR Paper unwrap & Chime', 'Box slide crisp & Soft tap']),
      dialogVO: pickRandom([
        `Begitu ditaruh di meja, detail bodi ${safeName} langsung kelihatan rapi dan berkelas banget.`,
        `Pas baru dibuka aja udah kerasa kalau kualitas material ${safeName} ini serius.`,
      ]),
      notesMood: 'Gaya teks: Clean Bouncy. Flat lay meja bersih dengan pencahayaan overhead terarah.',
      googleFlowPrompt: `[Image 1 Reference: ${safeName}] Flat lay 90-degree overhead top-down shot, realistic human hands gently placing exact ${safeName} (${lockShapeText}; colors: ${lockColorsText}; label: "${lockLabelText}") on wooden desk, authentic tactile friction and gravity, matching cast shadows, vertical 9:16 30fps.`,
      imageReferenceNote: 'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
    },
    {
      cameraAngle: 'Extreme Close-up / Macro (Tekstur & Detail)',
      visualAction: `Close-up super makro. Jari-jemari tangan memutar perlahan ${safeName} dengan kontak fisik padat tanpa tembus/clipping, memperlihatkan detail finishing, tombol, indikator/layar, dan tulisan logo persis sesuai gambar referensi.`,
      popupText: pickRandom(['DETAIL FISIK 100% SESUAI 🔍', 'CEK FINISHING & LOGO ASLI ✅', 'PRESISI & KOKOH BANGET 💎']),
      soundEffect: pickRandom(['Camera shutter click', 'Crisp mechanical click']),
      dialogVO: pickRandom([
        `Perhatikan detail bodi, tombol, dan finishingnya—presisi dan kualitas bahannya kokoh.`,
        `Dari dekat kelihatan banget detail cetakan logo dan bagian bodinya rapi tanpa cacat.`,
      ]),
      notesMood: 'Gaya teks: Gold Badge. Pencahayaan makro tajam dengan bayangan mikro konsisten.',
      googleFlowPrompt: `[Image 1 Reference: ${safeName}] Extreme macro slow turn in hands, anatomically correct fingers holding exact ${safeName} (${lockShapeText}; colors: ${lockColorsText}; label: "${lockLabelText}"), crisp focus on hardware controls and brand typography, solid body contact, raw smartphone camera 30fps.`,
      imageReferenceNote: 'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
    },
    {
      cameraAngle: 'Hands-Only / Tangan Saja (Faceless / Tanpa Wajah)',
      visualAction: handsDetailAction,
      popupText: pickRandom(['DETAIL NYATA TANPA FILTER ✨', 'TEST FUNGSI REAL-TIME ⚡', 'FINISHING RAPI & SOLID 👌']),
      soundEffect: isFanProduct
        ? pickRandom(['Crisp button click & Turbine wind hum', 'Soft click & Natural breeze ASMR'])
        : pickRandom(['ASMR Crisp Tap & Ting', 'Subtle mechanical click']),
      dialogVO: isFanProduct
        ? `Pas dinyalain langsung di tangan, embusan anginnya fokus, kencang, dan bodinya tetap anteng digenggam.`
        : `Pas dicoba langsung di tangan, feel pemakaiannya nyaman dan responsif banget.`,
      notesMood: 'Gaya teks: Glassmorphism Tag. Fokus gerakan jari alami & pencahayaan lembut.',
      googleFlowPrompt: `[Image 1 Reference: ${safeName}] Close-up hands-only demonstration of exact ${safeName} (${lockShapeText}; colors: ${lockColorsText}; label: "${lockLabelText}"), natural solid 5-finger grip and realistic physical interaction, 9:16 vertical 30fps.`,
      imageReferenceNote: 'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
    },
    {
      cameraAngle: 'Hands-Only / Tangan Saja (Faceless / Tanpa Wajah)',
      visualAction: `Kedua tangan memperagakan cara pemakaian praktis ${safeName} dengan biomekanik alami dan inersia massa nyata, mendemonstrasikan keunggulan ${safeUSP} sambil menjaga orientasi produk tetap sesuai foto referensi.`,
      popupText: pickRandom([`${uspLead.toUpperCase().slice(0, 28)} ⚡`, 'PRAKTIS BANGET DIPAKAI 💡']),
      soundEffect: pickRandom(['Sparkle Ding', 'Finger snap click & Chime']),
      dialogVO: pickRandom([
        `Cara pakainya gampang banget, keunggulannya langsung terasa sejak percobaan pertama.`,
        `Sekali pakai aja udah langsung kerasa nilai lebihnya: ${uspLead.toLowerCase()}.`,
      ]),
      notesMood: 'Gaya teks: Bullet point checklist. Aksi tangan jelas tanpa glitch.',
      googleFlowPrompt: `[Image 1 Reference: ${safeName}] Hands demonstrating practical operation of exact ${safeName} (${lockShapeText}; colors: ${lockColorsText}; label: "${lockLabelText}"), natural human hand movement with realistic mass inertia, steady handheld smartphone angle, raw 30fps.`,
      imageReferenceNote: 'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
    },
    {
      cameraAngle: 'POV Hands-Only (Hanya Tangan & Produk)',
      visualAction: `Tangan kanan memegang ${safeName} dengan grip kokoh alami, tangan kiri memberikan gestur jempol puas di depan meja estetik dengan bayangan objek jatuh serasi.`,
      popupText: pickRandom(['RATING: 9.8/10 RECOMMENDED! ⭐', 'BUKTI REAL BUKAN ENDORSE 💯']),
      soundEffect: pickRandom(['Success bell & Cha-ching', 'Level up victory chime']),
      dialogVO: pickRandom([
        `Dari segi performa dan kualitas fisik, ini beneran melebihi ekspektasi di kelas harganya.`,
        `Worth it banget buat dimiliki karena kualitas dan fungsinya konsisten.`,
      ]),
      notesMood: 'Gaya teks: Star Rating Badge. Gestur tangan puas dan bayangan realistis.',
      googleFlowPrompt: `[Image 1 Reference: ${safeName}] POV shot with right hand presenting exact ${safeName} (${lockShapeText}; colors: ${lockColorsText}; label: "${lockLabelText}") and left hand giving satisfied thumbs-up gesture, clean cozy desk, natural directional lighting with cast shadows, 9:16 vertical 30fps.`,
      imageReferenceNote: 'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
    },
    {
      cameraAngle: 'Top-Down Hands-Only (Tangan di Atas Meja)',
      visualAction: `Tangan talent memasukkan dan mengeluarkan ${safeName} ke dalam tas selempang atau meletakkannya di samping properti meja minimalis untuk menunjukkan ukuran ringkas dan portabilitasnya.`,
      popupText: pickRandom(['PRAKTIS & TRAVEL-FRIENDLY ✈️', 'RINGKAS MUAT DI TAS HARIAN 💯']),
      soundEffect: pickRandom(['Soft pop & Chime', 'Gentle desk placement ASMR']),
      dialogVO: pickRandom([
        `Bentuknya juga ringkas, gampang disimpan atau dibawa bepergian ke mana saja.`,
        `Ukurannya pas buat diselipin di tas harian tanpa makan tempat.`,
      ]),
      notesMood: 'Gaya teks: Verified badge. Pencahayaan softbox terarah.',
      googleFlowPrompt: `[Image 1 Reference: ${safeName}] Top-down flat lay view, hands placing exact ${safeName} (${lockShapeText}; colors: ${lockColorsText}; label: "${lockLabelText}") neatly beside daily carry bag on linen desk, solid object contact, studio softbox lighting with matching cast shadows, 9:16 30fps.`,
      imageReferenceNote: 'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
    },
    {
      cameraAngle: 'Extreme Close-up / Macro (Tekstur & Detail)',
      visualAction: `Tangan mengetuk ringan bodi ${safeName} dengan kontak ujung jari yang tegas lalu memutar perlahan sudut bodi untuk menegaskan kualitas material yang kokoh tanpa goresan.`,
      popupText: pickRandom(['MATERIAL KOKOH & AWET 🎧', 'NYAMAN DIGENGGAM SEHARIAN ✅']),
      soundEffect: pickRandom(['Crisp ASMR Tapping', 'Subtle soft tap & Ting']),
      dialogVO: pickRandom([
        `Material bodinya solid, nyaman digenggam, dan awet untuk pemakaian rutin.`,
        `Dibawa aktivitas padat seharian pun tetap ringan dan aman di tangan.`,
      ]),
      notesMood: 'Gaya teks: Floating glow text. Gerakan stabil.',
      googleFlowPrompt: `[Image 1 Reference: ${safeName}] Close-up hands gently tapping and holding exact ${safeName} (${lockShapeText}; colors: ${lockColorsText}; label: "${lockLabelText}") with realistic physics, pristine condition, consistent indoor light, shot on raw smartphone camera 9:16 vertical 30fps.`,
      imageReferenceNote: 'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
    },
    {
      cameraAngle: 'Hands-Only / Tangan Saja (Faceless / Tanpa Wajah)',
      visualAction: `Tangan talent memegang ${safeName} dengan stabil melawan gravitasi dan jari telunjuk menunjuk langsung ke pojok kiri bawah layar ke arah ikon ${cartName} dengan bayangan jatuh realistis.`,
      popupText: cartPopupText,
      soundEffect: pickRandom(['Cash register cha-ching & Bell', 'Cashier barcode beep & Chime']),
      dialogVO: pickRandom([
        `Mumpung lagi ada diskon dan gratis ongkir, langsung checkout di ${cartName} sekarang ya!`,
        `Stok lagi ready di ${cartName}, klik sekarang sebelum warna favoritnya habis!`,
      ]),
      notesMood: `Gaya teks: Pulsing CTA Button. Tangan menunjuk ${cartName}.`,
      googleFlowPrompt: `[Image 1 Reference: ${safeName}] Dynamic closing shot, hands holding exact ${safeName} (${lockShapeText}; colors: ${lockColorsText}; label: "${lockLabelText}") with index finger pointing towards bottom-left corner where ${cartIconPrompt} is located, realistic arm biomechanics, 9:16 vertical 30fps UGC video.`,
      imageReferenceNote: 'Pastikan Produk sesuai Gambar referensi yang sudah di attached',
    },
  ];

  const styleLower = cameraAngleStyle.toLowerCase();
  const availableAngles = preferredCameraAngles && preferredCameraAngles.length > 0
    ? preferredCameraAngles
    : isHandsOnlyAngle(cameraAngleStyle)
    ? ['Hands-Only / Tangan Saja (Faceless / Tanpa Wajah)', 'POV Hands-Only (Hanya Tangan & Produk)', 'Top-Down Hands-Only (Tangan di Atas Meja)', 'Hand Swatch & Application (Tangan Mengoles Produk)', 'Unboxing Hands-Only (Buka Paket Tangan Saja)', 'Extreme Close-up / Macro (Tekstur & Detail)']
    : styleLower.includes('checkout rush') || styleLower.includes('voucher pop') || styleLower.includes('affiliate_checkout')
    ? ['Handheld Checkout Point (Arah Keranjang Kiri-Bawah)', 'Snap-Zoom Product Punch (Zoom Cepat Beat Drop)', 'Extreme Close-up / Macro (Tekstur & Detail)', 'Front Camera / Selfie Mode (Curhat Langsung)']
    : styleLower.includes('brutal honest') || styleLower.includes('fixed tripod')
    ? ['Fixed Tripod Raw Test (Tanpa Filter & Cut)', 'Extreme Close-up / Macro (Tekstur & Detail)', 'Eye-Level (Natural Eye)', 'Side Profile 45° (Angle Samping)']
    : styleLower.includes('before-after') || styleLower.includes('wipe') || styleLower.includes('snap before')
    ? ['Before-After Wipe Cut (Geser Transisi Hasil)', 'Close-up (Face / Ekspresi)', 'Extreme Close-up / Macro (Tekstur & Detail)', 'Handheld Checkout Point (Arah Keranjang Kiri-Bawah)']
    : styleLower.includes('quick-haul') || styleLower.includes('try-on cut') || styleLower.includes('payday_haul')
    ? ['Quick Try-On Jump-Cut (Ganti Varian Cepat)', 'Mirror Reflection Shot (Kaca GRWM)', 'Flat Lay / Top-down (Meja Estetik)', 'Handheld Checkout Point (Arah Keranjang Kiri-Bawah)']
    : styleLower.includes('shelf pov') || styleLower.includes('harta karun') || styleLower.includes('phone_back_pov')
    ? ['Shelf Pickup POV (Ambil dari Rak/Meja)', 'POV / Handheld (First-Person)', 'Extreme Close-up / Macro (Tekstur & Detail)', 'Handheld Checkout Point (Arah Keranjang Kiri-Bawah)']
    : styleLower.includes('dual-camera') || styleLower.includes('stress test') || styleLower.includes('side_by_side')
    ? ['Dual-Box Price & Quality Split', 'Fixed Tripod Raw Test (Tanpa Filter & Cut)', 'Extreme Close-up / Macro (Tekstur & Detail)', 'Handheld Checkout Point (Arah Keranjang Kiri-Bawah)']
    : styleLower.includes('macro') && styleLower.includes('tech')
    ? ['Overhead Desk Tour Pan (Meja Rapi)', 'Macro Pour / Spray Slow-Motion (Cairan & Mist)', '360° Product Orbit / Spin (Putaran Produk)', 'Extreme Close-up / Macro (Tekstur & Detail)']
    : styleLower.includes('macro')
    ? ['Extreme Close-up / Macro (Tekstur & Detail)', 'Flat Lay / Top-down (Meja Estetik)', 'Slow Zoom-In Push (Dramatis Fokus)', 'Close-up (Face / Ekspresi)']
    : styleLower.includes('soft') || styleLower.includes('golden')
    ? ['Walk-and-Talk Gimbal Follow (Jalan Santai Estetik)', 'Flat Lay / Top-down (Meja Estetik)', 'Mirror Reflection Shot (Kaca GRWM)', 'Slow Zoom-In Push (Dramatis Fokus)']
    : styleLower.includes('live')
    ? ['Split-Frame Reaction & Product Demo', 'Front Camera / Selfie Mode (Curhat Langsung)', 'Snap-Zoom Product Punch (Zoom Cepat Beat Drop)', 'Low Angle (Hero / Powerful)']
    : styleLower.includes('narrative') || styleLower.includes('b-roll')
    ? ['Time-Lapse Transformation Cut (Harian / Progres)', 'Dolly Zoom / Vertigo Reveal (Dramatis)', 'Side Profile 45° (Angle Samping)', 'Tracking Following Shot (Gerak Mengikuti)']
    : styleLower.includes('pov')
    ? ['POV / Handheld (First-Person)', 'Over the Shoulder (OTS)', 'Close-up (Face / Ekspresi)', 'Medium Close-up (Dada ke Atas)']
    : styleLower.includes('flat')
    ? ['Flat Lay / Top-down (Meja Estetik)', "Bird's Eye View (Overhead 90°)", 'Extreme Close-up / Macro (Tekstur & Detail)', 'Over the Shoulder (OTS)']
    : styleLower.includes('front') || styleLower.includes('selfie')
    ? ['Front Camera / Selfie Mode (Curhat Langsung)', 'Eye-Level (Natural Eye)', 'Close-up (Face / Ekspresi)', 'Side Profile 45° (Angle Samping)']
    : styleLower.includes('cinematic') || styleLower.includes('orbit')
    ? ['360° Product Orbit / Spin (Putaran Produk)', 'Tracking Following Shot (Gerak Mengikuti)', 'Low Angle (Hero / Powerful)', 'Slow Zoom-In Push (Dramatis Fokus)']
    : styleLower.includes('hero') || styleLower.includes('low')
    ? ['Low Angle (Hero / Powerful)', "Worm's Eye View (Ground-Level Dramatis)", 'Medium Shot (Setengah Badan)', 'Tracking Following Shot (Gerak Mengikuti)']
    : styleLower.includes('dutch')
    ? ['Dutch Angle (Tilted / Shock Dramatis)', 'Crash Zoom-Out (Efek Kaget / Reveal)', 'POV / Handheld (First-Person)', 'Close-up (Face / Ekspresi)']
    : styleLower.includes('mirror')
    ? ['Mirror Reflection Shot (Kaca GRWM)', 'Side Profile 45° (Angle Samping)', 'Eye-Level (Natural Eye)', 'Close-up (Face / Ekspresi)']
    : styleLower.includes('0.5x') || styleLower.includes('gen-z')
    ? ['0.5x Ultra-Wide Gen-Z Selfie (Ekspresif & Dekat)', 'Match-Cut Hand Transition (Tutup Lensa & Reveal)', 'Snap-Zoom Product Punch (Zoom Cepat Beat Drop)', 'Whip-Pan Outfit / Result Reveal (Transisi Putar)']
    : ['POV / Handheld (First-Person)', 'Extreme Close-up / Macro (Tekstur & Detail)', 'Over the Shoulder (OTS)', 'Medium Shot (Setengah Badan)', 'Front Camera / Selfie Mode (Curhat Langsung)'];

  const adaptiveMetrics = resolveAdaptiveCreativeMetrics({
    category,
    videoGoal: adaptiveOptions.videoGoal,
    creativeBrief: adaptiveOptions.creativeBrief,
    keySellingPoints: safeUSP,
    targetDuration,
    requestedSceneCount,
    tone,
  });

  const desiredCount =
    requestedSceneCount && requestedSceneCount >= 2 && requestedSceneCount <= 9
      ? requestedSceneCount
      : adaptiveMetrics.sceneCount;

  const source9Scenes = isHandsOnly ? handsOnly9Scenes : full9Scenes;

  let selectedBase: typeof source9Scenes = [];
  if (desiredCount === 9) {
    selectedBase = source9Scenes;
  } else if (desiredCount === 8) {
    selectedBase = [source9Scenes[0], source9Scenes[1], source9Scenes[2], source9Scenes[3], source9Scenes[4], source9Scenes[5], source9Scenes[6], source9Scenes[8]];
  } else if (desiredCount === 7) {
    selectedBase = [source9Scenes[0], source9Scenes[1], source9Scenes[2], source9Scenes[4], source9Scenes[5], source9Scenes[6], source9Scenes[8]];
  } else if (desiredCount === 6) {
    selectedBase = [source9Scenes[0], source9Scenes[1], source9Scenes[2], source9Scenes[4], source9Scenes[6], source9Scenes[8]];
  } else if (desiredCount === 5) {
    selectedBase = [source9Scenes[0], source9Scenes[2], source9Scenes[4], source9Scenes[6], source9Scenes[8]];
  } else if (desiredCount === 4) {
    selectedBase = [source9Scenes[0], source9Scenes[2], source9Scenes[5], source9Scenes[8]];
  } else if (desiredCount === 3) {
    selectedBase = [source9Scenes[0], source9Scenes[4], source9Scenes[8]];
  } else {
    selectedBase = [source9Scenes[0], source9Scenes[8]];
  }

  const dur = targetDuration > 0 ? Math.max(5, Number(targetDuration)) : adaptiveMetrics.duration;
  const baseDur = Math.max(1, Math.floor(dur / selectedBase.length));
  let remainingTime = dur - (baseDur * selectedBase.length);

  const physicsTokens = physicsConsistencyCheck
    ? isHardwareOrGadget
      ? 'strict physical laws, realistic mass inertia, biomechanical constraint adherence, real gravity and solid-contact 5-finger grip without clipping, natural indoor smartphone lighting with matching cast shadows, visible skin pores and natural texture, 9:16 TikTok UGC style, shot on raw smartphone camera 9:16 vertical 30fps, zero floaty artifacts, zero morphing'
      : 'strict physical laws, realistic mass inertia, biomechanical constraint adherence, real gravity and solid-contact mechanics without clipping, sealed container intact during operation, natural indoor smartphone lighting with matching cast shadows, visible skin pores and natural texture, 9:16 TikTok UGC style, shot on raw smartphone camera 9:16 vertical 30fps, zero floaty artifacts, zero morphing'
    : '9:16 TikTok UGC style, natural product showcase, consistent indoor smartphone lighting, visible natural skin texture, shot on raw smartphone camera 9:16 vertical 30fps';

  const getFramingForAngle = (angleName: string, idx: number, total: number): string => {
    const a = angleName.toLowerCase();
    if (a.includes('checkout') || a.includes('keranjang')) {
      return 'Conversion-Safe Checkout Framing 9:16 — produk jelas di tengah-kanan, jari/pandangan mengarah ke ruang kiri-bawah keranjang';
    }
    if (a.includes('wipe') || a.includes('before-after')) {
      return 'Split/Wipe Transition Framing 9:16 — sumbu kamera terkunci stabil agar perbandingan sebelum-sesudah terbaca tajam dalam 1 detik';
    }
    if (a.includes('tripod') || a.includes('raw test')) {
      return 'Locked Raw Tripod Framing 9:16 — posisi stabil tanpa cut manipulatif, membangun kepercayaan uji nyata tanpa filter';
    }
    if (a.includes('shelf') || a.includes('rak')) {
      return 'Authentic Store/Shelf POV 9:16 — produk masuk fokus dari rak/meja secara natural seperti penemuan spontan';
    }
    if (a.includes('dual-box') || a.includes('split')) {
      return 'Side-by-Side Comparison Framing 9:16 — kedua sisi sejajar jelas dengan safe space atas untuk label harga & kualitas';
    }
    if (a.includes('try-on') || a.includes('varian')) {
      return 'Centered Full/Half-Body Jump-Cut Framing 9:16 — anchor bahu & tinggi kamera konstan agar pergantian varian mulus';
    }
    if (a.includes('macro') || a.includes('extreme') || a.includes('detail')) {
      return 'Centered Macro Framing 9:16 — objek memenuhi 65% tengah layar, latar blur tipis, ruang aman overlay di 20% atas';
    }
    if (a.includes('top-down') || a.includes('flat') || a.includes('bird')) {
      return 'Overhead 90° Symmetrical Flat-Lay — produk berada di sepertiga tengah-bawah meja, negative space bersih di atas untuk pop-up';
    }
    if (a.includes('low')) {
      return 'Low-Angle Hero Rule-of-Thirds — produk menonjol di sisi tengah-kanan, ruang aman UI platform di 25% terbawah';
    }
    if (idx === total - 1) {
      return 'Action-Safe Closing Framing — produk sejajar dada/tangan kanan, ruang kiri-bawah terbuka menunjuk keranjang CTA';
    }
    if (idx === 0) {
      return 'Eye-Level Rule-of-Thirds (Safe Zone TikTok/Reels) — wajah/tangan di 55% tengah, zona bawah bersih dari caption UI';
    }
    return 'Dynamic 9:16 Balanced Framing — komposisi diagonal alami menjaga label produk menghadap kamera dan bebas halangan stiker';
  };

  const mappedScenes = selectedBase.map((sc, i) => {
    let sceneDuration = baseDur;
    if (i === selectedBase.length - 1 && remainingTime > 0) {
      sceneDuration += remainingTime;
    } else if (remainingTime > 0 && i % 2 === 1) {
      sceneDuration += 1;
      remainingTime -= 1;
    }

    let angle = sc.cameraAngle;
    if (availableAngles.length > 0) {
      angle = availableAngles[i % availableAngles.length];
    }

    const compositionFraming = getFramingForAngle(angle, i, selectedBase.length);

    const popupText =
      sc.popupText && typeof sc.popupText === 'string' && sc.popupText.trim() && sc.popupText.trim() !== '-'
        ? sc.popupText.trim()
        : i === 0
        ? dynamicScene1.popupText
        : `DETAIL ${safeName.toUpperCase().slice(0, 20)} ✨`;

    const referencedImageIndexes = selectSceneReferenceIndexes(
      angle,
      referenceRoles,
      refCount,
      i,
      selectedBase.length
    );
    const refTag = formatReferenceTagsForScene(referencedImageIndexes, referenceRoles, safeName);

    let flowPrompt = sc.googleFlowPrompt || '';
    const defaultNegPrompt = enforceConsistencyLock
      ? CONSISTENCY_LOCK_NEGATIVE_TOKENS
      : 'no altered brand text, no distorted logo or label typography, no extra fingers, no clipping hands, no floating object, no sudden lighting shift, no morphing';
    const visualLockBlock = enforceConsistencyLock
      ? buildClipConsistencyPromptSnippet(
          {
            productName: safeName,
            brandName: adaptiveOptions.brandName,
            persona: adaptiveOptions.persona,
            productMotif: lockMotifText,
            packagingColors: lockColorsText,
            productShapeMaterial: lockShapeText,
            exactLabelText: lockLabelText,
            talentOutfit: lockOutfitText,
            roomLocation: lockRoomText,
            isHandsOnly,
          },
          i,
          selectedBase.length
        )
      : `Visual Lock: exact shape & details (${lockShapeText}), exact colors & accents (${lockColorsText}), exact printed label/mark "${lockLabelText}"`;

    if (!flowPrompt) {
      flowPrompt = `${refTag} Clip ${i + 1} (${angle}, ${compositionFraming}): ${sc.visualAction}. ${visualLockBlock}. ${physicsTokens}.`;
    } else {
      let cleanedFlow = flowPrompt.replace(/\[Image\s+\d+[^\]]*\]\s*/gi, '').trim();
      cleanedFlow = cleanedFlow
        .replace(/On-Screen Pop-up Text Overlay:\s*["'][^"']*["']/gi, '')
        .replace(/Text Overlay:\s*["'][^"']*["']/gi, '')
        .trim();
      flowPrompt = `${refTag} ${cleanedFlow}`;
      if (!/consistency lock\s*:|visual lock\s*:/i.test(flowPrompt)) {
        flowPrompt = `${flowPrompt} - ${visualLockBlock}`;
      }
      if (!enforceConsistencyLock && !/tiktok ugc/i.test(flowPrompt)) {
        flowPrompt = `${flowPrompt} - 9:16 TikTok UGC style`;
      }
      if (
        physicsConsistencyCheck &&
        (!/realistic mass inertia/i.test(flowPrompt) || !/biomechanical constraint adherence/i.test(flowPrompt))
      ) {
        flowPrompt = `${flowPrompt}, ${physicsTokens}`;
      }
    }

    const refIndexDesc = referencedImageIndexes
      .map((n) => `#${n} (${getReferenceRoleLabel(referenceRoles[n - 1] || (n === 1 ? 'product' : 'detail'), true)})`)
      .join(', ');
    const refNote =
      refCount > 1
        ? `Kunci visual mengikuti Gambar Referensi ${refIndexDesc}`
        : 'Pastikan Produk sesuai Gambar referensi yang sudah di attached';

    const transitionBridge =
      i === 0
        ? `Klip pembuka dari gambar referensi (${safeName}) → lanjutkan pose & posisi secara perlahan ke Klip 2 tanpa mengganti desain produk.`
        : i === selectedBase.length - 1
        ? `Kelanjutan langsung frame terakhir Klip ${i}: pertahankan posisi talent, tangan 5 jari, produk & ruangan tetap stabil tanpa memulai ulang adegan.`
        : `Kelanjutan langsung frame terakhir Klip ${i}: gerakkan kamera perlahan dari posisi sebelumnya (tanpa cut ekstrem) menuju Klip ${i + 2}.`;

    return {
      ...sc,
      cameraAngle: angle,
      compositionFraming,
      duration: sceneDuration,
      popupText,
      googleFlowPrompt: flowPrompt,
      imageReferenceNote: refNote,
      referencedImageIndexes,
      transitionBridge,
      negativePrompt: defaultNegPrompt,
    };
  });

  const scenes = ensureVariedStoryboardScenes(mappedScenes, safeName, safeUSP, platform);

  const visualBible: VisualContinuityBible = {
    packagingColors: lockColorsText,
    exactLabelText: lockLabelText,
    productShapeMaterial: lockShapeText,
    productMotif: lockMotifText,
    talentAppearance: isHandsOnly
      ? 'Faceless (hanya tangan normal 5 jari proporsional, tanpa wajah)'
      : `Talent persona ${adaptiveOptions.persona || 'kreator'} orang yang sama persis di seluruh klip (wajah, mata, hidung, bibir, kulit, usia, rambut/hijab, ekspresi dasar konsisten)`,
    talentOutfit: lockOutfitText,
    roomLocation: lockRoomText,
    environmentLighting: 'Single unified natural indoor smartphone lighting, consistent window ambient occlusion, no sudden brightness or color shifts',
    negativePromptGlobal: CONSISTENCY_LOCK_NEGATIVE_TOKENS,
  };

  const creativeDirection: CreativeDirection = {
    contentNeedsAnalysis: `Produk ${safeName} ditujukan untuk ${targetAudience || 'audiens sosial media aktif'} di ${platform}${adaptiveOptions.videoGoal ? ` dengan fokus tujuan "${adaptiveOptions.videoGoal}"` : ''}.`,
    visualConcept: adaptiveMetrics.visualConcept,
    storytellingArc: adaptiveMetrics.storytellingArc,
    pacingStrategy: adaptiveMetrics.pacingStrategy,
    visualStyle: adaptiveMetrics.visualStyle,
    ctaStrategy: `Penutupan diarahkan spesifik ke ${cartName} dengan dorongan nilai & bukti pemakaian nyata.`,
    recommendedDuration: dur,
    recommendedSceneCount: desiredCount,
    rationale: adaptiveOptions.creativeBrief
      ? `Disesuaikan dengan brief pengguna ("${adaptiveOptions.creativeBrief.slice(0, 90)}") serta karakter audiens ${platform}.`
      : `Komposisi ${desiredCount} adegan berdurasi total ${dur}s dipilih agar pesan ${uspLead.toLowerCase()} tersampaikan tuntas tanpa terasa bertele-tele.`,
  };

  return {
    title: `Storyboard ${category || 'UGC'} - ${safeName}`,
    targetAudienceSummary: targetAudience || 'Pengguna aktif TikTok & Reels yang mencari produk viral berkualitas',
    hookTip: `Strategi R&D Hook [${chosenArchetype.name}]: ${chosenArchetype.psychology}`,
    caption: formatShortCaption(safeName, category, safeUSP, platform, tone),
    creativeDirection,
    visualBible,
    consistencyLockEnabled: enforceConsistencyLock,
    scenes,
  };
}

export function heuristicAutoDetect(rawInputCombined: string, inputUrl = '', _inputNotes = '', linkData?: any) {
  const combined = (rawInputCombined + ' ' + (linkData?.cleanedSummary || '')).toLowerCase();
  const cleanTextNoUrls = rawInputCombined.replace(/https?:\/\/\S+/gi, '').replace(/[#@][\w-]+/g, '').trim();
  const urlMatch = rawInputCombined.match(/https?:\/\/\S+/i);
  const detectedUrl = linkData?.finalUrl || (urlMatch ? urlMatch[0] : inputUrl);

  let detectedPlatform = 'TikTok Shop';
  if (
    linkData?.platform === 'Tokopedia' ||
    combined.includes('tokopedia') ||
    combined.includes('tkp.me')
  ) {
    detectedPlatform = 'Tokopedia';
  } else if (
    linkData?.platform === 'Shopee' ||
    combined.includes('shopee') ||
    combined.includes('shope.ee')
  ) {
    detectedPlatform = 'Shopee Video';
  } else if (combined.includes('instagram')) {
    detectedPlatform = 'Instagram Reels';
  } else if (combined.includes('youtube')) {
    detectedPlatform = 'YouTube Shorts';
  } else if (linkData?.platform && linkData.platform !== 'General') {
    detectedPlatform = linkData.platform === 'TikTok' ? 'TikTok Shop' : linkData.platform;
  }

  const shareIntel = extractShareTextIntelligence(rawInputCombined);
  let detectedName = '';
  let detectedPrice = shareIntel.sharePrice || linkData?.price || '';
  if (detectedPrice && /^\d+$/.test(String(detectedPrice).replace(/[.,\s]/g, ''))) {
    const numPrice = Number(String(detectedPrice).replace(/[^\d]/g, ''));
    if (numPrice > 0) {
      detectedPrice = `Rp ${numPrice.toLocaleString('id-ID')}`;
    }
  } else if (detectedPrice && !String(detectedPrice).toLowerCase().startsWith('rp')) {
    detectedPrice = `Rp ${detectedPrice}`;
  }

  if (
    shareIntel.shareProductName &&
    !isGenericMarketplaceFallback(shareIntel.shareProductName) &&
    !isLikelyShortcodeOrHash(shareIntel.shareProductName) &&
    shareIntel.shareProductName.length >= 3
  ) {
    detectedName = cleanMarketplaceProductName(shareIntel.shareProductName, detectedPlatform);
  }

  if (
    !detectedName &&
    linkData?.productName &&
    !isGenericMarketplaceFallback(linkData.productName) &&
    !isLikelyShortcodeOrHash(linkData.productName) &&
    linkData.productName.length >= 3
  ) {
    detectedName = cleanMarketplaceProductName(linkData.productName, detectedPlatform);
  }

  if (!detectedName && cleanTextNoUrls) {
    const cleanedText = cleanMarketplaceProductName(cleanTextNoUrls, detectedPlatform);
    if (cleanedText && cleanedText.length >= 3 && !isGenericMarketplaceFallback(cleanedText)) {
      const firstSegment = cleanedText.split(/[\n–—]/)[0]?.trim();
      if (firstSegment && firstSegment.length >= 3 && !isLikelyShortcodeOrHash(firstSegment)) {
        detectedName = firstSegment;
      }
    }
  }

  if (!detectedName && linkData?.ogTitle && !isGenericMarketplaceFallback(linkData.ogTitle)) {
    const cleanOg = cleanMarketplaceProductName(linkData.ogTitle, detectedPlatform);
    if (cleanOg && !isLikelyShortcodeOrHash(cleanOg)) {
      detectedName = cleanOg;
    }
  }

  if (!detectedName || detectedName.trim().length < 2) {
    detectedName = 'Produk Unggulan Pilihan';
  }

  let detectedBrand = shareIntel.shareBrand || linkData?.brand || '';
  if (!detectedBrand) {
    detectedBrand =
      detectKnownBrand(detectedName + ' ' + rawInputCombined) ||
      inferProductBrandOrCollection(detectedName) ||
      '';
  }

  const priceTagText = detectedPrice ? ` dengan harga terjangkau ${detectedPrice}` : '';
  let detectedCat = 'Review';
  const detectedDuration = 30;
  let detectedTone = 'Santai, Mengalir & Natural (Teman Curhat)';
  let detectedUSP = `Kualitas terjamin, performa optimal${priceTagText}, dan terbukti memberikan hasil nyata.`;
  let detectedDesc = `${detectedName}${detectedBrand ? ` dari ${detectedBrand}` : ''} merupakan pilihan favorit dengan ulasan positif yang mengutamakan kualitas, detail rapi, dan kenyamanan pemakaian${priceTagText}.`;
  let detectedAudience = `Pria dan wanita usia 18-35 tahun aktif di media sosial yang mencari produk berkualitas terbukti.`;
  const detectedTags: string[] = [detectedPlatform.replace(/\s+/g, '')];

  let detectedPersona = 'Semua (Netral Universal)';
  let detectedCameraStyle = 'Dinamis & Multi-Angle (Viral Fast-Cut)';
  let personaExplanation = 'Persona Netral Universal dipilih agar pesan dan demonstrasi produk dapat diterima oleh semua kalangan audiens.';
  let cameraStyleExplanation = 'Gaya Dinamis & Multi-Angle dipilih untuk menghasilkan ritme visual yang cepat dan memikat perhatian sejak 3 detik pertama.';
  let preferredCameraAngles: string[] = [
    'POV / Handheld (First-Person)',
    'Extreme Close-up / Macro (Tekstur & Detail)',
    'Over the Shoulder (OTS)',
    'Medium Shot (Setengah Badan)',
    'Front Camera / Selfie Mode (Curhat Langsung)',
  ];

  const n = (detectedName + ' ' + combined).toLowerCase();
  const explicitFaceless = HANDS_ONLY_STRICT_REGEX.test(n);

  if (explicitFaceless) {
    detectedPersona = 'Kreator Faceless / Hanya Tangan (Tanpa Muka)';
    detectedCameraStyle = 'Hands-Only / Hanya Tangan (Faceless UGC)';
    personaExplanation = 'Persona Kreator Faceless / Hanya Tangan dipilih untuk video aesthetic tanpa muka, fokus penuh pada aksi interaksi produk.';
    cameraStyleExplanation = 'Gaya Hands-Only dipilih 100% menyorot gerakan tangan, unboxing paket, dan pengolesan produk di atas meja secara estetik.';
    preferredCameraAngles = [
      'Hands-Only / Tangan Saja (Faceless / Tanpa Wajah)',
      'POV Hands-Only (Hanya Tangan & Produk)',
      'Top-Down Hands-Only (Tangan di Atas Meja)',
      'Hand Swatch & Application (Tangan Mengoles Produk)',
      'Unboxing Hands-Only (Buka Paket Tangan Saja)',
      'Extreme Close-up / Macro (Tekstur & Detail)',
    ];
  }

  if (n.includes('lip') || n.includes('bibir') || n.includes('lipcream') || n.includes('liptint') || n.includes('lipstick')) {
    detectedCat = 'Review';
    detectedPersona = 'Beauty & Skincare Junkie';
    detectedCameraStyle = 'Macro & Extreme Close-up Detail (Tekstur & Formula)';
    preferredCameraAngles = ['Extreme Close-up / Macro (Tekstur & Detail)', 'Front Camera / Selfie Mode (Curhat Langsung)', 'Close-up (Face / Ekspresi)'];
    detectedUSP = 'Warna intens pigmented sekali oles, ringan di bibir tanpa bikin kering, transferproof tahan seharian.';
    detectedDesc = `${detectedName} memberikan sentuhan warna segar natural dengan formula melembabkan yang nyaman dipakai dari pagi sampai malam.`;
    detectedAudience = 'Remaja & wanita usia 16-35 tahun pencinta makeup natural untuk kuliah, kerja, atau hangout.';
    detectedTags.push('RacunLipstick', 'BeautyViral');
  } else if (n.includes('serum') || n.includes('niacinamide') || n.includes('retinol') || n.includes('brightening') || n.includes('whitening') || n.includes('glowing')) {
    detectedCat = 'Before & After';
    detectedPersona = 'Beauty & Skincare Junkie';
    detectedCameraStyle = 'Macro & Extreme Close-up Detail (Tekstur & Formula)';
    preferredCameraAngles = ['Extreme Close-up / Macro (Tekstur & Detail)', 'Flat Lay / Top-down (Meja Estetik)', 'Slow Zoom-In Push (Dramatis Fokus)'];
    detectedUSP = 'Mencerahkan flek dan bekas jerawat dalam 7-14 hari, memperkuat skin barrier, tekstur ringan cepat meresap.';
    detectedDesc = `${detectedName} diformulasikan dengan konsentrasi bahan aktif murni yang teruji klinis merawat tekstur kulit agar halus dan bercahaya sehat.`;
    detectedAudience = 'Pria dan wanita 18-35 tahun dengan masalah kulit kusam, noda hitam, atau tekstur kulit tidak merata.';
    detectedTags.push('SkincareViral', 'SkinBarrier');
  } else if (n.includes('moisturizer') || n.includes('moisture') || n.includes('gel') || n.includes('ceramide') || n.includes('pelembab') || n.includes('aloe')) {
    detectedCat = 'Review';
    detectedPersona = 'Beauty & Skincare Junkie';
    detectedCameraStyle = 'Macro & Extreme Close-up Detail (Tekstur & Formula)';
    preferredCameraAngles = ['Extreme Close-up / Macro (Tekstur & Detail)', 'POV / Handheld (First-Person)', 'Close-up (Face / Ekspresi)'];
    detectedUSP = 'Sensasi dingin menenangkan kemerahan instan, mengunci kelembapan 24 jam, formula ringan non-comedogenic.';
    detectedDesc = `${detectedName} melembabkan kulit secara mendalam dengan tekstur gel lembut yang menyegarkan tanpa rasa lengket atau berminyak.`;
    detectedAudience = 'Pemilik kulit sensitif, dehidrasi, atau berjerawat usia 16-35 tahun yang mencari pelembab harian.';
    detectedTags.push('MoisturizerViral', 'KulitSehat');
  } else if (n.includes('sunscreen') || n.includes('sunblock') || n.includes('spf')) {
    detectedCat = 'Tutorial';
    detectedPersona = 'Beauty & Skincare Junkie';
    detectedCameraStyle = 'Front Camera / Selfie Talk (Vlog Santai)';
    preferredCameraAngles = ['Front Camera / Selfie Mode (Curhat Langsung)', 'Eye-Level (Natural Eye)', 'Close-up (Face / Ekspresi)'];
    detectedUSP = 'Proteksi tinggi SPF 50+ PA++++, no whitecast, ringan seperti air dan tidak perih di mata.';
    detectedDesc = `${detectedName} memberikan perlindungan optimal dari bahaya sinar UV dan polusi dengan finish natural tanpa membuat wajah kusam.`;
    detectedAudience = 'Pekerja luar ruangan dan pengguna harian usia 16-40 tahun yang aktif bergerak.';
    detectedTags.push('SunscreenViral', 'ProteksiKulit');
  } else if (n.includes('acne') || n.includes('jerawat') || n.includes('totol') || n.includes('pimple')) {
    detectedCat = 'Problem & Solution';
    detectedPersona = 'Beauty & Skincare Junkie';
    detectedCameraStyle = 'Macro & Extreme Close-up Detail (Tekstur & Formula)';
    preferredCameraAngles = ['Extreme Close-up / Macro (Tekstur & Detail)', 'Close-up (Face / Ekspresi)', 'Slow Zoom-In Push (Dramatis Fokus)'];
    detectedUSP = 'Meredakan jerawat meradang dalam 1-3 hari, melawan bakteri p.acnes, tanpa membuat kulit mengelupas kering.';
    detectedDesc = `${detectedName} bekerja tepat sasaran pada titik jerawat aktif untuk mempercepat penyembuhan dan memudarkan kemerahan.`;
    detectedAudience = 'Remaja dan dewasa 15-32 tahun pejuang jerawat dan kulit berminyak.';
    detectedTags.push('AcneFighter', 'ObatJerawat');
  } else if (n.includes('kopi') || n.includes('coffee') || n.includes('slimming') || n.includes('diet') || n.includes('langsing') || n.includes('detox') || n.includes('fiber')) {
    detectedCat = 'Before & After';
    detectedPersona = 'Pria Dewasa / Bapak Relatable';
    detectedCameraStyle = 'POV & Handheld Dominan (Teman Curhat)';
    preferredCameraAngles = ['POV / Handheld (First-Person)', 'Medium Shot (Setengah Badan)', 'Close-up (Face / Ekspresi)'];
    detectedUSP = 'Membantu menahan nafsu makan lebih lama, metabolisme lancar, aman di lambung, bersertifikasi BPOM & Halal.';
    detectedDesc = `${detectedName} diformulasikan khusus dengan bahan herbal alami pilihan untuk mendampingi program penurunan berat badan tanpa rasa lemas.`;
    detectedAudience = 'Pria & wanita usia 22-45 tahun yang ingin badan lebih ramping, perut rata, dan tetap bertenaga.';
    detectedTags.push('DietSehat', 'HerbalAlami');
  } else if (n.includes('whey') || n.includes('protein') || n.includes('creatine') || n.includes('gym') || n.includes('otot') || n.includes('fitness')) {
    detectedCat = 'Review';
    detectedPersona = 'Cowok Gym & Fitness Bro';
    detectedCameraStyle = 'Low-Angle & Dynamic Hero Shot (Keren & Berwibawa)';
    preferredCameraAngles = ['Low Angle (Hero / Powerful)', 'Tracking Following Shot (Gerak Mengikuti)', 'Medium Shot (Setengah Badan)'];
    detectedUSP = 'Tinggi protein murni per scoop, rasa enak tidak bikin enek, mudah larut dan mempercepat pemulihan massa otot.';
    detectedDesc = `${detectedName} mendukung kebutuhan nutrisi harian pecinta olahraga untuk memaksimalkan hasil latihan beban dan pembentukan otot kering.`;
    detectedAudience = 'Gym enthusiasts, atlet, dan pria/wanita usia 18-40 tahun yang sedang program lean bulking atau cutting.';
    detectedTags.push('GymBro', 'WheyProtein');
  } else if (n.includes('parfum') || n.includes('perfume') || n.includes('fragrance') || n.includes('cologne') || n.includes('wangi') || n.includes('bodymist')) {
    detectedCat = 'Review';
    detectedPersona = 'Pria Grooming & Maskulin';
    detectedCameraStyle = 'Cinematic Commercial & 360° Orbit (Iklan Mewah)';
    preferredCameraAngles = ['360° Product Orbit / Spin (Putaran Produk)', 'Slow Zoom-In Push (Dramatis Fokus)', 'Close-up (Face / Ekspresi)'];
    detectedUSP = 'Ketahanan wangi mewah 8-12 jam, aroma semerbak elegan disukai lawan jenis, tidak berbekas di baju.';
    detectedDesc = `${detectedName} menyajikan perpaduan aroma eksklusif yang memikat, memancarkan aura karismatik di setiap momen penting.`;
    detectedAudience = 'Pria & wanita 18-38 tahun yang ingin tampil wangi berkelas di kantor, kencan, atau acara resmi.';
    detectedTags.push('ParfumViral', 'WangiMewah');
  } else if (n.includes('sepatu') || n.includes('sneakers') || n.includes('shoes') || n.includes('sandal') || n.includes('slip on')) {
    detectedCat = 'Haul';
    detectedPersona = 'Fashion Stylist / OOTD Enthusiast';
    detectedCameraStyle = 'Low-Angle & Dynamic Hero Shot (Keren & Berwibawa)';
    preferredCameraAngles = ['Low Angle (Hero / Powerful)', 'Tracking Following Shot (Gerak Mengikuti)', 'Over the Shoulder (OTS)'];
    detectedUSP = 'Insole empuk anti pegal untuk jalan seharian, desain trendi cocok berbagai outfit, bahan awet sol kokoh.';
    detectedDesc = `${detectedName} memadukan estetika modern dan kenyamanan tinggi untuk menemani aktivitas harian dari kuliah hingga nongkrong.`;
    detectedAudience = 'Gen Z dan milenial 16-32 tahun pencinta gaya kasual dan OOTD kekinian.';
    detectedTags.push('SneakersLokal', 'OOTDInspo');
  } else if (
    n.includes('setelan') ||
    n.includes('oneset') ||
    n.includes('one set') ||
    n.includes('klok') ||
    n.includes('tunik') ||
    n.includes('dress') ||
    n.includes('daster') ||
    n.includes('kebaya') ||
    n.includes('gamis') ||
    n.includes('abaya') ||
    n.includes('kaftan') ||
    n.includes('hijab') ||
    n.includes('jilbab') ||
    n.includes('pashmina') ||
    n.includes('mukena') ||
    n.includes('muslimah') ||
    n.includes('khimar') ||
    n.includes('bergo') ||
    n.includes('crinkle') ||
    n.includes('rayon')
  ) {
    detectedCat = 'Haul';
    detectedPersona = 'Hijaber Trendy / Muslimah Modern';
    detectedCameraStyle = 'Mirror Reflection Shot & GRWM (Get Ready With Me)';
    personaExplanation = `Persona Hijaber Trendy / Muslimah Modern dipilih karena paling relevan untuk memamerkan jatuhnya bahan, cuttingan klok/setelan, dan kenyamanan ${detectedName} saat dipakai OOTD.`;
    cameraStyleExplanation = 'Gaya Mirror Reflection Shot & GRWM menonjolkan siluet full-body, detail ayunan bahan (flowy/klok), serta kecocokan warna pakaian secara nyata di depan cermin.';
    preferredCameraAngles = [
      'Mirror Reflection Shot (Kaca GRWM)',
      'Wide Shot (Ruangan / Full Body)',
      'Extreme Close-up / Macro (Tekstur & Detail)',
      'Front Camera / Selfie Mode (Curhat Langsung)',
    ];
    detectedUSP = `Bahan adem jatuh (flowy) dan tidak menerawang, potongan nyaman dipakai harian maupun acara spesial, jahitan rapi kualitas butik${detectedPrice ? ` dengan harga ramah kantong ${detectedPrice}` : ''}.`;
    detectedDesc = `${detectedName}${detectedBrand ? ` koleksi ${detectedBrand}` : ''} hadir dengan desain modis dan cuttingan anggun yang memberikan siluet rapi, adem di kulit, serta bebas gerak seharian${priceTagText}.`;
    detectedAudience = 'Wanita muda, mahasiswi, ibu muda, dan pencinta OOTD/fashion muslimah usia 18-40 tahun yang mengutamakan kenyamanan dan tampilan anggun.';
    detectedTags.push('OOTDSetelan', 'RacunShopee', 'FashionWanita', 'MuslimahOOTD');
  } else if (
    n.includes('kaos') ||
    n.includes('hoodie') ||
    n.includes('t-shirt') ||
    n.includes('kemeja') ||
    n.includes('celana') ||
    n.includes('kulot') ||
    n.includes('blouse') ||
    n.includes('cardigan') ||
    n.includes('outer') ||
    n.includes('sweater') ||
    n.includes('rok') ||
    n.includes('jaket') ||
    n.includes('oversize') ||
    n.includes('baju') ||
    n.includes('outfit') ||
    n.includes('pakaian')
  ) {
    detectedCat = 'Haul';
    detectedPersona = 'Fashion Stylist / OOTD Enthusiast';
    detectedCameraStyle = 'Mirror Reflection Shot & GRWM (Get Ready With Me)';
    personaExplanation = `Persona Fashion Stylist / OOTD Enthusiast dipilih untuk mendemonstrasikan mix-and-match dan fitting ${detectedName} secara stylish.`;
    cameraStyleExplanation = 'Gaya Mirror Reflection Shot & GRWM memperlihatkan proporsi pakaian di badan dari berbagai sudut secara estetik.';
    preferredCameraAngles = ['Mirror Reflection Shot (Kaca GRWM)', 'Wide Shot (Ruangan / Full Body)', 'Side Profile 45° (Angle Samping)'];
    detectedUSP = `Bahan adem menyerap keringat, jahitan rapi kuat tidak mudah melar, cuttingan pas modis${detectedPrice ? ` seharga ${detectedPrice}` : ''}.`;
    detectedDesc = `${detectedName} menghadirkan siluet kasual yang nyaman dan fleksibel untuk mix-and-match gaya harian${priceTagText}.`;
    detectedAudience = 'Remaja & dewasa muda usia 16-35 tahun penggemar fashion simpel tapi berkarakter.';
    detectedTags.push('FashionViral', 'OutfitKece');
  } else if (n.includes('tws') || n.includes('earphone') || n.includes('headset') || n.includes('headphone') || n.includes('speaker') || n.includes('audio')) {
    detectedCat = 'Unboxing';
    detectedPersona = 'Tech & Gadget Enthusiast';
    detectedCameraStyle = 'Flat Lay & Top-Down (Unboxing Meja Estetik)';
    preferredCameraAngles = ['Flat Lay / Top-down (Meja Estetik)', 'Extreme Close-up / Macro (Tekstur & Detail)', "Bird's Eye View (Overhead 90°)"];
    detectedUSP = 'Dentuman bass bertenaga dan vokal jernih, latensi rendah minim delay saat game/video, baterai awet puluhan jam.';
    detectedDesc = `${detectedName} memberikan pengalaman audio nirkabel imersif dengan koneksi bluetooth stabil dan isolasi suara sekitar yang optimal.`;
    detectedAudience = 'Gamers, penikmat podcast & musik, serta pekerja mobile usia 17-35 tahun.';
    detectedTags.push('TechReview', 'TWSMurah');
  } else if (n.includes('keyboard') || n.includes('mouse') || n.includes('deskmat') || n.includes('setup') || n.includes('monitor')) {
    detectedCat = 'Unboxing';
    detectedPersona = 'Tech & Gadget Enthusiast';
    detectedCameraStyle = 'Flat Lay & Top-Down (Unboxing Meja Estetik)';
    preferredCameraAngles = ['Flat Lay / Top-down (Meja Estetik)', 'Extreme Close-up / Macro (Tekstur & Detail)', 'Over the Shoulder (OTS)'];
    detectedUSP = 'Switch empuk tactile nyaman untuk ngetik maraton, koneksi nirkabel multi-device responsif, desain estetik mempercantik meja kerja.';
    detectedDesc = `${detectedName} dirancang untuk menunjang kenyamanan produktivitas kerja dan gaming harian dengan build quality kokoh.`;
    detectedAudience = 'Content creator, pekerja WFH, programmer, dan gamers usia 18-35 tahun.';
    detectedTags.push('DeskSetup', 'KeyboardMekanikal');
  } else if (n.includes('motor') || n.includes('mobil') || n.includes('helm') || n.includes('pengkilap') || n.includes('wax') || n.includes('coating') || n.includes('rantai')) {
    detectedCat = 'Before & After';
    detectedPersona = 'Otomotif & Bikers / Car Enthusiast';
    detectedCameraStyle = 'Cinematic Commercial & 360° Orbit (Iklan Mewah)';
    preferredCameraAngles = ['Low Angle (Hero / Powerful)', 'Tracking Following Shot (Gerak Mengikuti)', 'Slow Zoom-In Push (Dramatis Fokus)'];
    detectedUSP = 'Kilap basah deep wet look seketika, proteksi hidrofobik daun talas anti air hujan, melindungi cat dari baret halus.';
    detectedDesc = `${detectedName} merawat bodi kendaraan agar selalu tampil mengkilap mulus seperti baru keluar dari salon mobil/motor.`;
    detectedAudience = 'Penggemar otomotif dan pengendara motor/mobil harian usia 18-45 tahun.';
    detectedTags.push('OtomotifViral', 'MotorKinclong');
  } else if (n.includes('snack') || n.includes('camilan') || n.includes('keripik') || n.includes('pedas') || n.includes('sambal') || n.includes('baso') || n.includes('mie') || n.includes('makanan')) {
    detectedCat = 'ASMR / Satisfying';
    detectedPersona = 'Foodie & Kuliner / Home Chef';
    detectedCameraStyle = 'Macro & Extreme Close-up Detail (Tekstur & Formula)';
    preferredCameraAngles = ['Extreme Close-up / Macro (Tekstur & Detail)', 'Flat Lay / Top-down (Meja Estetik)', 'POV / Handheld (First-Person)'];
    detectedUSP = 'Bumbu rempah melimpah pedas gurih nampol, tekstur super renyah tidak keras, kemasan higienis ziplock aman.';
    detectedDesc = `${detectedName} menawarkan sensasi kenikmatan gurih pedas autentik yang bikin nagih dari gigitan pertama.`;
    detectedAudience = 'Pecinta kuliner pedas, penikmat camilan santai, dan anak muda segala usia 15-40 tahun.';
    detectedTags.push('KulinerViral', 'JajananEnak');
  } else if (n.includes('bayi') || n.includes('anak') || n.includes('baby') || n.includes('popok') || n.includes('telon') || n.includes('ibu') || n.includes('mama')) {
    detectedCat = 'Review';
    detectedPersona = 'Ibu Muda / Mama Hemat Cerdas';
    detectedCameraStyle = 'POV & Handheld Dominan (Teman Curhat)';
    preferredCameraAngles = ['POV / Handheld (First-Person)', 'Close-up (Face / Ekspresi)', 'Over the Shoulder (OTS)'];
    detectedUSP = 'Teruji dermatologis hypoallergenic lembut untuk kulit sensitif, bebas bahan kimia keras, harum lembut menenangkan.';
    detectedDesc = `${detectedName} memberikan perlindungan penuh kasih untuk si kecil agar nyaman beraktivitas dan tidur nyenyak sepanjang hari.`;
    detectedAudience = 'Ibu muda, orang tua baru, dan keluarga dengan anak balita usia 20-38 tahun.';
    detectedTags.push('MomAndBaby', 'AnakSehat');
  } else if (n.includes('busui') || n.includes('hamil') || n.includes('menyusui') || n.includes('pompa asi') || n.includes('breastpump') || n.includes('asi booster')) {
    detectedCat = 'Review';
    detectedPersona = 'Ibu Hamil & Menyusui (Busui)';
    detectedCameraStyle = 'POV & Handheld Dominan (Teman Curhat)';
    preferredCameraAngles = ['POV / Handheld (First-Person)', 'Medium Shot (Setengah Badan)', 'Close-up (Face / Ekspresi)'];
    detectedUSP = 'Praktis tanpa sakit, membantu produksi ASI lancar melimpah, bahan food-grade aman bagi buah hati.';
    detectedDesc = `${detectedName} menjadi sahabat setia para ibu mengASIhi untuk memenuhi kebutuhan nutrisi si kecil secara tenang.`;
    detectedAudience = 'Ibu hamil dan menyusui usia 22-38 tahun yang mencari solusi praktis pumping & relaksasi.';
    detectedTags.push('PejuangASI', 'BusuiFriendly');
  } else if (n.includes('gamer') || n.includes('gaming') || n.includes('streamer') || n.includes('game pad') || n.includes('controller') || n.includes('kursi gaming')) {
    detectedCat = 'Review';
    detectedPersona = 'Gamer & Streamer';
    detectedCameraStyle = 'Dutch Angle & Shock Dramatis (Hook Heboh)';
    preferredCameraAngles = ['Over the Shoulder (OTS)', 'Dutch Angle (Tilted / Shock Dramatis)', 'Extreme Close-up / Macro (Tekstur & Detail)', 'Front Camera / Selfie Mode (Curhat Langsung)'];
    detectedUSP = 'Respon super cepat zero latency, RGB estetik futuristik, grip ergonomis anti pegal untuk mabar push rank.';
    detectedDesc = `${detectedName} mendongkrak performa bermain game dengan presisi tinggi dan sensasi imersif yang memukau.`;
    detectedAudience = 'Gamers mobile/PC, streamer, dan pecinta game usia 15-30 tahun.';
    detectedTags.push('GamerSetup', 'MabarTikTok');
  } else if (n.includes('dokter') || n.includes('medis') || n.includes('klinik') || n.includes('farmasi') || n.includes('suplemen kesehatan') || n.includes('vitamin')) {
    detectedCat = 'Tutorial';
    detectedPersona = 'Dokter / Tenaga Medis / Ahli Edukasi';
    detectedCameraStyle = 'Front Camera / Selfie Talk (Vlog Santai)';
    preferredCameraAngles = ['Eye-Level (Natural Eye)', 'Front Camera / Selfie Mode (Curhat Langsung)', 'Close-up (Face / Ekspresi)', 'Medium Shot (Setengah Badan)'];
    detectedUSP = 'Formulasi medis terstandar uji klinis, izin BPOM resmi, penjelasan transparan tanpa klaim berlebihan.';
    detectedDesc = `${detectedName} memberikan edukasi berbasis bukti ilmiah untuk menjaga kesehatan tubuh secara aman dan bertanggung jawab.`;
    detectedAudience = 'Masyarakat umum usia 20-55 tahun yang peduli kesehatan dan mencari suplemen terpercaya.';
    detectedTags.push('EdukasiKesehatan', 'TipsDokter');
  } else if (n.includes('kosan') || n.includes('mahasiswa') || n.includes('hemat') || n.includes('murah meriah') || n.includes('budget')) {
    detectedCat = 'Problem & Solution';
    detectedPersona = 'Mahasiswa Hemat / Anak Kosan';
    detectedCameraStyle = 'POV & Handheld Dominan (Teman Curhat)';
    preferredCameraAngles = ['POV / Handheld (First-Person)', 'Front Camera / Selfie Mode (Curhat Langsung)', 'Flat Lay / Top-down (Meja Estetik)'];
    detectedUSP = 'Harga ramah kantong anak kosan, multifungsi hemat tempat, kualitas di atas harga miring.';
    detectedDesc = `${detectedName} menjadi penyelamat budget bulanan dengan kegunaan maksimal untuk kehidupan kosan yang serba praktis.`;
    detectedAudience = 'Mahasiswa, anak kosan, dan first jobber usia 18-26 tahun yang ingin hidup hemat cerdas.';
    detectedTags.push('AnakKosan', 'RacunHemat');
  } else if (n.includes('kucing') || n.includes('anjing') || n.includes('cat') || n.includes('dog') || n.includes('pet') || n.includes('pasir kucing')) {
    detectedCat = 'Review';
    detectedPersona = 'Pet Parent / Pecinta Hewan';
    detectedCameraStyle = 'POV & Handheld Dominan (Teman Curhat)';
    preferredCameraAngles = ['POV / Handheld (First-Person)', 'Low Angle (Hero / Powerful)', 'Extreme Close-up / Macro (Tekstur & Detail)'];
    detectedUSP = 'Disukai anabul, nutrisi seimbang bulu lebat tidak rontok, aroma wangi kontrol bau kotoran seketika.';
    detectedDesc = `${detectedName} diformulasikan untuk kebahagiaan dan kesehatan anabul tercinta agar selalu lincah dan ceria.`;
    detectedAudience = 'Pecinta kucing dan anjing (pet owners) usia 18-40 tahun.';
    detectedTags.push('PecintaKucing', 'AnabulGemas');
  }

  if (combined.includes('cek keranjang') || combined.includes('harga coret') || combined.includes('flash sale')) {
    detectedCat = 'Cek Keranjang / Spill Harga Coret';
    detectedTone = 'Spill Racun Enerjik & Hype (Fast-Cut FYP)';
    if (!explicitFaceless) {
      detectedPersona = 'Host Live Commerce Enerjik (Flash Sale Closer)';
      detectedCameraStyle = 'Checkout Rush & Voucher Pop Framing (GMV Boost)';
      preferredCameraAngles = ['Handheld Checkout Point (Arah Keranjang Kiri-Bawah)', 'Snap-Zoom Product Punch (Zoom Cepat Beat Drop)', 'Extreme Close-up / Macro (Tekstur & Detail)', 'Front Camera / Selfie Mode (Curhat Langsung)'];
    }
  } else if (combined.includes('battle') || combined.includes('versus') || combined.includes(' vs ') || combined.includes('worth it')) {
    detectedCat = 'Battle Harga vs Kualitas (Worth It Check)';
    detectedTone = 'Smart Buyer & Hitung-Hitungan Hemat';
    if (!explicitFaceless) {
      detectedPersona = 'Expert Perbandingan & Edukasi Bahan (Trust Closer)';
      detectedCameraStyle = 'Dual-Camera Macro Stress Test (Uji Nyata)';
      preferredCameraAngles = ['Dual-Box Price & Quality Split', 'Fixed Tripod Raw Test (Tanpa Filter & Cut)', 'Extreme Close-up / Macro (Tekstur & Detail)', 'Handheld Checkout Point (Arah Keranjang Kiri-Bawah)'];
    }
  } else if (combined.includes('payday') || combined.includes('tanggal kembar') || combined.includes('bundle') || combined.includes('bundling')) {
    detectedCat = 'Racun Bundle & Checkout Payday';
    detectedTone = 'Spill Racun Enerjik & Hype (Fast-Cut FYP)';
    if (!explicitFaceless) {
      detectedPersona = 'Pemburu Promo & Tanggal Kembar (Smart Buyer)';
      detectedCameraStyle = 'Quick-Haul Unboxing & Try-On Cut (Racun Massal)';
      preferredCameraAngles = ['Quick Try-On Jump-Cut (Ganti Varian Cepat)', 'Flat Lay / Top-down (Meja Estetik)', 'Handheld Checkout Point (Arah Keranjang Kiri-Bawah)', 'Shelf Pickup POV (Ambil dari Rak/Meja)'];
    }
  } else if (combined.includes('stress test') || combined.includes('uji ketahanan') || combined.includes('tahan air') || combined.includes('anti air') || combined.includes('banting')) {
    detectedCat = 'Uji Ketahanan & Stress Test Real';
    detectedTone = 'Skeptis Jadi Yakin (Review Jujur Tanpa Endorse)';
    if (!explicitFaceless) {
      detectedPersona = 'Reviewer Jujur Anti-Endorse (Brutal Honest)';
      detectedCameraStyle = 'Dual-Camera Macro Stress Test (Uji Nyata)';
      preferredCameraAngles = ['Fixed Tripod Raw Test (Tanpa Filter & Cut)', 'Dual-Box Price & Quality Split', 'Extreme Close-up / Macro (Tekstur & Detail)', 'Handheld Checkout Point (Arah Keranjang Kiri-Bawah)'];
    }
  } else if (combined.includes('anti gimmick') || combined.includes('anti-gimmick') || combined.includes('brutal honest') || combined.includes('review jujur') || combined.includes('kekurangan')) {
    detectedCat = 'Anti-Gimmick / Brutal Honest Rating';
    detectedTone = 'Skeptis Jadi Yakin (Review Jujur Tanpa Endorse)';
    if (!explicitFaceless) {
      detectedPersona = 'Reviewer Jujur Anti-Endorse (Brutal Honest)';
      detectedCameraStyle = 'Fixed Tripod Honest Test (Raw Tanpa Filter)';
      preferredCameraAngles = ['Fixed Tripod Raw Test (Tanpa Filter & Cut)', 'Extreme Close-up / Macro (Tekstur & Detail)', 'Eye-Level (Natural Eye)', 'Handheld Checkout Point (Arah Keranjang Kiri-Bawah)'];
    }
  } else if (combined.includes('sebelum checkout') || combined.includes('buyer guide') || combined.includes('wajib tahu')) {
    detectedCat = 'Wajib Tahu Sebelum Checkout (Buyer Guide)';
    detectedTone = 'Smart Buyer & Hitung-Hitungan Hemat';
    if (!explicitFaceless) {
      detectedPersona = 'Expert Perbandingan & Edukasi Bahan (Trust Closer)';
      detectedCameraStyle = 'Fixed Tripod Honest Test (Raw Tanpa Filter)';
      preferredCameraAngles = ['Fixed Tripod Raw Test (Tanpa Filter & Cut)', 'Shelf Pickup POV (Ambil dari Rak/Meja)', 'Extreme Close-up / Macro (Tekstur & Detail)', 'Handheld Checkout Point (Arah Keranjang Kiri-Bawah)'];
    }
  } else if (combined.includes('unboxing') || combined.includes('buka paket')) {
    detectedCat = 'Unboxing';
  } else if (combined.includes('before after') || combined.includes('sebelum sesudah')) {
    detectedCat = 'Before & After';
  } else if (combined.includes('tutorial') || combined.includes('cara pakai')) {
    detectedCat = 'Tutorial';
  } else if (combined.includes('grwm')) {
    detectedCat = 'GRWM';
  } else if (combined.includes('vlog')) {
    detectedCat = 'Daily Vlog';
  } else if (combined.includes('mitos') || combined.includes('fakta')) {
    detectedCat = 'Mitos vs Fakta (Bedah Klaim)';
    detectedTone = 'Skeptis Jadi Yakin (Review Jujur Tanpa Endorse)';
  } else if (combined.includes('balas komen') || combined.includes('q&a')) {
    detectedCat = 'Balas Komentar Netizen (Q&A)';
    detectedTone = 'Balas Komentar Netizen (Q&A Interaktif)';
  } else if (combined.includes('routine') || combined.includes('pagi') || combined.includes('malam')) {
    detectedCat = 'Morning / Night Routine Ritual';
    detectedTone = 'Soft Aesthetic, Hangat & Poetic Lifestyle';
  } else if (combined.includes('dupe') || combined.includes('murah rasa mewah')) {
    detectedCat = 'Dupe Hunter (Hemat Rasa Mewah)';
    detectedTone = 'Smart Buyer & Hitung-Hitungan Hemat';
  } else if (combined.includes('racun shopee') && detectedPlatform === 'Shopee Video' && !explicitFaceless) {
    detectedPersona = 'Affiliator Racun Shopee Video (Ratu Voucher)';
    detectedCameraStyle = 'Checkout Rush & Voucher Pop Framing (GMV Boost)';
  }

  // Enforce explicit faceless/hands-only selection even after product keyword rules updated USP/category
  if (explicitFaceless) {
    detectedPersona = 'Kreator Faceless / Hanya Tangan (Tanpa Muka)';
    detectedCameraStyle = 'Hands-Only / Hanya Tangan (Faceless UGC)';
    personaExplanation = 'Persona Kreator Faceless / Hanya Tangan dipertahankan karena instruksi pengguna meminta video tanpa wajah.';
    cameraStyleExplanation = 'Gaya Hands-Only dipertahankan 100% menyorot gerakan tangan & produk tanpa menampilkan wajah talent.';
    preferredCameraAngles = [
      'Hands-Only / Tangan Saja (Faceless / Tanpa Wajah)',
      'POV Hands-Only (Hanya Tangan & Produk)',
      'Top-Down Hands-Only (Tangan di Atas Meja)',
      'Hand Swatch & Application (Tangan Mengoles Produk)',
      'Unboxing Hands-Only (Buka Paket Tangan Saja)',
      'Extreme Close-up / Macro (Tekstur & Detail)',
    ];
  }

  if (detectedCat === 'ASMR / Satisfying') {
    detectedTone = 'Soft-Spoken, ASMR Bisik & Sensory';
  } else if (detectedCat === 'Haul' || detectedCat === 'Flash Deal & Live Energy') {
    detectedTone = 'Spill Racun Enerjik & Hype (Fast-Cut FYP)';
  } else if (detectedCat === 'Tutorial' && detectedPersona.includes('Dokter')) {
    detectedTone = 'Edukatif, Kredibel & Berwibawa (Dokter / Expert)';
  } else if (detectedCat === 'Komedi / Sketsa') {
    detectedTone = 'Komedi Ekspresif, Blunder & Drama Sketsa';
  }

  const finalTags = Array.from(new Set(detectedTags.filter(Boolean))).slice(0, 5);

  const galleryImages: string[] = [];
  if (Array.isArray(linkData?.images)) {
    for (const img of linkData.images) {
      if (typeof img === 'string' && img.trim() && !galleryImages.includes(img.trim())) {
        galleryImages.push(img.trim());
      }
    }
  }
  const primaryRefImage = linkData?.ogImage || linkData?.imageUrl || linkData?.image || galleryImages[0] || undefined;
  if (primaryRefImage && !galleryImages.includes(primaryRefImage)) {
    galleryImages.unshift(primaryRefImage);
  }
  const slicedGallery = galleryImages.slice(0, 5);
  const galleryRoles: ReferenceRole[] = slicedGallery.map((_, idx) => (idx === 0 ? 'product' : 'detail'));
  const painPoints =
    Array.isArray(linkData?.extractedPainPoints) && linkData.extractedPainPoints.length > 0
      ? linkData.extractedPainPoints
      : extractPainPointsFromText(`${rawInputCombined}\n${linkData?.ogDescription || ''}\n${linkData?.metaDescription || ''}`);

  return {
    productName: detectedName,
    brandName: detectedBrand,
    price: detectedPrice || undefined,
    productUrl: detectedUrl,
    imageUrl: primaryRefImage,
    referenceImage: primaryRefImage,
    referenceImages: slicedGallery.length > 0 ? slicedGallery : undefined,
    referenceRoles: galleryRoles.length > 0 ? galleryRoles : undefined,
    exactLabelText: detectedBrand ? `${detectedBrand} ${detectedName}`.trim() : detectedName,
    extractedPainPoints: painPoints.length > 0 ? painPoints : undefined,
    category: detectedCat,
    productDescription: detectedDesc,
    targetAudience: detectedAudience,
    keySellingPoints: detectedUSP,
    persona: detectedPersona as any,
    personaExplanation,
    tone: detectedTone,
    cameraAngleStyle: detectedCameraStyle,
    cameraStyleExplanation,
    preferredCameraAngles,
    targetPlatform: detectedPlatform,
    targetDuration: detectedDuration,
    detectedTags: finalTags,
    detectionSummary: `Berhasil mendeteksi produk "${detectedName}"${detectedBrand ? ` (${detectedBrand})` : ''}${detectedPrice ? ` seharga ${detectedPrice}` : ''} untuk platform ${detectedPlatform} kategori ${detectedCat}.`,
  };
}

export type VoPacingStatus = 'ideal' | 'fast' | 'too_fast' | 'slow' | 'empty';

export interface VoPacingEvaluation {
  status: VoPacingStatus;
  wordCount: number;
  durationSec: number;
  wordsPerSec: number;
  recommendedDurationSec: number;
  maxIdealWords: number;
  label: string;
  hint: string;
}

export function evaluateVoPacing(dialogVO: string | undefined, durationSec: number | undefined): VoPacingEvaluation {
  const safeDuration = Math.max(1, Number(durationSec) || 5);
  const cleaned = String(dialogVO || '')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
    .trim();
  const words = cleaned ? cleaned.split(/\s+/).filter(Boolean) : [];
  const wordCount = words.length;
  const wordsPerSec = Number((wordCount / safeDuration).toFixed(1));
  const maxIdealWords = Math.max(3, Math.round(safeDuration * 2.8));
  const recommendedDurationSec = Math.max(3, Math.ceil(wordCount / 2.5));

  if (wordCount === 0) {
    return {
      status: 'empty',
      wordCount: 0,
      durationSec: safeDuration,
      wordsPerSec: 0,
      recommendedDurationSec: safeDuration,
      maxIdealWords,
      label: 'Tanpa VO',
      hint: 'Tambahkan dialog VO atau gunakan klip B-roll visual/ASMR.',
    };
  }
  if (wordsPerSec > 3.3) {
    return {
      status: 'too_fast',
      wordCount,
      durationSec: safeDuration,
      wordsPerSec,
      recommendedDurationSec,
      maxIdealWords,
      label: `Terlalu Cepat (${wordsPerSec} k/dtk)`,
      hint: `Potong ke ≤${maxIdealWords} kata atau naikkan durasi ke ~${recommendedDurationSec}s agar artikulasi & lip-sync natural.`,
    };
  }
  if (wordsPerSec > 2.8) {
    return {
      status: 'fast',
      wordCount,
      durationSec: safeDuration,
      wordsPerSec,
      recommendedDurationSec,
      maxIdealWords,
      label: `Agak Cepat (${wordsPerSec} k/dtk)`,
      hint: `Idealnya ≤${maxIdealWords} kata untuk ${safeDuration}s supaya jeda napas lebih natural.`,
    };
  }
  if (wordsPerSec < 1.3 && safeDuration >= 4 && wordCount < 5) {
    return {
      status: 'slow',
      wordCount,
      durationSec: safeDuration,
      wordsPerSec,
      recommendedDurationSec: Math.max(2, Math.ceil(wordCount / 2.2)),
      maxIdealWords,
      label: `Longgar (${wordsPerSec} k/dtk)`,
      hint: 'Cocok untuk jeda visual/ASMR. Jika full talking-head, boleh tambah kalimat atau pendekkan durasi.',
    };
  }
  return {
    status: 'ideal',
    wordCount,
    durationSec: safeDuration,
    wordsPerSec,
    recommendedDurationSec: safeDuration,
    maxIdealWords,
    label: `Ideal (${wordsPerSec} k/dtk)`,
    hint: `Ritme bicara natural untuk durasi ${safeDuration}s (${wordCount}/${maxIdealWords} kata).`,
  };
}

const SMALL_LABEL_RISK_REGEX =
  /\b(botol|bottle|kapsul|capsule|herbal|vitamin|suplemen|supplement|serum|ampoule|essence|toner|dropper|pipet|sachet|tube|jar|pot\s*krim|obat|tablets?|tablet|pil|mg|ml|mcg|pcs|isi\s*\d+|bpom|halal|label|kemasan\s*kecil|skincare|krim|cream|salep|minyak\s*telon|parfum|roll[\s-]*on)\b/i;

export function hasSmallLabelRisk(text: string | undefined): boolean {
  const s = String(text || '').trim();
  if (!s) return false;
  return SMALL_LABEL_RISK_REGEX.test(s) || (s.split(/\s+/).length >= 5 && /[0-9]/.test(s));
}

export function getPriorityReferenceIndexes(
  referenceImages: string[],
  referenceRoles: ReferenceRole[] | undefined,
  maxCount: number
): number[] {
  if (maxCount <= 0 || !Array.isArray(referenceImages) || referenceImages.length === 0) {
    return [];
  }
  const allEntries = referenceImages.slice(0, 6).map((_, idx) => ({
    originalIndex: idx,
    role: referenceRoles?.[idx] || (idx === 0 ? 'product' : 'detail'),
  }));
  if (allEntries.length <= maxCount) {
    return allEntries.map((e) => e.originalIndex);
  }
  const picked = new Set<number>();
  const rolePriority: ReferenceRole[] = ['product', 'detail', 'talent', 'environment', 'style'];
  for (const targetRole of rolePriority) {
    if (picked.size >= maxCount) break;
    const match = allEntries.find((e) => e.role === targetRole && !picked.has(e.originalIndex));
    if (match) picked.add(match.originalIndex);
  }
  for (const entry of allEntries) {
    if (picked.size >= maxCount) break;
    picked.add(entry.originalIndex);
  }
  return allEntries.filter((e) => picked.has(e.originalIndex)).map((e) => e.originalIndex);
}

export const VIDEO_GENERATOR_TARGETS = [
  {
    id: 'google_flow' as const,
    label: 'Google Flow / Veo',
    shortLabel: 'Flow / Veo',
    maxChars: 1350,
    badge: 'Default',
    description: 'Format naratif natural + referensi gambar + suara/SFX halus.',
  },
  {
    id: 'kling' as const,
    label: 'Kling AI',
    shortLabel: 'Kling',
    maxChars: 1050,
    badge: 'Ringkas',
    description: 'Kalimat aksi padat, subjek utama di depan, tanpa blok repetitif.',
  },
  {
    id: 'runway' as const,
    label: 'Runway Gen-3/4',
    shortLabel: 'Runway',
    maxChars: 920,
    badge: 'Ultra-Padat',
    description: 'Fokus gerakan kamera + subjek + pencahayaan, super hemat karakter.',
  },
] as const;

export function formatPromptForVideoGenerator(
  rawPrompt: string,
  target: 'google_flow' | 'kling' | 'runway' = 'google_flow',
  options?: {
    aiTextOverlayMode?: 'capcut_separate' | 'render_in_ai';
    smallLabelLock?: boolean;
    popupText?: string;
    soundEffect?: string;
  }
): string {
  const capcutSeparate = options?.aiTextOverlayMode !== 'render_in_ai';
  const smallLabelLock = options?.smallLabelLock === true;
  const maxChars =
    target === 'runway' ? 920 : target === 'kling' ? 1050 : 1350;

  let text = String(rawPrompt || '').replace(/\s+/g, ' ').trim();

  // Strip ALL overlay/caption/badge/infographic directives when CapCut separate mode is active
  if (capcutSeparate) {
    text = text
      .replace(/(?:[-|•]\s*)?(?:On-Screen\s+)?(?:Pop-?up\s+)?Text\s+Overlay\s*[:=-]?\s*["“”'][^"“”']*["“”']\.?/gi, '')
      .replace(/(?:[-|•]\s*)?Overlay\s+text\s*[:=-]?\s*["“”'][^"“”']*["“”']\.?/gi, '')
      .replace(/(?:[-|•]\s*)?On-screen\s+text\s*[:=-]?\s*["“”'][^"“”']*["“”']\.?/gi, '')
      .replace(/(?:[-|•]\s*)?popup\s+text\s*[:=-]?\s*["“”'][^"“”']*["“”']\.?/gi, '')
      .replace(/(?:[-|•]\s*)?(?:floating\s+)?(?:infographic\s+bubbles?|callout\s+badges?|before\s*\/\s*after\s+sticker)\s*[:=-]?\s*[^|.]*\.?/gi, '')
      .replace(/\s*\|\s*\|\s*/g, ' | ')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  // Deduplicate repeated segments split by "|"
  const segments = text
    .split(/\s*\|\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const seg of segments) {
    const key = seg.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 64);
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    deduped.push(seg);
  }
  text = deduped.join(' | ');

  // Build mandatory guardrails separately so length trimming NEVER chops them off
  const mandatoryGuards: string[] = [];
  if (smallLabelLock && !/small-label lock|small-label anti-morph|label morph|stationary/i.test(text)) {
    mandatoryGuards.push(
      target === 'runway'
        ? 'Camera locked steady, product facing lens upright with zero tilt/spin to keep label crisp.'
        : 'SMALL-LABEL ANTI-MORPH: hold product upright facing camera steadily, minimal hand shift, no fast rotation or whip-pan across text.'
    );
  }

  if (capcutSeparate) {
    if (!/no on-screen text|zero ai-generated overlay text|no captions/i.test(text)) {
      mandatoryGuards.push(
        'No on-screen text, captions, callout badges, floating infographic bubbles, stickers, or UI overlays (added later in CapCut).'
      );
    }
  } else if (options?.popupText) {
    // Sanitize to prevent AI typos: strip emojis/symbols, max 4 short words / 28 chars
    const cleanedWords = options.popupText
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
      .replace(/["“”'`\n\r!]{2,}/g, '!')
      .replace(/["“”'`\n\r]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .split(' ')
      .filter(Boolean)
      .slice(0, 4);
    const safePopup = cleanedWords.join(' ').slice(0, 28).trim();
    if (safePopup && !text.toLowerCase().includes(safePopup.toLowerCase())) {
      mandatoryGuards.push(
        `Render ONE clean static flat sans-serif text "${safePopup}" spelled exactly letter-by-letter; zero extra badges, bubbles, or icons.`
      );
    }
  }

  if (target === 'kling') {
    text = text
      .replace(/Follow the exact reference image(?:s)? as ground truth\.?/gi, 'Match reference image exactly.')
      .replace(/Direct seamless continuation from final frame of Clip/gi, 'Continue from last frame of Clip')
      .replace(/realistic 9:16 vertical raw smartphone camera 30fps/gi, '9:16 raw phone video 30fps')
      .replace(/\s*\|\s*/g, '. ')
      .replace(/\.{2,}/g, '.');
  } else if (target === 'runway') {
    text = text
      .replace(/Follow the exact reference image(?:s)? as ground truth\.?/gi, 'Match reference exactly.')
      .replace(/Direct seamless continuation from final frame of Clip/gi, 'Continue Clip')
      .replace(/realistic 9:16 vertical raw smartphone camera 30fps/gi, '9:16 handheld phone')
      .replace(/Consistency Lock:\s*/gi, 'Product: ')
      .replace(/Talent Lock:\s*/gi, 'Subject: ')
      .replace(/Environment & Camera Lock:\s*/gi, 'Scene: ')
      .replace(/\s*\|\s*/g, '. ')
      .replace(/\.{2,}/g, '.');
  }

  const sep = target === 'google_flow' ? ' | ' : ' ';
  const guardTail = mandatoryGuards.length > 0 ? `${sep}${mandatoryGuards.join(sep)}` : '';
  const bodyBudget = Math.max(240, maxChars - guardTail.length);

  if (text.length > bodyBudget) {
    // Trim body only, preserving mandatory anti-typo / small-label guards at the end
    const slice = text.slice(0, Math.max(0, bodyBudget - 3));
    const lastBreak = Math.max(slice.lastIndexOf(' | '), slice.lastIndexOf('. '));
    text = (lastBreak > bodyBudget * 0.6 ? slice.slice(0, lastBreak) : slice).trim();
    if (!/[.!?]$/.test(text) && target !== 'google_flow') text += '.';
  }

  return `${text.trim()}${guardTail}`.trim();
}

