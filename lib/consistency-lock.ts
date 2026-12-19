import type { VisualContinuityBible } from '../types';

export interface ConsistencyLockInput {
  productName?: string;
  brandName?: string;
  persona?: string;
  visualBible?: Partial<VisualContinuityBible> | null;
  productMotif?: string;
  packagingColors?: string;
  productShapeMaterial?: string;
  exactLabelText?: string;
  talentAppearance?: string;
  talentOutfit?: string;
  roomLocation?: string;
  environmentLighting?: string;
  isHandsOnly?: boolean;
}

export const ANTI_TYPO_NEGATIVE_TOKENS =
  'no typos, no misspelled words, no garbled text, no gibberish letters, no morphing text, no flickering captions, no floating infographic bubbles, no duplicate callout badges, no fake measurement numbers, no extra sticker graphics';

export const CONSISTENCY_LOCK_NEGATIVE_TOKENS =
  `no altered product design, no motif drift, no extra hearts or added patterns, no shifted or resized motif, no changed color brightness or hue, no melted product, no merged hands and product, no changed face or age or skin tone, no changed hair or hijab or outfit, no extra fingers, no deformed hands, no AI phone screen, no marketplace app UI, no fake buttons or icons, no new text or price tags or logos, ${ANTI_TYPO_NEGATIVE_TOKENS}, no extra people or objects, no cartoon or CGI plastic skin, no studio over-lighting, no watermark`;

export function appendAntiTypoNegativeTokens(rawNeg?: string, capcutSeparate = true): string {
  const base = (rawNeg || CONSISTENCY_LOCK_NEGATIVE_TOKENS).trim();
  const additions = capcutSeparate
    ? `${ANTI_TYPO_NEGATIVE_TOKENS}, no on-screen text overlay, no subtitles`
    : ANTI_TYPO_NEGATIVE_TOKENS;
  const lower = base.toLowerCase();
  const missing = additions
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t && !lower.includes(t.toLowerCase()));
  return missing.length > 0 ? `${base.replace(/[,\s]+$/, '')}, ${missing.join(', ')}` : base;
}

export const CONSISTENCY_LOCK_PROMPT_RULES_EN = `
=== MANDATORY MULTI-CLIP CONSISTENCY LOCK (ABSOLUTE GROUND TRUTH FROM REFERENCE IMAGE) ===
Treat the attached reference image(s) as the absolute ground truth. All clips depict the EXACT same physical product, exact same person, and exact same room—never a "similar" variant.
1. PRODUCT LOCK: Keep exact silhouette, relative scale, exact hue/brightness, fabric/material texture, stitching, collar, sleeves, buttons, logo, and motif exactly matching the reference image. Keep the exact primary motif and its exact size/position without adding, removing, moving, or morphing any graphic/motif elements. If fine detail is occluded, hold the last correct state—never invent new detail.
2. TALENT LOCK: Keep the exact same creator face (eyes, nose, lips, skin tone, age, body shape, hair/hijab, makeup, baseline expression) and exact same outfit across every clip. Hands must have 5 anatomically normal fingers, realistic proportions, solid non-clipping grip, slow simple motion.
3. ENVIRONMENT & CAMERA LOCK: Keep the exact same room, furniture, wall color, background props, and single natural indoor lighting across all clips without sudden color/exposure shifts. Vertical 9:16 realistic handheld smartphone camera, eye-level, slow steady movement, NO extreme camera angle jumps.
4. ONE SIMPLE ACTION PER CLIP & INTER-CLIP CONTINUITY: Each clip must contain ONLY ONE simple action and ONE gentle camera movement. Each clip is a direct continuation of the previous clip's final frame (same pose, hand placement, product orientation, room, lighting). Never reset/restart the scene with a new version of the product/talent. Never cut to a macro/close-up that alters the product design; move the camera closer smoothly from the prior position instead.
5. STRICT PROHIBITIONS: NO product design changes, NO face changes, NO new text/labels/logos/prices, NO typos/misspelled/garbled/morphing text, NO floating infographic bubbles or duplicate callout badges or fake measurement numbers, NO smartphone screens/marketplace apps/buttons/icons/AI UI overlays rendered inside the video, NO extra people/hands/objects/motifs, NO extra fingers/deformed hands/melting objects/merged textures, NO cartoon/CGI/plastic over-smoothed skin/studio over-lighting, NO watermark.
`.trim();

export function resolveConsistencyLockValues(input: ConsistencyLockInput) {
  const vb = input.visualBible || {};
  const prod = (input.productName || 'produk pada gambar referensi').trim();

  const productMotif =
    (input.productMotif || vb.productMotif || '').trim() ||
    `motif & detail grafis asli ${prod} persis seperti gambar referensi (posisi, ukuran, bentuk, dan elemen tetap sama tanpa tambahan motif baru)`;

  const exactColor =
    (input.packagingColors || vb.packagingColors || '').trim() ||
    `warna asli ${prod} persis sesuai gambar referensi (tidak lebih terang, tidak lebih gelap, dan tidak berubah warna)`;

  const productShape =
    (input.productShapeMaterial || vb.productShapeMaterial || '').trim() ||
    `bentuk, ukuran relatif, bahan, tekstur, jahitan, kerah, lengan, kancing, dan detail ${prod} persis seperti gambar referensi`;

  const exactLabel =
    (input.exactLabelText || vb.exactLabelText || '').trim() ||
    (input.brandName ? `${input.brandName} ${prod}`.trim() : prod);

  const talentOutfit =
    (input.talentOutfit || vb.talentOutfit || '').trim() ||
    (input.isHandsOnly
      ? 'hanya tangan rapi dengan lengan pakaian yang sama persis seperti referensi di semua klip'
      : `outfit talent yang sama persis seperti referensi di semua klip (${input.persona || 'kreator UGC natural'})`);

  const talentAppearance =
    (input.talentAppearance || vb.talentAppearance || '').trim() ||
    (input.isHandsOnly
      ? 'Faceless — hanya tangan normal 5 jari proporsional, tanpa wajah'
      : `wajah, bentuk mata, hidung, bibir, warna kulit, usia, bentuk tubuh, rambut/hijab, makeup, dan ekspresi dasar ${input.persona || 'talent'} sama persis seperti gambar referensi`);

  const roomLocation =
    (input.roomLocation || vb.roomLocation || '').trim() ||
    'ruangan yang sama persis dengan latar, furnitur, warna dinding, posisi benda, dan pencahayaan natural konsisten antar-klip';

  const environmentLighting =
    (input.environmentLighting || vb.environmentLighting || '').trim() ||
    'pencahayaan natural konsisten seperti kamera HP asli, tanpa perubahan warna atau eksposur mendadak';

  return {
    productName: prod,
    productMotif,
    exactColor,
    productShape,
    exactLabel,
    talentOutfit,
    talentAppearance,
    roomLocation,
    environmentLighting,
  };
}

export function buildConsistencyLockBlock(input: ConsistencyLockInput): string {
  const v = resolveConsistencyLockValues(input);

  return `CONSISTENCY LOCK — WAJIB DIPATUHI DI SEMUA KLIP

Gunakan gambar referensi sebagai sumber kebenaran mutlak. Ini adalah produk dan talent yang sama persis di seluruh video, bukan produk atau orang yang mirip.

KUNCI PRODUK:
- Pertahankan bentuk, ukuran relatif, warna, bahan, tekstur, motif, logo, tulisan, label, jahitan, kerah, lengan, kancing, dan semua detail produk (${v.productShape}; label/tulisan: "${v.exactLabel}") persis seperti gambar referensi.
- Motif utama harus tetap sama: ${v.productMotif}.
- Posisi dan ukuran motif tidak boleh berubah.
- Warna produk harus tetap ${v.exactColor}, tidak boleh menjadi lebih terang, lebih gelap, atau berubah warna.
- Jangan menambah, menghapus, memindahkan, atau mengganti motif, logo, label, dan aksesori produk.
- Produk tidak boleh berubah bentuk, meleleh, menyatu dengan tangan, atau berganti menjadi varian lain.
- Jika detail produk tidak terlihat jelas, pertahankan bentuk terakhir yang benar; jangan mengarang detail baru.

KUNCI TALENT:
- Talent adalah orang yang sama persis seperti gambar referensi di semua klip (${v.talentAppearance}).
- Pertahankan wajah, bentuk mata, hidung, bibir, warna kulit, usia, bentuk tubuh, rambut/hijab, makeup, dan ekspresi dasar.
- Outfit talent tetap sama: ${v.talentOutfit}.
- Jangan mengganti wajah, usia, warna kulit, gaya rambut/hijab, bentuk tubuh, atau outfit.
- Tangan harus memiliki lima jari normal, proporsi realistis, dan tidak menyatu dengan produk.
- Gerakan tangan sederhana, lambat, dan hanya satu aksi utama dalam satu klip.

KUNCI LINGKUNGAN DAN KAMERA:
- Lokasi tetap sama: ${v.roomLocation}.
- Latar, furnitur, pencahayaan (${v.environmentLighting}), warna dinding, dan posisi benda tidak berubah antar-klip.
- Kamera vertikal 9:16, realistis seperti kamera HP, eye-level, gerakan stabil dan perlahan.
- Pencahayaan natural konsisten, tanpa perubahan warna mendadak.
- Jangan mengubah sudut kamera secara ekstrem.
- Satu klip hanya berisi satu aksi sederhana dan satu perpindahan kamera.

KONTINUITAS ANTAR-KLIP:
- Klip ini adalah kelanjutan langsung dari klip sebelumnya.
- Posisi talent, produk, tangan, latar, dan pencahayaan harus melanjutkan frame terakhir klip sebelumnya.
- Jangan memulai ulang adegan dengan produk atau talent versi baru.
- Jangan melakukan cut ke close-up yang mengubah desain produk.
- Bila perlu close-up, kamera bergerak mendekat perlahan dari posisi sebelumnya tanpa mengganti objek.

LARANGAN:
- Jangan mengubah desain produk.
- Jangan mengubah wajah talent.
- Jangan membuat teks, label, logo, harga, atau tulisan baru.
- Jangan menampilkan layar HP, aplikasi marketplace, tombol, ikon, atau UI buatan AI.
- Jangan menambah orang, tangan, produk, motif, atau benda baru.
- Jangan membuat jari tambahan, tangan cacat, wajah berubah, produk meleleh, motif bergerak sendiri, atau objek menyatu.
- Jangan memakai efek kartun, CGI, kulit plastik, wajah terlalu halus, atau pencahayaan studio berlebihan.

HASIL AKHIR:
Video UGC vertikal realistis seperti direkam dengan kamera HP asli, produk dan talent konsisten dari awal sampai akhir, gerakan natural, detail produk tajam, warna akurat, tanpa watermark.`;
}

export function buildClipConsistencyPromptSnippet(
  input: ConsistencyLockInput,
  sceneIndex: number,
  totalScenes: number,
  options?: {
    compact?: boolean;
    capcutSeparateOverlay?: boolean;
    smallLabelLock?: boolean;
  }
): string {
  const v = resolveConsistencyLockValues(input);
  const compact = options?.compact ?? false;
  const capcutSeparate = options?.capcutSeparateOverlay !== false;
  const smallLabelLock = options?.smallLabelLock ?? false;

  const continuityClause =
    sceneIndex <= 0
      ? compact
        ? 'Opening frame matches ref image; eye-level 9:16 handheld, 1 slow action'
        : 'Opening clip anchored to reference image ground truth; camera starts eye-level steady 9:16 handheld smartphone with one simple slow action and one gentle camera move'
      : compact
      ? `Continues Clip ${sceneIndex} (${sceneIndex + 1}/${Math.max(sceneIndex + 1, totalScenes)}) last frame; same pose, grip, product, room & light`
      : `Direct seamless continuation from final frame of Clip ${sceneIndex} (clip ${sceneIndex + 1}/${Math.max(
          sceneIndex + 1,
          totalScenes
        )}): maintain exact last pose, hand placement, product orientation, room, and lighting; smooth gradual camera move without resetting scene or swapping product/talent`;

  const overlayRule = capcutSeparate
    ? compact
      ? 'NO on-screen text/badges/infographics/UI (captions added in CapCut)'
      : 'Zero AI-generated overlay text, captions, stickers, callout badges, floating infographic bubbles, or UI (all popup text is added separately in CapCut); zero invented labels/logos/prices/typos, zero watermark'
    : 'Render only ONE short static flat sans-serif phrase (max 3-4 words, exact spelling, zero emojis); zero extra badges/infographics/invented labels/logos/prices, zero watermark';

  const labelStability = smallLabelLock
    ? 'SMALL-LABEL LOCK: keep product upright, centered, stationary or minimal movement facing lens directly; no rapid rotation/tilt/pan over text to prevent label morphing'
    : '';

  if (compact) {
    return [
      `Lock Product: ${v.productShape}; color ${v.exactColor}; motif ${v.productMotif}; label "${v.exactLabel}"`,
      `Lock Talent: ${v.talentAppearance}; outfit ${v.talentOutfit}; 5 natural fingers`,
      `Lock Set: ${v.roomLocation}; ${v.environmentLighting}; 9:16 phone camera 30fps`,
      continuityClause,
      labelStability,
      overlayRule,
    ]
      .filter(Boolean)
      .join(' | ');
  }

  return [
    `Consistency Lock: exact product (${v.productShape}; primary motif locked: ${v.productMotif}; exact color locked: ${v.exactColor}; exact label "${v.exactLabel}")`,
    `Talent Lock: ${v.talentAppearance}; outfit locked: ${v.talentOutfit}; 5 normal fingers without merging`,
    `Environment & Camera Lock: ${v.roomLocation}; ${v.environmentLighting}; realistic 9:16 vertical raw smartphone camera 30fps, eye-level steady slow movement, 1 simple action + 1 gentle camera move`,
    continuityClause,
    labelStability,
    overlayRule,
    'Zero cartoon/CGI/plastic skin, zero smartphone screen/marketplace app UI/buttons/icons',
  ]
    .filter(Boolean)
    .join(' | ');
}

export function formatPromptWithConsistencyLock(
  clipPrompt: string,
  input: ConsistencyLockInput,
  negativePrompt?: string,
  includeFullLockHeader = true
): string {
  const cleanPrompt = (clipPrompt || '').trim();
  const cleanNeg = (negativePrompt || CONSISTENCY_LOCK_NEGATIVE_TOKENS).trim();
  const body = cleanNeg ? `${cleanPrompt}\nNegative Prompt: ${cleanNeg}` : cleanPrompt;
  if (!includeFullLockHeader) return body;
  return `${buildConsistencyLockBlock(input)}\n\n=== PROMPT KLIP SPESIFIK ===\n${body}`;
}
