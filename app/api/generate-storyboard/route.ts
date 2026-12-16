import { NextRequest, NextResponse } from 'next/server';
import { ThinkingLevel, Type } from '@google/genai';
import type { CreativeDirection, ReferenceRole, VisualContinuityBible } from '@/types';
import {
  generateWithFallbackDetailed,
  parseSafeJson,
  formatShortCaption,
  generateRichFallback,
  pickDynamicHookArchetype,
  sanitizeClicheSceneOne,
  getVoiceToneDirective,
  ensureVariedStoryboardScenes,
  buildNicheHashtags,
  fitCaptionWithHashtags,
  POPULAR_SHOPEE_HASHTAGS,
  POPULAR_UNIVERSAL_HASHTAGS,
  REFERENCE_ROLE_OPTIONS,
  getReferenceRoleLabel,
  selectSceneReferenceIndexes,
  formatReferenceTagsForScene,
  resolveAdaptiveCreativeMetrics,
  getGeminiQuotaSummary,
} from '@/lib/gemini-ugc';
import {
  buildConsistencyLockBlock,
  buildClipConsistencyPromptSnippet,
  CONSISTENCY_LOCK_NEGATIVE_TOKENS,
  CONSISTENCY_LOCK_PROMPT_RULES_EN,
} from '@/lib/consistency-lock';

async function handleGenerateStoryboardRequest(body: any) {
  try {
    const {
      category = 'Auto (AI Tentukan)',
      productName = 'Produk Unggulan',
      brandName = '',
      referenceImage: rawReferenceImage = '',
      referenceImages: rawReferenceImages = [],
      referenceRoles: rawReferenceRoles = [],
      referenceImageCount = 0,
      exactLabelText: inputExactLabelText = '',
      packagingColors: inputPackagingColors = '',
      productShapeMaterial: inputProductShapeMaterial = '',
      productMotif: inputProductMotif = '',
      talentOutfit: inputTalentOutfit = '',
      roomLocation: inputRoomLocation = '',
      _imagesStrippedInTransport = false,
      productDescription = '',
      targetAudience = '',
      keySellingPoints = '',
      videoGoal = 'Auto (AI Tentukan)',
      creativeBrief = '',
      autoCreativeMode = true,
      persona = 'Auto / Sesuai Produk',
      tone = 'Santai, Mengalir & Natural (Teman Curhat)',
      cameraAngleStyle = 'Dinamis & Multi-Angle (Viral Fast-Cut)',
      preferredCameraAngles = [],
      targetDuration = 0,
      targetSceneCount = 0,
      language = 'id',
      physicsConsistencyCheck = true,
      consistencyLockEnabled = false,
    } = body || {};
    const enforcePhysicsCheck = physicsConsistencyCheck !== false;
    const enforceConsistencyLock = consistencyLockEnabled === true;
    const isAdaptiveMode = autoCreativeMode !== false;

    const allReferenceImages: string[] = Array.isArray(rawReferenceImages) && rawReferenceImages.length > 0
      ? rawReferenceImages.filter(Boolean)
      : (rawReferenceImage ? [rawReferenceImage] : []);

    const validRoleSet = new Set<ReferenceRole>(REFERENCE_ROLE_OPTIONS.map((r) => r.value));
    const totalRefCount = Math.max(
      allReferenceImages.length,
      Number(referenceImageCount) || (rawReferenceImage ? 1 : 0)
    );
    const normalizedRoles: ReferenceRole[] = Array.from({ length: Math.max(1, totalRefCount) }, (_, idx) => {
      const candidate = Array.isArray(rawReferenceRoles) ? rawReferenceRoles[idx] : undefined;
      if (candidate && validRoleSet.has(candidate)) return candidate as ReferenceRole;
      return idx === 0 ? 'product' : 'detail';
    });

    console.info('[api/generate-storyboard] Payload reference check:', {
      productName,
      incomingRefsCount: allReferenceImages.length,
      totalRefCount,
      normalizedRoles,
      imagesStrippedInTransport: Boolean(_imagesStrippedInTransport),
      refKinds: allReferenceImages.map((img) =>
        typeof img === 'string'
          ? img.startsWith('data:image/')
            ? `data-url(${img.slice(0, 32)}..., len=${img.length})`
            : img.slice(0, 60)
          : typeof img
      ),
    });

    const referenceInventoryLines =
      totalRefCount > 0
        ? Array.from({ length: totalRefCount }, (_, idx) => {
            const roleMeta =
              REFERENCE_ROLE_OPTIONS.find((r) => r.value === normalizedRoles[idx]) || REFERENCE_ROLE_OPTIONS[0];
            return `  * Image #${idx + 1} -> Peran: ${roleMeta.label} (${roleMeta.promptHint})`;
          }).join('\n')
        : `  * Image #1 -> Peran: Produk Utama (Kemasan fisik ${productName})`;

    const referenceImage =
      typeof rawReferenceImage === 'string' && rawReferenceImage.startsWith('data:')
        ? `Gambar Referensi Produk ${productName} (${Math.max(1, totalRefCount)} foto referensi terlampir)`
        : (rawReferenceImage || (totalRefCount > 0 ? `${totalRefCount} Gambar Referensi Produk ${productName}` : ''));

    const rawPlatform = body?.targetPlatform || body?.platform || 'TikTok Shop';
    const platform = typeof rawPlatform === 'string' ? rawPlatform.trim() : 'TikTok Shop';
    const isShopee = platform.toLowerCase().includes('shopee');
    const isTikTok = platform.toLowerCase().includes('tiktok');

    const numericTargetDuration = Number(targetDuration) || 0;
    const numericTargetSceneCount = Number(targetSceneCount) || 0;

    const durationDirective =
      numericTargetDuration > 0
        ? `Target Durasi Total: ${numericTargetDuration} detik (total penjumlahan duration tiap adegan mendekati ${numericTargetDuration} detik).`
        : `Target Durasi Total: AUTO (BEBAS ADAPTIF — analisis kompleksitas produk, tujuan video "${videoGoal}", kategori, dan audiens untuk menentukan durasi total paling ideal antara 15 hingga 45 detik agar pesan efektif tanpa terasa terburu-buru atau bertele-tele).`;

    const sceneCountText =
      numericTargetSceneCount >= 2 && numericTargetSceneCount <= 9
        ? `WAJIB BUAT TEPAT ${numericTargetSceneCount} ADEGAN${numericTargetDuration > 0 ? ` (sesuaikan pacing dalam ${numericTargetDuration} detik)` : ''}.`
        : `Jumlah Adegan: AUTO (BEBAS ADAPTIF — tentukan sendiri jumlah adegan terbaik antara 3 sampai 8 adegan yang paling sesuai dengan storytelling arc dan ritme konten, jangan terpaku pola statis 5-6 adegan bila konsep menuntut lebih ringkas atau lebih kaya).`;

    const cameraInstructions =
      preferredCameraAngles && preferredCameraAngles.length > 0 && !isAdaptiveMode
        ? `ATURAN SUDUT KAMERA (CAMERA ANGLE):
Gaya Utama: "${cameraAngleStyle}".
Prioritaskan pilihan sudut kamera berikut di setiap adegan: ${preferredCameraAngles.join(', ')}. Jangan gunakan sudut yang sama beruntun.`
        : `ATURAN SUDUT KAMERA & KOMPOSISI ADAPTIF:
Preferensi Awal Gaya Kamera: "${cameraAngleStyle}".
${preferredCameraAngles && preferredCameraAngles.length > 0 ? `Referensi sudut kamera aktif: ${preferredCameraAngles.join(', ')}.` : ''}
${isAdaptiveMode ? 'Karena Mode Kreatif Adaptif aktif, kamu BEBAS memilih dan mengombinasikan variasi angle kamera & komposisi framing 9:16 paling kuat (misal POV, Macro Tekstur, OTS, Low-Angle Hero, Walk-and-Talk, Match-Cut, Top-Down Flat Lay, 0.5x Ultra-Wide) yang benar-benar cocok dengan produk & pesan tiap adegan.' : 'Variasikan sudut kamera yang hidup dan jangan berulang berturut-turut.'}`;

    const resolvedAudience = targetAudience?.trim()
      ? targetAudience.trim()
      : `AI Tentukan Otomatis (analisis audiens paling potensial untuk "${productName}" di ${platform})`;

    const productBrief = `DATA INPUT PENGGUNA & PRODUK:
- Nama Produk: "${productName}" ${brandName ? `(Brand: "${brandName}")` : ''}
- Deskripsi Produk: "${productDescription || 'Analisis langsung dari nama produk & foto referensi terlampir'}"
- Keunggulan Utama / USP: "${keySellingPoints || 'Identifikasi value utama paling relevan dari produk & foto referensi'}"
- Tujuan Video (Video Goal): "${videoGoal}"
- Brief / Arahan Kreatif Tambahan Pengguna: "${creativeBrief || '-'}"
- Kategori Awal: "${category}"
- Target Audiens: "${resolvedAudience}"
- Referensi Gambar Produk (Google Flow Reference Image): "${referenceImage || `Visual kemasan dan fisik asli produk ${productName}`}"`;

    const isHandsOnly =
      (cameraAngleStyle && (cameraAngleStyle.toLowerCase().includes('hand') || cameraAngleStyle.toLowerCase().includes('tangan'))) ||
      (persona && persona.toLowerCase().includes('tangan')) ||
      (creativeBrief && /faceless|tanpa wajah|tanpa muka|hanya tangan|hands[- ]?only/i.test(creativeBrief)) ||
      (preferredCameraAngles && preferredCameraAngles.some((a: string) => a.toLowerCase().includes('tangan') || a.toLowerCase().includes('hand')));

    const chosenHookArchetype = pickDynamicHookArchetype(category, productName);

    const creativeAutonomyDirective = `
=== OTAK KREATIF ADAPTIF AI (ANTI-TEMPLATE STATIS) ===
- JANGAN terpaku pada satu template kaku atau struktur iklan klise. Perlakukan input pengguna di atas sebagai brief strategis dari klien.
- LANGKAH WAJIB PERTAMA: Analisis kebutuhan konten secara menyeluruh (kategori produk, tingkat awareness audiens, tujuan video "${videoGoal}", konteks platform "${platform}", brief khusus "${creativeBrief || 'tidak ada'}", serta bukti visual dari foto referensi).
- Tuangkan keputusan kreatifmu ke object \`creativeDirection\` terlebih dahulu: tentukan konsep visual paling menjual, alur storytelling organik (misal: Visual Shock → Micro-Demo → Proof, atau Mini-Storytime → Empathy → Trust, atau Sensory ASMR → Detail Material → CTA), gaya visual & lighting, strategi pacing, strategi CTA yang terasa alami (bukan tempelan paksa), serta alasan rasional (\`rationale\`) kenapa jumlah adegan & total durasi tersebut dipilih.
- Setiap adegan WAJIB memiliki \`compositionFraming\` yang jelas (pengaturan tata letak subjek 9:16, depth of field, ruang aman teks/UI TikTok/Shopee/Reels di sepertiga atas/bawah, dan titik fokus mata penonton).`;

    const rdHookInstruction = `
=== RISET HOOK ADEGAN 1 — NATURAL, KONTEKSTUAL & ANTI-KLISE ===
- Referensi Psikologi Hook (bisa diadaptasi bebas sesuai konsep terbaik): "${chosenHookArchetype.name}" (${chosenHookArchetype.psychology}).
- LARANGAN MUTLAK: DILARANG KERAS memulai Adegan 1 dengan kalimat klise "Stop scrolling!", "Jangan skip dulu!", "Tunggu dulu jangan di-scroll!", gesture tangan menyetop layar, atau format listicle usang "3 alasan kenapa/wajib punya...".
- Masuklah secara organik ke momen nyata, detail sensorik, konflik spesifik audiens, atau rasa penasaran tajam yang relevan dengan "${productName}" dan tujuan "${videoGoal}".`;

    const handsOnlyInstruction = isHandsOnly
      ? `\nATURAN MUTLAK KAMERA HANYA TANGAN SAJA (FACELESS UGC - 100% TANPA WAJAH):
- Kamera HANYA merekam gerakan tangan dan interaksi produk (unboxing, membuka segel, memegang kemasan, mengoleskan tekstur/swatch, menunjuk keranjang / link checkout di bawah).
- DILARANG KERAS memunculkan wajah, ekspresi muka, tatapan mata, atau kepala talent di dalam deskripsi adegan visualAction!
- Semua visualAction WAJIB berpusat pada gerakan tangan yang ergonomis dan alami.`
      : '';

    const platformCtaRule = `\n=== ATURAN CTA CHECKOUT UNIVERSAL (${platform}) ===
- Target Platform: ${platform}.
- Gunakan CTA checkout universal yang natural dan fleksibel untuk lintas platform: misalnya "Klik keranjang di bawah", "Cek keranjang / link sekarang", "Amankan promonya di keranjang", atau ajakan simpan/share sesuai tujuan "${videoGoal}".
- Tidak harus menyebut warna keranjang tertentu (seperti keranjang oren atau keranjang kuning) agar konten tetap universal untuk berbagai platform, kecuali pengguna memintanya secara eksplisit di brief.`;

    const tiktokUgcStyleDirective = !enforceConsistencyLock
      ? `\n=== GAYA KONTEN UTAMA: 9:16 TIKTOK UGC STYLE (VIRAL FYP CREATOR) ===
- Format utama adalah **UGC TikTok Style**: gaya kreator vertikal 9:16 yang ekspresif, spontan, otentik seperti direkam langsung dengan kamera HP (raw handheld TikTok creator vibe), pacing lincah (fast-cut / dynamic multi-angle), dan dialog Indonesia yang relatable.
- Tonjolkan elemen khas TikTok UGC: hook visual & VO 2-3 detik pertama yang langsung memancing rasa penasaran, perpindahan sudut kamera yang hidup (POV handheld, 0.5x Ultra-Wide, Macro tekstur/detail, OTS, Selfie Curhat), teks pop-up punchy (\`popupText\`) di layar, dan CTA keranjang di bawah yang natural.
- WAJIB sertakan frasa **"9:16 TikTok UGC style"** dan **"On-Screen Pop-up Text Overlay: \\"<isi popupText>\\""** pada setiap \`googleFlowPrompt\`, sambil tetap menjaga kesesuaian bentuk fisik, warna, motif, dan label produk dengan gambar referensi (Visual Lock).`
      : '';

    const physicalLawsAndLightingMandate = enforcePhysicsCheck
      ? `
=== PHYSICS CONSISTENCY CHECK MODULE (ANTI-FLOATY MOTION & AUTHENTIC PHYSICS) ===
Semua visualAction dan googleFlowPrompt WAJIB mematuhi hukum fisika nyata agar hasil render AI video terlihat seperti rekaman kamera HP asli (anti-deteksi AI):
1. REALISTIC MASS INERTIA: Produk "${productName}" memiliki bobot, inersia, dan gravitasi nyata (tidak melayang/zero-G).
2. BIOMECHANICAL CONSTRAINT ADHERENCE: Tangan & 5 jari anatomis wajar, genggaman kokoh dengan solid contact tanpa clipping atau morphing.
3. SINGLE-SOURCE NATURAL LIGHTING & 30FPS SMARTPHONE REALISM: Pencahayaan ruangan searah tunggal konsisten (window/softbox light dengan bayangan jatuh serasi), tekstur kulit & kain alami (visible skin pores, zero porcelain airbrush glow, 9:16 TikTok UGC style raw smartphone 24mm 30fps). Wadah/blender/botol tertutup rapat saat beroperasi.
4. Sertakan frasa eksplisit "realistic mass inertia" dan "biomechanical constraint adherence" pada setiap googleFlowPrompt.`
      : `
=== PANDUAN VISUAL STANDAR ===
Jaga agar setiap visualAction dan googleFlowPrompt tetap konsisten dengan pencahayaan tunggal natural, komposisi rapi, 9:16 TikTok UGC style, dan referensi gambar produk 9:16 30fps.`;

    const consistencyLockBlockText = enforceConsistencyLock
      ? `\n${buildConsistencyLockBlock({
          productName,
          brandName,
          persona,
          productMotif: inputProductMotif,
          packagingColors: inputPackagingColors,
          productShapeMaterial: inputProductShapeMaterial,
          exactLabelText: inputExactLabelText,
          talentOutfit: inputTalentOutfit,
          roomLocation: inputRoomLocation,
          isHandsOnly,
        })}\n\n${CONSISTENCY_LOCK_PROMPT_RULES_EN}\n`
      : '';

    const googleFlowReferenceInstruction = `
=== INSPEKSI FORENSIK GAMBAR REFERENSI & KEPATUHAN VISUAL CONTINUITY BIBLE (WAJIB 100% IDENTIK) ===
Format WAJIB kompatibel dengan pipeline AI Video Generator (Google Flow / Veo / Kling / Runway).
Jumlah Gambar Referensi Terlampir: ${Math.max(1, totalRefCount)} gambar.
Peta Peran Masing-Masing Referensi (WAJIB DIPATUHI):
${referenceInventoryLines}
${inputExactLabelText || inputPackagingColors || inputProductShapeMaterial || inputProductMotif || inputTalentOutfit || inputRoomLocation ? `\nDATA VISUAL TERKUNCI DARI PENGGUNA/SCAN:\n- Label/Teks Persis: ${inputExactLabelText || '-'}\n- Warna & Aksen Persis: ${inputPackagingColors || '-'}\n- Bentuk, Material & Detail (jahitan/kerah/lengan/kancing/tombol): ${inputProductShapeMaterial || '-'}\n- Motif Utama Terkunci: ${inputProductMotif || '-'}\n- Outfit Talent Terkunci: ${inputTalentOutfit || '-'}\n- Lokasi Ruangan Terkunci: ${inputRoomLocation || '-'}` : ''}

ATURAN FORENSIK KONTINUITAS VISUAL (ANTI-BERUBAH BENTUK/WARNA/MOTIF):
1. SEBELUM menyusun adegan, amati setiap piksel foto referensi terlampir secara teliti sebagai SUMBER KEBENARAN MUTLAK:
   - Identifikasi BENTUK SILUET, UKURAN RELATIF, BAHAN, TEKSTUR, JAHITAN, KERAH, LENGAN, KANCING, TOMBOL, LAYAR, dan KONSTRUKSI PERSIS.
   - Identifikasi MOTIF UTAMA & POSISI/UKURANNYA PERSIS (misal kelinci putih bermata tertutup, pipi pink, kaki kuning, tanpa tambahan motif hati/pola baru). DILARANG menambah, menghapus, memindahkan, atau mengganti motif, logo, atau label produk.
   - Identifikasi PALET WARNA PERSIS (warna tidak boleh lebih terang, lebih gelap, atau berubah).
   - Larangan lintas-kategori: gunakan istilah aksi yang sesuai wujud asli produk.
2. Tuangkan hasil inspeksi piksel tersebut ke \`visualBible\` (\`packagingColors\`, \`exactLabelText\`, \`productShapeMaterial\`, \`productMotif\`, \`talentAppearance\`, \`talentOutfit\`, \`roomLocation\`, \`environmentLighting\`, \`negativePromptGlobal\`) secara detail.
3. WAJIB sebutkan ciri fisik persis dari foto referensi tersebut di SETIAP \`visualAction\` (bahasa Indonesia) DAN di SETIAP \`googleFlowPrompt\` (bahasa Inggris). Satu klip HANYA berisi SATU aksi sederhana yang lambat/natural dan SATU perpindahan kamera perlahan!
4. Petakan \`referencedImageIndexes\` (1-based) per adegan sesuai perannya (bukan acak).
5. Isi \`transitionBridge\` (Start Pose -> End Pose) yang menyatakan bahwa klip ini adalah kelanjutan langsung frame terakhir klip sebelumnya tanpa memulai ulang adegan atau melakukan cut ke close-up yang mengubah desain produk.
6. Format \`googleFlowPrompt\` wajib diawali tag \`[Image X (Peran): ${productName}]\`, menyertakan deskripsi fisik identik foto referensi, \`compositionFraming\`, realisme kamera HP vertikal 9:16 30fps eye-level, serta kepatuhan penuh pada Consistency Lock. ${enforceConsistencyLock ? 'LARANGAN KERAS di googleFlowPrompt: JANGAN menyuruh AI video merender teks overlay/stiker/harga/tulisan baru, JANGAN menampilkan layar HP, aplikasi marketplace, tombol, atau UI buatan AI di dalam video! (Field `popupText` tetap diisi untuk catatan editing CapCut/storyboard terpisah, namun DILARANG masuk ke `googleFlowPrompt`).' : ''}
7. Isi \`negativePrompt\` spesifik adegan dalam bahasa Inggris termasuk larangan perubahan desain/motif/warna, wajah/outfit, jari berlebih, layar HP/UI marketplace buatan AI, teks baru, CGI/kartun/kulit plastik, dan watermark.
8. Bebas 100% dari typo pada semua teks Indonesia maupun Inggris.`;

    const prompt = `Kamu adalah Executive Creative Director & Senior UGC Strategist terbaik di Indonesia.
Tugasmu adalah merancang konsep storyboard video UGC yang ADAPTIF, CERDAS, KREATIF, REALISTIS, dan SIAP PRODUKSI berdasarkan konteks nyata brief di bawah ini—TANPA mengandalkan template kaku.

${productBrief}
${consistencyLockBlockText}
${creativeAutonomyDirective}
${rdHookInstruction}
${tiktokUgcStyleDirective}
${physicalLawsAndLightingMandate}
${googleFlowReferenceInstruction}
${handsOnlyInstruction}
${platformCtaRule}

Preferensi Persona Talent: "${persona}" (adaptasikan persona, diksi, dan penampilan jika diset Auto atau perlu penyesuaian dengan produk & audiens)
Preferensi Tone of Voice: "${tone}" — ${getVoiceToneDirective(tone)}
${cameraInstructions}
${durationDirective}
${sceneCountText}
Platform Target: ${platform}
Bahasa Output Dialog/Teks Layar: ${language === 'id' ? 'Bahasa Indonesia natural kreator UGC (bebas typo, anti-kaku)' : 'English natural UGC creator style (zero typos)'}

Checklist Kualitas Akhir:
1. Analisis konteks terlebih dahulu ke field \`creativeDirection\`, lalu wujudkan strategi tersebut secara konsisten ke tiap adegan.
2. Pastikan \`recommendedDuration\` dan \`recommendedSceneCount\` pada \`creativeDirection\` selaras dengan penjumlahan \`duration\` seluruh adegan.
3. Setiap adegan memiliki \`cameraAngle\` dan \`compositionFraming\` yang bervariasi & sinematis vertikal 9:16 (tidak monoton).
4. Dialog VO (\`dialogVO\`), Pop-up Text (\`popupText\`), Sound Effect (\`soundEffect\`), dan Mood (\`notesMood\`) harus kaya variasi, organik mengikuti alur storytelling, bebas kalimat template seperti "KEUNGGULAN:" / "SOLUSI:", dan bebas typo.
5. Auto Caption (\`caption\`) termasuk hashtag relevan (${isShopee ? `${POPULAR_SHOPEE_HASHTAGS.slice(0, 4).join(' ')} #ShopeeVideo` : '#TikTokShop #fyp #gaknyeselbeliini'}) WAJIB maksimal 150 karakter total!`;

    const config = {
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          title: {
            type: Type.STRING,
            description: 'Judul storyboard yang mencerminkan konsep visual kreatif & nama produk',
          },
          targetAudienceSummary: {
            type: Type.STRING,
            description: 'Ringkasan profil target audiens hasil analisis AI',
          },
          hookTip: {
            type: Type.STRING,
            description: 'Penjelasan strategi hook Adegan 1 dan alasan psikologisnya menahan retensi',
          },
          caption: {
            type: Type.STRING,
            description: 'Auto caption posting media sosial lengkap dengan hashtag viral. Total karakter WAJIB MAKSIMAL 150 KARAKTER.',
          },
          creativeDirection: {
            type: Type.OBJECT,
            description: 'Hasil analisis kebutuhan konten dan arahan kreatif adaptif AI sebelum menyusun adegan.',
            properties: {
              contentNeedsAnalysis: { type: Type.STRING },
              visualConcept: { type: Type.STRING },
              storytellingArc: { type: Type.STRING },
              pacingStrategy: { type: Type.STRING },
              visualStyle: { type: Type.STRING },
              ctaStrategy: { type: Type.STRING },
              recommendedDuration: { type: Type.INTEGER },
              recommendedSceneCount: { type: Type.INTEGER },
              rationale: { type: Type.STRING },
            },
            required: [
              'contentNeedsAnalysis',
              'visualConcept',
              'storytellingArc',
              'pacingStrategy',
              'visualStyle',
              'ctaStrategy',
              'recommendedDuration',
              'recommendedSceneCount',
              'rationale',
            ],
          },
          visualBible: {
            type: Type.OBJECT,
            description: 'Visual Continuity Bible pengunci konsistensi identitas produk, motif, warna, label, talent, outfit, ruangan & lighting.',
            properties: {
              packagingColors: { type: Type.STRING },
              exactLabelText: { type: Type.STRING },
              productShapeMaterial: { type: Type.STRING },
              productMotif: { type: Type.STRING },
              talentAppearance: { type: Type.STRING },
              talentOutfit: { type: Type.STRING },
              roomLocation: { type: Type.STRING },
              environmentLighting: { type: Type.STRING },
              negativePromptGlobal: { type: Type.STRING },
            },
            required: [
              'packagingColors',
              'exactLabelText',
              'productShapeMaterial',
              'productMotif',
              'talentAppearance',
              'talentOutfit',
              'roomLocation',
              'environmentLighting',
              'negativePromptGlobal',
            ],
          },
          scenes: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                cameraAngle: {
                  type: Type.STRING,
                  description: 'Sudut kamera spesifik per adegan (misal POV Handheld, Extreme Close-up Macro, Low Angle Hero, OTS, Selfie).',
                },
                compositionFraming: {
                  type: Type.STRING,
                  description: 'Komposisi visual & framing vertikal 9:16 (misal Rule of Thirds sepertiga atas, ruang aman pop-up/caption, depth of field).',
                },
                visualAction: {
                  type: Type.STRING,
                  description: 'Aksi fisik, ekspresi, dan interaksi objek yang realistis, konsisten dengan visualBible dan antar-adegan.',
                },
                popupText: {
                  type: Type.STRING,
                  description: 'Teks pop-up overlay di layar video (kapital singkat, kontekstual, bukan template generik).',
                },
                soundEffect: {
                  type: Type.STRING,
                  description: 'Efek suara / foley / transisi spesifik yang bervariasi antar adegan.',
                },
                dialogVO: {
                  type: Type.STRING,
                  description: 'Naskah dialog / Voice Over natural, persuasif, bebas klise "Stop scrolling" dan bebas typo.',
                },
                notesMood: {
                  type: Type.STRING,
                  description: 'Catatan mood, gaya animasi teks, pencahayaan tunggal, dan arahan akting.',
                },
                duration: {
                  type: Type.INTEGER,
                  description: 'Durasi adegan dalam detik (integer, misal 2, 3, 4, 5).',
                },
                referencedImageIndexes: {
                  type: Type.ARRAY,
                  items: { type: Type.INTEGER },
                  description: 'Array indeks 1-based gambar referensi yang dikunci untuk adegan ini.',
                },
                transitionBridge: {
                  type: Type.STRING,
                  description: 'Jembatan visual Start Pose -> End Pose agar transisi antar adegan menyambung mulus.',
                },
                negativePrompt: {
                  type: Type.STRING,
                  description: 'Negative prompt bahasa Inggris spesifik adegan untuk mencegah distorsi label, jari berlebih, clipping, atau morphing.',
                },
                googleFlowPrompt: {
                  type: Type.STRING,
                  description: 'Prompt video AI siap pakai (Google Flow / Veo / Kling / Runway) 9:16 30fps yang mengikuti referensi image & visualBible.',
                },
                imageReferenceNote: {
                  type: Type.STRING,
                  description: 'Catatan kepatuhan gambar referensi yang dipakai adegan ini.',
                },
              },
              required: [
                'cameraAngle',
                'compositionFraming',
                'visualAction',
                'popupText',
                'soundEffect',
                'dialogVO',
                'notesMood',
                'duration',
                'referencedImageIndexes',
                'transitionBridge',
                'negativePrompt',
                'googleFlowPrompt',
                'imageReferenceNote',
              ],
            },
          },
        },
        required: ['title', 'creativeDirection', 'visualBible', 'scenes'],
      },
    };

    const systemPrompt = enforceConsistencyLock
      ? enforcePhysicsCheck
        ? 'You are an adaptive, world-class Indonesian UGC Creative Director and AI Video Prompt Architect. Treat attached reference images as absolute ground truth for Consistency Lock across all clips: never alter product design/motif/color/labels, never alter talent face/hair/hijab/outfit, keep one identical room/lighting, only ONE simple slow action and ONE gentle eye-level 9:16 smartphone camera move per clip continuing directly from the previous clip final frame. NEVER generate smartphone screen UI, marketplace app buttons/icons, or AI overlay text inside googleFlowPrompt when Consistency Lock is active. Apply Physics Consistency Check (realistic mass inertia, biomechanical constraint adherence, solid 5-finger contact, raw smartphone 30fps). Never use "Stop scrolling", "Jangan skip dulu", or "3 alasan". Return strictly valid JSON matching the schema.'
        : 'You are an adaptive Indonesian UGC Creative Director and AI Video Prompt Architect. Treat attached reference images as absolute ground truth for Consistency Lock across all clips, enforce one simple action continuing from the previous clip, zero AI screen UI or invented text overlays in googleFlowPrompt, and return strictly valid JSON matching the schema.'
      : enforcePhysicsCheck
      ? 'You are an adaptive, world-class Indonesian TikTok UGC Creative Director and AI Video Prompt Architect. Design high-retention 9:16 TikTok UGC style storyboards with authentic Indonesian creator energy, dynamic multi-angle fast-cut pacing, punchy On-Screen Pop-up Text Overlays, and strict Visual Lock fidelity to attached product/talent reference images (exact shape, colorway, motif, label text). Apply Physics Consistency Check (realistic mass inertia, biomechanical constraint adherence, solid 5-finger contact, raw smartphone 9:16 TikTok UGC style 30fps). Never use "Stop scrolling", "Jangan skip dulu", or "3 alasan". Return strictly valid JSON matching the schema.'
      : 'You are an adaptive Indonesian TikTok UGC Creative Director and AI Video Prompt Architect. Design authentic 9:16 TikTok UGC style storyboards with energetic FYP pacing, multi-angle cuts, On-Screen Pop-up Text Overlays, and strict fidelity to attached product reference images. Return strictly valid JSON matching the schema.';

    const hasLockedVisualHints = Boolean(
      String(inputExactLabelText || '').trim() &&
        String(inputPackagingColors || '').trim() &&
        String(inputProductShapeMaterial || '').trim()
    );

    const aiResult = await generateWithFallbackDetailed(
      prompt,
      config,
      systemPrompt,
      28000,
      allReferenceImages,
      normalizedRoles,
      { modelTier: 'primary', maxReferenceImages: hasLockedVisualHints ? 2 : 4 }
    );

    const parsedData = parseSafeJson<any>(aiResult.text);
    if (parsedData && Array.isArray(parsedData.scenes) && parsedData.scenes.length > 0) {
      if (!parsedData.caption || typeof parsedData.caption !== 'string') {
        parsedData.caption = formatShortCaption(productName, category, keySellingPoints, platform, tone);
      } else if (parsedData.caption.length > 150) {
        const inlineTags = parsedData.caption.match(/#[a-zA-Z0-9_]+/g) || [];
        const bodyOnly = parsedData.caption.replace(/#[a-zA-Z0-9_]+/g, '').trim();
        const nicheTags = buildNicheHashtags(
          productName,
          category,
          keySellingPoints,
          platform,
          isShopee ? [...POPULAR_SHOPEE_HASHTAGS] : [...POPULAR_UNIVERSAL_HASHTAGS]
        );
        parsedData.caption = fitCaptionWithHashtags(
          bodyOnly,
          inlineTags.length > 0 ? inlineTags : nicheTags,
          150
        );
      }

      // Sanitize Scene 1 if the model slipped in "Stop scrolling" / "Jangan skip" / "3 alasan"
      const sanitizedScenes = sanitizeClicheSceneOne(
        parsedData.scenes,
        productName,
        keySellingPoints,
        category,
        isHandsOnly
      );

      const refTotal = Math.max(1, totalRefCount);
      const vbRaw = parsedData.visualBible || {};
      const visualBible: VisualContinuityBible = {
        packagingColors:
          typeof vbRaw.packagingColors === 'string' && vbRaw.packagingColors.trim()
            ? vbRaw.packagingColors.trim()
            : inputPackagingColors?.trim() || `Warna asli ${productName} persis sesuai foto referensi (tidak lebih terang, tidak lebih gelap, dan tidak berubah warna)`,
        exactLabelText:
          typeof vbRaw.exactLabelText === 'string' && vbRaw.exactLabelText.trim()
            ? vbRaw.exactLabelText.trim()
            : inputExactLabelText?.trim() || (brandName ? `${brandName} ${productName}` : productName),
        productShapeMaterial:
          typeof vbRaw.productShapeMaterial === 'string' && vbRaw.productShapeMaterial.trim()
            ? vbRaw.productShapeMaterial.trim()
            : inputProductShapeMaterial?.trim() || `Bentuk siluet fisik, bahan, jahitan, kerah, lengan, kancing, dan detail asli ${productName} persis sesuai foto referensi tanpa distorsi`,
        productMotif:
          typeof vbRaw.productMotif === 'string' && vbRaw.productMotif.trim()
            ? vbRaw.productMotif.trim()
            : inputProductMotif?.trim() || `Motif utama ${productName} tetap persis seperti foto referensi (posisi & ukuran tetap, tanpa menambah atau mengubah motif baru)`,
        talentAppearance:
          typeof vbRaw.talentAppearance === 'string' && vbRaw.talentAppearance.trim()
            ? vbRaw.talentAppearance.trim()
            : isHandsOnly
            ? 'Faceless (hanya tangan normal 5 jari proporsional, tanpa wajah)'
            : `Talent persona ${persona} adalah orang yang sama persis seperti gambar referensi (wajah, mata, hidung, bibir, kulit, usia, rambut/hijab, makeup, ekspresi dasar konsisten)`,
        talentOutfit:
          typeof vbRaw.talentOutfit === 'string' && vbRaw.talentOutfit.trim()
            ? vbRaw.talentOutfit.trim()
            : inputTalentOutfit?.trim() || (isHandsOnly
              ? 'Lengan outfit konsisten sama persis di semua klip'
              : `Outfit talent sama persis seperti referensi di seluruh klip`),
        roomLocation:
          typeof vbRaw.roomLocation === 'string' && vbRaw.roomLocation.trim()
            ? vbRaw.roomLocation.trim()
            : inputRoomLocation?.trim() || 'Ruangan yang sama persis antar-klip: latar, furnitur, warna dinding, dan posisi benda tidak berubah',
        environmentLighting:
          typeof vbRaw.environmentLighting === 'string' && vbRaw.environmentLighting.trim()
            ? vbRaw.environmentLighting.trim()
            : 'Single unified natural indoor smartphone lighting, consistent window ambient occlusion, no sudden color or brightness shifts',
        negativePromptGlobal:
          typeof vbRaw.negativePromptGlobal === 'string' && vbRaw.negativePromptGlobal.trim()
            ? `${vbRaw.negativePromptGlobal.trim()}, ${CONSISTENCY_LOCK_NEGATIVE_TOKENS}`
            : CONSISTENCY_LOCK_NEGATIVE_TOKENS,
      };
      parsedData.visualBible = visualBible;

      // Normalize scenes with compositionFraming, reference locks, transitionBridge, negativePrompt, googleFlowPrompt
      parsedData.scenes = sanitizedScenes.map((sc: any, idx: number) => {
        const angle = sc.cameraAngle || 'Medium Shot';
        const compositionFraming =
          typeof sc.compositionFraming === 'string' && sc.compositionFraming.trim()
            ? sc.compositionFraming.trim()
            : 'Vertical 9:16 Rule-of-Thirds — produk & subjek di area tengah aman dari overlay UI platform';
        const rawIndexes = Array.isArray(sc.referencedImageIndexes)
          ? sc.referencedImageIndexes
              .map((n: any) => Number(n))
              .filter((n: number, pos: number, arr: number[]) => Number.isInteger(n) && n >= 1 && n <= refTotal && arr.indexOf(n) === pos)
          : [];
        const referencedImageIndexes =
          rawIndexes.length > 0
            ? rawIndexes
            : selectSceneReferenceIndexes(angle, normalizedRoles, refTotal, idx, sanitizedScenes.length);
        const refTag = formatReferenceTagsForScene(referencedImageIndexes, normalizedRoles, productName);

        let popupText =
          sc.popupText && typeof sc.popupText === 'string' && sc.popupText.trim() && sc.popupText.trim() !== '-'
            ? sc.popupText.trim()
            : '';

        if (!popupText) {
          const overlayMatch = sc.googleFlowPrompt && typeof sc.googleFlowPrompt === 'string'
            ? sc.googleFlowPrompt.match(/On-Screen Pop-up Text Overlay:\s*["']?([^"'\-\}\]]+)["']?/i) ||
              sc.googleFlowPrompt.match(/Text Overlay:\s*["']?([^"'\-\}\]]+)["']?/i) ||
              sc.googleFlowPrompt.match(/popup text:\s*["']?([^"'\-\}\]]+)["']?/i)
            : null;
          if (overlayMatch && overlayMatch[1] && overlayMatch[1].trim()) {
            popupText = overlayMatch[1].trim();
          } else {
            popupText =
              idx === 0
                ? chosenHookArchetype.buildSceneOne({
                    productName,
                    usp: keySellingPoints,
                    category,
                    isHandsOnly,
                    tone,
                  }).popupText
                : idx === sanitizedScenes.length - 1
                ? 'KLIK KERANJANG DI BAWAH SEKARANG! 🛒👇'
                : '';
          }
        }

        const visual = sc.visualAction || 'Kreator memperlihatkan manfaat produk secara otentik.';
        const negativePrompt =
          typeof sc.negativePrompt === 'string' && sc.negativePrompt.trim()
            ? sc.negativePrompt.trim()
            : visualBible.negativePromptGlobal;
        const transitionBridge =
          typeof sc.transitionBridge === 'string' && sc.transitionBridge.trim()
            ? sc.transitionBridge.trim()
            : idx === 0
            ? `Mulai dengan fokus ${productName} → arahkan ke transisi detail adegan berikutnya.`
            : idx === sanitizedScenes.length - 1
            ? `Sambung pose produk dari adegan ${idx} → akhiri menunjuk keranjang sambil mengunci posisi kemasan.`
            : `Lanjutkan pose akhir adegan ${idx} dengan pencahayaan seragam → siapkan transisi menuju adegan ${idx + 2}.`;

        const isHardwareOrNonContainer = /kipas|fan|turbo|angin|gadget|elektronik|charger|powerbank|tws|headset|kamera|keyboard|mouse|speaker|lampu|catokan|hairdryer|baju|gamis|hijab|sepatu|tas/.test(
          `${productName} ${category} ${productDescription}`.toLowerCase()
        );
        const physicsTokens = enforcePhysicsCheck
          ? isHardwareOrNonContainer
            ? 'strict physical laws, realistic mass inertia, biomechanical constraint adherence, solid-contact 5-finger grip without clipping, consistent natural indoor smartphone lighting, visible natural skin pores and fabric texture, 9:16 TikTok UGC style, shot on raw smartphone 24mm camera 9:16 vertical 30fps, zero floaty artifacts, zero morphing, zero porcelain glow'
            : 'strict physical laws, realistic mass inertia, biomechanical constraint adherence, solid-contact gravity without clipping, sealed lid/container intact during operation, consistent natural indoor smartphone lighting, visible natural skin pores and fabric texture, 9:16 TikTok UGC style, shot on raw smartphone 24mm camera 9:16 vertical 30fps, zero floaty artifacts, zero morphing, zero porcelain glow'
          : '9:16 TikTok UGC style, natural product showcase, consistent indoor smartphone lighting, visible natural skin texture, shot on raw smartphone camera 9:16 vertical 30fps';

        const visualLockBlock = enforceConsistencyLock
          ? buildClipConsistencyPromptSnippet(
              {
                productName,
                brandName,
                persona,
                visualBible,
                isHandsOnly,
              },
              idx,
              sanitizedScenes.length
            )
          : `Visual Lock: exact shape & details (${visualBible.productShapeMaterial}), exact colors & accents (${visualBible.packagingColors}), exact printed label/mark "${visualBible.exactLabelText}", lighting (${visualBible.environmentLighting})`;

        let flowPrompt = sc.googleFlowPrompt && typeof sc.googleFlowPrompt === 'string' ? sc.googleFlowPrompt.trim() : '';
        if (!flowPrompt) {
          flowPrompt = enforceConsistencyLock
            ? `${refTag} Clip ${idx + 1} (${angle} | ${compositionFraming}): ${visual}. ${visualLockBlock}. ${physicsTokens}.`
            : `${refTag} Scene ${idx + 1} (${angle} | ${compositionFraming}): ${visual} - ${visualLockBlock} - On-Screen Pop-up Text Overlay: "${popupText}" - ${physicsTokens}.`;
        } else {
          let cleanedFlow = flowPrompt.replace(/\[Image\s+\d+[^\]]*\]\s*/gi, '').trim();
          if (enforceConsistencyLock) {
            cleanedFlow = cleanedFlow
              .replace(/\s*[-|•]?\s*On-Screen Pop-up Text Overlay:\s*["'][^"']*["']/gi, '')
              .replace(/\s*[-|•]?\s*Text Overlay:\s*["'][^"']*["']/gi, '')
              .trim();
          }
          flowPrompt = `${refTag} ${cleanedFlow}`;
          if (!/consistency lock\s*:|visual lock\s*:/i.test(flowPrompt)) {
            flowPrompt = `${flowPrompt} - ${visualLockBlock}`;
          }
          if (!enforceConsistencyLock) {
            const hasOverlay = /on-screen pop-up text overlay|text overlay|popup text/i.test(flowPrompt);
            if (!hasOverlay && popupText) {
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
            flowPrompt = `${flowPrompt} - ${physicsTokens}`;
          }
        }

        const refDesc = referencedImageIndexes
          .map((n: number) => `#${n} (${getReferenceRoleLabel(normalizedRoles[n - 1], true)})`)
          .join(', ');
        const defaultRefNote =
          refTotal > 1
            ? `Kunci visual mengikuti Gambar Referensi ${refDesc}`
            : 'Pastikan Produk sesuai Gambar referensi yang sudah di attached';

        return {
          ...sc,
          cameraAngle: angle,
          compositionFraming,
          visualAction: visual,
          popupText,
          duration: Math.max(1, Math.round(Number(sc.duration) || 3)),
          referencedImageIndexes,
          transitionBridge,
          negativePrompt,
          googleFlowPrompt: flowPrompt,
          imageReferenceNote: defaultRefNote,
        };
      });

      parsedData.scenes = ensureVariedStoryboardScenes(
        parsedData.scenes,
        productName,
        keySellingPoints,
        platform
      );

      const totalActualDuration = parsedData.scenes.reduce(
        (sum: number, s: any) => sum + (Number(s.duration) || 0),
        0
      );
      const fallbackMetrics = resolveAdaptiveCreativeMetrics({
        category,
        videoGoal,
        creativeBrief,
        keySellingPoints,
        targetDuration: numericTargetDuration,
        requestedSceneCount: numericTargetSceneCount,
        tone,
      });
      const cdRaw = parsedData.creativeDirection || {};
      const creativeDirection: CreativeDirection = {
        contentNeedsAnalysis:
          typeof cdRaw.contentNeedsAnalysis === 'string' && cdRaw.contentNeedsAnalysis.trim()
            ? cdRaw.contentNeedsAnalysis.trim()
            : `Analisis konteks ${productName} untuk ${resolvedAudience} di ${platform}.`,
        visualConcept:
          typeof cdRaw.visualConcept === 'string' && cdRaw.visualConcept.trim()
            ? cdRaw.visualConcept.trim()
            : fallbackMetrics.visualConcept,
        storytellingArc:
          typeof cdRaw.storytellingArc === 'string' && cdRaw.storytellingArc.trim()
            ? cdRaw.storytellingArc.trim()
            : fallbackMetrics.storytellingArc,
        pacingStrategy:
          typeof cdRaw.pacingStrategy === 'string' && cdRaw.pacingStrategy.trim()
            ? cdRaw.pacingStrategy.trim()
            : fallbackMetrics.pacingStrategy,
        visualStyle:
          typeof cdRaw.visualStyle === 'string' && cdRaw.visualStyle.trim()
            ? cdRaw.visualStyle.trim()
            : fallbackMetrics.visualStyle,
        ctaStrategy:
          typeof cdRaw.ctaStrategy === 'string' && cdRaw.ctaStrategy.trim()
            ? cdRaw.ctaStrategy.trim()
            : 'Ajakan checkout universal yang natural ke keranjang / link di bawah.',
        recommendedDuration: Number(cdRaw.recommendedDuration) > 0 ? Number(cdRaw.recommendedDuration) : totalActualDuration,
        recommendedSceneCount: parsedData.scenes.length,
        rationale:
          typeof cdRaw.rationale === 'string' && cdRaw.rationale.trim()
            ? cdRaw.rationale.trim()
            : `Struktur ${parsedData.scenes.length} adegan (${totalActualDuration}s) disusun adaptif mengikuti tujuan "${videoGoal}".`,
      };
      parsedData.creativeDirection = creativeDirection;

      parsedData.consistencyLockEnabled = enforceConsistencyLock;

      return NextResponse.json({
        success: true,
        data: parsedData,
        source: 'gemini',
        usedModel: aiResult.usedModel,
        usedKeySlot: aiResult.usedKeySlot,
        usedKeySource: aiResult.usedKeySource,
        rolledKey: Boolean(aiResult.rolledKey),
        configuredKeyCount: aiResult.configuredKeyCount,
        quotaSummary: getGeminiQuotaSummary(),
        physicsConsistencyCheck: enforcePhysicsCheck,
        consistencyLockEnabled: enforceConsistencyLock,
      });
    }

    // Adaptive offline fallback generator (only when Gemini API unavailable/returns empty)
    const fallbackData = generateRichFallback(
      category,
      productName,
      numericTargetDuration,
      targetAudience,
      keySellingPoints,
      numericTargetSceneCount,
      cameraAngleStyle,
      preferredCameraAngles,
      referenceImage,
      platform,
      allReferenceImages.length > 0
        ? allReferenceImages
        : Array.from({ length: Math.max(1, totalRefCount) }, (_, i) => `Image ${i + 1}`),
      enforcePhysicsCheck,
      tone,
      normalizedRoles,
      {
        videoGoal,
        creativeBrief,
        autoCreativeMode: isAdaptiveMode,
        persona,
        brandName,
        productDescription,
        exactLabelText: inputExactLabelText,
        packagingColors: inputPackagingColors,
        productShapeMaterial: inputProductShapeMaterial,
        productMotif: inputProductMotif,
        talentOutfit: inputTalentOutfit,
        roomLocation: inputRoomLocation,
        consistencyLockEnabled: enforceConsistencyLock,
      }
    );

    const fallbackReason = !aiResult.apiKeyPresent
      ? 'GEMINI_API_KEY belum terkonfigurasi di server.'
      : aiResult.text && !parsedData
      ? 'Respons Gemini AI tidak valid JSON atau terpotong.'
      : aiResult.errorReason || 'Semua model Gemini AI gagal merespons.';

    return NextResponse.json({
      success: true,
      data: fallbackData,
      source: 'smart-template',
      imagesStrippedInTransport: Boolean(_imagesStrippedInTransport),
      apiKeyPresent: aiResult.apiKeyPresent,
      configuredKeyCount: aiResult.configuredKeyCount,
      quotaSummary: getGeminiQuotaSummary(),
      aiError: fallbackReason,
      aiErrorCode: aiResult.errorCode,
      aiAttempts: aiResult.attempts,
    });
  } catch (error: any) {
    console.error('Server error in generate-storyboard:', error);
    return NextResponse.json({ error: error.message || 'Internal Server Error' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    return await handleGenerateStoryboardRequest(body);
  } catch (error: any) {
    return await handleGenerateStoryboardRequest({});
  }
}

export async function GET(req: NextRequest) {
  try {
    const payloadParam = req.nextUrl.searchParams.get('payload');
    const body = payloadParam ? JSON.parse(payloadParam) : {};
    return await handleGenerateStoryboardRequest(body);
  } catch (error: any) {
    return await handleGenerateStoryboardRequest({});
  }
}

