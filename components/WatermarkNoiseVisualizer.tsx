'use client';

import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  Grid,
  Layers,
  RefreshCw,
  ScanLine,
  Sparkles,
} from 'lucide-react';

interface WatermarkNoiseVisualizerProps {
  previewUrlBefore: string | null;
  previewUrlAfter: string | null;
  beforeFileName?: string;
  afterFileName?: string;
}

type ViewMode = 'heatmap' | 'residual' | 'grid';
type SamplePoint = 'start' | 'q1' | 'mid' | 'q3';

interface CellMetric {
  row: number;
  col: number;
  energy: number; // 0-100
  flagged: boolean;
}

interface FrameAnalysisResult {
  width: number;
  height: number;
  timestampSec: number;
  durationSec: number;
  hfNoiseDensityPct: number;
  flaggedCellsCount: number;
  totalCells: number;
  peakRegionEnergy: number;
  meanResidual: number;
  chromaResidualAvg: number;
  hotRegions: string[];
  cells: CellMetric[];
  originalPixels: Uint8ClampedArray;
  residualMap: Float32Array; // 0..1 normalized per-pixel HF residual
  chromaMap: Float32Array;
}

const GRID_ROWS = 8;
const GRID_COLS = 12;
const CELL_FLAG_THRESHOLD = 34;

async function extractVideoFramePixels(
  videoUrl: string,
  samplePoint: SamplePoint
): Promise<{
  width: number;
  height: number;
  timestampSec: number;
  durationSec: number;
  imageData: ImageData;
}> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    if (!videoUrl.startsWith('blob:') && !videoUrl.startsWith('data:')) {
      video.crossOrigin = 'anonymous';
    }

    let settled = false;
    const cleanup = () => {
      try {
        video.pause();
        video.removeAttribute('src');
        video.load();
      } catch {}
    };

    const failTimer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(new Error('Timeout membaca frame video untuk pemindaian watermark.'));
      }
    }, 10000);

    const drawFrame = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(failTimer);
      try {
        const vw = video.videoWidth || 360;
        const vh = video.videoHeight || 640;
        const targetW = 360;
        const targetH = Math.max(120, Math.round((vh / vw) * targetW));
        const off = document.createElement('canvas');
        off.width = targetW;
        off.height = targetH;
        const ctx = off.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          cleanup();
          reject(new Error('Canvas 2D context tidak tersedia.'));
          return;
        }
        ctx.drawImage(video, 0, 0, targetW, targetH);
        const imageData = ctx.getImageData(0, 0, targetW, targetH);
        const dur = Number.isFinite(video.duration) ? video.duration : 0;
        const ts = video.currentTime || 0;
        cleanup();
        resolve({
          width: targetW,
          height: targetH,
          timestampSec: ts,
          durationSec: dur,
          imageData,
        });
      } catch (err) {
        cleanup();
        reject(err);
      }
    };

    video.onloadedmetadata = () => {
      const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 2;
      let targetTime = 0.25;
      if (samplePoint === 'start') targetTime = Math.min(0.3, dur * 0.12);
      else if (samplePoint === 'q1') targetTime = dur * 0.25;
      else if (samplePoint === 'mid') targetTime = dur * 0.5;
      else if (samplePoint === 'q3') targetTime = dur * 0.75;
      targetTime = Math.max(0.05, Math.min(dur - 0.05, targetTime));

      if (Math.abs(video.currentTime - targetTime) < 0.02) {
        if (video.readyState >= 2) drawFrame();
        else video.oncanplay = () => drawFrame();
      } else {
        video.onseeked = () => drawFrame();
        video.currentTime = targetTime;
      }
    };

    video.onerror = () => {
      if (!settled) {
        settled = true;
        window.clearTimeout(failTimer);
        cleanup();
        reject(new Error('Gagal mendekode stream frame video.'));
      }
    };

    video.src = videoUrl;
  });
}

/**
 * Computes pixel-level High-Pass Laplacian residual + Chroma (Cb/Cr) residual
 * attenuated on strong Sobel object edges so spread-spectrum AI watermark regions
 * stand out cleanly from natural scene boundaries.
 */
function analyzeFrameHighFreqNoise(
  imageData: ImageData,
  timestampSec: number,
  durationSec: number
): FrameAnalysisResult {
  const { width, height, data } = imageData;
  const totalPixels = width * height;
  const luma = new Float32Array(totalPixels);
  const cb = new Float32Array(totalPixels);
  const cr = new Float32Array(totalPixels);

  for (let i = 0; i < totalPixels; i++) {
    const idx = i * 4;
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    luma[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    cb[i] = -0.1687 * r - 0.3313 * g + 0.5 * b;
    cr[i] = 0.5 * r - 0.4187 * g - 0.0813 * b;
  }

  const residualMap = new Float32Array(totalPixels);
  const chromaMap = new Float32Array(totalPixels);

  const cellSums = new Float64Array(GRID_ROWS * GRID_COLS);
  const cellCounts = new Uint32Array(GRID_ROWS * GRID_COLS);

  let sumResidual = 0;
  let sumChroma = 0;
  let highFreqPixelCount = 0;
  let interiorCount = 0;

  for (let y = 1; y < height - 1; y++) {
    const rowIdx = Math.min(GRID_ROWS - 1, Math.floor((y / height) * GRID_ROWS));
    for (let x = 1; x < width - 1; x++) {
      const p = y * width + x;
      const c = luma[p];
      const n = luma[p - width];
      const s = luma[p + width];
      const w = luma[p - 1];
      const e = luma[p + 1];
      const nw = luma[p - width - 1];
      const ne = luma[p - width + 1];
      const sw = luma[p + width - 1];
      const se = luma[p + width + 1];

      // 8-neighbor Laplacian isolates pixel-level spread-spectrum high-frequency jitter
      const laplacian = Math.abs(8 * c - (n + s + w + e + nw + ne + sw + se)) / 8;

      // Chroma high-pass residual (AI watermarks frequently modulate Cb/Cr imperceptibly)
      const cbLap = Math.abs(4 * cb[p] - (cb[p - 1] + cb[p + 1] + cb[p - width] + cb[p + width])) / 4;
      const crLap = Math.abs(4 * cr[p] - (cr[p - 1] + cr[p + 1] + cr[p - width] + cr[p + width])) / 4;
      const chromaRes = (cbLap + crLap) * 0.5;

      // Sobel gradient (luma + chroma) to attenuate legitimate object silhouettes & colorful sharp graphic overlays
      const gx = -nw + ne - 2 * w + 2 * e - sw + se;
      const gy = -nw - 2 * n - ne + sw + 2 * s + se;
      const cbx = Math.abs(cb[p + 1] - cb[p - 1]) + Math.abs(cb[p + width] - cb[p - width]);
      const crx = Math.abs(cr[p + 1] - cr[p - 1]) + Math.abs(cr[p + width] - cr[p - width]);
      const edgeMag = Math.max(Math.sqrt(gx * gx + gy * gy) / 8, (cbx + crx) * 0.42);
      const edgeAttenuation = 1 / (1 + Math.pow(edgeMag / 13, 1.8));

      const rawCombined = (laplacian * 0.65 + chromaRes * 1.15) * edgeAttenuation;
      const normalized = Math.min(1, rawCombined / 9.5);

      residualMap[p] = normalized;
      chromaMap[p] = Math.min(1, (chromaRes * edgeAttenuation) / 6.0);

      sumResidual += normalized;
      sumChroma += chromaMap[p];
      interiorCount++;
      if (normalized >= 0.24) {
        highFreqPixelCount++;
      }

      const colIdx = Math.min(GRID_COLS - 1, Math.floor((x / width) * GRID_COLS));
      const cellId = rowIdx * GRID_COLS + colIdx;
      cellSums[cellId] += normalized;
      cellCounts[cellId]++;
    }
  }

  const cells: CellMetric[] = [];
  let peakRegionEnergy = 0;
  let flaggedCellsCount = 0;

  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c < GRID_COLS; c++) {
      const cellId = r * GRID_COLS + c;
      const avg = cellCounts[cellId] > 0 ? cellSums[cellId] / cellCounts[cellId] : 0;
      const energy = Math.min(100, Math.round(avg * 165));
      const flagged = energy >= CELL_FLAG_THRESHOLD;
      if (flagged) flaggedCellsCount++;
      if (energy > peakRegionEnergy) peakRegionEnergy = energy;
      cells.push({ row: r, col: c, energy, flagged });
    }
  }

  const hotRegions = [...cells]
    .sort((a, b) => b.energy - a.energy)
    .slice(0, 3)
    .filter((c) => c.energy >= 20)
    .map((c) => `R${c.row + 1}·C${c.col + 1} (${c.energy}%)`);

  const hfNoiseDensityPct =
    interiorCount > 0 ? Number(((highFreqPixelCount / interiorCount) * 100).toFixed(1)) : 0;

  return {
    width,
    height,
    timestampSec,
    durationSec,
    hfNoiseDensityPct,
    flaggedCellsCount,
    totalCells: GRID_ROWS * GRID_COLS,
    peakRegionEnergy,
    meanResidual: interiorCount > 0 ? Number(((sumResidual / interiorCount) * 100).toFixed(1)) : 0,
    chromaResidualAvg: interiorCount > 0 ? Number(((sumChroma / interiorCount) * 100).toFixed(1)) : 0,
    hotRegions,
    cells,
    originalPixels: data,
    residualMap,
    chromaMap,
  };
}

function renderVisualizationToCanvas(
  canvas: HTMLCanvasElement | null,
  analysis: FrameAnalysisResult | null,
  mode: ViewMode
) {
  if (!canvas || !analysis) return;
  const { width, height, originalPixels, residualMap, chromaMap, cells } = analysis;
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const out = ctx.createImageData(width, height);
  const dst = out.data;

  for (let i = 0; i < width * height; i++) {
    const p = i * 4;
    const origR = originalPixels[p];
    const origG = originalPixels[p + 1];
    const origB = originalPixels[p + 2];
    const res = residualMap[i];
    const chr = chromaMap[i];

    if (mode === 'residual') {
      // Amplified 8x HF Laplacian + Chroma map on deep obsidian backdrop
      const boosted = Math.min(1, res * 2.1);
      const cBoost = Math.min(1, chr * 2.2);
      dst[p] = Math.round(14 + boosted * 241);
      dst[p + 1] = Math.round(18 + (1 - Math.abs(boosted - 0.5) * 1.4) * boosted * 150 + cBoost * 45);
      dst[p + 2] = Math.round(32 + cBoost * 220);
      dst[p + 3] = 255;
    } else if (mode === 'heatmap') {
      // Dim background slightly and inject thermal watermark noise heatmap
      const dim = 0.68;
      const intensity = Math.max(0, (res - 0.14) / 0.65);
      const clamped = Math.min(1, intensity);
      let heatR = 0;
      let heatG = 0;
      let heatB = 0;
      if (clamped > 0.65) {
        heatR = 255;
        heatG = Math.round(60 + (1 - clamped) * 260);
        heatB = 130;
      } else if (clamped > 0.3) {
        heatR = 245;
        heatG = 165;
        heatB = 25;
      } else if (clamped > 0.04) {
        heatR = 20;
        heatG = 215;
        heatB = 200;
      }
      const alpha = clamped > 0.04 ? Math.min(0.84, 0.22 + clamped * 0.7) : 0;
      dst[p] = Math.round(origR * dim * (1 - alpha) + heatR * alpha);
      dst[p + 1] = Math.round(origG * dim * (1 - alpha) + heatG * alpha);
      dst[p + 2] = Math.round(origB * dim * (1 - alpha) + heatB * alpha);
      dst[p + 3] = 255;
    } else {
      // Grid mode: clear frame with subtle desaturation
      dst[p] = Math.round(origR * 0.85);
      dst[p + 1] = Math.round(origG * 0.85);
      dst[p + 2] = Math.round(origB * 0.85);
      dst[p + 3] = 255;
    }
  }

  ctx.putImageData(out, 0, 0);

  // Draw regional overlay boxes
  const cellW = width / GRID_COLS;
  const cellH = height / GRID_ROWS;

  if (mode === 'grid' || mode === 'heatmap') {
    for (const cell of cells) {
      const x = cell.col * cellW;
      const y = cell.row * cellH;
      if (mode === 'grid') {
        ctx.fillStyle = cell.flagged
          ? 'rgba(244, 63, 94, 0.30)'
          : cell.energy >= 22
            ? 'rgba(245, 158, 11, 0.16)'
            : 'rgba(16, 185, 129, 0.05)';
        ctx.fillRect(x, y, cellW, cellH);

        ctx.strokeStyle = cell.flagged
          ? 'rgba(251, 113, 133, 0.85)'
          : 'rgba(148, 163, 184, 0.22)';
        ctx.lineWidth = cell.flagged ? 1.5 : 0.7;
        ctx.strokeRect(x + 0.5, y + 0.5, cellW - 1, cellH - 1);

        if (cell.energy >= 20) {
          ctx.font = 'bold 9px monospace';
          ctx.fillStyle = cell.flagged ? '#fda4af' : '#fde68a';
          ctx.fillText(`${cell.energy}`, x + 3, y + 11);
        }
      } else if (cell.flagged) {
        ctx.strokeStyle = 'rgba(244, 63, 94, 0.82)';
        ctx.lineWidth = 1.4;
        ctx.strokeRect(x + 1, y + 1, cellW - 2, cellH - 2);
      }
    }
  }
}

export const WatermarkNoiseVisualizer: React.FC<WatermarkNoiseVisualizerProps> = ({
  previewUrlBefore,
  previewUrlAfter,
  beforeFileName,
  afterFileName,
}) => {
  const [viewMode, setViewMode] = useState<ViewMode>('heatmap');
  const [samplePoint, setSamplePoint] = useState<SamplePoint>('mid');
  const [scanTrigger, setScanTrigger] = useState(0);

  const [beforeAnalysis, setBeforeAnalysis] = useState<FrameAnalysisResult | null>(null);
  const [afterAnalysis, setAfterAnalysis] = useState<FrameAnalysisResult | null>(null);
  const [loadingBefore, setLoadingBefore] = useState(false);
  const [loadingAfter, setLoadingAfter] = useState(false);
  const [errorBefore, setErrorBefore] = useState<string | null>(null);
  const [errorAfter, setErrorAfter] = useState<string | null>(null);

  const beforeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const afterCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const runScan = useCallback(async (url: string, target: 'before' | 'after', point: SamplePoint) => {
    if (target === 'before') {
      setLoadingBefore(true);
      setErrorBefore(null);
    } else {
      setLoadingAfter(true);
      setErrorAfter(null);
    }

    try {
      const frame = await extractVideoFramePixels(url, point);
      const analyzed = analyzeFrameHighFreqNoise(frame.imageData, frame.timestampSec, frame.durationSec);
      if (target === 'before') {
        setBeforeAnalysis(analyzed);
      } else {
        setAfterAnalysis(analyzed);
      }
    } catch (err: any) {
      const msg = err?.message || 'Gagal menganalisis frame video.';
      if (target === 'before') {
        setErrorBefore(msg);
      } else {
        setErrorAfter(msg);
      }
    } finally {
      if (target === 'before') {
        setLoadingBefore(false);
      } else {
        setLoadingAfter(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!previewUrlBefore) {
      setBeforeAnalysis(null);
      return;
    }
    void runScan(previewUrlBefore, 'before', samplePoint);
  }, [previewUrlBefore, samplePoint, scanTrigger, runScan]);

  useEffect(() => {
    if (!previewUrlAfter) {
      setAfterAnalysis(null);
      return;
    }
    void runScan(previewUrlAfter, 'after', samplePoint);
  }, [previewUrlAfter, samplePoint, scanTrigger, runScan]);

  useEffect(() => {
    renderVisualizationToCanvas(beforeCanvasRef.current, beforeAnalysis, viewMode);
  }, [beforeAnalysis, viewMode]);

  useEffect(() => {
    renderVisualizationToCanvas(afterCanvasRef.current, afterAnalysis, viewMode);
  }, [afterAnalysis, viewMode]);

  const densityReductionPct =
    beforeAnalysis && afterAnalysis && beforeAnalysis.hfNoiseDensityPct > 0
      ? Number(
          (
            ((beforeAnalysis.hfNoiseDensityPct - afterAnalysis.hfNoiseDensityPct) /
              beforeAnalysis.hfNoiseDensityPct) *
            100
          ).toFixed(1)
        )
      : null;

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3.5 border-b border-white/[0.06]">
        <div className="flex items-start sm:items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 flex items-center justify-center shrink-0">
            <ScanLine className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-white flex items-center gap-2 flex-wrap">
              <span>Peta Lapisan Noise High-Frequency</span>
              {beforeAnalysis && afterAnalysis && (
                <span
                  className={`text-xs font-mono tabular-nums font-medium ${
                    afterAnalysis.hfNoiseDensityPct <= beforeAnalysis.hfNoiseDensityPct
                      ? 'text-emerald-400'
                      : 'text-amber-300'
                  }`}
                >
                  <span aria-hidden="true" className="text-slate-600 mr-2">·</span>
                  {densityReductionPct !== null && densityReductionPct >= 0
                    ? `Reduksi ${densityReductionPct}%`
                    : `Selisih ${(afterAnalysis.hfNoiseDensityPct - beforeAnalysis.hfNoiseDensityPct).toFixed(1)}%`}
                </span>
              )}
            </h3>
            <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
              Membandingkan pola noise frekuensi tinggi dan residual warna antar frame sebelum &amp; sesudah pembersihan.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setScanTrigger((n) => n + 1)}
          disabled={loadingBefore || loadingAfter || !previewUrlBefore}
          className="w-full sm:w-auto min-h-[40px] sm:min-h-[36px] px-3.5 py-1.5 rounded-xl sm:rounded-lg bg-[#141c2e] hover:bg-[#1a243b] border border-white/[0.08] text-xs font-medium text-slate-200 flex items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer disabled:opacity-45 whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loadingBefore || loadingAfter ? 'animate-spin' : ''}`} />
          <span>Pindai Ulang</span>
        </button>
      </div>

      {/* Controls Bar: Mode & Sample Timestamp */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 bg-[#090d16] border border-white/[0.06] rounded-xl p-2">
        <div className="grid grid-cols-3 sm:flex items-center gap-1 w-full sm:w-auto">
          <span className="hidden sm:inline text-xs text-slate-500 px-2">Tampilan</span>
          {(
            [
              { id: 'heatmap', label: 'Heatmap', icon: Sparkles },
              { id: 'residual', label: 'Residual', icon: Layers },
              { id: 'grid', label: 'Grid 8×12', icon: Grid },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = viewMode === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setViewMode(item.id)}
                className={`min-h-[40px] sm:min-h-[34px] px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/25'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.04] border border-transparent'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-4 sm:flex items-center gap-1 w-full sm:w-auto">
          <span className="hidden sm:inline text-xs text-slate-500 px-2">Frame</span>
          {(
            [
              { id: 'start', label: 'Awal' },
              { id: 'q1', label: '25%' },
              { id: 'mid', label: '50%' },
              { id: 'q3', label: '75%' },
            ] as const
          ).map((pt) => (
            <button
              key={pt.id}
              type="button"
              onClick={() => setSamplePoint(pt.id)}
              className={`min-h-[40px] sm:min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-mono tabular-nums font-medium transition-colors duration-150 cursor-pointer flex items-center justify-center whitespace-nowrap shrink-0 ${
                samplePoint === pt.id
                  ? 'bg-[#162035] text-white border border-white/[0.08]'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.04] border border-transparent'
              }`}
            >
              {pt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Legend */}
      <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2.5 sm:gap-4 text-xs text-slate-400 px-1">
        <span className="flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-sm bg-emerald-400 inline-block shrink-0" />
          <span>Organik</span>
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-sm bg-cyan-400 inline-block shrink-0" />
          <span>Tekstur Mikro</span>
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-sm bg-amber-400 inline-block shrink-0" />
          <span>Noise Moderat</span>
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-sm bg-rose-500 inline-block shrink-0" />
          <span>Energi ≥ {CELL_FLAG_THRESHOLD}%</span>
        </span>
      </div>

      {/* Side-by-Side Before & After Canvases */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
        {/* BEFORE */}
        <div className="bg-[#090d16] border border-white/[0.06] rounded-xl p-3.5 sm:p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2 border-b border-white/[0.06] pb-2.5">
            <span className="text-xs font-semibold text-slate-200 flex items-center gap-1.5 min-w-0 truncate">
              <Eye className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span className="truncate">
                Sebelum {beforeFileName ? `· ${beforeFileName}` : ''}
              </span>
            </span>
            {beforeAnalysis && (
              <span className="text-xs font-mono tabular-nums text-slate-400 shrink-0">
                {beforeAnalysis.timestampSec.toFixed(2)}s
              </span>
            )}
          </div>

          <div className="relative bg-black/90 rounded-lg overflow-hidden min-h-[180px] sm:min-h-[210px] flex items-center justify-center flex-1">
            {loadingBefore && (
              <div className="text-xs text-slate-300 flex items-center gap-2 py-10">
                <RefreshCw className="w-4 h-4 animate-spin text-emerald-400" />
                <span>Menganalisis frame input...</span>
              </div>
            )}
            {!loadingBefore && errorBefore && (
              <div className="text-xs text-rose-400 p-4 text-center">{errorBefore}</div>
            )}
            {!loadingBefore && !errorBefore && beforeAnalysis && (
              <canvas
                ref={beforeCanvasRef}
                className="max-h-56 sm:max-h-72 w-auto max-w-full object-contain mx-auto block"
              />
            )}
          </div>

          {beforeAnalysis && (
            <dl className="grid grid-cols-3 gap-2.5 sm:gap-3 pt-1 text-xs font-mono tabular-nums">
              <div>
                <dt className="text-[11px] font-sans text-slate-400">Kepadatan HF</dt>
                <dd className={beforeAnalysis.hfNoiseDensityPct > 18 ? 'text-rose-400 font-semibold mt-0.5' : 'text-amber-300 font-semibold mt-0.5'}>
                  {beforeAnalysis.hfNoiseDensityPct}%
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-sans text-slate-400">Sel Terflagging</dt>
                <dd className={beforeAnalysis.flaggedCellsCount > 8 ? 'text-rose-400 font-semibold mt-0.5' : 'text-amber-300 font-semibold mt-0.5'}>
                  {beforeAnalysis.flaggedCellsCount} / {beforeAnalysis.totalCells}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-sans text-slate-400">Peak Energy</dt>
                <dd className="text-rose-300 font-semibold mt-0.5">{beforeAnalysis.peakRegionEnergy}%</dd>
              </div>
            </dl>
          )}
          {beforeAnalysis && beforeAnalysis.hotRegions.length > 0 && (
            <div className="text-xs font-mono text-amber-300/90 pt-2 border-t border-white/[0.06] flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-400" />
              <span className="truncate">Sektor tertinggi: {beforeAnalysis.hotRegions.join(' · ')}</span>
            </div>
          )}
        </div>

        {/* AFTER */}
        <div className="bg-[#090d16] border border-white/[0.06] rounded-xl p-3.5 sm:p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2 border-b border-white/[0.06] pb-2.5">
            <span className="text-xs font-semibold text-slate-200 flex items-center gap-1.5 min-w-0 truncate">
              <Eye className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span className="truncate">
                Sesudah {afterFileName ? `· ${afterFileName}` : ''}
              </span>
            </span>
            {afterAnalysis && (
              <span className="text-xs font-mono tabular-nums text-slate-400 shrink-0">
                {afterAnalysis.timestampSec.toFixed(2)}s
              </span>
            )}
          </div>

          <div className="relative bg-black/90 rounded-lg overflow-hidden min-h-[180px] sm:min-h-[210px] flex items-center justify-center flex-1">
            {!previewUrlAfter && (
              <div className="text-xs text-slate-500 text-center px-6 py-10 leading-relaxed">
                Proses video terlebih dahulu untuk melihat peta residual sesudah pembersihan.
              </div>
            )}
            {previewUrlAfter && loadingAfter && (
              <div className="text-xs text-slate-300 flex items-center gap-2 py-10">
                <RefreshCw className="w-4 h-4 animate-spin text-emerald-400" />
                <span>Memindai frame hasil...</span>
              </div>
            )}
            {previewUrlAfter && !loadingAfter && errorAfter && (
              <div className="text-xs text-rose-400 p-4 text-center">{errorAfter}</div>
            )}
            {previewUrlAfter && !loadingAfter && !errorAfter && afterAnalysis && (
              <canvas
                ref={afterCanvasRef}
                className="max-h-56 sm:max-h-72 w-auto max-w-full object-contain mx-auto block"
              />
            )}
          </div>

          {afterAnalysis && (
            <dl className="grid grid-cols-3 gap-2.5 sm:gap-3 pt-1 text-xs font-mono tabular-nums">
              <div>
                <dt className="text-[11px] font-sans text-slate-400">Kepadatan HF</dt>
                <dd className={afterAnalysis.flaggedCellsCount <= (beforeAnalysis?.flaggedCellsCount ?? 999) ? 'text-emerald-400 font-semibold mt-0.5' : 'text-amber-300 font-semibold mt-0.5'}>
                  {afterAnalysis.hfNoiseDensityPct}%
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-sans text-slate-400">Sel Terflagging</dt>
                <dd className={afterAnalysis.flaggedCellsCount <= 8 ? 'text-emerald-400 font-semibold mt-0.5' : 'text-amber-300 font-semibold mt-0.5'}>
                  {afterAnalysis.flaggedCellsCount} / {afterAnalysis.totalCells}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-sans text-slate-400">Peak Energy</dt>
                <dd className="text-emerald-300 font-semibold mt-0.5">{afterAnalysis.peakRegionEnergy}%</dd>
              </div>
            </dl>
          )}

          {beforeAnalysis && afterAnalysis && (
            <div className="text-xs font-mono tabular-nums pt-2 border-t border-white/[0.06] flex flex-wrap items-center justify-between gap-2 text-emerald-300">
              <span className="flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
                <span>
                  Sel: {beforeAnalysis.flaggedCellsCount} → {afterAnalysis.flaggedCellsCount}
                </span>
              </span>
              <span className="font-medium">
                Peak {beforeAnalysis.peakRegionEnergy}% → {afterAnalysis.peakRegionEnergy}%
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
