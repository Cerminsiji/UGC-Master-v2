import { NextRequest, NextResponse } from 'next/server';
import { ThinkingLevel, Type } from '@google/genai';
import type {
  CreativeDirection,
  ReferenceRole,
  Scene,
  StoryboardProject,
  VisualContinuityBible,
} from '@/types';
import {
  generateWithFallbackDetailed,
  hasConfiguredGeminiKeys,
  parseSafeJson,
  buildNicheHashtags,
  fitCaptionWithHashtags,
  POPULAR_SHOPEE_HASHTAGS,
  POPULAR_UNIVERSAL_HASHTAGS,
  REFERENCE_ROLE_OPTIONS,
  getReferenceRoleLabel,
  selectSceneReferenceIndexes,
  formatReferenceTagsForScene,
  sanitizeClicheSceneOne,
  ensureVariedStoryboardScenes,
} from '@/lib/gemini-ugc';
import {
  buildConsistencyLockBlock,
  buildClipConsistencyPromptSnippet,
  CONSISTENCY_LOCK_NEGATIVE_TOKENS,
} from '@/lib/consistency-lock';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const project = body?.project as StoryboardProject | undefined;
    const refinementInstruction = String(body?.refinementInstruction || '').trim();
    const refinementFocus = String(body?.refinementFocus || 'all').trim();

    if (!project || !Array.isArray(project.scenes) || project.scenes.length === 0) {
      return NextResponse.json(
        { error: 'Data storyboard aktif tidak ditemukan atau belum memiliki adegan.' },
        { status: 400 }
      );
    }

    if (!refinementInstruction) {
      return NextResponse.json(
        { error: 'Tuliskan arahan penyempurnaan (AI Refinement) terlebih dahulu.' },
        { status: 400 }
      );
    }

    if (!hasConfiguredGeminiKeys()) {
      return NextResponse.json(
        { error: 'Konfigurasi GEMINI_API_KEY tidak tersedia di server untuk menjalankan AI Refinement.' },
        { status: 503 }
      );
    }

    const productName = (project.productName || project.title || 'Produk Unggulan').trim();
    const brandName = (project.brandName || '').trim();
    const platform = (project.targetPlatform || 'TikTok Shop').trim();
    const isShopee = platform.toLowerCase().includes('shopee');
    const isTikTok = platform.toLowerCase().includes('tiktok');
    const enforcePhysics = project.physicsConsistencyCheck !== false;
    const enforceConsistencyLock = project.consistencyLockEnabled === true;

    const allReferenceImages: string[] =
      Array.isArray(project.referenceImages) && project.referenceImages.length > 0
        ? project.referenceImages.filter(Boolean)
        : project.referenceImage
        ? [project.referenceImage]
        : [];

    const validRoleSet = new Set<ReferenceRole>(REFERENCE_ROLE_OPTIONS.map((r) => r.value));
    const totalRefCount = Math.max(1, allReferenceImages.length);
    const normalizedRoles: ReferenceRole[] = Array.from({ length: totalRefCount }, (_, idx) => {
      const candidate = Array.isArray(project.referenceRoles) ? project.referenceRoles[idx] : undefined;
      if (candidate && validRoleSet.has(candidate)) return candidate as ReferenceRole;
      return idx === 0 ? 'product' : 'detail';
    });

    const referenceInventoryLines = Array.from({ length: totalRefCount }, (_, idx) => {
      const roleMeta =
        REFERENCE_ROLE_OPTIONS.find((r) => r.value === normalizedRoles[idx]) || REFERENCE_ROLE_OPTIONS[0];
      return `  * Image #${idx + 1} -> Peran: ${roleMeta.label} (${roleMeta.promptHint})`;
    }).join('\n');

    const lockedVisualBible: VisualContinuityBible = {
      packagingColors:
        project.visualBible?.packagingColors?.trim() ||
        `Warna asli ${productName} sesuai foto referensi terlampir`,
      exactLabelText:
        project.visualBible?.exactLabelText?.trim() ||
        (brandName ? `${brandName} ${productName}` : productName),
      productShapeMaterial:
        project.visualBible?.productShapeMaterial?.trim() ||
        `Bentuk fisik, bahan, jahitan, kerah, lengan, kancing, dan detail asli ${productName}`,
      productMotif:
        project.visualBible?.productMotif?.trim() ||
        `Motif utama ${productName} tetap persis seperti foto referensi (tanpa menambah/mengubah motif)`,
      talentAppearance:
        project.visualBible?.talentAppearance?.trim() ||
        `Talent persona ${project.persona || 'kreator'} orang yang sama persis dari awal hingga akhir`,
      talentOutfit:
        project.visualBible?.talentOutfit?.trim() ||
        `Outfit talent konsisten sama persis di seluruh klip`,
      roomLocation:
        project.visualBible?.roomLocation?.trim() ||
        `Ruangan yang sama persis antar-klip (latar, furnitur, warna dinding konsisten)`,
      environmentLighting:
        project.visualBible?.environmentLighting?.trim() ||
        'Single unified natural indoor smartphone lighting with matching cast shadows',
      negativePromptGlobal:
        project.visualBible?.negativePromptGlobal?.trim() ||
        CONSISTENCY_LOCK_NEGATIVE_TOKENS,
    };

    const isHandsOnly =
      (project.cameraAngleStyle && /hand|tangan|faceless/i.test(project.cameraAngleStyle)) ||
      (project.persona && /tangan|faceless/i.test(project.persona));

    const currentScenesCompact = project.scenes.map((sc, idx) => ({
      order: idx + 1,
      duration: sc.duration,
      cameraAngle: sc.cameraAngle,
      compositionFraming: sc.compositionFraming || '',
      visualAction: sc.visualAction,
      popupText: sc.popupText,
      soundEffect: sc.soundEffect,
      dialogVO: sc.dialogVO,
      notesMood: sc.notesMood,
      referencedImageIndexes: sc.referencedImageIndexes,
      transitionBridge: sc.transitionBridge || '',
    }));

    const focusDirectiveMap: Record<string, string> = {
      all: 'Penyempurnaan menyeluruh (konsep visual, hook, alur storytelling, komposisi, angle kamera, VO, SFX, pop-up text, CTA, serta prompt video AI).',
      hook_story: 'Fokus mempertajam Hook Adegan 1 dan alur storytelling antar-adegan agar retensi penonton tinggi.',
      visual_camera: 'Fokus meningkatkan kualitas visual, variasi angle kamera, komposisi framing 9:16, dan transisi antar adegan.',
      vo_cta: 'Fokus menghaluskan dialog VO agar makin natural, emosional, bebas kaku, serta memperkuat CTA akhir sesuai platform.',
      pacing_duration: 'Fokus mengoptimalkan ritme durasi dan jumlah adegan agar pacing lebih padat atau mengalir sesuai arahan.',
      prompts: 'Fokus meng-upgrade kualitas googleFlowPrompt, negativePrompt, dan realisme fisika kamera HP 30fps tanpa mengubah esensi cerita.',
    };
    const focusNote = focusDirectiveMap[refinementFocus] || focusDirectiveMap.all;

    const ctaRule = `Platform target adalah ${platform}: gunakan CTA checkout universal lintas platform seperti "Klik keranjang di bawah", "Cek keranjang / link sekarang", atau "Amankan di keranjang", tanpa memaksakan warna keranjang tertentu (oren/kuning) kecuali diminta khusus di instruksi.`;

    const consistencyLockBlock = enforceConsistencyLock
      ? `\n${buildConsistencyLockBlock({
          productName,
          brandName,
          persona: project.persona,
          visualBible: lockedVisualBible,
          isHandsOnly: Boolean(isHandsOnly),
        })}\n`
      : '';

    const prompt = `Kamu adalah Senior UGC Creative Director & Script Doctor.
Tugasmu melakukan **AI REFINEMENT** terhadap storyboard di bawah ini berdasarkan instruksi spesifik pengguna.

=== ATURAN MUTLAK PENGUNCI IDENTITAS & REFERENSI VISUAL (WAJIB DIPATUHI 100%) ===
1. IDENTITAS PRODUK TERKUNCI: Nama Produk "${productName}"${brandName ? `, Brand "${brandName}"` : ''}, \`exactLabelText\` ("${lockedVisualBible.exactLabelText}"), \`packagingColors\` ("${lockedVisualBible.packagingColors}"), \`productShapeMaterial\` ("${lockedVisualBible.productShapeMaterial}"), dan \`productMotif\` ("${lockedVisualBible.productMotif}") TIDAK BOLEH diubah!
2. IDENTITAS TALENT & RUANGAN TERKUNCI: \`talentAppearance\` ("${lockedVisualBible.talentAppearance}"), \`talentOutfit\` ("${lockedVisualBible.talentOutfit}"), \`roomLocation\` ("${lockedVisualBible.roomLocation}") TIDAK BOLEH berganti!
3. MAKSUD REFERENSI VISUAL TERKUNCI: Peran dan konten dari ${totalRefCount} Gambar Referensi terlampir harus tetap menjadi jangkar visual di setiap adegan:
${referenceInventoryLines}
   - Pertahankan kecocokan \`referencedImageIndexes\` (1-based, antara 1 sampai ${totalRefCount}) sesuai perannya.
${isHandsOnly ? '4. MODE FACELESS HANDS-ONLY AKTIF: Tetap 100% hanya tangan & produk, dilarang memunculkan wajah talent.' : ''}
${consistencyLockBlock}

=== KONTEKS PROJECT SAAT INI ===
- Judul: "${project.title}"
- Tujuan Video: "${project.videoGoal || 'Auto / Optimasi Konversi & Retensi'}"
- Brief Awal: "${project.creativeBrief || '-'}"
- Deskripsi Produk: "${project.productDescription || '-'}"
- USP: "${project.keySellingPoints || '-'}"
- Target Audiens: "${project.targetAudience || '-'}"
- Persona: "${project.persona || 'Kreator UGC'}" | Tone: "${project.tone || 'Natural'}"
- ${ctaRule}
- Visual Continuity Bible Saat Ini: ${JSON.stringify(lockedVisualBible)}
- Arahan Kreatif Sebelumnya: ${JSON.stringify(project.creativeDirection || {})}
- Adegan Saat Ini (${project.scenes.length} adegan):
${JSON.stringify(currentScenesCompact, null, 2)}

=== PERMINTAAN AI REFINEMENT PENGGUNA ===
- Fokus Penyempurnaan: ${focusNote}
- Instruksi Spesifik Pengguna: "${refinementInstruction}"

=== ATURAN KUALITAS HASIL REFINEMENT ===
1. Terapkan instruksi pengguna secara cerdas dan kreatif, tingkatkan kualitas keseluruhan storyboard agar lebih realistis, konsisten antar-adegan, dan siap dijadikan prompt video AI.
2. Satu klip hanya berisi SATU aksi sederhana + SATU perpindahan kamera perlahan dan melanjutkan frame terakhir klip sebelumnya.
3. Jangan gunakan kalimat klise "Stop scrolling", "Jangan skip dulu", atau "3 alasan" di Adegan 1.
4. Setiap \`googleFlowPrompt\` wajib memuat tag \`[Image X (Peran): ${productName}]\`, komposisi framing 9:16, Consistency Lock / Visual Lock, pencahayaan tunggal konsisten, dan realisme raw smartphone 30fps${enforcePhysics ? ' beserta "realistic mass inertia" dan "biomechanical constraint adherence"' : ''}. ${enforceConsistencyLock ? 'DILARANG menyuruh AI video merender teks overlay, stiker, harga, layar HP, aplikasi marketplace, tombol, atau UI di dalam `googleFlowPrompt`.' : 'Sertakan gaya "9:16 TikTok UGC style" dan `On-Screen Pop-up Text Overlay: "<popupText>"` agar terasa otentik seperti video TikTok FYP.'}
5. Isi \`refinementSummary\` dalam Bahasa Indonesia yang ringkas dan jelas (menjelaskan apa saja yang ditingkatkan sambil mengonfirmasi identitas produk, motif, talent & referensi visual tetap terkunci).
6. Caption maksimal 150 karakter termasuk hashtag relevan.`;

    const config = {
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          targetAudienceSummary: { type: Type.STRING },
          hookTip: { type: Type.STRING },
          caption: { type: Type.STRING },
          refinementSummary: {
            type: Type.STRING,
            description: 'Ringkasan singkat peningkatan yang dilakukan oleh AI Refinement',
          },
          creativeDirection: {
            type: Type.OBJECT,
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
                cameraAngle: { type: Type.STRING },
                compositionFraming: { type: Type.STRING },
                visualAction: { type: Type.STRING },
                popupText: { type: Type.STRING },
                soundEffect: { type: Type.STRING },
                dialogVO: { type: Type.STRING },
                notesMood: { type: Type.STRING },
                duration: { type: Type.INTEGER },
                referencedImageIndexes: {
                  type: Type.ARRAY,
                  items: { type: Type.INTEGER },
                },
                transitionBridge: { type: Type.STRING },
                negativePrompt: { type: Type.STRING },
                googleFlowPrompt: { type: Type.STRING },
                imageReferenceNote: { type: Type.STRING },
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
        required: ['title', 'refinementSummary', 'creativeDirection', 'visualBible', 'scenes'],
      },
    };

    const systemPrompt = enforceConsistencyLock
      ? 'You are an elite UGC Storyboard Refinement Specialist. Refine and elevate the provided storyboard according to the user instructions while STRICTLY locking the product identity (productName, brandName, exactLabelText, packagingColors, productShapeMaterial) and the intent of all role-labeled reference images. Maintain physical realism, consistent lighting, raw 9:16 30fps smartphone cinematography, and zero AI clichés. Return strictly valid JSON matching the schema.'
      : 'You are an elite Indonesian TikTok UGC Storyboard Refinement Specialist. Refine and elevate the provided storyboard into energetic 9:16 TikTok UGC style with dynamic fast-cut angles, On-Screen Pop-up Text Overlays, and strict Visual Lock on product identity (productName, brandName, exactLabelText, packagingColors, productShapeMaterial) from reference images. Maintain physical realism and zero AI clichés. Return strictly valid JSON matching the schema.';

    const aiResult = await generateWithFallbackDetailed(
      prompt,
      config,
      systemPrompt,
      28000,
      allReferenceImages,
      normalizedRoles,
      { modelTier: 'lite_first', maxReferenceImages: 2 }
    );

    const parsed = parseSafeJson<any>(aiResult.text);
    if (!parsed || !Array.isArray(parsed.scenes) || parsed.scenes.length === 0) {
      const status = aiResult.errorCode === 429 ? 429 : 502;
      const errMsg = aiResult.errorReason
        ? `AI Refinement gagal (${aiResult.configuredKeyCount} key dicoba): ${aiResult.errorReason}`
        : 'AI tidak mengembalikan struktur storyboard hasil refinement yang valid. Silakan coba ulangi.';
      return NextResponse.json(
        { error: errMsg, configuredKeyCount: aiResult.configuredKeyCount },
        { status }
      );
    }

    // Re-enforce hard identity locks on visualBible (prevent accidental drift)
    const vbOut = parsed.visualBible || {};
    const finalVisualBible: VisualContinuityBible = {
      packagingColors: lockedVisualBible.packagingColors || vbOut.packagingColors || '',
      exactLabelText: lockedVisualBible.exactLabelText || vbOut.exactLabelText || productName,
      productShapeMaterial: lockedVisualBible.productShapeMaterial || vbOut.productShapeMaterial || '',
      productMotif: lockedVisualBible.productMotif || vbOut.productMotif || '',
      talentAppearance:
        typeof vbOut.talentAppearance === 'string' && vbOut.talentAppearance.trim()
          ? vbOut.talentAppearance.trim()
          : lockedVisualBible.talentAppearance,
      talentOutfit: lockedVisualBible.talentOutfit || vbOut.talentOutfit || '',
      roomLocation: lockedVisualBible.roomLocation || vbOut.roomLocation || '',
      environmentLighting:
        typeof vbOut.environmentLighting === 'string' && vbOut.environmentLighting.trim()
          ? vbOut.environmentLighting.trim()
          : lockedVisualBible.environmentLighting,
      negativePromptGlobal:
        typeof vbOut.negativePromptGlobal === 'string' && vbOut.negativePromptGlobal.trim()
          ? `${vbOut.negativePromptGlobal.trim()}, ${CONSISTENCY_LOCK_NEGATIVE_TOKENS}`
          : lockedVisualBible.negativePromptGlobal,
    };

    const sanitized = sanitizeClicheSceneOne(
      parsed.scenes,
      productName,
      project.keySellingPoints || '',
      project.categoryId || '',
      Boolean(isHandsOnly)
    );

    const physicsTokens = enforcePhysics
      ? enforceConsistencyLock
        ? 'strict physical laws, realistic mass inertia, biomechanical constraint adherence, solid-contact gravity without clipping, consistent natural indoor smartphone lighting, visible natural skin pores and fabric texture, shot on raw smartphone 24mm camera 9:16 vertical 30fps, zero floaty artifacts, zero morphing'
        : 'strict physical laws, realistic mass inertia, biomechanical constraint adherence, solid-contact gravity without clipping, consistent natural indoor smartphone lighting, visible natural skin pores and fabric texture, 9:16 TikTok UGC style, shot on raw smartphone 24mm camera 9:16 vertical 30fps, zero floaty artifacts, zero morphing'
      : enforceConsistencyLock
      ? 'consistent natural indoor smartphone lighting, visible natural skin texture, shot on raw smartphone camera 9:16 vertical 30fps'
      : '9:16 TikTok UGC style, consistent natural indoor smartphone lighting, visible natural skin texture, shot on raw smartphone camera 9:16 vertical 30fps';

    const normalizedScenes: Scene[] = sanitized.map((sc: any, idx: number) => {
      const existingScene = project.scenes[idx];
      const angle = String(sc.cameraAngle || existingScene?.cameraAngle || 'Medium Shot').trim();
      const compositionFraming = String(
        sc.compositionFraming ||
          existingScene?.compositionFraming ||
          'Vertical 9:16 Rule-of-Thirds — produk & subjek di area aman UI platform'
      ).trim();

      const rawIdxs = Array.isArray(sc.referencedImageIndexes)
        ? sc.referencedImageIndexes
            .map((n: any) => Number(n))
            .filter(
              (n: number, pos: number, arr: number[]) =>
                Number.isInteger(n) && n >= 1 && n <= totalRefCount && arr.indexOf(n) === pos
            )
        : [];
      const referencedImageIndexes =
        rawIdxs.length > 0
          ? rawIdxs
          : existingScene?.referencedImageIndexes?.length
          ? existingScene.referencedImageIndexes.filter((n) => n >= 1 && n <= totalRefCount)
          : selectSceneReferenceIndexes(angle, normalizedRoles, totalRefCount, idx, sanitized.length);
      const finalRefIndexes = referencedImageIndexes.length > 0 ? referencedImageIndexes : [1];
      const refTag = formatReferenceTagsForScene(finalRefIndexes, normalizedRoles, productName);

      const popupText = String(sc.popupText || existingScene?.popupText || 'BUKTI NYATA ✨').trim();
      const visualAction = String(sc.visualAction || existingScene?.visualAction || '').trim();

      const visualLockBlock = enforceConsistencyLock
        ? buildClipConsistencyPromptSnippet(
            {
              productName,
              brandName,
              persona: project.persona,
              visualBible: finalVisualBible,
              isHandsOnly: Boolean(isHandsOnly),
            },
            idx,
            sanitized.length
          )
        : `Visual Lock: exact shape & details (${finalVisualBible.productShapeMaterial}), exact colors & accents (${finalVisualBible.packagingColors}), exact printed label/mark "${finalVisualBible.exactLabelText}", lighting (${finalVisualBible.environmentLighting})`;

      let flowPrompt = String(sc.googleFlowPrompt || '').trim();
      if (!flowPrompt) {
        flowPrompt = enforceConsistencyLock
          ? `${refTag} Clip ${idx + 1} (${angle} | ${compositionFraming}): ${visualAction}. ${visualLockBlock}. ${physicsTokens}.`
          : `${refTag} Scene ${idx + 1} (${angle} | ${compositionFraming}): ${visualAction} - ${visualLockBlock} - On-Screen Pop-up Text Overlay: "${popupText}" - ${physicsTokens}.`;
      } else {
        if (/\[Image\s+\d+[^\]]*\]/i.test(flowPrompt)) {
          flowPrompt = flowPrompt.replace(/(?:\[Image\s+\d+[^\]]*\]\s*)+/i, `${refTag} `);
        } else {
          flowPrompt = `${refTag} ${flowPrompt}`;
        }
        if (enforceConsistencyLock) {
          flowPrompt = flowPrompt
            .replace(/\s*[-|•]?\s*On-Screen Pop-up Text Overlay:\s*["'][^"']*["']/gi, '')
            .replace(/\s*[-|•]?\s*Text Overlay:\s*["'][^"']*["']/gi, '')
            .trim();
        }
        if (!/consistency lock\s*:|visual lock\s*:/i.test(flowPrompt)) {
          flowPrompt = `${flowPrompt} - ${visualLockBlock}`;
        }
        if (!enforceConsistencyLock) {
          if (!/on-screen pop-up text overlay|text overlay|popup text/i.test(flowPrompt)) {
            flowPrompt = `${flowPrompt} - On-Screen Pop-up Text Overlay: "${popupText}"`;
          }
          if (!/tiktok ugc/i.test(flowPrompt)) {
            flowPrompt = `${flowPrompt} - 9:16 TikTok UGC style`;
          }
        }
        if (
          enforcePhysics &&
          (!/realistic mass inertia/i.test(flowPrompt) || !/biomechanical constraint adherence/i.test(flowPrompt))
        ) {
          flowPrompt = `${flowPrompt} - ${physicsTokens}`;
        }
      }

      const refDesc = finalRefIndexes
        .map((n: number) => `#${n} (${getReferenceRoleLabel(normalizedRoles[n - 1], true)})`)
        .join(', ');
      const imageReferenceNote =
        totalRefCount > 1
          ? `Kunci visual mengikuti Gambar Referensi ${refDesc}`
          : 'Pastikan Produk sesuai Gambar referensi yang sudah di attached';

      return {
        id: existingScene?.id || `sc_ref_${Date.now()}_${idx}`,
        order: idx + 1,
        cameraAngle: angle,
        compositionFraming,
        visualAction,
        popupText,
        soundEffect: String(sc.soundEffect || existingScene?.soundEffect || 'Fast whip whoosh').trim(),
        dialogVO: String(sc.dialogVO || existingScene?.dialogVO || '').trim(),
        notesMood: String(sc.notesMood || existingScene?.notesMood || '').trim(),
        duration: Math.max(1, Math.round(Number(sc.duration) || existingScene?.duration || 3)),
        referencedImageIndexes: finalRefIndexes,
        transitionBridge: String(sc.transitionBridge || existingScene?.transitionBridge || '').trim(),
        negativePrompt: String(sc.negativePrompt || finalVisualBible.negativePromptGlobal).trim(),
        googleFlowPrompt: flowPrompt,
        imageReferenceNote,
        motionControl: existingScene?.motionControl,
      };
    });

    const variedScenes = ensureVariedStoryboardScenes(
      normalizedScenes,
      productName,
      project.keySellingPoints || '',
      platform
    );

    let caption = typeof parsed.caption === 'string' ? parsed.caption.trim() : project.caption || '';
    if (caption.length > 150) {
      const inlineTags = caption.match(/#[a-zA-Z0-9_]+/g) || [];
      const bodyOnly = caption.replace(/#[a-zA-Z0-9_]+/g, '').trim();
      const nicheTags = buildNicheHashtags(
        productName,
        project.categoryId || '',
        project.keySellingPoints || '',
        platform,
        isShopee ? [...POPULAR_SHOPEE_HASHTAGS] : [...POPULAR_UNIVERSAL_HASHTAGS]
      );
      caption = fitCaptionWithHashtags(bodyOnly, inlineTags.length > 0 ? inlineTags : nicheTags, 150);
    }

    const totalDuration = variedScenes.reduce((sum: number, s: Scene) => sum + (Number(s.duration) || 0), 0);
    const cdRaw = parsed.creativeDirection || {};
    const creativeDirection: CreativeDirection = {
      contentNeedsAnalysis:
        cdRaw.contentNeedsAnalysis || project.creativeDirection?.contentNeedsAnalysis || `Konten ${productName} dioptimalkan untuk ${platform}.`,
      visualConcept: cdRaw.visualConcept || project.creativeDirection?.visualConcept || 'Konsep Visual Adaptif Terarah',
      storytellingArc: cdRaw.storytellingArc || project.creativeDirection?.storytellingArc || 'Hook → Bukti → CTA',
      pacingStrategy: cdRaw.pacingStrategy || project.creativeDirection?.pacingStrategy || `Pacing ${variedScenes.length} adegan (${totalDuration}s).`,
      visualStyle: cdRaw.visualStyle || project.creativeDirection?.visualStyle || 'Raw Smartphone 9:16 30fps',
      ctaStrategy: cdRaw.ctaStrategy || project.creativeDirection?.ctaStrategy || 'CTA sesuai platform',
      recommendedDuration: Number(cdRaw.recommendedDuration) > 0 ? Number(cdRaw.recommendedDuration) : totalDuration,
      recommendedSceneCount: variedScenes.length,
      rationale: cdRaw.rationale || parsed.refinementSummary || 'Disempurnakan dengan AI Refinement.',
    };

    return NextResponse.json({
      success: true,
      data: {
        title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim() : project.title,
        targetAudienceSummary: parsed.targetAudienceSummary || project.targetAudience,
        hookTip: parsed.hookTip,
        caption,
        refinementSummary:
          typeof parsed.refinementSummary === 'string' && parsed.refinementSummary.trim()
            ? parsed.refinementSummary.trim()
            : `Storyboard berhasil disempurnakan dengan tetap mengunci identitas "${productName}" & referensi visual.`,
        creativeDirection,
        visualBible: finalVisualBible,
        scenes: variedScenes,
      },
    });
  } catch (error: any) {
    console.error('Server error in refine-storyboard:', error);
    return NextResponse.json(
      { error: error?.message || 'Terjadi kesalahan saat memproses AI Refinement.' },
      { status: 500 }
    );
  }
}
