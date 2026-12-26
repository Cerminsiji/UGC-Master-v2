import { NextRequest, NextResponse } from 'next/server';
import { ThinkingLevel, Type } from '@google/genai';
import type {
  AiTextOverlayMode,
  CreativeDirection,
  ReferenceRole,
  VideoGeneratorTarget,
  VisualContinuityBible,
} from '@/types';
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
  hasSmallLabelRisk,
  formatPromptForVideoGenerator,
  isHandsOnlySelection,
} from '@/lib/gemini-ugc';
import {
  buildClipConsistencyPromptSnippet,
  CONSISTENCY_LOCK_NEGATIVE_TOKENS,
  CONSISTENCY_LOCK_PROMPT_RULES_EN,
  appendAntiTypoNegativeTokens,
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
      consistencyLockEnabled = true,
      targetVideoGenerator = 'google_flow',
      aiTextOverlayMode = 'capcut_separate',
    } = body || {};
    const enforcePhysicsCheck = physicsConsistencyCheck !== false;
    const enforceConsistencyLock = consistencyLockEnabled !== false;
    const resolvedTargetGenerator: VideoGeneratorTarget =
      targetVideoGenerator === 'kling' || targetVideoGenerator === 'runway' ? targetVideoGenerator : 'google_flow';
    const resolvedOverlayMode: AiTextOverlayMode =
      aiTextOverlayMode === 'render_in_ai' ? 'render_in_ai' : 'capcut_separate';
    const capcutSeparateOverlay = resolvedOverlayMode === 'capcut_separate';
    const isSmallLabelProduct = hasSmallLabelRisk(
      `${productName} ${inputExactLabelText} ${inputProductShapeMaterial} ${productDescription}`
    );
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

    const isHandsOnly = isHandsOnlySelection({
      cameraAngleStyle,
      persona,
      preferredCameraAngles,
      creativeBrief,
    });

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

    const gmvConversionMandate = `
=== STRATEGI KONVERSI GMV SHOPEE VIDEO & TIKTOK SHOP ===
- 0-3 DETIK PERTAMA: Wajib hadirkan pattern-interrupt visual + value hook (contoh: perbandingan nyata, reaksi spontan, atau spill harga/manfaat tak terduga) agar retensi tinggi.
- BUKTI SEBELUM KLAIM: Setiap klaim keunggulan ("awet", "ampuh", "worth it") harus didahului atau disertai bukti visual mikro (demo fisik, tekstur, atau uji fungsi langsung tanpa filter).
- VALUE ANCHOR & KEPERCAYAAN: Bangun persepsi "untung banget dibanding harganya" atau "aman buat dibeli sekarang", bukan hard-selling teriak kosong.
- PENUTUP CHECKOUT ALAMI: Arahkan mata/jari talent secara natural ke area keranjang di pojok kiri-bawah di adegan terakhir.`;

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
      ? `\n=== GAYA KONTEN UTAMA: 9:16 TIKTOK UGC STYLE ===
- Raw handheld smartphone 9:16, pacing lincah, hook 2-3 detik pertama, dan CTA keranjang natural.
- ${capcutSeparateOverlay ? 'CAPCUT_SEPARATE AKTIF: isi `popupText` untuk editing CapCut, tetapi DILARANG memasukkan instruksi overlay text/badge/infografik ke `googleFlowPrompt`.' : 'RENDER_IN_AI AKTIF (ANTI-TYPO): jika menulis teks layar di `googleFlowPrompt`, WAJIB maksimal 3-4 kata huruf bersih tanpa emoji/ikon, dieja tepat karakter demi karakter, statis tanpa animasi, dan DILARANG membuat gelembung infografik/badge ganda/angka ukuran berulang.'}`
      : '';

    const physicalLawsAndLightingMandate = enforcePhysicsCheck
      ? `\n=== PHYSICS & PACING GUARDRAILS ===
- Hukum fisika nyata: bobot/inersia asli ("realistic mass inertia"), 5 jari kokoh tanpa clipping ("biomechanical constraint adherence"), pencahayaan ruangan tunggal konsisten, pori-pori kulit natural (raw smartphone 30fps).
- Ritme VO Indonesia WAJIB nyaman: 2.0-2.8 kata per detik durasi klip (contoh klip 4s = max 11 kata) agar artikulasi & lip-sync tidak terburu-buru.${
          isSmallLabelProduct
            ? '\n- SMALL-LABEL ANTI-MORPHING AKTIF: Produk terdeteksi punya kemasan/label kecil berteks. Tahan produk tegak menghadap lensa secara stabil, hindari putaran cepat, tilt ekstrem, atau pan kencang di atas teks label.'
            : ''
        }`
      : `\n=== PANDUAN VISUAL & VO STANDAR ===
- Pencahayaan natural tunggal 9:16 30fps, komposisi rapi, dan ritme VO ideal 2.0-2.8 kata/detik.${
          isSmallLabelProduct ? ' Tahan produk kemasan kecil stabil menghadap kamera agar teks label tidak morphing.' : ''
        }`;

    const consistencyLockBlockText = enforceConsistencyLock
      ? `\n${CONSISTENCY_LOCK_PROMPT_RULES_EN}
- Target Generator Format: ${resolvedTargetGenerator.toUpperCase()} (jaga \`googleFlowPrompt\` padat, fokus aksi + kamera + lock inti, tanpa kalimat berulang).
- Text Overlay Mode: ${
          capcutSeparateOverlay
            ? 'CAPCUT_SEPARATE (WAJIB isi `popupText` untuk CapCut, TETAPI DILARANG menyuruh AI video merender caption/teks/badge/infografik/tombol/UI di dalam `googleFlowPrompt`).'
            : 'RENDER_IN_AI (maksimal 1 frasa pendek statis 3-4 kata, ejaan exact huruf demi huruf tanpa emoji/ikon, DILARANG membuat gelembung infografik, badge ganda, atau angka ukuran/harga palsu).'
        }\n`
      : `\n- Target Generator Format: ${resolvedTargetGenerator.toUpperCase()} (jaga \`googleFlowPrompt\` ringkas dan padat).`;

    const googleFlowReferenceInstruction = `
=== INSPEKSI GAMBAR REFERENSI & VISUAL BIBLE ===
Jumlah Gambar Referensi: ${Math.max(1, totalRefCount)} gambar.
Peta Peran:
${referenceInventoryLines}
${inputExactLabelText || inputPackagingColors || inputProductShapeMaterial || inputProductMotif || inputTalentOutfit || inputRoomLocation ? `\nDATA VISUAL TERKUNCI:\n- Label: ${inputExactLabelText || '-'}\n- Warna: ${inputPackagingColors || '-'}\n- Bentuk/Material: ${inputProductShapeMaterial || '-'}\n- Motif: ${inputProductMotif || '-'}\n- Outfit: ${inputTalentOutfit || '-'}\n- Ruangan: ${inputRoomLocation || '-'}` : ''}

ATURAN RINGKAS:
1. Anggap foto referensi sebagai ground truth mutlak (siluet, warna, motif, label, wajah, outfit, ruangan tidak boleh melenceng).
2. Isi \`visualBible\` secara spesifik dan akurat dari foto referensi.
3. Setiap klip HANYA 1 aksi sederhana + 1 gerak kamera perlahan.
4. Petakan \`referencedImageIndexes\` (1-based) sesuai peran gambar dan isi \`transitionBridge\` (Start Pose -> End Pose).
5. Awali \`googleFlowPrompt\` (bahasa Inggris ringkas) dengan tag \`[Image X (Peran): ${productName}]\`. Jangan menduplikasi paragraf aturan panjang. ${capcutSeparateOverlay ? 'DILARANG menulis overlay text/caption/UI di dalam `googleFlowPrompt`.' : ''}
6. Isi \`negativePrompt\` spesifik bahasa Inggris (tanpa perubahan desain/motif/warna, wajah/outfit, jari cacat, UI/teks palsu, CGI, watermark).
7. ZERO-TYPO CHECK: Eja ulang setiap kata pada \`dialogVO\`, \`popupText\`, dan \`exactLabelText\` karakter demi karakter (0 typo Indonesia & Inggris, tanpa huruf terpotong/gabungan aneh seperti "Hoda/Clrs", tanpa angka/badge infografik buatan AI).`;

    const prompt = `Kamu adalah Executive Creative Director & Senior UGC Strategist terbaik di Indonesia.
Tugasmu adalah merancang konsep storyboard video UGC yang ADAPTIF, CERDAS, KREATIF, REALISTIS, dan SIAP PRODUKSI berdasarkan konteks nyata brief di bawah ini—TANPA mengandalkan template kaku.

${productBrief}
${consistencyLockBlockText}
${creativeAutonomyDirective}
${rdHookInstruction}
${gmvConversionMandate}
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
      ? `You are an adaptive, world-class Indonesian TikTok UGC Creative Director and AI Video Prompt Architect. Design high-retention 9:16 TikTok UGC style storyboards with authentic Indonesian creator energy, dynamic multi-angle fast-cut pacing, and strict Visual Lock fidelity to attached product/talent reference images (exact shape, colorway, motif, label text). ${capcutSeparateOverlay ? 'NEVER put on-screen overlay text, captions, callout badges, or floating infographic bubbles inside googleFlowPrompt (put short clean Indonesian copy only in popupText for CapCut).' : 'If rendering on-screen text, use ONLY ONE short static flat sans-serif phrase (max 3-4 words, zero emojis, exact spelling letter-by-letter) with ZERO extra badges or infographic bubbles.'} Apply Physics Consistency Check (realistic mass inertia, biomechanical constraint adherence, solid 5-finger contact, raw smartphone 9:16 TikTok UGC style 30fps). Never use "Stop scrolling", "Jangan skip dulu", or "3 alasan". Return strictly valid JSON matching the schema.`
      : `You are an adaptive Indonesian TikTok UGC Creative Director and AI Video Prompt Architect. Design authentic 9:16 TikTok UGC style storyboards with energetic FYP pacing, multi-angle cuts, and strict fidelity to attached product reference images. ${capcutSeparateOverlay ? 'Keep googleFlowPrompt free of on-screen overlay text/badges/infographics (put popupText separately for CapCut).' : 'Keep any AI-rendered text to ONE short static 3-4 word phrase with exact spelling and zero emojis.'} Return strictly valid JSON matching the schema.`;

    const aiResult = await generateWithFallbackDetailed(
      prompt,
      config,
      systemPrompt,
      28000,
      allReferenceImages,
      normalizedRoles,
      { modelTier: 'primary', maxReferenceImages: 4 }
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

      // Finalize popupText & soundEffect variations BEFORE building googleFlowPrompt so prompts never drift out of sync
      const variedRawScenes = ensureVariedStoryboardScenes(
        sanitizedScenes,
        productName,
        keySellingPoints,
        platform
      );

      // Normalize scenes with compositionFraming, reference locks, transitionBridge, negativePrompt, compact googleFlowPrompt
      parsedData.scenes = variedRawScenes.map((sc: any, idx: number) => {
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
            : selectSceneReferenceIndexes(angle, normalizedRoles, refTotal, idx, variedRawScenes.length);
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
                : idx === variedRawScenes.length - 1
                ? 'KLIK KERANJANG DI BAWAH SEKARANG! 🛒👇'
                : '';
          }
        }

        const visual = sc.visualAction || 'Kreator memperlihatkan manfaat produk secara otentik.';
        const negativePrompt = appendAntiTypoNegativeTokens(
          typeof sc.negativePrompt === 'string' && sc.negativePrompt.trim()
            ? sc.negativePrompt.trim()
            : visualBible.negativePromptGlobal,
          capcutSeparateOverlay
        );
        const transitionBridge =
          typeof sc.transitionBridge === 'string' && sc.transitionBridge.trim()
            ? sc.transitionBridge.trim()
            : idx === 0
            ? `Mulai dengan fokus ${productName} → arahkan ke transisi detail adegan berikutnya.`
            : idx === variedRawScenes.length - 1
            ? `Sambung pose produk dari adegan ${idx} → akhiri menunjuk keranjang sambil mengunci posisi kemasan.`
            : `Lanjutkan pose akhir adegan ${idx} dengan pencahayaan seragam → siapkan transisi menuju adegan ${idx + 2}.`;

        const isHardwareOrNonContainer = /kipas|fan|turbo|angin|gadget|elektronik|charger|powerbank|tws|headset|kamera|keyboard|mouse|speaker|lampu|catokan|hairdryer|baju|gamis|hijab|sepatu|tas/.test(
          `${productName} ${category} ${productDescription}`.toLowerCase()
        );
        const physicsTokens = enforcePhysicsCheck
          ? isHardwareOrNonContainer
            ? 'realistic mass inertia, biomechanical constraint adherence, solid 5-finger grip, natural window light, raw 9:16 phone 30fps, zero morphing'
            : 'realistic mass inertia, biomechanical constraint adherence, sealed lid/container intact, natural window light, raw 9:16 phone 30fps, zero morphing'
          : 'natural indoor light, raw 9:16 phone 30fps';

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
              variedRawScenes.length,
              {
                compact: true,
                capcutSeparateOverlay,
                smallLabelLock: isSmallLabelProduct,
              }
            )
          : `Visual Lock: ${visualBible.productShapeMaterial}; ${visualBible.packagingColors}; label "${visualBible.exactLabelText}"`;

        let flowPrompt = sc.googleFlowPrompt && typeof sc.googleFlowPrompt === 'string' ? sc.googleFlowPrompt.trim() : '';
        if (!flowPrompt) {
          flowPrompt = `${refTag} Clip ${idx + 1} (${angle}): ${visual} | ${visualLockBlock} | ${physicsTokens}`;
        } else {
          const cleanedFlow = flowPrompt.replace(/\[Image\s+\d+[^\]]*\]\s*/gi, '').trim();
          flowPrompt = `${refTag} ${cleanedFlow}`;
          if (!/consistency lock\s*:|lock product\s*:|visual lock\s*:/i.test(flowPrompt)) {
            flowPrompt = `${flowPrompt} | ${visualLockBlock}`;
          }
          if (
            enforcePhysicsCheck &&
            (!/realistic mass inertia/i.test(flowPrompt) || !/biomechanical constraint adherence/i.test(flowPrompt))
          ) {
            flowPrompt = `${flowPrompt} | ${physicsTokens}`;
          }
        }

        flowPrompt = formatPromptForVideoGenerator(flowPrompt, resolvedTargetGenerator, {
          aiTextOverlayMode: resolvedOverlayMode,
          smallLabelLock: isSmallLabelProduct,
          popupText,
          soundEffect: sc.soundEffect,
        });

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
      parsedData.category = parsedData.category || category;
      parsedData.persona = persona;
      parsedData.cameraAngleStyle = cameraAngleStyle;
      parsedData.preferredCameraAngles = preferredCameraAngles;
      parsedData.tone = tone;

      parsedData.consistencyLockEnabled = enforceConsistencyLock;
      parsedData.targetVideoGenerator = resolvedTargetGenerator;
      parsedData.aiTextOverlayMode = resolvedOverlayMode;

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
        targetVideoGenerator: resolvedTargetGenerator,
        aiTextOverlayMode: resolvedOverlayMode,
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

    (fallbackData as any).category = category;
    (fallbackData as any).persona = persona;
    (fallbackData as any).cameraAngleStyle = cameraAngleStyle;
    (fallbackData as any).preferredCameraAngles = preferredCameraAngles;
    (fallbackData as any).tone = tone;
    (fallbackData as any).consistencyLockEnabled = enforceConsistencyLock;
    (fallbackData as any).targetVideoGenerator = resolvedTargetGenerator;
    (fallbackData as any).aiTextOverlayMode = resolvedOverlayMode;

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

