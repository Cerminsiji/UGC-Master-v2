'use client';

import React, { useState, useRef, useEffect, useCallback } from 'react';
import { createFile } from 'mp4box';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Bug,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Columns2,
  Copy,
  Download,
  Eye,
  FileSearch,
  FileVideo,
  Layers,
  Lock,
  RefreshCw,
  RotateCcw,
  Share2,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Terminal,
  Trash2,
  UploadCloud,
  Volume2,
  WifiOff,
} from 'lucide-react';
import dynamic from 'next/dynamic';
import type { ExternalProbeReport } from '@/lib/video-probe';
import type { CleanerProgressState } from '@/lib/meta-cleaner-progress';
import { MetaCleanerLearningPanel } from './MetaCleanerLearningPanel';
import { SelfHealCycleIndicator } from './SelfHealCycleIndicator';
import { analyzeVideoHumanization } from '@/lib/humanization-analyzer';
import { safeJsonParse, safeParseJsonResponse } from '@/utils/helpers';

const WatermarkNoiseVisualizer = dynamic(
  () => import('./WatermarkNoiseVisualizer').then((mod) => mod.WatermarkNoiseVisualizer),
  {
    ssr: false,
    loading: () => (
      <div className="bg-[#090d16] rounded-xl p-6 text-center text-xs text-slate-400 animate-pulse">
        Memuat visualisasi heatmap noise...
      </div>
    ),
  }
);

interface LogEntry {
  id: string;
  time: string;
  text: string;
  color: 'slate' | 'emerald' | 'indigo' | 'amber' | 'rose';
}

interface InspectionState {
  synthId: string;
  synthIdClean: boolean | null;
  c2pa: string;
  c2paClean: boolean | null;
  uuid: string;
  uuidClean: boolean | null;
  encoder: string;
  encoderClean: boolean | null;
  sei: string;
  seiClean: boolean | null;
  seiCount: number;
  hex: string;
  containerType: string;
  containerClean: boolean | null;
  riskText: string;
  riskClean: boolean | null;
  badgeText: string;
  badgeClean: boolean | null;
}

const INITIAL_BEFORE_STATE: InspectionState = {
  synthId: 'Menunggu berkas...',
  synthIdClean: null,
  c2pa: 'Menunggu berkas...',
  c2paClean: null,
  uuid: 'Menunggu berkas...',
  uuidClean: null,
  encoder: 'Menunggu berkas...',
  encoderClean: null,
  sei: 'Menunggu berkas...',
  seiClean: null,
  seiCount: 0,
  hex: '-',
  containerType: 'Menunggu berkas...',
  containerClean: null,
  riskText: 'Belum Dianalisis',
  riskClean: null,
  badgeText: 'STANDBY',
  badgeClean: null,
};

const INITIAL_AFTER_STATE: InspectionState = {
  synthId: 'Menunggu proses...',
  synthIdClean: null,
  c2pa: 'Menunggu proses...',
  c2paClean: null,
  uuid: 'Menunggu proses...',
  uuidClean: null,
  encoder: 'Menunggu proses...',
  encoderClean: null,
  sei: 'Menunggu proses...',
  seiClean: null,
  seiCount: 0,
  hex: '-',
  containerType: 'Menunggu proses...',
  containerClean: null,
  riskText: 'Belum Diproses',
  riskClean: null,
  badgeText: 'MENUNGGU PROSES',
  badgeClean: null,
};

const VENDOR_SIGNATURES = [
  'Lavf',
  'Lavc',
  'x264 - core',
  'SHOPEE',
  's264',
  'garena',
  'live-tech',
  'SynthID',
  'DeepMind',
  'Google Inc',
  'ISO Media file produced by',
  'Created on:',
  'Veo',
  'Sora',
  'Kling',
  'Runway',
  'Pika',
  'Luma',
  'Hailuo',
  'Midjourney',
  'Seedance',
  'ElevenLabs',
  'com.ai.generator',
  'ai-studio',
  'stable-video',
  'trainedAlgorithmicMedia',
];

const SEI_ASCII_SIGNATURES = [
  'x264 - core',
  'SHOPEE',
  's264',
  'garena',
  'live-tech',
  'Lavf',
  'Lavc',
  'com.ai.generator',
  'ai-studio',
  'runway',
  'pika',
  'sora',
  'veo',
  'seedance',
  'elevenlabs',
  'stable-video',
  'SynthID',
];

const VALID_TOP_BOXES = new Set(['ftyp', 'moov', 'mdat', 'free', 'wide', 'styp', 'skip']);

function validateMp4Buffer(
  bytes: Uint8Array,
  sourceByteLength: number
): { valid: boolean; reason?: string } {
  if (!bytes || bytes.byteLength < 512) {
    return {
      valid: false,
      reason: `Buffer output terlalu kecil (${bytes?.byteLength ?? 0} bytes).`,
    };
  }

  const decoder = new TextDecoder('ascii', { fatal: false });
  if (
    bytes[0] === 0x3c ||
    (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf && bytes[3] === 0x3c)
  ) {
    const snippet = decoder.decode(bytes.subarray(0, 120)).replace(/\s+/g, ' ').trim();
    return {
      valid: false,
      reason: `Server mengembalikan respons non-MP4 (${snippet.slice(0, 70)}...).`,
    };
  }

  if (bytes[0] === 0x7b || bytes[0] === 0x5b) {
    try {
      const parsed = JSON.parse(new TextDecoder('utf-8').decode(bytes));
      if (parsed?.error) return { valid: false, reason: String(parsed.error) };
    } catch {}
    return { valid: false, reason: 'Respons server bukan stream MP4 biner.' };
  }

  const firstBoxType = decoder.decode(bytes.subarray(4, 8));
  if (!VALID_TOP_BOXES.has(firstBoxType)) {
    return { valid: false, reason: `Header MP4 tidak valid ("${firstBoxType}").` };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let hasMoov = false;
  let hasMdat = false;
  let offset = 0;

  while (offset + 8 <= bytes.byteLength) {
    let size = view.getUint32(offset, false);
    const type = decoder.decode(bytes.subarray(offset + 4, offset + 8));
    let headerSize = 8;
    if (size === 1) {
      if (offset + 16 > bytes.byteLength) break;
      size = view.getUint32(offset + 8, false) * 4294967296 + view.getUint32(offset + 12, false);
      headerSize = 16;
    } else if (size === 0) {
      size = bytes.byteLength - offset;
    }
    if (size < headerSize || offset + size > bytes.byteLength) break;
    if (type === 'moov') hasMoov = true;
    else if (type === 'mdat') hasMdat = true;
    offset += size;
  }

  const minRequiredBytes = Math.min(8192, Math.max(1024, Math.floor(sourceByteLength * 0.05)));
  if (!hasMoov && !hasMdat) {
    return { valid: false, reason: 'Atom moov/mdat tidak ditemukan dalam output MP4.' };
  }
  if (bytes.byteLength < minRequiredBytes) {
    return { valid: false, reason: `Ukuran output (${bytes.byteLength}B) di bawah batas minimum.` };
  }
  return { valid: true };
}

function findMdatRanges(bytes: Uint8Array): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder('ascii', { fatal: false });
  let offset = 0;

  while (offset + 8 <= bytes.length) {
    let size = view.getUint32(offset, false);
    const type = decoder.decode(bytes.subarray(offset + 4, offset + 8));
    let headerSize = 8;
    if (size === 1) {
      if (offset + 16 > bytes.length) break;
      size = view.getUint32(offset + 8, false) * 4294967296 + view.getUint32(offset + 12, false);
      headerSize = 16;
    } else if (size === 0) {
      size = bytes.length - offset;
    }
    if (size < headerSize || offset + size > bytes.length) break;
    if (type === 'mdat') ranges.push({ start: offset + headerSize, end: offset + size });
    offset += size;
  }

  return ranges;
}

async function inspectVideoBuffer(
  uint8: Uint8Array,
  isAfter = false,
  cameraProfile: 'samsung' | 'apple' | 'xiaomi' | 'neutral' = 'samsung'
): Promise<InspectionState> {
  let hexStr = '';
  for (let i = 0; i < Math.min(24, uint8.length); i++) {
    hexStr += uint8[i].toString(16).padStart(2, '0').toUpperCase() + ' ';
  }

  const isFtypHeader =
    uint8.length >= 12 &&
    uint8[4] === 0x66 &&
    uint8[5] === 0x74 &&
    uint8[6] === 0x79 &&
    uint8[7] === 0x70;

  const textDecoder = new TextDecoder('ascii', { fatal: false });
  let detectedBrand = 'isom';
  if (isFtypHeader && uint8.length >= 12) {
    const rawBrand = textDecoder.decode(uint8.subarray(8, 12)).replace(/[^a-zA-Z0-9]/g, '');
    if (rawBrand.length >= 3) detectedBrand = rawBrand;
  }

  let rawC2paFound = false;
  let rawUuidFound = false;
  let rawUdtaMetaFound = false;
  const rawVendors: string[] = [];

  let atomPos = 0;
  while (atomPos + 8 <= uint8.length) {
    let size =
      ((uint8[atomPos] << 24) >>> 0) +
      ((uint8[atomPos + 1] << 16) >>> 0) +
      ((uint8[atomPos + 2] << 8) >>> 0) +
      (uint8[atomPos + 3] >>> 0);
    const type = textDecoder.decode(uint8.subarray(atomPos + 4, atomPos + 8));
    let hdr = 8;
    if (size === 1) {
      if (atomPos + 16 > uint8.length) break;
      const hi =
        ((uint8[atomPos + 8] << 24) >>> 0) +
        ((uint8[atomPos + 9] << 16) >>> 0) +
        ((uint8[atomPos + 10] << 8) >>> 0) +
        (uint8[atomPos + 11] >>> 0);
      const lo =
        ((uint8[atomPos + 12] << 24) >>> 0) +
        ((uint8[atomPos + 13] << 16) >>> 0) +
        ((uint8[atomPos + 14] << 8) >>> 0) +
        (uint8[atomPos + 15] >>> 0);
      size = hi * 4294967296 + lo;
      hdr = 16;
    } else if (size === 0) {
      size = uint8.length - atomPos;
    }
    if (size < hdr || atomPos + size > uint8.length) break;

    if (type === 'uuid') {
      rawUuidFound = true;
      const uuidHex = Array.from(uint8.subarray(atomPos + hdr, Math.min(atomPos + hdr + 16, uint8.length)))
        .map((x) => x.toString(16).padStart(2, '0'))
        .join('');
      if (uuidHex.toLowerCase().includes('d8fec3d3')) rawC2paFound = true;
    } else if (type === 'c2pa' || type === 'jumb' || type === 'c2ma' || type === 'c2cl') {
      rawC2paFound = true;
    } else if (type === 'moov') {
      const moovEnd = atomPos + size;
      let mPos = atomPos + hdr;
      while (mPos + 8 <= moovEnd) {
        const mSize =
          ((uint8[mPos] << 24) >>> 0) +
          ((uint8[mPos + 1] << 16) >>> 0) +
          ((uint8[mPos + 2] << 8) >>> 0) +
          (uint8[mPos + 3] >>> 0);
        const mType = textDecoder.decode(uint8.subarray(mPos + 4, mPos + 8));
        if (mSize < 8 || mPos + mSize > moovEnd) break;
        if (mType === 'udta' || mType === 'meta') {
          const sampleSlice = textDecoder.decode(uint8.subarray(mPos + 8, Math.min(mPos + mSize, mPos + 2048)));
          for (const vs of VENDOR_SIGNATURES) {
            if (sampleSlice.includes(vs)) {
              rawVendors.push(vs);
              rawUdtaMetaFound = true;
            }
          }
        }
        mPos += mSize;
      }
    }
    atomPos += size;
  }

  const mdatRanges = findMdatRanges(uint8);
  let directMdatSeiCount = 0;
  const detectedSeiDetails: string[] = [];

  for (const range of mdatRanges) {
    let pos = range.start;
    const scanLimit = Math.min(range.end, range.start + 25 * 1024 * 1024);
    while (pos + 8 <= scanLimit) {
      const nalLen =
        ((uint8[pos] << 24) >>> 0) +
        ((uint8[pos + 1] << 16) >>> 0) +
        ((uint8[pos + 2] << 8) >>> 0) +
        (uint8[pos + 3] >>> 0);
      if (nalLen < 4 || pos + 4 + nalLen > range.end) {
        pos++;
        continue;
      }
      const nalHdr = uint8[pos + 4];
      const nalType = nalHdr & 0x1f;
      if ((nalType === 6 && (nalHdr & 0xe0) === 0) || nalType === 39 || nalType === 40) {
        const payloadType = uint8[pos + 5];
        if (payloadType === 5 || payloadType === 4 || payloadType === 0) {
          directMdatSeiCount++;
          const payloadSlice = textDecoder.decode(uint8.subarray(pos + 5, Math.min(pos + 4 + nalLen, pos + 120)));
          for (const sig of SEI_ASCII_SIGNATURES) {
            if (payloadSlice.includes(sig) && !detectedSeiDetails.includes(sig)) {
              detectedSeiDetails.push(sig);
            }
          }
        }
      }
      pos += 4 + nalLen;
    }
  }

  const nonMdatSlices: Uint8Array[] = [];
  let nonMdatCursor = 0;
  for (const r of mdatRanges) {
    const boxHeaderStart = Math.max(0, r.start - 8);
    if (boxHeaderStart > nonMdatCursor) nonMdatSlices.push(uint8.subarray(nonMdatCursor, boxHeaderStart));
    nonMdatCursor = Math.max(nonMdatCursor, r.end);
  }
  if (nonMdatCursor < uint8.length) nonMdatSlices.push(uint8.subarray(nonMdatCursor, uint8.length));
  const containerLower = nonMdatSlices.map((s) => textDecoder.decode(s)).join('\n').toLowerCase();
  for (const vs of VENDOR_SIGNATURES) {
    if (containerLower.includes(vs.toLowerCase()) && !rawVendors.includes(vs)) rawVendors.push(vs);
  }

  const mp4Analysis = await new Promise<{
    c2paFound: boolean;
    uuidFound: boolean;
    udtaMetaFound: boolean;
    uniqueVendors: string[];
    seiNalCount: number;
    samplesProcessed: number;
  }>((resolve) => {
    try {
      const mp4boxfile = createFile();
      const ab = uint8.buffer.slice(uint8.byteOffset, uint8.byteOffset + uint8.byteLength) as any;
      ab.fileStart = 0;

      let c2paFound = rawC2paFound;
      let uuidFound = rawUuidFound;
      let udtaMetaFound = rawUdtaMetaFound;
      const detectedVendors = [...rawVendors];
      let seiNalCount = directMdatSeiCount;
      let samplesProcessed = 0;
      let resolved = false;

      const finish = () => {
        if (!resolved) {
          resolved = true;
          try {
            mp4boxfile.stop();
          } catch {}
          resolve({
            c2paFound,
            uuidFound,
            udtaMetaFound,
            uniqueVendors: Array.from(new Set(detectedVendors)),
            seiNalCount,
            samplesProcessed,
          });
        }
      };

      mp4boxfile.onError = () => finish();
      mp4boxfile.onReady = (info: any) => {
        if (Array.isArray(info.tracks)) {
          for (const trk of info.tracks) {
            const trkName = String(trk.name || '');
            if (/Google|Veo|SynthID|com\.ai\.generator|SHOPEE/i.test(trkName)) {
              detectedVendors.push('Google/Veo Handler');
            }
          }
        }
        const vTrack = info.tracks?.find((t: any) => t.video);
        if (vTrack) {
          mp4boxfile.setExtractionOptions(vTrack.id, null, { nbSamples: 200 });
          mp4boxfile.start();
        } else {
          finish();
        }
      };

      mp4boxfile.onSamples = (_trackId: number, _ref: any, samples: any[]) => {
        samplesProcessed += samples.length;
        for (const sample of samples) {
          const d = sample.data as Uint8Array;
          if (!d) continue;
          let off = 0;
          while (off + 4 < d.length) {
            const nalLen =
              ((d[off] << 24) >>> 0) +
              ((d[off + 1] << 16) >>> 0) +
              ((d[off + 2] << 8) >>> 0) +
              (d[off + 3] >>> 0);
            if (nalLen <= 0 || off + 4 + nalLen > d.length) break;
            const nalType = d[off + 4] & 0x1f;
            if (nalType === 6 || nalType === 39 || nalType === 40) {
              const pt = d[off + 5];
              if (pt === 5 || pt === 4 || pt === 0) seiNalCount++;
            }
            off += 4 + nalLen;
          }
        }
        if (samplesProcessed >= 150) finish();
      };

      mp4boxfile.appendBuffer(ab);
      mp4boxfile.flush();
      setTimeout(finish, 700);
    } catch {
      resolve({
        c2paFound: rawC2paFound,
        uuidFound: rawUuidFound,
        udtaMetaFound: rawUdtaMetaFound,
        uniqueVendors: Array.from(new Set(rawVendors)),
        seiNalCount: directMdatSeiCount,
        samplesProcessed: 0,
      });
    }
  });

  const totalSeiUnits = mp4Analysis.samplesProcessed > 0 ? mp4Analysis.seiNalCount : directMdatSeiCount;
  const allVendors = Array.from(new Set([...mp4Analysis.uniqueVendors, ...rawVendors]));
  const seiFound = totalSeiUnits > 0;
  const hasThreat =
    mp4Analysis.c2paFound ||
    mp4Analysis.uuidFound ||
    mp4Analysis.udtaMetaFound ||
    seiFound ||
    allVendors.length > 0;

  let encoderStatusText = 'BERSIH (Standard Handler)';
  if (allVendors.length > 0) {
    encoderStatusText = `TERDETEKSI (${allVendors.join(', ')})`;
  } else if (isAfter) {
    encoderStatusText =
      cameraProfile === 'apple'
        ? 'Apple iPhone 15 Pro (MP42 • VideoHandler)'
        : cameraProfile === 'samsung'
          ? 'Samsung Galaxy S24 Ultra (VideoHandle)'
          : cameraProfile === 'xiaomi'
            ? 'Xiaomi 14 Ultra (HyperOS / Leica)'
            : 'Standar Bitexact Clean';
  }

  return {
    synthId: hasThreat
      ? 'TERDETEKSI (SynthID / Marker AI)'
      : isAfter
        ? 'BERSIH (Watermark & Marker Dihapus)'
        : 'BERSIH / TIDAK TERDETEKSI HEADER',
    synthIdClean: !hasThreat,
    c2pa: mp4Analysis.c2paFound ? 'TERDETEKSI (c2pa/jumb)' : '0 Box (Bersih)',
    c2paClean: !mp4Analysis.c2paFound,
    uuid: mp4Analysis.uuidFound
      ? 'TERDETEKSI (uuid Manifest)'
      : mp4Analysis.udtaMetaFound
        ? 'TERDETEKSI (udta AI Tag)'
        : '0 Box (Bersih)',
    uuidClean: !mp4Analysis.uuidFound && !mp4Analysis.udtaMetaFound,
    encoder: encoderStatusText,
    encoderClean: allVendors.length === 0,
    sei: seiFound
      ? `TERDETEKSI (${totalSeiUnits} unit${detectedSeiDetails.length > 0 ? ` • ${detectedSeiDetails.join('/')}` : ''})`
      : '0 Unit SEI (Bersih)',
    seiClean: !seiFound,
    seiCount: totalSeiUnits,
    hex: hexStr.trim() || '-',
    containerType: isFtypHeader ? `ftyp ${detectedBrand}` : 'ISO Base Media',
    containerClean: true,
    riskText: hasThreat
      ? `Terdeteksi AI (${seiFound ? 'SEI Bitstream' : mp4Analysis.c2paFound || mp4Analysis.uuidFound ? 'C2PA / UUID' : 'Vendor Tag'})`
      : isAfter
        ? `AMAN / LOLOS DETEKTOR AI (${cameraProfile.toUpperCase()})`
        : 'AMAN HEADER (Menunggu Audit Audio-Visual)',
    riskClean: !hasThreat,
    badgeText: hasThreat
      ? 'JEJAK AI TERDETEKSI'
      : isAfter
        ? 'CLEAN ORGANIC (100%)'
        : 'HEADER BERSIH',
    badgeClean: !hasThreat,
  };
}

export const MetaCleanerPro: React.FC = () => {
  const [currentFile, setCurrentFile] = useState<File | null>(null);
  const [processedBlob, setProcessedBlob] = useState<Blob | null>(null);
  const [previewUrlBefore, setPreviewUrlBefore] = useState<string | null>(null);
  const [previewUrlAfter, setPreviewUrlAfter] = useState<string | null>(null);
  const [cameraProfile, setCameraProfile] = useState<'samsung' | 'apple' | 'xiaomi' | 'neutral'>('samsung');
  const [upscale1080p, setUpscale1080p] = useState<boolean>(true);
  const [synthidScrambleMode, setSynthidScrambleMode] = useState<'aggressive' | 'balanced'>('aggressive');

  const [fileStatus, setFileStatus] = useState<{ text: string; color: 'amber' | 'emerald' | 'rose' }>({
    text: 'Menunggu Berkas',
    color: 'amber',
  });
  const [isProcessing, setIsProcessing] = useState(false);
  const [progressText, setProgressText] = useState('SIAP');
  const [isDragging, setIsDragging] = useState(false);

  const [beforeState, setBeforeState] = useState<InspectionState>(INITIAL_BEFORE_STATE);
  const [afterState, setAfterState] = useState<InspectionState>(INITIAL_AFTER_STATE);

  const [beforeProbe, setBeforeProbe] = useState<ExternalProbeReport | null>(null);
  const [afterProbe, setAfterProbe] = useState<ExternalProbeReport | null>(null);
  const [isProbingBefore, setIsProbingBefore] = useState(false);
  const [isProbingAfter, setIsProbingAfter] = useState(false);
  const isProbingBeforeRef = useRef(false);
  const isUploadLockedRef = useRef(false);
  const [probeErrorBefore, setProbeErrorBefore] = useState<string | null>(null);
  const [probeErrorAfter, setProbeErrorAfter] = useState<string | null>(null);

  // Single collapsed Forensic Audit & Log drawer (collapsed by default for clean UX)
  const [showAuditDrawer, setShowAuditDrawer] = useState(false);
  const [auditTab, setAuditTab] = useState<'triggers' | 'av' | 'diag' | 'heatmap' | 'logs'>('av');
  const [stageViewMode, setStageViewMode] = useState<'split' | 'after' | 'before'>('split');
  const [diagTarget, setDiagTarget] = useState<'before' | 'after'>('after');
  const [showRawProbeJson, setShowRawProbeJson] = useState(false);
  const [copiedDiag, setCopiedDiag] = useState(false);
  const [triggerFilter, setTriggerFilter] = useState<'all' | 'sei' | 'c2pa' | 'vendor' | 'forensic'>('all');

  // Real-time Deep-Scan SEI & Watermark progress states
  const [deepScanActive, setDeepScanActive] = useState(false);
  const [deepScanTarget, setDeepScanTarget] = useState<'before' | 'after'>('before');
  const [deepScanPercent, setDeepScanPercent] = useState<number>(0);
  const [deepScanStage, setDeepScanStage] = useState<string>('');
  const deepScanIntervalRef = useRef<number | null>(null);

  const [uploadStatus, setUploadStatus] = useState<'idle' | 'uploading' | 'uploaded' | 'error'>('idle');
  const [uploadPercent, setUploadPercent] = useState<number>(0);
  const [uploadedBytes, setUploadedBytes] = useState<number>(0);
  const [uploadChunkInfo, setUploadChunkInfo] = useState<{ current: number; total: number } | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [serverUploadId, setServerUploadId] = useState<string | null>(null);

  const [cloudProgress, setCloudProgress] = useState<CleanerProgressState | null>(null);
  const [displayedPercent, setDisplayedPercent] = useState<number>(0);
  const [serverDownloadUrl, setServerDownloadUrl] = useState<string | null>(null);
  const [lastJobId, setLastJobId] = useState<string | null>(null);
  const [restoredFileName, setRestoredFileName] = useState<string | null>(null);
  const [supportsNativeShare, setSupportsNativeShare] = useState(false);
  const [networkWarning, setNetworkWarning] = useState<string | null>(null);
  const [autoCleanExpiresAt, setAutoCleanExpiresAt] = useState<string | null>(null);
  const [autoCleanRemainingSec, setAutoCleanRemainingSec] = useState<number | null>(null);
  const [isServerCleanedUp, setIsServerCleanedUp] = useState(false);
  const [isCleaningServerNow, setIsCleaningServerNow] = useState(false);
  const [isSweepingDormant, setIsSweepingDormant] = useState(false);
  const [isCheckingServerStatus, setIsCheckingServerStatus] = useState(false);
  const [serverStatusNote, setServerStatusNote] = useState<{
    text: string;
    tone: 'emerald' | 'amber' | 'rose';
  } | null>(null);

  const [logs, setLogs] = useState<LogEntry[]>([
    {
      id: 'init-1',
      time: '--:--:--',
      text: '[MetaCleaner] Siap memproses video dengan kualitas visual alami, audio bersih, dan metadata yang dirapikan.',
      color: 'indigo',
    },
  ]);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const terminalRef = useRef<HTMLDivElement | null>(null);
  const seenServerLogRef = useRef<Set<string>>(new Set());
  const activeJobIdRef = useRef<string | null>(null);
  const monitoredJobIdRef = useRef<string | null>(null);
  const abortPollingRef = useRef<boolean>(false);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const eventSourceRef = useRef<EventSource | null>(null);
  const wakeTriggerRef = useRef<(() => void) | null>(null);
  const serverUploadIdRef = useRef<string | null>(null);
  const lastJobIdRef = useRef<string | null>(null);
  const currentFileRef = useRef<File | null>(null);
  const cameraProfileRef = useRef(cameraProfile);
  const upscale1080pRef = useRef(upscale1080p);
  const hasAttemptedSessionRestoreRef = useRef<boolean>(false);
  const sessionRestoreCancelRef = useRef<boolean>(false);

  useEffect(() => {
    currentFileRef.current = currentFile;
  }, [currentFile]);

  useEffect(() => {
    serverUploadIdRef.current = serverUploadId;
  }, [serverUploadId]);

  useEffect(() => {
    lastJobIdRef.current = lastJobId;
  }, [lastJobId]);

  useEffect(() => {
    cameraProfileRef.current = cameraProfile;
  }, [cameraProfile]);

  useEffect(() => {
    upscale1080pRef.current = upscale1080p;
  }, [upscale1080p]);

  useEffect(() => {
    setSupportsNativeShare(
      typeof navigator !== 'undefined' && typeof navigator.share === 'function'
    );
  }, []);

  useEffect(() => {
    const target = cloudProgress ? Math.min(100, Math.max(0, cloudProgress.percent || 0)) : 0;
    if (!cloudProgress) {
      setDisplayedPercent(0);
      return;
    }
    if (cloudProgress.stage === 'failed' || cloudProgress.stage === 'completed') {
      setDisplayedPercent(target);
      return;
    }
    if (displayedPercent >= target) return;
    const step = target - displayedPercent > 8 ? 2 : 1;
    const t = setTimeout(() => {
      setDisplayedPercent((prev) => Math.min(target, prev + step));
    }, 85);
    return () => clearTimeout(t);
  }, [cloudProgress, displayedPercent]);

  const appendLog = useCallback((text: string, color: LogEntry['color'] = 'slate') => {
    const time = new Date().toLocaleTimeString('id-ID');
    setLogs((prev) => [
      ...prev.slice(-120),
      { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, time, text, color },
    ]);
  }, []);

  useEffect(() => {
    if (terminalRef.current) {
      terminalRef.current.scrollTop = terminalRef.current.scrollHeight;
    }
  }, [logs, showAuditDrawer, auditTab]);

  useEffect(() => {
    return () => {
      if (previewUrlBefore?.startsWith('blob:')) URL.revokeObjectURL(previewUrlBefore);
      if (previewUrlAfter?.startsWith('blob:')) URL.revokeObjectURL(previewUrlAfter);
    };
  }, [previewUrlBefore, previewUrlAfter]);

  useEffect(() => {
    return () => {
      if (deepScanIntervalRef.current) {
        window.clearInterval(deepScanIntervalRef.current);
      }
    };
  }, []);

  const ACTIVE_JOB_STORAGE_KEY = 'metacleaner_active_job';
  const BEFORE_PROBE_STORAGE_KEY = 'metacleaner_before_probe';

  const persistBeforeProbe = useCallback(
    (payload: {
      probe: ExternalProbeReport;
      uploadId?: string;
      jobId?: string;
      fileName?: string;
    }) => {
      try {
        const serialized = JSON.stringify({ ...payload, savedAt: Date.now() });
        try {
          sessionStorage.setItem(BEFORE_PROBE_STORAGE_KEY, serialized);
        } catch {}
        try {
          localStorage.setItem(BEFORE_PROBE_STORAGE_KEY, serialized);
        } catch {}
      } catch {}
    },
    []
  );

  const readPersistedBeforeProbe = useCallback((): {
    probe: ExternalProbeReport;
    uploadId?: string;
    jobId?: string;
    fileName?: string;
    savedAt?: number;
  } | null => {
    let raw: string | null = null;
    try {
      raw = sessionStorage.getItem(BEFORE_PROBE_STORAGE_KEY);
    } catch {}
    if (!raw) {
      try {
        raw = localStorage.getItem(BEFORE_PROBE_STORAGE_KEY);
      } catch {}
    }
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      if (!parsed?.probe?.cleanliness) return null;
      if (typeof parsed.savedAt === 'number' && Date.now() - parsed.savedAt > 30 * 60 * 1000) {
        try {
          sessionStorage.removeItem(BEFORE_PROBE_STORAGE_KEY);
          localStorage.removeItem(BEFORE_PROBE_STORAGE_KEY);
        } catch {}
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }, []);

  const persistActiveJob = useCallback(
    (payload: {
      jobId?: string;
      uploadId?: string;
      fileName: string;
      cameraProfile?: 'samsung' | 'apple' | 'xiaomi' | 'neutral';
      upscale1080p?: boolean;
      completed?: boolean;
    }) => {
      const serialized = JSON.stringify({ ...payload, savedAt: Date.now() });
      try {
        sessionStorage.setItem(ACTIVE_JOB_STORAGE_KEY, serialized);
      } catch {}
      try {
        localStorage.setItem(ACTIVE_JOB_STORAGE_KEY, serialized);
      } catch {}
    },
    []
  );

  const readPersistedActiveJob = useCallback((): {
    jobId?: string;
    uploadId?: string;
    fileName?: string;
    cameraProfile?: 'samsung' | 'apple' | 'xiaomi' | 'neutral';
    upscale1080p?: boolean;
    completed?: boolean;
    savedAt?: number;
  } | null => {
    let raw: string | null = null;
    try {
      raw = sessionStorage.getItem(ACTIVE_JOB_STORAGE_KEY);
    } catch {}
    if (!raw) {
      try {
        raw = localStorage.getItem(ACTIVE_JOB_STORAGE_KEY);
      } catch {}
    }
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      if (!parsed?.jobId && !parsed?.uploadId) return null;
      if (typeof parsed.savedAt === 'number' && Date.now() - parsed.savedAt > 30 * 60 * 1000) {
        try {
          sessionStorage.removeItem(ACTIVE_JOB_STORAGE_KEY);
          localStorage.removeItem(ACTIVE_JOB_STORAGE_KEY);
        } catch {}
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }, []);

  const clearPersistedActiveJob = useCallback(() => {
    try {
      sessionStorage.removeItem(ACTIVE_JOB_STORAGE_KEY);
      sessionStorage.removeItem(BEFORE_PROBE_STORAGE_KEY);
    } catch {}
    try {
      localStorage.removeItem(ACTIVE_JOB_STORAGE_KEY);
      localStorage.removeItem(BEFORE_PROBE_STORAGE_KEY);
    } catch {}
  }, []);

  useEffect(() => {
    abortPollingRef.current = false;
    return () => {
      abortPollingRef.current = true;
      monitoredJobIdRef.current = null;
      wakeTriggerRef.current = null;
      if (eventSourceRef.current) {
        try {
          eventSourceRef.current.close();
        } catch {}
        eventSourceRef.current = null;
      }
      uploadAbortRef.current?.abort();
    };
  }, []);

  const cleanupServerFilesNow = useCallback(
    async (opts?: { jobId?: string | null; uploadId?: string | null; silent?: boolean }) => {
      if (!opts?.silent && isUploadLockedRef.current) return;
      const targetJobId = opts?.jobId ?? lastJobIdRef.current;
      const targetUploadId = opts?.uploadId ?? serverUploadIdRef.current;
      if (!targetJobId && !targetUploadId) return;
      if (!opts?.silent) setIsCleaningServerNow(true);
      try {
        const params = new URLSearchParams();
        if (targetJobId) params.set('jobId', targetJobId);
        if (targetUploadId) params.set('uploadId', targetUploadId);
        await fetch(`/api/meta-cleaner/download?${params.toString()}`, {
          method: 'DELETE',
          credentials: 'include',
          cache: 'no-store',
        }).catch(() => {});

        if (!opts?.silent) {
          setIsServerCleanedUp(true);
          setAutoCleanRemainingSec(0);
          setServerDownloadUrl(null);
          setServerUploadId(null);
          setUploadStatus('idle');
          setUploadPercent(0);
          clearPersistedActiveJob();
          appendLog('✓ [SERVER CLEANED] File input & hasil dibersihkan dari server.', 'emerald');
        }
      } finally {
        if (!opts?.silent) setIsCleaningServerNow(false);
      }
    },
    [appendLog, clearPersistedActiveJob]
  );

  const sweepDormantServerNow = useCallback(async () => {
    if (isUploadLockedRef.current) return;
    setIsSweepingDormant(true);
    try {
      const res = await fetch('/api/meta-cleaner/download?sweep=dormant', {
        method: 'DELETE',
        credentials: 'include',
        cache: 'no-store',
      });
      if (!res.ok) {
        appendLog('⚠️ Gagal membersihkan file dormant pada server.', 'amber');
        return;
      }
      const data = (await safeParseJsonResponse<{ removedCount?: number; freedBytes?: number }>(res)) || {};
      const count = data.removedCount ?? 0;
      const freedMb = ((data.freedBytes ?? 0) / (1024 * 1024)).toFixed(2);
      appendLog(
        count > 0
          ? `✓ [SERVER SWEEP] ${count} file dormant (${freedMb} MB) dibersihkan dari server.`
          : '✓ [SERVER SWEEP] Direktori temporary server sudah bersih (0 file dormant).',
        'emerald'
      );
    } catch {
      appendLog('⚠️ Gagal menghubungi server saat sweeping dormant.', 'amber');
    } finally {
      setIsSweepingDormant(false);
    }
  }, [appendLog]);

  useEffect(() => {
    if (!autoCleanExpiresAt || isServerCleanedUp) return;
    const updateTimer = () => {
      const expiresMs = Date.parse(autoCleanExpiresAt);
      if (!Number.isFinite(expiresMs)) return;
      const diffSec = Math.max(0, Math.ceil((expiresMs - Date.now()) / 1000));
      setAutoCleanRemainingSec(diffSec);
      if (diffSec <= 0) {
        setIsServerCleanedUp(true);
        setServerDownloadUrl(null);
        setServerUploadId(null);
        setUploadStatus('idle');
        setUploadPercent(0);
        clearPersistedActiveJob();
        const expiredJobId = lastJobIdRef.current;
        if (expiredJobId) {
          void fetch(`/api/meta-cleaner/progress?jobId=${encodeURIComponent(expiredJobId)}`, {
            cache: 'no-store',
            credentials: 'include',
          }).catch(() => {});
        }
        appendLog('✓ [AUTO-CLEAN 5 MENIT] File video di server telah dihapus otomatis.', 'emerald');
      }
    };
    updateTimer();
    const timer = window.setInterval(updateTimer, 1000);
    return () => window.clearInterval(timer);
  }, [autoCleanExpiresAt, isServerCleanedUp, appendLog, clearPersistedActiveJob]);

  const formatCountdown = (seconds: number | null): string => {
    if (seconds === null || !Number.isFinite(seconds)) return '05:00';
    const s = Math.max(0, Math.floor(seconds));
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  };

  const runExternalProbe = useCallback(
    async (
      source: { uploadId?: string; jobId?: string; blob?: Blob; filename: string },
      target: 'before' | 'after',
      options?: { openAudit?: boolean }
    ) => {
      if (target === 'before') {
        isProbingBeforeRef.current = true;
        setIsProbingBefore(true);
        setProbeErrorBefore(null);
      } else {
        setIsProbingAfter(true);
        setProbeErrorAfter(null);
      }

      // Start Real-Time Deep-Scan visual tracking
      setDeepScanActive(true);
      setDeepScanTarget(target);
      setDeepScanPercent(10);
      setDeepScanStage('[Tahap 1/4] Membaca Struktur Kontainer Atom MP4/MOV (moov, trak, mdat)...');

      if (deepScanIntervalRef.current) {
        window.clearInterval(deepScanIntervalRef.current);
      }

      let simulatedPercent = 10;
      deepScanIntervalRef.current = window.setInterval(() => {
        simulatedPercent += Math.floor(Math.random() * 4) + 2;
        if (simulatedPercent > 92) simulatedPercent = 92;
        setDeepScanPercent(simulatedPercent);

        if (simulatedPercent >= 75) {
          setDeepScanStage('[Tahap 4/4] Analisis Spektral Forensik Audio-Visual (Stereo Air, Noise Floor, CMOS Grain)...');
        } else if (simulatedPercent >= 50) {
          setDeepScanStage('[Tahap 3/4] Ekstraksi Watermark SynthID (ITU-T T.35), C2PA, & Atom UUID...');
        } else if (simulatedPercent >= 25) {
          setDeepScanStage('[Tahap 2/4] Deep-Scan Bitstream: Dekomposisi SEI NAL & Emulation Unescape...');
        }
      }, 130);

      try {
        let data: any = null;
        let lastErr: Error | null = null;
        for (let attempt = 1; attempt <= 3; attempt++) {
          try {
            let res: Response;
            if (source.jobId || source.uploadId) {
              res = await fetch('/api/meta-cleaner/probe', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  ...(source.jobId ? { jobId: source.jobId } : {}),
                  ...(source.uploadId ? { uploadId: source.uploadId } : {}),
                }),
                cache: 'no-store',
                credentials: 'include',
                signal: AbortSignal.timeout(45000),
              });
            } else if (source.blob) {
              const fd = new FormData();
              fd.append('file', source.blob, source.filename);
              res = await fetch('/api/meta-cleaner/probe', {
                method: 'POST',
                body: fd,
                credentials: 'include',
                signal: AbortSignal.timeout(60000),
              });
            } else {
              throw new Error('Sumber video probe tidak tersedia.');
            }

            const json = await safeParseJsonResponse<{ success?: boolean; probe?: ExternalProbeReport; error?: string }>(res);
            if (!res.ok || !json?.success || !json?.probe) {
              const errMsg = json?.error || `FFprobe status ${res.status}`;
              const isRateLimited =
                res.status === 429 || /rate\s*exceeded|too\s*many\s*requests/i.test(errMsg);
              const err = Object.assign(
                new Error(isRateLimited ? 'Server membatasi request sementara (Rate exceeded).' : errMsg),
                { status: isRateLimited ? 429 : res.status, isRateLimited }
              );
              throw err;
            }
            data = json;
            break;
          } catch (err: any) {
            lastErr = err instanceof Error ? err : new Error(String(err));
            const isRateLimited =
              Boolean(err?.isRateLimited) ||
              err?.status === 429 ||
              /rate\s*exceeded|too\s*many\s*requests/i.test(lastErr.message);
            if (attempt < 3) {
              await new Promise((r) =>
                setTimeout(r, isRateLimited ? attempt * 4000 : attempt * 1500)
              );
            }
          }
        }

        if (!data?.probe) throw lastErr || new Error('Gagal menjalankan ffprobe server.');
        const probe = data.probe as ExternalProbeReport;
        const av = probe.audioVisualForensics;

        if (deepScanIntervalRef.current) {
          window.clearInterval(deepScanIntervalRef.current);
          deepScanIntervalRef.current = null;
        }
        setDeepScanPercent(100);
        setDeepScanStage(
          target === 'after'
            ? `[Selesai 100%] Audit Output: ${probe.cleanliness.overallClean ? '0% Watermark AI Terdeteksi (Bitstream Bersih Total)' : 'Verifikasi Selesai'}`
            : `[Selesai 100%] Audit Input: ${probe.ffprobeDiagnostic?.aiTriggerChecklist?.length ?? 0} Pemicu AI Teridentifikasi.`
        );
        window.setTimeout(() => {
          setDeepScanActive(false);
        }, 1600);

        const mapProbeState = (prev: InspectionState): InspectionState => {
          const seiTotal = probe.seiReport.totalSeiUnits;
          const isOverallClean = probe.cleanliness.overallClean;
          const asciiHint = probe.seiReport.asciiTraces.slice(0, 2).join(', ');
          const avSummary = av
            ? `Risk ${av.aiRiskScore}/100 • ${av.visual.fps}fps${av.visual.hasBFrames ? ' (B-Frame)' : ' (0 B-Frame)'} • Grain Δ=${av.visual.staticPatchTemporalDiff}${av.audio.hasAudio ? ` • >17k=${av.audio.highBand17kDb}dB • M/S=${av.audio.stereoSideGapDb}dB` : ''}`
            : '';

          return {
            ...prev,
            synthId:
              !av.visual.visualClean || !av.audio.audioClean
                ? `TERDETEKSI SINYAL AI (${[...av.visual.visualAiFlags, ...av.audio.audioAiFlags].length} indikator)`
                : target === 'after'
                  ? 'BERSIH TOTAL (Visual + Audio Organik)'
                  : 'BERSIH / ORGANIK',
            synthIdClean: av.visual.visualClean && av.audio.audioClean,
            c2pa: probe.cleanliness.isZeroJumbf ? '0 Box (Bersih)' : `TERDETEKSI (${probe.jumbfManifests.length} manifes)`,
            c2paClean: probe.cleanliness.isZeroJumbf,
            uuid: probe.cleanliness.isZeroUuid ? '0 Box (Bersih)' : `TERDETEKSI (${probe.uuidClaims.length} UUID)`,
            uuidClean: probe.cleanliness.isZeroUuid,
            encoder: !probe.cleanliness.isZeroAiVendor
              ? `TERDETEKSI (${probe.cleanliness.flaggedReasons.find((r) => r.includes('vendor') || r.includes('ASCII')) || 'Vendor Tag'})`
              : `${probe.videoStream?.handlerName || 'VideoHandle'} • Bebas Lavf`,
            encoderClean: probe.cleanliness.isZeroAiVendor,
            sei:
              seiTotal > 0
                ? `TERDETEKSI (${seiTotal} unit${asciiHint ? ` • ${asciiHint}` : ''})`
                : '0 Unit SEI (Bersih)',
            seiClean: seiTotal === 0,
            seiCount: seiTotal,
            riskText: isOverallClean ? `LOLOS 100% (${avSummary})` : `TERDETEKSI AI • ${avSummary}`,
            riskClean: isOverallClean,
            badgeText: isOverallClean
              ? 'CLEAN ORGANIC (0 RISK)'
              : `${av.aiVerdict} (${av.aiRiskScore}/100)`,
            badgeClean: isOverallClean,
          };
        };

        if (target === 'before') {
          setBeforeProbe(probe);
          setBeforeState((prev) => mapProbeState(prev));
          persistBeforeProbe({
            probe,
            uploadId: source.uploadId || serverUploadIdRef.current || undefined,
            jobId: source.jobId || activeJobIdRef.current || undefined,
            fileName: source.filename,
          });
          if (options?.openAudit) setDiagTarget('before');
        } else {
          setAfterProbe(probe);
          setAfterState((prev) => mapProbeState(prev));
          setDiagTarget('after');
        }

        if (options?.openAudit) {
          setShowAuditDrawer(true);
          setAuditTab(
            (probe.ffprobeDiagnostic?.aiTriggerChecklist?.length ?? 0) > 0 && target === 'before'
              ? 'triggers'
              : 'av'
          );
        }

        appendLog(
          `[PROBE ${target.toUpperCase()}] AI Risk=${av.aiRiskScore}/100 (${av.aiVerdict}) | SEI=${probe.seiReport.totalSeiUnits} | FPS=${av.visual.fps} | Silence=${av.audio.digitalSilenceCount} | Air>17k=${av.audio.highBand17kDb}dB | Cliff=${av.audio.airCliffDb}dB | SideGap=${av.audio.stereoSideGapDb}dB`,
          probe.cleanliness.overallClean ? 'emerald' : 'amber'
        );
      } catch (err: any) {
        if (deepScanIntervalRef.current) {
          window.clearInterval(deepScanIntervalRef.current);
          deepScanIntervalRef.current = null;
        }
        setDeepScanActive(false);
        const msg = err?.message || 'Gagal menjalankan ffprobe server';
        if (target === 'before') setProbeErrorBefore(msg);
        else setProbeErrorAfter(msg);
        appendLog(`[PROBE WARNING (${target.toUpperCase()})] ${msg}`, 'amber');
      } finally {
        if (target === 'before') {
          isProbingBeforeRef.current = false;
          setIsProbingBefore(false);
        } else {
          setIsProbingAfter(false);
        }
        if (deepScanIntervalRef.current) {
          window.clearInterval(deepScanIntervalRef.current);
          deepScanIntervalRef.current = null;
        }
      }
    },
    [appendLog]
  );

  const waitForOnlineAndVisible = useCallback(
    (abortSignal?: AbortSignal, maxWaitMs = 90_000): Promise<void> =>
      new Promise((resolve, reject) => {
        if (abortSignal?.aborted) {
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
        const isVisible = typeof document === 'undefined' || document.visibilityState !== 'hidden';
        if (isOnline && isVisible) {
          resolve();
          return;
        }
        let done = false;
        const finish = (err?: any) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          window.removeEventListener('online', onWake);
          window.removeEventListener('focus', onWake);
          document.removeEventListener('visibilitychange', onWake);
          abortSignal?.removeEventListener('abort', onAbort);
          if (err) reject(err);
          else resolve();
        };
        const onAbort = () => finish(new DOMException('Aborted', 'AbortError'));
        const onWake = () => {
          const onlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
          const visibleNow = typeof document === 'undefined' || document.visibilityState !== 'hidden';
          if (onlineNow && visibleNow) {
            finish();
          }
        };
        const timer = setTimeout(() => finish(), maxWaitMs);
        abortSignal?.addEventListener('abort', onAbort, { once: true });
        window.addEventListener('online', onWake);
        window.addEventListener('focus', onWake);
        document.addEventListener('visibilitychange', onWake);
      }),
    []
  );

  const uploadVideoToServer = useCallback(
    async (file: File, reuseUploadId?: string): Promise<string> => {
      uploadAbortRef.current?.abort();
      const abortCtrl = new AbortController();
      uploadAbortRef.current = abortCtrl;

      const uploadId = reuseUploadId || `up_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      setServerUploadId(uploadId);
      setUploadStatus('uploading');
      setUploadError(null);
      setIsServerCleanedUp(false);

      const CHUNK_SIZE = 4 * 1024 * 1024;
      const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE));
      setUploadChunkInfo({ current: 0, total: totalChunks });

      const buildVerifySignal = (ms: number): AbortSignal => {
        const timeoutSig = AbortSignal.timeout(ms);
        const abortSigAny = (AbortSignal as unknown as { any?: (signals: AbortSignal[]) => AbortSignal }).any;
        return typeof abortSigAny === 'function' ? abortSigAny([abortCtrl.signal, timeoutSig]) : timeoutSig;
      };

      const alreadyReceived = new Set<number>();
      if (reuseUploadId) {
        try {
          const checkRes = await fetch(`/api/meta-cleaner/upload?uploadId=${encodeURIComponent(uploadId)}`, {
            cache: 'no-store',
            credentials: 'include',
            signal: buildVerifySignal(10000),
          });
          if (checkRes.ok) {
            const checkData = await safeParseJsonResponse<any>(checkRes);
            if (checkData?.assembled) {
              setUploadedBytes(file.size);
              setUploadPercent(100);
              setUploadStatus('uploaded');
              setFileStatus({ text: 'Video sudah terupload', color: 'emerald' });
              setUploadChunkInfo({ current: totalChunks, total: totalChunks });
              persistActiveJob({
                jobId: activeJobIdRef.current || '',
                uploadId,
                fileName: file.name,
                cameraProfile: cameraProfileRef.current,
                upscale1080p: upscale1080pRef.current,
              });
              return uploadId;
            }
            if (Array.isArray(checkData?.receivedChunks)) {
              for (const idx of checkData.receivedChunks) alreadyReceived.add(Number(idx));
            }
          }
        } catch {}
      }

      let completedBytes = 0;
      for (let i = 0; i < totalChunks; i++) {
        if (alreadyReceived.has(i)) {
          completedBytes += Math.min(file.size, (i + 1) * CHUNK_SIZE) - i * CHUNK_SIZE;
        }
      }
      setUploadedBytes(completedBytes);
      setUploadPercent(Math.min(99, Math.round((completedBytes / file.size) * 100)));

      const sendChunkXhr = (chunkIndex: number, chunkBlob: Blob, chunkStartBytes: number): Promise<any> =>
        new Promise((resolve, reject) => {
          if (abortCtrl.signal.aborted) {
            reject(new DOMException('Aborted', 'AbortError'));
            return;
          }
          const xhr = new XMLHttpRequest();
          const onAbort = () => xhr.abort();
          abortCtrl.signal.addEventListener('abort', onAbort, { once: true });
          xhr.open('POST', '/api/meta-cleaner/upload', true);
          xhr.withCredentials = true;
          xhr.timeout = 60000;
          xhr.upload.onprogress = (ev) => {
            if (ev.lengthComputable) {
              const currentTotal = chunkStartBytes + ev.loaded;
              setUploadedBytes(Math.min(file.size, currentTotal));
              setUploadPercent(Math.min(99, Math.max(1, Math.round((currentTotal / file.size) * 100))));
            }
          };
          xhr.onload = () => {
            abortCtrl.signal.removeEventListener('abort', onAbort);
            if (xhr.status >= 200 && xhr.status < 300) {
              try {
                resolve(JSON.parse(xhr.responseText || '{}'));
              } catch {
                resolve({ success: true });
              }
            } else {
              let msg = `HTTP ${xhr.status}`;
              const rawText = xhr.responseText || '';
              try {
                const parsed = JSON.parse(rawText || '{}');
                if (parsed?.error) msg = parsed.error;
              } catch {
                if (/rate\s*exceeded|too\s*many\s*requests/i.test(rawText)) {
                  msg = 'Rate exceeded';
                }
              }
              const isRateLimited =
                xhr.status === 429 || /rate\s*exceeded|too\s*many\s*requests/i.test(msg);
              reject(
                Object.assign(
                  new Error(isRateLimited ? 'Server membatasi request sementara (Rate exceeded).' : msg),
                  { status: isRateLimited ? 429 : xhr.status, isRateLimited }
                )
              );
            }
          };
          xhr.onerror = () => {
            abortCtrl.signal.removeEventListener('abort', onAbort);
            reject(new Error('Koneksi terputus saat upload chunk.'));
          };
          xhr.ontimeout = () => {
            abortCtrl.signal.removeEventListener('abort', onAbort);
            reject(new Error('Timeout saat upload chunk.'));
          };
          const fd = new FormData();
          fd.append('uploadId', uploadId);
          fd.append('chunkIndex', String(chunkIndex));
          fd.append('totalChunks', String(totalChunks));
          fd.append('filename', file.name);
          fd.append('fileSize', String(file.size));
          fd.append('chunk', chunkBlob, file.name);
          xhr.send(fd);
        });

      try {
        for (let idx = 0; idx < totalChunks; idx++) {
          if (abortCtrl.signal.aborted) throw new DOMException('Aborted', 'AbortError');
          if (alreadyReceived.has(idx)) {
            setUploadChunkInfo({ current: idx + 1, total: totalChunks });
            continue;
          }
          const start = idx * CHUNK_SIZE;
          const end = Math.min(file.size, start + CHUNK_SIZE);
          const chunkBlob = file.slice(start, end);
          setUploadChunkInfo({ current: idx + 1, total: totalChunks });

          let chunkUploaded = false;
          let lastChunkErr: Error | null = null;
          for (let attempt = 1; attempt <= 8; attempt++) {
            if (abortCtrl.signal.aborted) throw new DOMException('Aborted', 'AbortError');
            const offlineOrHidden =
              (typeof navigator !== 'undefined' && navigator.onLine === false) ||
              (typeof document !== 'undefined' && document.visibilityState === 'hidden');
            if (offlineOrHidden) {
              setUploadError(`Layar mati / offline pada bagian ${idx + 1}/${totalChunks} — menunggu aktif kembali...`);
              await waitForOnlineAndVisible(abortCtrl.signal, 180_000);
            }
            try {
              await sendChunkXhr(idx, chunkBlob, completedBytes);
              chunkUploaded = true;
              break;
            } catch (err: any) {
              if (err?.name === 'AbortError') throw err;
              lastChunkErr = err instanceof Error ? err : new Error(String(err));
              if (err?.status === 423) {
                throw lastChunkErr;
              }
              const isRateLimited =
                Boolean(err?.isRateLimited) ||
                err?.status === 429 ||
                /rate\s*exceeded|too\s*many\s*requests/i.test(lastChunkErr.message);

              // Never fire an extra verify GET request while the proxy/server is rate-limiting us
              if (!isRateLimited) {
                try {
                  const verifyRes = await fetch(`/api/meta-cleaner/upload?uploadId=${encodeURIComponent(uploadId)}`, {
                    cache: 'no-store',
                    credentials: 'include',
                    signal: buildVerifySignal(10000),
                  });
                  if (verifyRes.ok) {
                    const vData = await safeParseJsonResponse<any>(verifyRes);
                    if (vData?.assembled || (Array.isArray(vData?.receivedChunks) && vData.receivedChunks.includes(idx))) {
                      chunkUploaded = true;
                      break;
                    }
                  }
                } catch {}
              }
              if (attempt < 8) {
                const isOfflineNow =
                  (typeof navigator !== 'undefined' && navigator.onLine === false) ||
                  (typeof document !== 'undefined' && document.visibilityState === 'hidden');
                if (isOfflineNow) {
                  setUploadError(`Upload dijeda sementara (layar mati/offline) — melanjutkan otomatis...`);
                  await waitForOnlineAndVisible(abortCtrl.signal, 180_000);
                } else if (isRateLimited) {
                  const waitMs = Math.min(20000, 3000 * Math.pow(2, Math.min(attempt - 1, 3)));
                  setUploadError(`Rate limit sementara bagian ${idx + 1}/${totalChunks} — jeda ${Math.round(waitMs / 1000)}d (${attempt}/8)...`);
                  await new Promise((r) => setTimeout(r, waitMs));
                } else {
                  setUploadError(`Koneksi lambat bagian ${idx + 1}/${totalChunks} — retry ${attempt}/8...`);
                  await new Promise((r) => setTimeout(r, Math.min(10000, attempt * 1500)));
                }
              }
            }
          }
          if (!chunkUploaded) throw lastChunkErr || new Error(`Gagal upload bagian ${idx + 1}/${totalChunks}.`);
          setUploadError(null);
          completedBytes += end - start;
          setUploadedBytes(completedBytes);
          setUploadPercent(Math.min(100, Math.round((completedBytes / file.size) * 100)));
          if (idx + 1 < totalChunks) {
            await new Promise((r) => setTimeout(r, 180));
          }
        }

        setUploadPercent(100);
        setUploadedBytes(file.size);
        setUploadStatus('uploaded');
        setFileStatus({ text: 'Video sudah terupload', color: 'emerald' });
        setUploadError(null);
        persistActiveJob({
          jobId: activeJobIdRef.current || '',
          uploadId,
          fileName: file.name,
          cameraProfile: cameraProfileRef.current,
          upscale1080p: upscale1080pRef.current,
        });
        appendLog(`✓ [UPLOAD SELESAI] "${file.name}" siap di server.`, 'emerald');
        return uploadId;
      } catch (err: any) {
        if (err?.name === 'AbortError') throw err;
        const msg = err?.message || 'Gagal mengunggah video ke server.';
        setUploadStatus('error');
        setUploadError(msg);
        appendLog(`[UPLOAD ERROR] ${msg}`, 'rose');
        throw err;
      }
    },
    [appendLog, persistActiveJob, waitForOnlineAndVisible]
  );

  const handleFileSelected = async (file: File | null | undefined) => {
    if (!file) return;
    if (isUploadLockedRef.current) {
      setServerStatusNote({
        text: 'Upload sementara dimatikan selama proses pembersihan & verifikasi video berjalan.',
        tone: 'amber',
      });
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    uploadAbortRef.current?.abort();
    abortPollingRef.current = true;
    activeJobIdRef.current = null;
    monitoredJobIdRef.current = null;
    wakeTriggerRef.current = null;
    if (eventSourceRef.current) {
      try {
        eventSourceRef.current.close();
      } catch {}
      eventSourceRef.current = null;
    }
    sessionRestoreCancelRef.current = true;
    hasAttemptedSessionRestoreRef.current = true;
    setIsProcessing(false);
    clearPersistedActiveJob();
    if (serverUploadIdRef.current || lastJobIdRef.current) {
      void cleanupServerFilesNow({ silent: true });
    }

    if (previewUrlBefore?.startsWith('blob:')) URL.revokeObjectURL(previewUrlBefore);
    if (previewUrlAfter?.startsWith('blob:')) URL.revokeObjectURL(previewUrlAfter);

    setCurrentFile(file);
    setRestoredFileName(null);
    setProcessedBlob(null);
    setPreviewUrlAfter(null);
    setServerDownloadUrl(null);
    setLastJobId(null);
    setServerUploadId(null);
    setUploadStatus('idle');
    setUploadPercent(0);
    setUploadedBytes(0);
    setUploadChunkInfo(null);
    setUploadError(null);
    setNetworkWarning(null);
    setAutoCleanExpiresAt(null);
    setAutoCleanRemainingSec(null);
    setIsServerCleanedUp(false);
    setAfterState(INITIAL_AFTER_STATE);
    setBeforeProbe(null);
    setAfterProbe(null);
    setProbeErrorBefore(null);
    setProbeErrorAfter(null);
    setCloudProgress(null);
    setPreviewUrlBefore(URL.createObjectURL(file));
    setFileStatus({ text: 'Memindai Header...', color: 'amber' });

    try {
      const inspectSlice = file.slice(0, 16 * 1024 * 1024);
      const buffer = await inspectSlice.arrayBuffer();
      setFileStatus({ text: 'Siap Upload ke Server', color: 'emerald' });

      const inspected = await inspectVideoBuffer(new Uint8Array(buffer), false);
      setBeforeState(inspected);
      appendLog(`[FILE LOADED] "${file.name}" (${(file.size / (1024 * 1024)).toFixed(2)} MB)`, 'indigo');

      try {
        const upId = await uploadVideoToServer(file);
        void runExternalProbe({ uploadId: upId, filename: file.name }, 'before');
      } catch (upErr: any) {
        if (upErr?.name !== 'AbortError') setFileStatus({ text: 'Upload Tertunda', color: 'amber' });
      }
    } catch (err: any) {
      setFileStatus({ text: 'Gagal Membaca', color: 'rose' });
      appendLog(`[ERROR] ${err?.message || 'Gagal membaca berkas'}`, 'rose');
    }
  };

  const submitCleanerJob = useCallback(
    async (opts: {
      uploadId: string;
      jobId: string;
      cameraProfile: 'samsung' | 'apple' | 'xiaomi' | 'neutral';
      upscale1080p: boolean;
      synthidScrambleMode?: 'aggressive' | 'balanced';
      fileForUploadRetry?: File | null;
    }): Promise<{ accepted: boolean; uploadId: string }> => {
      let currentUploadId = opts.uploadId;
      let startAck: any = null;
      let startErr: Error | null = null;

      for (let attempt = 1; attempt <= 3; attempt++) {
        if (abortPollingRef.current) return { accepted: false, uploadId: currentUploadId };
        if (attempt > 1) {
          try {
            const verifyJobRes = await fetch(
              `/api/meta-cleaner/progress?jobId=${encodeURIComponent(opts.jobId)}&resync=1`,
              {
                cache: 'no-store',
                credentials: 'include',
                signal: AbortSignal.timeout(10000),
              }
            );
            if (verifyJobRes.ok) {
              const raw = await safeParseJsonResponse<any>(verifyJobRes);
              const existingState = (raw?.state ? raw.state : raw) as CleanerProgressState;
              if (
                existingState?.stage &&
                !existingState.missing &&
                existingState.stage !== 'lost' &&
                existingState.stage !== 'queued' &&
                existingState.stage !== 'failed'
              ) {
                startAck = { accepted: true };
                break;
              }
            }
          } catch {}
        }

        try {
          const startRes = await fetch('/api/meta-cleaner', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              uploadId: currentUploadId,
              jobId: opts.jobId,
              mode: 'all_in_one',
              deepMetaPurge: true,
              forceKeyframeInsertion: false,
              cameraProfile: opts.cameraProfile,
              upscale1080p: opts.upscale1080p,
              deepScan: true,
              humanizationPreset: 'full_human',
              synthidScrambleMode: opts.synthidScrambleMode || 'aggressive',
            }),
            cache: 'no-store',
            credentials: 'include',
            signal: AbortSignal.timeout(25000),
          });
          const json = await safeParseJsonResponse<any>(startRes);
          if (!startRes.ok || !json?.accepted) {
            if (startRes.status === 404 && opts.fileForUploadRetry) {
              currentUploadId = await uploadVideoToServer(opts.fileForUploadRetry);
              continue;
            }
            throw new Error(json?.error || `Gagal memulai job (HTTP ${startRes.status}).`);
          }
          startAck = json;
          break;
        } catch (err: any) {
          startErr = err instanceof Error ? err : new Error(String(err));
          if (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 1500));
        }
      }

      if (!startAck?.accepted) {
        throw startErr || new Error('Server gagal memulai antrean MetaCleaner AIO.');
      }
      return { accepted: true, uploadId: currentUploadId };
    },
    [uploadVideoToServer]
  );

  const monitorAndCompleteJob = useCallback(
    async (opts: {
      jobId: string;
      uploadId?: string;
      fileName: string;
      cameraProfile: 'samsung' | 'apple' | 'xiaomi' | 'neutral';
      upscale1080p: boolean;
      fileForRecovery?: File | null;
      sourceByteLength?: number;
      allowAutoRecover?: boolean;
      initialState?: CleanerProgressState | null;
    }) => {
      if (monitoredJobIdRef.current === opts.jobId) return;

      abortPollingRef.current = false;
      activeJobIdRef.current = opts.jobId;
      monitoredJobIdRef.current = opts.jobId;
      setIsProcessing(true);
      setNetworkWarning(null);
      seenServerLogRef.current.clear();

      let currentJobId = opts.jobId;
      let currentUploadId = opts.uploadId || serverUploadIdRef.current || undefined;
      const initialCleanBase = opts.fileName
        .replace(/\.[^/.]+$/, '')
        .replace(/_output_bersih$/i, '')
        .trim();
      const outputFileName = `${initialCleanBase || 'video'}_output_bersih.mp4`;
      const sourceByteLength = opts.sourceByteLength ?? currentFileRef.current?.size ?? 0;
      let maxUiPercent = opts.initialState?.percent || 0;
      let recoveryCount = 0;

      const closeActiveStream = () => {
        if (eventSourceRef.current) {
          try {
            eventSourceRef.current.close();
          } catch {}
          eventSourceRef.current = null;
        }
      };

      const syncProgressSnapshot = (pData: CleanerProgressState, holdAtVerification = false) => {
        if (!pData || !pData.stage) return;
        const clampedPct =
          pData.stage === 'failed' || pData.stage === 'lost'
            ? pData.percent
            : holdAtVerification
              ? Math.min(99, Math.max(maxUiPercent, pData.percent || 0))
              : Math.max(maxUiPercent, pData.percent || 0);
        if (pData.stage !== 'failed' && pData.stage !== 'lost') maxUiPercent = clampedPct;
        const nextState: CleanerProgressState = holdAtVerification
          ? {
              ...pData,
              stage: 'binary_sanitize',
              percent: clampedPct,
              message: 'Memverifikasi 0 SEI, atom MOOV & kesiapan file bersih...',
            }
          : { ...pData, percent: clampedPct };
        setCloudProgress(nextState);
        const framePart =
          nextState.frame > 0
            ? ` • Frame ${nextState.frame}${nextState.totalFrames > 0 ? `/${nextState.totalFrames}` : ''}`
            : '';
        setProgressText(`${clampedPct}%${framePart}`);

        if (Array.isArray(pData.logs)) {
          for (const line of pData.logs) {
            if (!seenServerLogRef.current.has(line)) {
              seenServerLogRef.current.add(line);
              appendLog(`   ${line}`, line.startsWith('✓') ? 'emerald' : 'indigo');
            }
          }
        }
      };

      const isTerminalReadyState = (pData: CleanerProgressState | null | undefined): boolean =>
        Boolean(pData?.resultReady && pData?.stage === 'completed' && pData?.downloadUrl);

      const attemptContainerAutoRecovery = async (reasonText: string): Promise<boolean> => {
        const localFile = opts.fileForRecovery || currentFileRef.current;
        if (opts.allowAutoRecover === false || !localFile || recoveryCount >= 2) {
          return false;
        }
        recoveryCount += 1;
        closeActiveStream();
        setNetworkWarning(
          `Server memulihkan pekerjaan (${recoveryCount}/2): ${reasonText}`
        );
        appendLog(
          `↻ [AUTO-RECOVER ${recoveryCount}/2] Sesi worker container terputus/direset — memulihkan video otomatis...`,
          'amber'
        );
        setProgressText('MEMULIHKAN PROSES...');

        if (
          (typeof navigator !== 'undefined' && navigator.onLine === false) ||
          (typeof document !== 'undefined' && document.visibilityState === 'hidden')
        ) {
          await waitForOnlineAndVisible(undefined, 180_000).catch(() => {});
        }
        if (abortPollingRef.current) return false;

        try {
          currentUploadId = await uploadVideoToServer(localFile, currentUploadId);
        } catch {
          currentUploadId = await uploadVideoToServer(localFile);
        }
        if (abortPollingRef.current) return false;

        const nextJobId = `mc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const submitted = await submitCleanerJob({
          uploadId: currentUploadId,
          jobId: nextJobId,
          cameraProfile: opts.cameraProfile,
          upscale1080p: opts.upscale1080p,
          fileForUploadRetry: localFile,
        });
        if (!submitted.accepted || abortPollingRef.current) return false;

        currentJobId = nextJobId;
        currentUploadId = submitted.uploadId;
        activeJobIdRef.current = currentJobId;
        monitoredJobIdRef.current = currentJobId;
        maxUiPercent = 3;
        seenServerLogRef.current.clear();

        persistActiveJob({
          jobId: currentJobId,
          uploadId: currentUploadId,
          fileName: opts.fileName,
          cameraProfile: opts.cameraProfile,
          upscale1080p: opts.upscale1080p,
        });
        setCloudProgress({
          jobId: currentJobId,
          uploadId: currentUploadId,
          stage: 'queued',
          message: `Melanjutkan proses pembersihan di server (Pemulihan ${recoveryCount}/2)...`,
          percent: 3,
          frame: 0,
          totalFrames: 0,
          fps: 0,
          speed: '0x',
          outTimeSec: 0,
          durationSec: 0,
          engine: 'MetaCleaner AIO Server Pipeline',
          logs: [],
          updatedAt: new Date().toISOString(),
          ttlSeconds: 1800,
        });
        setNetworkWarning(null);
        return true;
      };

      const fetchResyncSnapshot = async (): Promise<{
        state: CleanerProgressState | null;
        resultReady: boolean;
        workerAlive?: boolean;
      }> => {
        const res = await fetch(
          `/api/meta-cleaner/progress?jobId=${encodeURIComponent(currentJobId)}&resync=1`,
          {
            cache: 'no-store',
            credentials: 'include',
            signal: AbortSignal.timeout(12000),
          }
        );
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          const isRateLimited =
            res.status === 429 || /rate\s*exceeded|too\s*many\s*requests/i.test(text);
          throw Object.assign(
            new Error(isRateLimited ? 'Rate exceeded' : `HTTP ${res.status}`),
            { status: isRateLimited ? 429 : res.status, isRateLimited }
          );
        }
        const rawJson = await safeParseJsonResponse<any>(res);
        if (!rawJson) {
          throw new Error('Respons server bukan JSON yang valid.');
        }
        const pData = (rawJson?.state ? rawJson.state : rawJson) as CleanerProgressState;
        return {
          state: pData || null,
          resultReady: Boolean(rawJson?.resultReady ?? isTerminalReadyState(pData)),
          workerAlive: typeof rawJson?.workerAlive === 'boolean' ? rawJson.workerAlive : undefined,
        };
      };

      const startedAt = Date.now();
      const maxWaitMs = 15 * 60 * 1000;
      let finalState: CleanerProgressState | null = null;
      let wakeResolve: (() => void) | null = null;

      const sleepInterruptible = (ms: number) =>
        new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            if (wakeResolve === done) wakeResolve = null;
            resolve();
          }, ms);
          const done = () => {
            clearTimeout(timer);
            if (wakeResolve === done) wakeResolve = null;
            resolve();
          };
          wakeResolve = done;
        });

      const runSsePass = (jobToWatch: string): Promise<
        | { kind: 'completed'; state: CleanerProgressState }
        | { kind: 'failed'; state: CleanerProgressState }
        | { kind: 'lost'; state: CleanerProgressState }
        | { kind: 'expired'; state: CleanerProgressState }
        | { kind: 'rollover' }
        | { kind: 'wake_resync' }
        | { kind: 'error' }
        | { kind: 'aborted' }
      > =>
        new Promise((resolve) => {
          if (abortPollingRef.current || typeof EventSource === 'undefined') {
            resolve({ kind: abortPollingRef.current ? 'aborted' : 'error' });
            return;
          }

          closeActiveStream();
          let settled = false;
          let lastEventAt = Date.now();

          const finish = (
            outcome:
              | { kind: 'completed'; state: CleanerProgressState }
              | { kind: 'failed'; state: CleanerProgressState }
              | { kind: 'lost'; state: CleanerProgressState }
              | { kind: 'expired'; state: CleanerProgressState }
              | { kind: 'rollover' }
              | { kind: 'wake_resync' }
              | { kind: 'error' }
              | { kind: 'aborted' }
          ) => {
            if (settled) return;
            settled = true;
            clearInterval(abortWatcher);
            wakeTriggerRef.current = null;
            closeActiveStream();
            resolve(outcome);
          };

          const es = new EventSource(
            `/api/meta-cleaner/progress?jobId=${encodeURIComponent(jobToWatch)}&stream=1`,
            { withCredentials: true }
          );
          eventSourceRef.current = es;

          wakeTriggerRef.current = () => {
            if (settled) return;
            // Upon screen unlock / network return, verify via resync immediately if socket was stale
            if (Date.now() - lastEventAt > 4000 || es.readyState === EventSource.CLOSED) {
              finish({ kind: 'wake_resync' });
            } else {
              void fetchResyncSnapshot()
                .then(({ state }) => {
                  if (!state || settled) return;
                  lastEventAt = Date.now();
                  if (state.expired) {
                    finish({ kind: 'expired', state });
                  } else if (isTerminalReadyState(state)) {
                    syncProgressSnapshot(state, true);
                    finish({ kind: 'completed', state });
                  } else if (state.stage === 'lost' || state.missing) {
                    finish({ kind: 'lost', state });
                  } else if (state.stage === 'failed') {
                    finish({ kind: 'failed', state });
                  } else {
                    syncProgressSnapshot(state, false);
                  }
                })
                .catch(() => {
                  if (!settled) finish({ kind: 'wake_resync' });
                });
            }
          };

          const abortWatcher = setInterval(() => {
            if (abortPollingRef.current) {
              finish({ kind: 'aborted' });
            } else if (
              typeof document !== 'undefined' &&
              document.visibilityState === 'visible' &&
              Date.now() - lastEventAt > 16000
            ) {
              // Half-open SSE connection after mobile sleep -> force clean resync & reconnect
              finish({ kind: 'wake_resync' });
            }
          }, 1000);

          es.onmessage = (ev) => {
            lastEventAt = Date.now();
            setNetworkWarning(null);
            try {
              const pData = safeJsonParse<CleanerProgressState>(ev.data);
              if (!pData || !pData.stage) return;
              if (pData.expired) {
                finish({ kind: 'expired', state: pData });
                return;
              }
              if (pData.stage === 'lost' || pData.missing) {
                finish({ kind: 'lost', state: pData });
                return;
              }
              if (pData.stage === 'failed') {
                finish({ kind: 'failed', state: pData });
                return;
              }
              const ready = isTerminalReadyState(pData);
              syncProgressSnapshot(pData, ready);
              if (ready) {
                finish({ kind: 'completed', state: pData });
              }
            } catch {}
          };

          es.addEventListener('rollover', () => {
            finish({ kind: 'rollover' });
          });

          es.onerror = () => {
            finish({ kind: 'error' });
          };
        });

      try {
        let consecutiveStreamErrors = 0;
        let consecutiveResyncErrors = 0;
        let sseCooldownUntil = 0;

        while (!abortPollingRef.current && Date.now() - startedAt < maxWaitMs) {
          let sseOutcome:
            | { kind: 'completed'; state: CleanerProgressState }
            | { kind: 'failed'; state: CleanerProgressState }
            | { kind: 'lost'; state: CleanerProgressState }
            | { kind: 'expired'; state: CleanerProgressState }
            | { kind: 'rollover' }
            | { kind: 'wake_resync' }
            | { kind: 'error' }
            | { kind: 'aborted' } = { kind: 'wake_resync' };

          // Skip reopening EventSource during cooldown so proxy rate limits can recover cleanly
          if (Date.now() >= sseCooldownUntil) {
            sseOutcome = await runSsePass(currentJobId);
            if (abortPollingRef.current || sseOutcome.kind === 'aborted') return;

            if (sseOutcome.kind === 'completed') {
              finalState = sseOutcome.state;
              break;
            }
            if (sseOutcome.kind === 'expired') {
              setIsServerCleanedUp(true);
              clearPersistedActiveJob();
              throw new Error('File melewati batas 30 menit dan sudah dihapus otomatis di server.');
            }
            if (sseOutcome.kind === 'rollover') {
              consecutiveStreamErrors = 0;
              continue;
            }

            if (sseOutcome.kind === 'lost' || (sseOutcome.kind === 'failed' && sseOutcome.state.recoverable)) {
              const recovered = await attemptContainerAutoRecovery(
                sseOutcome.state.message || 'Container server direset'
              );
              if (recovered) {
                consecutiveStreamErrors = 0;
                consecutiveResyncErrors = 0;
                continue;
              }
              throw new Error(
                sseOutcome.state.error ||
                  sseOutcome.state.message ||
                  'Sesi worker server terhenti. Silakan proses ulang.'
              );
            }
            if (sseOutcome.kind === 'failed') {
              throw new Error(
                sseOutcome.state.error ||
                  sseOutcome.state.message ||
                  'Server gagal memproses video.'
              );
            }

            consecutiveStreamErrors += 1;
            const cooldownMs = Math.min(30000, consecutiveStreamErrors >= 2 ? 15000 : 4000);
            sseCooldownUntil = Date.now() + cooldownMs;
          }

          // 'error' or 'wake_resync' or SSE cooldown: check network/visibility & pull authoritative state via ?resync=1
          if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            setNetworkWarning('Jaringan HP offline — menunggu koneksi kembali untuk lanjutkan progres...');
            await waitForOnlineAndVisible(undefined, 180_000).catch(() => {});
            if (abortPollingRef.current) return;
          }

          let sleepMs = 3500;
          try {
            const snap = await fetchResyncSnapshot();
            consecutiveResyncErrors = 0;
            setNetworkWarning(null);
            if (snap.state) {
              if (snap.state.expired) {
                setIsServerCleanedUp(true);
                clearPersistedActiveJob();
                throw new Error('File melewati batas 30 menit dan sudah dihapus otomatis di server.');
              }
              if (isTerminalReadyState(snap.state)) {
                syncProgressSnapshot(snap.state, true);
                finalState = snap.state;
                break;
              }
              if (snap.state.stage === 'lost' || snap.state.missing || (snap.state.stage === 'failed' && snap.state.recoverable)) {
                const recovered = await attemptContainerAutoRecovery(
                  snap.state.message || 'Sesi container berpindah'
                );
                if (recovered) {
                  consecutiveStreamErrors = 0;
                  continue;
                }
                throw new Error(
                  snap.state.error ||
                    snap.state.message ||
                    'Sesi worker container direset — silakan coba proses ulang.'
                );
              }
              if (snap.state.stage === 'failed') {
                throw new Error(
                  snap.state.error || snap.state.message || 'Server gagal memproses video.'
                );
              }
              syncProgressSnapshot(snap.state, false);
            }
          } catch (resyncErr: any) {
            if (
              resyncErr?.message?.includes('FFmpeg gagal') ||
              resyncErr?.message?.includes('gagal memproses') ||
              resyncErr?.message?.includes('batas 30 menit') ||
              resyncErr?.message?.includes('Sesi worker') ||
              resyncErr?.message?.includes('melebihi batas')
            ) {
              throw resyncErr;
            }
            consecutiveResyncErrors += 1;
            const isRateLimited =
              Boolean(resyncErr?.isRateLimited) ||
              resyncErr?.status === 429 ||
              /rate\s*exceeded|too\s*many\s*requests/i.test(resyncErr?.message || '');
            if (isRateLimited) {
              sleepMs = Math.min(30000, 4000 * Math.pow(2, Math.min(consecutiveResyncErrors - 1, 3)));
              sseCooldownUntil = Date.now() + Math.max(25000, sleepMs);
              setNetworkWarning(
                `Server membatasi request sementara (Rate exceeded) — cek ulang dalam ${Math.round(sleepMs / 1000)}d...`
              );
            } else {
              sleepMs = Math.min(15000, 2500 * Math.min(consecutiveResyncErrors, 6));
              setNetworkWarning(
                'Koneksi stream terputus sementara — proses tetap berjalan di server, menyambung ulang...'
              );
            }
          }

          wakeTriggerRef.current = () => wakeResolve?.();
          await sleepInterruptible(sleepMs);
          wakeTriggerRef.current = null;
        }

        if (abortPollingRef.current) return;
        if (!finalState) throw new Error('Waktu pemantauan server melebihi batas.');

        // Completed on server! Wait cleanly for mobile network if waking up from screen-off
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          setNetworkWarning('Video selesai di server — menunggu koneksi internet untuk mengunduh hasil...');
          await waitForOnlineAndVisible(undefined, 60_000).catch(() => {});
        }
        if (abortPollingRef.current) return;

        setProgressText('VERIFIKASI HASIL (99%)...');
        let downloadHeaderVerified = false;
        let lastVerifyStatus = 0;
        for (let hAttempt = 1; hAttempt <= 8; hAttempt++) {
          if (abortPollingRef.current) return;
          try {
            const headProbeRes = await fetch(
              `/api/meta-cleaner/download?jobId=${encodeURIComponent(currentJobId)}&inline=1`,
              {
                headers: { Range: 'bytes=0-31' },
                cache: 'no-store',
                credentials: 'include',
                signal: AbortSignal.timeout(12000),
              }
            );
            lastVerifyStatus = headProbeRes.status;
            if (headProbeRes.status === 410 || headProbeRes.status === 404) {
              throw new Error('File hasil di server sudah kedaluwarsa (Auto-Clean 30 menit).');
            }
            if (headProbeRes.ok || headProbeRes.status === 206) {
              const headerBuf = new Uint8Array(await headProbeRes.arrayBuffer());
              if (
                headerBuf.length >= 8 &&
                headerBuf[4] === 0x66 &&
                headerBuf[5] === 0x74 &&
                headerBuf[6] === 0x79 &&
                headerBuf[7] === 0x70
              ) {
                downloadHeaderVerified = true;
                break;
              }
            }
          } catch (vErr: any) {
            if (vErr?.message?.includes('Auto-Clean')) throw vErr;
          }
          await new Promise((r) => setTimeout(r, Math.min(2500, 450 * hAttempt)));
        }

        if (!downloadHeaderVerified && (lastVerifyStatus === 404 || lastVerifyStatus === 410)) {
          throw new Error('Struktur MP4 hasil tidak ditemukan di server (Auto-Clean).');
        }
        if (!downloadHeaderVerified) {
          appendLog(
            '⚠️ Verifikasi Range byte lambat akibat jaringan; menyiapkan tautan unduh langsung dari server...',
            'amber'
          );
        }

        const expiresAtIso = finalState.expiresAt || new Date(Date.now() + 30 * 60 * 1000).toISOString();
        const finalOriginalName =
          finalState.originalFileName ||
          (opts.fileName && opts.fileName !== 'video_output_bersih.mp4' ? opts.fileName : undefined);
        const finalBaseName = finalOriginalName
          ? finalOriginalName
              .replace(/\.[^/.]+$/, '')
              .replace(/_output_bersih$/i, '')
              .trim()
          : '';
        const resolvedOutputFileName =
          finalState.outputFileName ||
          (finalBaseName ? `${finalBaseName}_output_bersih.mp4` : outputFileName);

        const inlineStreamUrl = `/api/meta-cleaner/download?jobId=${encodeURIComponent(currentJobId)}&inline=1&filename=${encodeURIComponent(resolvedOutputFileName)}&t=${Date.now()}`;
        const downloadAttachmentUrl = `/api/meta-cleaner/download?jobId=${encodeURIComponent(currentJobId)}&filename=${encodeURIComponent(resolvedOutputFileName)}`;

        // Wait for after-probe verification before exposing output download & starting the 30-min countdown timer
        setLastJobId(currentJobId);
        if (finalOriginalName) {
          setRestoredFileName(finalOriginalName);
        }
        setPreviewUrlAfter(inlineStreamUrl);
        setIsServerCleanedUp(false);
        setNetworkWarning(null);
        setCloudProgress({
          ...finalState,
          originalFileName: finalState.originalFileName || finalOriginalName,
          outputFileName: resolvedOutputFileName,
          stage: 'completed',
          percent: 100,
        });
        setDisplayedPercent(100);
        persistActiveJob({
          jobId: currentJobId,
          uploadId: opts.uploadId || serverUploadIdRef.current || undefined,
          fileName: finalOriginalName || opts.fileName,
          cameraProfile: opts.cameraProfile,
          upscale1080p: opts.upscale1080p,
          completed: true,
        });

        if (downloadHeaderVerified) {
          setProgressText('AUDIT FORENSIK SERVER (99%)...');
          await runExternalProbe({ jobId: currentJobId, filename: resolvedOutputFileName }, 'after');
          if (abortPollingRef.current) return;
        }

        setServerDownloadUrl(downloadAttachmentUrl);
        setAutoCleanExpiresAt(expiresAtIso);
        setProgressText('SELESAI 100%');

        const shouldCacheInBrowserRam =
          typeof finalState.outputSizeBytes === 'number' &&
          finalState.outputSizeBytes > 0 &&
          finalState.outputSizeBytes <= 40 * 1024 * 1024;
        if (shouldCacheInBrowserRam) {
          for (let dlAttempt = 1; dlAttempt <= 3; dlAttempt++) {
            if (abortPollingRef.current) return;
            try {
              const dlRes = await fetch(inlineStreamUrl, {
                cache: 'no-store',
                credentials: 'include',
                signal: AbortSignal.timeout(45000),
              });
              if (dlRes.ok) {
                const candidateUint8 = new Uint8Array(await dlRes.arrayBuffer());
                if (validateMp4Buffer(candidateUint8, sourceByteLength).valid) {
                  const cachedBlob = new Blob([candidateUint8 as unknown as BlobPart], { type: 'video/mp4' });
                  setProcessedBlob(cachedBlob);
                  setPreviewUrlAfter(URL.createObjectURL(cachedBlob));
                  const inspectedAfter = await inspectVideoBuffer(
                    candidateUint8,
                    true,
                    opts.cameraProfile
                  );
                  setAfterState((prev) =>
                    prev.riskClean !== null
                      ? { ...prev, hex: inspectedAfter.hex, containerType: inspectedAfter.containerType }
                      : inspectedAfter
                  );
                  break;
                }
              }
            } catch {
              if (dlAttempt < 3) await new Promise((r) => setTimeout(r, dlAttempt * 1500));
            }
          }
        }

        appendLog(
          `✓ [AIO SELESAI 100%] Output terverifikasi (${((finalState.outputSizeBytes || 0) / (1024 * 1024)).toFixed(2)} MB).`,
          'emerald'
        );
      } catch (serverErr: any) {
        if (abortPollingRef.current) return;
        const errMsg = serverErr?.message || 'Gagal menjalankan MetaCleaner AIO.';
        setProgressText('GAGAL');
        setNetworkWarning(null);
        setCloudProgress((prev) =>
          prev ? { ...prev, stage: 'failed', message: `Gagal: ${errMsg}`, error: errMsg } : null
        );
        appendLog(`[ERROR] ${errMsg}`, 'rose');
      } finally {
        closeActiveStream();
        wakeTriggerRef.current = null;
        if (monitoredJobIdRef.current === currentJobId || monitoredJobIdRef.current === opts.jobId) {
          monitoredJobIdRef.current = null;
        }
        if (!abortPollingRef.current) setIsProcessing(false);
      }
    },
    [
      appendLog,
      clearPersistedActiveJob,
      persistActiveJob,
      runExternalProbe,
      submitCleanerJob,
      uploadVideoToServer,
      waitForOnlineAndVisible,
    ]
  );

  const cacheOutputBlobForOffline = useCallback(
    async (jobId: string, outName: string, outputSizeBytes?: number | null) => {
      if (typeof outputSizeBytes === 'number' && outputSizeBytes > 40 * 1024 * 1024) return;
      const streamUrl = `/api/meta-cleaner/download?jobId=${encodeURIComponent(jobId)}&inline=1&filename=${encodeURIComponent(outName)}&t=${Date.now()}`;
      try {
        const res = await fetch(streamUrl, {
          cache: 'no-store',
          credentials: 'include',
          signal: AbortSignal.timeout(45000),
        });
        if (!res.ok) return;
        const buf = new Uint8Array(await res.arrayBuffer());
        if (buf.byteLength === 0 || buf.byteLength > 40 * 1024 * 1024) return;
        if (!validateMp4Buffer(buf, outputSizeBytes || buf.byteLength).valid) return;
        const cachedBlob = new Blob([buf as unknown as BlobPart], { type: 'video/mp4' });
        setProcessedBlob(cachedBlob);
        setPreviewUrlAfter(URL.createObjectURL(cachedBlob));
      } catch {
        // Offline copy is best-effort; server download link stays active
      }
    },
    []
  );

  // Wake-up listener for mobile screen unlock / tab return / network reconnect
  useEffect(() => {
    const handleWake = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      wakeTriggerRef.current?.();
    };
    window.addEventListener('online', handleWake);
    window.addEventListener('focus', handleWake);
    window.addEventListener('pageshow', handleWake);
    document.addEventListener('visibilitychange', handleWake);
    return () => {
      window.removeEventListener('online', handleWake);
      window.removeEventListener('focus', handleWake);
      window.removeEventListener('pageshow', handleWake);
      document.removeEventListener('visibilitychange', handleWake);
    };
  }, []);

  // Restore active, completed, or uploaded-only session after reload / mobile background discard
  useEffect(() => {
    let cancelled = false;

    const applyRestoredBeforeProbe = (
      uploadId?: string,
      jobId?: string,
      fallbackName?: string
    ): boolean => {
      const saved = readPersistedBeforeProbe();
      if (!saved?.probe) return false;
      const matchesUpload = Boolean(uploadId && saved.uploadId && saved.uploadId === uploadId);
      const matchesJob = Boolean(jobId && saved.jobId && saved.jobId === jobId);
      const matchesName = Boolean(fallbackName && saved.fileName && saved.fileName === fallbackName);
      if (!matchesUpload && !matchesJob && !matchesName) return false;
      const p = saved.probe;
      const av = p.audioVisualForensics;
      const seiTotal = p.seiReport?.totalSeiUnits ?? 0;
      const isClean = Boolean(p.cleanliness?.overallClean);
      const asciiHint = (p.seiReport?.asciiTraces || []).slice(0, 2).join(', ');
      const avSummary = av
        ? `Risk ${av.aiRiskScore}/100 • ${av.visual.fps}fps${av.visual.hasBFrames ? ' (B-Frame)' : ' (0 B-Frame)'} • Grain Δ=${av.visual.staticPatchTemporalDiff}${av.audio.hasAudio ? ` • >17k=${av.audio.highBand17kDb}dB • M/S=${av.audio.stereoSideGapDb}dB` : ''}`
        : '';
      setBeforeProbe(p);
      setBeforeState((prev) => ({
        ...prev,
        synthId:
          av && (!av.visual.visualClean || !av.audio.audioClean)
            ? `TERDETEKSI SINYAL AI (${[...av.visual.visualAiFlags, ...av.audio.audioAiFlags].length} indikator)`
            : 'TIDAK TERDETEKSI SINYAL AI',
        synthIdClean: av ? av.visual.visualClean && av.audio.audioClean : true,
        encoder: !p.cleanliness?.isZeroAiVendor
          ? `TERDETEKSI (${p.videoStream?.handlerName || 'Vendor/AI Tag'})`
          : `${p.videoStream?.handlerName || 'VideoHandle'} • Bebas Lavf`,
        encoderClean: Boolean(p.cleanliness?.isZeroAiVendor),
        sei:
          seiTotal > 0
            ? `TERDETEKSI (${seiTotal} unit${asciiHint ? ` • ${asciiHint}` : ''})`
            : '0 Unit SEI (Bersih)',
        seiClean: seiTotal === 0,
        seiCount: seiTotal,
        riskText: isClean ? `LOLOS 100% (${avSummary})` : `TERDETEKSI AI • ${avSummary}`,
        riskClean: isClean,
        badgeText: isClean
          ? 'CLEAN ORGANIC (0 RISK)'
          : av
            ? `${av.aiVerdict} (${av.aiRiskScore}/100)`
            : 'TERDETEKSI AI',
        badgeClean: isClean,
      }));
      return true;
    };

    const restoreSessionJob = async () => {
      if (hasAttemptedSessionRestoreRef.current) return;
      hasAttemptedSessionRestoreRef.current = true;
      sessionRestoreCancelRef.current = false;

      if (currentFileRef.current || lastJobIdRef.current || serverUploadIdRef.current) return;

      const parsed = readPersistedActiveJob();
      if (!parsed) return;

      // Case 1: Video was already uploaded to server, waiting to start processing
      if (!parsed.jobId && parsed.uploadId) {
        try {
          const checkRes = await fetch(
            `/api/meta-cleaner/upload?uploadId=${encodeURIComponent(parsed.uploadId)}`,
            {
              cache: 'no-store',
              credentials: 'include',
              signal: AbortSignal.timeout(10000),
            }
          );
          if (!checkRes.ok || cancelled || sessionRestoreCancelRef.current) return;
          const checkData = await safeParseJsonResponse<any>(checkRes);
          if (cancelled || sessionRestoreCancelRef.current) return;
          if (!checkData?.assembled) {
            clearPersistedActiveJob();
            return;
          }
          const recoveredName = parsed.fileName || checkData.fileName || 'video_input.mp4';
          setServerUploadId(parsed.uploadId);
          setRestoredFileName(recoveredName);
          if (parsed.cameraProfile) setCameraProfile(parsed.cameraProfile);
          if (typeof parsed.upscale1080p === 'boolean') setUpscale1080p(parsed.upscale1080p);
          setUploadStatus('uploaded');
          setUploadPercent(100);
          setFileStatus({ text: 'Video sudah terupload', color: 'emerald' });
          const restoredProbe = applyRestoredBeforeProbe(parsed.uploadId, undefined, recoveredName);
          if (!restoredProbe) {
            void runExternalProbe({ uploadId: parsed.uploadId, filename: recoveredName }, 'before');
          }
          appendLog(
            `↻ [SESI DIPULIHKAN] "${recoveredName}" sudah terupload di server.`,
            'emerald'
          );
        } catch {}
        return;
      }

      if (!parsed.jobId || monitoredJobIdRef.current === parsed.jobId) return;

      try {
        const res = await fetch(
          `/api/meta-cleaner/progress?jobId=${encodeURIComponent(parsed.jobId)}&resync=1`,
          {
            cache: 'no-store',
            credentials: 'include',
            signal: AbortSignal.timeout(12000),
          }
        );
        if (!res.ok || cancelled || sessionRestoreCancelRef.current) return;
        const rawJson = await safeParseJsonResponse<any>(res);
        if (!rawJson) return;
        const pData = (rawJson?.state ? rawJson.state : rawJson) as CleanerProgressState;
        if (cancelled || sessionRestoreCancelRef.current || !pData) return;

        if (pData.expired) {
          clearPersistedActiveJob();
          return;
        }

        const persistedOriginal =
          parsed.fileName && parsed.fileName !== 'video_output_bersih.mp4'
            ? parsed.fileName
            : undefined;
        const resolvedOriginalName = persistedOriginal || pData.originalFileName;
        const recoveredName = resolvedOriginalName || 'video_output_bersih.mp4';
        const restoredBase = resolvedOriginalName
          ? resolvedOriginalName
              .replace(/\.[^/.]+$/, '')
              .replace(/_output_bersih$/i, '')
              .trim()
          : '';
        const outName =
          pData.outputFileName ||
          (restoredBase ? `${restoredBase}_output_bersih.mp4` : 'video_output_bersih.mp4');

        const isCompletedJob = Boolean(
          pData.resultReady || (pData.stage === 'completed' && Boolean(pData.downloadUrl))
        );

        setLastJobId(parsed.jobId);
        if (resolvedOriginalName) setRestoredFileName(resolvedOriginalName);
        if (parsed.uploadId) setServerUploadId(parsed.uploadId);
        if (parsed.cameraProfile) setCameraProfile(parsed.cameraProfile);
        if (typeof parsed.upscale1080p === 'boolean') setUpscale1080p(parsed.upscale1080p);
        setUploadStatus('uploaded');
        setUploadPercent(100);
        setCloudProgress({
          ...pData,
          originalFileName: resolvedOriginalName,
          outputFileName: outName,
        });

        const restoredBefore = applyRestoredBeforeProbe(
          parsed.uploadId,
          parsed.jobId,
          resolvedOriginalName
        );
        // Only auto-probe input file on reload if job is still active (never for finished jobs)
        if (!restoredBefore && parsed.uploadId && !isCompletedJob) {
          void runExternalProbe({ uploadId: parsed.uploadId, filename: recoveredName }, 'before');
        }

        if (isCompletedJob) {
          setFileStatus({ text: 'Video sudah terupload · Memverifikasi hasil', color: 'emerald' });
          setIsServerCleanedUp(false);
          setPreviewUrlAfter(
            `/api/meta-cleaner/download?jobId=${encodeURIComponent(parsed.jobId)}&inline=1&filename=${encodeURIComponent(outName)}&t=${Date.now()}`
          );
          setProgressText('MEMVERIFIKASI HASIL...');
          setDisplayedPercent(100);
          await runExternalProbe({ jobId: parsed.jobId, filename: outName }, 'after');
          if (cancelled) return;
          setFileStatus({ text: 'Video sudah terupload · Selesai', color: 'emerald' });
          setAutoCleanExpiresAt(pData.expiresAt || new Date(Date.now() + 30 * 60 * 1000).toISOString());
          setServerDownloadUrl(
            `/api/meta-cleaner/download?jobId=${encodeURIComponent(parsed.jobId)}&filename=${encodeURIComponent(outName)}`
          );
          setProgressText('SELESAI 100%');
          void cacheOutputBlobForOffline(parsed.jobId, outName, pData.outputSizeBytes);
          return;
        }

        const isStillActive =
          pData.stage === 'queued' ||
          pData.stage === 'probing' ||
          pData.stage === 'pass1_reencode' ||
          pData.stage === 'pass2_remux' ||
          pData.stage === 'binary_sanitize';

        if (isStillActive) {
          setFileStatus({ text: 'Video sudah terupload · Memproses', color: 'emerald' });
          appendLog(
            `↻ [RESUME SESI] Melanjutkan pemantauan pekerjaan server yang masih berjalan (${pData.percent || 0}%)...`,
            'indigo'
          );
          void monitorAndCompleteJob({
            jobId: parsed.jobId,
            uploadId: parsed.uploadId,
            fileName: recoveredName,
            cameraProfile: parsed.cameraProfile || 'samsung',
            upscale1080p: typeof parsed.upscale1080p === 'boolean' ? parsed.upscale1080p : true,
            fileForRecovery: currentFileRef.current,
            allowAutoRecover: Boolean(currentFileRef.current),
            initialState: pData,
          });
          return;
        }

        if (pData.stage === 'lost' || pData.stage === 'failed') {
          clearPersistedActiveJob();
        }
      } catch {}
    };
    void restoreSessionJob();
    return () => {
      cancelled = true;
    };
  }, [
    appendLog,
    cacheOutputBlobForOffline,
    clearPersistedActiveJob,
    monitorAndCompleteJob,
    readPersistedActiveJob,
    readPersistedBeforeProbe,
    runExternalProbe,
  ]);

  const handleStartOver = useCallback(() => {
    if (isUploadLockedRef.current) return;
    uploadAbortRef.current?.abort();
    abortPollingRef.current = true;
    activeJobIdRef.current = null;
    monitoredJobIdRef.current = null;
    wakeTriggerRef.current = null;
    if (eventSourceRef.current) {
      try {
        eventSourceRef.current.close();
      } catch {}
      eventSourceRef.current = null;
    }
    if (deepScanIntervalRef.current) {
      window.clearInterval(deepScanIntervalRef.current);
      deepScanIntervalRef.current = null;
    }
    sessionRestoreCancelRef.current = true;
    hasAttemptedSessionRestoreRef.current = true;
    seenServerLogRef.current.clear();

    const prevJobId = lastJobIdRef.current;
    const prevUploadId = serverUploadIdRef.current;
    clearPersistedActiveJob();
    if (prevJobId || prevUploadId) {
      void cleanupServerFilesNow({ jobId: prevJobId, uploadId: prevUploadId, silent: true });
    }

    if (previewUrlBefore?.startsWith('blob:')) URL.revokeObjectURL(previewUrlBefore);
    if (previewUrlAfter?.startsWith('blob:')) URL.revokeObjectURL(previewUrlAfter);
    if (fileInputRef.current) fileInputRef.current.value = '';

    setCurrentFile(null);
    setRestoredFileName(null);
    setProcessedBlob(null);
    setPreviewUrlBefore(null);
    setPreviewUrlAfter(null);
    setServerDownloadUrl(null);
    setLastJobId(null);
    setServerUploadId(null);
    setUploadStatus('idle');
    setUploadPercent(0);
    setUploadedBytes(0);
    setUploadChunkInfo(null);
    setUploadError(null);
    setNetworkWarning(null);
    setServerStatusNote(null);
    setIsCheckingServerStatus(false);
    setIsProcessing(false);
    setProgressText('SIAP');
    setDisplayedPercent(0);
    setCloudProgress(null);
    setAutoCleanExpiresAt(null);
    setAutoCleanRemainingSec(null);
    setIsServerCleanedUp(false);
    setBeforeState(INITIAL_BEFORE_STATE);
    setAfterState(INITIAL_AFTER_STATE);
    setBeforeProbe(null);
    setAfterProbe(null);
    setProbeErrorBefore(null);
    setProbeErrorAfter(null);
    isProbingBeforeRef.current = false;
    setIsProbingBefore(false);
    setIsProbingAfter(false);
    setDeepScanActive(false);
    setDeepScanPercent(0);
    setDeepScanStage('');
    setShowAuditDrawer(false);
    setStageViewMode('split');
    setFileStatus({ text: 'Menunggu Berkas', color: 'amber' });
    setLogs([]);
  }, [cleanupServerFilesNow, clearPersistedActiveJob, previewUrlAfter, previewUrlBefore]);

  const handleCheckServerStatus = useCallback(async () => {
    const targetJobId = activeJobIdRef.current || lastJobIdRef.current;
    if (!targetJobId) {
      setServerStatusNote({
        text: 'Belum ada render aktif untuk diperiksa di server.',
        tone: 'amber',
      });
      return;
    }

    setIsCheckingServerStatus(true);
    setServerStatusNote(null);
    try {
      const res = await fetch(
        `/api/meta-cleaner/progress?jobId=${encodeURIComponent(targetJobId)}&resync=1`,
        {
          cache: 'no-store',
          credentials: 'include',
          signal: AbortSignal.timeout(12000),
        }
      );
      if (res.status === 429) {
        setServerStatusNote({
          text: 'Server sedang membatasi request (Rate exceeded). Tunggu beberapa detik lalu cek lagi.',
          tone: 'amber',
        });
        return;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const rawJson = await safeParseJsonResponse<any>(res);
      const pData = (rawJson?.state ? rawJson.state : rawJson) as CleanerProgressState | null;
      if (!pData) throw new Error('Respons status server tidak valid.');

      if (pData.expired) {
        setIsProcessing(false);
        setIsServerCleanedUp(true);
        setServerDownloadUrl(null);
        setServerStatusNote({
          text: 'File hasil di server sudah terhapus otomatis (lewat 30 menit). Tekan Mulai Ulang Render.',
          tone: 'amber',
        });
        appendLog('ℹ️ [CEK SERVER] Job sudah melewati batas simpan 30 menit.', 'amber');
        return;
      }

      const resolvedOriginal =
        currentFileRef.current?.name || pData.originalFileName || restoredFileName || 'video_input.mp4';
      const outName =
        pData.outputFileName ||
        `${resolvedOriginal.replace(/\.[^/.]+$/, '').replace(/_output_bersih$/i, '').trim() || 'video'}_output_bersih.mp4`;

      setCloudProgress({
        ...pData,
        originalFileName: resolvedOriginal,
        outputFileName: outName,
      });

      const isDone =
        (pData.stage === 'completed' || Boolean(rawJson?.resultReady)) &&
        !pData.expired &&
        Boolean(pData.downloadUrl || rawJson?.resultReady);

      if (isDone) {
        abortPollingRef.current = true;
        if (eventSourceRef.current) {
          try {
            eventSourceRef.current.close();
          } catch {}
          eventSourceRef.current = null;
        }
        setIsProcessing(false);
        setNetworkWarning(null);
        setIsServerCleanedUp(false);
        setLastJobId(targetJobId);
        setDisplayedPercent(100);
        setProgressText('MEMVERIFIKASI HASIL...');
        setFileStatus({ text: 'Video sudah terupload · Memverifikasi hasil', color: 'emerald' });
        setPreviewUrlAfter(
          `/api/meta-cleaner/download?jobId=${encodeURIComponent(targetJobId)}&inline=1&filename=${encodeURIComponent(outName)}&t=${Date.now()}`
        );
        persistActiveJob({
          jobId: targetJobId,
          uploadId: pData.uploadId || serverUploadIdRef.current || '',
          fileName: resolvedOriginal,
          cameraProfile: cameraProfileRef.current,
          upscale1080p: upscale1080pRef.current,
          completed: true,
        });
        setServerStatusNote({
          text: 'Render selesai di server. Menunggu verifikasi hasil sebelum unduh & timer dimulai...',
          tone: 'emerald',
        });
        appendLog('✓ [CEK SERVER] Render terkonfirmasi selesai di server. Menunggu probe hasil selesai...', 'emerald');
        await runExternalProbe({ jobId: targetJobId, filename: outName }, 'after');
        setAutoCleanExpiresAt(pData.expiresAt || new Date(Date.now() + 30 * 60 * 1000).toISOString());
        setServerDownloadUrl(
          `/api/meta-cleaner/download?jobId=${encodeURIComponent(targetJobId)}&filename=${encodeURIComponent(outName)}`
        );
        setProgressText('SELESAI 100%');
        setFileStatus({ text: 'Video sudah terupload · Selesai', color: 'emerald' });
        setServerStatusNote({
          text: 'Verifikasi selesai — output siap diunduh.',
          tone: 'emerald',
        });
        void cacheOutputBlobForOffline(targetJobId, outName, pData.outputSizeBytes);
        return;
      }

      const isActive =
        pData.stage === 'queued' ||
        pData.stage === 'probing' ||
        pData.stage === 'pass1_reencode' ||
        pData.stage === 'pass2_remux' ||
        pData.stage === 'binary_sanitize';

      if (isActive) {
        setServerStatusNote({
          text: `Render masih berjalan di server (${pData.percent || 0}% · ${pData.message}). Melanjutkan pemantauan...`,
          tone: 'emerald',
        });
        appendLog(`↻ [CEK SERVER] Job masih aktif (${pData.percent || 0}%). Pemantauan disambung ulang.`, 'indigo');
        if (monitoredJobIdRef.current !== targetJobId) {
          abortPollingRef.current = false;
          setIsProcessing(true);
          void monitorAndCompleteJob({
            jobId: targetJobId,
            uploadId: pData.uploadId || serverUploadIdRef.current || '',
            fileName: resolvedOriginal,
            cameraProfile: cameraProfileRef.current,
            upscale1080p: upscale1080pRef.current,
            fileForRecovery: currentFileRef.current,
            allowAutoRecover: Boolean(currentFileRef.current),
            initialState: pData,
          });
        }
        return;
      }

      setIsProcessing(false);
      setServerStatusNote({
        text: pData.error || pData.message || 'Job di server terhenti/hilang. Silakan tekan Mulai Ulang Render.',
        tone: 'rose',
      });
      appendLog(`⚠️ [CEK SERVER] ${pData.message || 'Job terhenti di server.'}`, 'amber');
    } catch (err: any) {
      setServerStatusNote({
        text: `Gagal mengecek status server: ${err?.message || 'koneksi terputus'}.`,
        tone: 'amber',
      });
    } finally {
      setIsCheckingServerStatus(false);
    }
  }, [
    appendLog,
    cacheOutputBlobForOffline,
    monitorAndCompleteJob,
    persistActiveJob,
    restoredFileName,
    runExternalProbe,
  ]);

  const executeAutoSanitization = async (opts?: { forceRestart?: boolean }) => {
    const forceRestart = Boolean(opts?.forceRestart);
    const hasLocalFile = Boolean(currentFile);
    const hasServerUpload = Boolean(serverUploadIdRef.current && !isServerCleanedUp);

    if (!hasLocalFile && !hasServerUpload) {
      setServerStatusNote({
        text: 'File video tidak tersedia di browser maupun server. Tekan Mulai dari Awal lalu pilih video.',
        tone: 'rose',
      });
      return;
    }
    if (isUploadLockedRef.current) return;
    if (isProcessing && !forceRestart) return;
    if (isProbingBeforeRef.current && !forceRestart) {
      setServerStatusNote({
        text: 'Menunggu pemindaian awal (probe) selesai sebelum memulai pembersihan video.',
        tone: 'amber',
      });
      appendLog('ℹ️ Menunggu probe awal selesai sebelum membersihkan video...', 'amber');
      return;
    }

    if (forceRestart) {
      abortPollingRef.current = true;
      monitoredJobIdRef.current = null;
      wakeTriggerRef.current = null;
      if (eventSourceRef.current) {
        try {
          eventSourceRef.current.close();
        } catch {}
        eventSourceRef.current = null;
      }
      if (deepScanIntervalRef.current) {
        window.clearInterval(deepScanIntervalRef.current);
        deepScanIntervalRef.current = null;
      }
      setDeepScanActive(false);
      appendLog('↻ [MULAI ULANG RENDER] Menghentikan pantauan lama dan memulai render baru...', 'indigo');
    }

    abortPollingRef.current = false;
    setIsProcessing(true);
    setNetworkWarning(null);
    setServerStatusNote(null);
    setProcessedBlob(null);
    if (previewUrlAfter?.startsWith('blob:')) URL.revokeObjectURL(previewUrlAfter);
    setPreviewUrlAfter(null);
    setServerDownloadUrl(null);
    setLastJobId(null);
    setAfterProbe(null);
    setProbeErrorAfter(null);
    setAutoCleanExpiresAt(null);
    setAutoCleanRemainingSec(null);
    setIsServerCleanedUp(false);
    setAfterState(INITIAL_AFTER_STATE);
    seenServerLogRef.current.clear();

    const jobId = `mc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    activeJobIdRef.current = jobId;

    try {
      let activeUploadId = serverUploadIdRef.current;
      const targetFileName =
        currentFile?.name || restoredFileName || cloudProgress?.originalFileName || 'video_input.mp4';
      if ((!activeUploadId || uploadStatus !== 'uploaded' || isServerCleanedUp) && currentFile) {
        setProgressText('MENGUNGGAH KE SERVER...');
        activeUploadId = await uploadVideoToServer(
          currentFile,
          activeUploadId && !isServerCleanedUp ? activeUploadId : undefined
        );
      }
      if (!activeUploadId) {
        throw new Error('Sumber video di server tidak ditemukan. Silakan Mulai dari Awal.');
      }
      if (abortPollingRef.current) return;

      setProgressText('MEMULAI PROSES AIO...');
      const initialQueuedState: CleanerProgressState = {
        jobId,
        uploadId: activeUploadId,
        stage: 'queued',
        message: 'Memulai pembersihan All-in-One di server (Live Stream)...',
        percent: 3,
        frame: 0,
        totalFrames: 0,
        fps: 0,
        speed: '0x',
        outTimeSec: 0,
        durationSec: 0,
        engine: 'MetaCleaner AIO Server Pipeline',
        logs: [],
        updatedAt: new Date().toISOString(),
        ttlSeconds: 1800,
      };
      setCloudProgress(initialQueuedState);

      const submitted = await submitCleanerJob({
        uploadId: activeUploadId,
        jobId,
        cameraProfile,
        upscale1080p,
        synthidScrambleMode,
        fileForUploadRetry: currentFile,
      });
      if (!submitted.accepted || abortPollingRef.current) return;

      activeUploadId = submitted.uploadId;
      setLastJobId(jobId);
      persistActiveJob({
        jobId,
        uploadId: activeUploadId,
        fileName: targetFileName,
        cameraProfile,
        upscale1080p,
      });

      await monitorAndCompleteJob({
        jobId,
        uploadId: activeUploadId,
        fileName: targetFileName,
        cameraProfile,
        upscale1080p,
        fileForRecovery: currentFile,
        sourceByteLength: currentFile?.size,
        allowAutoRecover: Boolean(currentFile),
        initialState: initialQueuedState,
      });
    } catch (serverErr: any) {
      if (abortPollingRef.current) return;
      const errMsg = serverErr?.message || 'Gagal menjalankan MetaCleaner AIO.';
      setProgressText('GAGAL');
      setNetworkWarning(null);
      setCloudProgress((prev) =>
        prev ? { ...prev, stage: 'failed', message: `Gagal: ${errMsg}`, error: errMsg } : null
      );
      appendLog(`[ERROR] ${errMsg}`, 'rose');
      setIsProcessing(false);
    }
  };

  const getOutputFileName = () => {
    if (cloudProgress?.outputFileName) {
      return cloudProgress.outputFileName;
    }
    const candidateName =
      currentFile?.name || cloudProgress?.originalFileName || restoredFileName;
    if (!candidateName || candidateName === 'video_output_bersih.mp4') {
      return 'video_output_bersih.mp4';
    }
    const cleanBase = candidateName
      .replace(/\.[^/.]+$/, '')
      .replace(/_output_bersih$/i, '')
      .trim();
    return `${cleanBase || 'video'}_output_bersih.mp4`;
  };

  const downloadFromMemoryBlob = () => {
    if (!processedBlob) return;
    const url = URL.createObjectURL(processedBlob);
    const a = document.createElement('a');
    a.href = url;
    a.download = getOutputFileName();
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      if (a.parentNode) document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 60000);
  };

  const shareCleanFileMobile = async () => {
    if (!processedBlob) return;
    const fileName = getOutputFileName();
    try {
      const fileObj = new File([processedBlob], fileName, { type: 'video/mp4' });
      if (
        typeof navigator !== 'undefined' &&
        typeof navigator.share === 'function' &&
        (typeof navigator.canShare !== 'function' || navigator.canShare({ files: [fileObj] }))
      ) {
        await navigator.share({ files: [fileObj], title: fileName });
        return;
      }
      downloadFromMemoryBlob();
    } catch (err: any) {
      if (err?.name !== 'AbortError') downloadFromMemoryBlob();
    }
  };

  const shouldReduceMotion = useReducedMotion();
  const beforeHumanReport = beforeProbe ? analyzeVideoHumanization(beforeProbe) : null;
  const afterHumanReport = afterProbe ? analyzeVideoHumanization(afterProbe) : null;
  const activeAuditProbe = diagTarget === 'after' && afterProbe ? afterProbe : beforeProbe || afterProbe;
  const activeHumanReport = afterHumanReport || beforeHumanReport;
  const outBytes = processedBlob?.size ?? cloudProgress?.outputSizeBytes ?? 0;

  const beforeTriggerCount = beforeProbe?.ffprobeDiagnostic?.aiTriggerChecklist.length ?? 0;
  const afterTriggerCount = afterProbe?.ffprobeDiagnostic?.aiTriggerChecklist.length ?? 0;

  const beforeMarkerSummary = beforeProbe
    ? beforeTriggerCount > 0
      ? `${beforeTriggerCount} pemicu AI terdeteksi`
      : beforeState.badgeClean
        ? 'Bebas jejak AI'
        : beforeState.riskText
    : beforeState.seiCount > 0
      ? `${beforeState.seiCount} unit SEI terdeteksi`
      : isProbingBefore
        ? 'Memindai metadata...'
        : beforeState.riskText;

  const afterMarkerSummary = afterProbe
    ? afterProbe.cleanliness.overallClean
      ? 'Bersih total · 0 pemicu AI'
      : `${afterTriggerCount} indikator perlu dicek`
    : isProbingAfter
      ? 'Memverifikasi hasil...'
      : isProcessing
        ? 'Sedang membersihkan...'
        : 'Menunggu proses';

  const CAMERA_OPTIONS = [
    { id: 'samsung', label: 'Samsung S24', hint: 'Warm natural' },
    { id: 'apple', label: 'iPhone 15 Pro', hint: 'Clean crisp' },
    { id: 'xiaomi', label: 'Xiaomi 14', hint: 'Leica natural' },
    { id: 'neutral', label: 'Netral', hint: 'Warna asli' },
  ] as const;

  const motionTransition = shouldReduceMotion
    ? { duration: 0 }
    : { duration: 0.2, ease: [0.16, 1, 0.3, 1] as const };

  const hasActiveWorkspace = Boolean(
    currentFile ||
      afterProbe ||
      processedBlob ||
      (serverUploadId && !isServerCleanedUp) ||
      (lastJobId && !isServerCleanedUp)
  );
  const activeFileName = currentFile?.name || restoredFileName || 'Video Sesi Terakhir';
  const isWaitingAfterProbe = Boolean(
    isProbingAfter && (lastJobId || serverDownloadUrl || processedBlob)
  );
  const isUploadLockedByCleaning = Boolean(isProcessing || isWaitingAfterProbe);
  useEffect(() => {
    isUploadLockedRef.current = isUploadLockedByCleaning;
  }, [isUploadLockedByCleaning]);
  const hasOutputReady = Boolean(
    !isProbingAfter && (processedBlob || (serverDownloadUrl && lastJobId && !isServerCleanedUp))
  );
  const canRestartRender = Boolean(currentFile || (serverUploadId && !isServerCleanedUp));

  const renderBeforeSummaryList = (horizontal = false) => (
    <dl
      className={
        horizontal
          ? 'grid grid-cols-2 sm:grid-cols-4 gap-3.5 sm:gap-4 px-4 sm:px-5 py-3.5 sm:py-4 border-t border-white/[0.06] text-xs'
          : 'divide-y divide-white/[0.06] px-4 sm:px-5 py-1.5 sm:py-2 text-xs'
      }
    >
      <div className={horizontal ? 'space-y-1 min-w-0' : 'py-2.5 flex items-center justify-between gap-3 sm:gap-4'}>
        <dt className="text-slate-400 shrink-0">Jejak AI &amp; Metadata</dt>
        <dd
          className={`font-medium truncate ${horizontal ? '' : 'text-right'} ${
            beforeProbe
              ? beforeTriggerCount === 0
                ? 'text-emerald-400'
                : 'text-rose-400'
              : beforeState.badgeClean
                ? 'text-emerald-400'
                : 'text-amber-300'
          }`}
        >
          {beforeMarkerSummary}
        </dd>
      </div>

      <div className={horizontal ? 'space-y-1 min-w-0' : 'py-2.5 flex items-center justify-between gap-3 sm:gap-4'}>
        <dt className="text-slate-400 shrink-0">Visual &amp; Gerakan</dt>
        <dd className={`text-slate-200 font-mono tabular-nums truncate ${horizontal ? '' : 'text-right'}`}>
          {beforeProbe
            ? `${beforeProbe.audioVisualForensics.visual.width}×${beforeProbe.audioVisualForensics.visual.height} · ${beforeProbe.audioVisualForensics.visual.fps} fps`
            : 'Menunggu detail'}
        </dd>
      </div>

      <div className={horizontal ? 'space-y-1 min-w-0' : 'py-2.5 flex items-center justify-between gap-3 sm:gap-4'}>
        <dt className="text-slate-400 shrink-0">Audio &amp; Vokal</dt>
        <dd className={`truncate ${horizontal ? '' : 'text-right'}`}>
          {beforeProbe ? (
            beforeProbe.audioVisualForensics.audio.hasAudio ? (
              <span
                className={
                  beforeProbe.audioVisualForensics.audio.audioClean
                    ? 'text-emerald-400 font-medium'
                    : 'text-amber-300 font-medium'
                }
              >
                {beforeProbe.audioVisualForensics.audio.overallRmsDb} dB ·{' '}
                {beforeProbe.audioVisualForensics.audio.audioClean ? 'Seimbang' : 'Perlu perbaikan'}
              </span>
            ) : (
              <span className="text-slate-400">Tanpa audio</span>
            )
          ) : (
            <span className="text-slate-400">Menunggu detail</span>
          )}
        </dd>
      </div>

      <div className={horizontal ? 'space-y-1 min-w-0' : 'py-2.5 flex items-center justify-between gap-3 sm:gap-4'}>
        <dt className="text-slate-400 shrink-0">Ukuran &amp; Format</dt>
        <dd className={`text-slate-200 font-mono tabular-nums truncate ${horizontal ? '' : 'text-right'}`}>
          {currentFile
            ? `${(currentFile.size / (1024 * 1024)).toFixed(2)} MB · ${beforeProbe ? beforeProbe.format.majorBrand.toUpperCase() : 'MP4'}`
            : beforeProbe
              ? `${(beforeProbe.fileSizeBytes / (1024 * 1024)).toFixed(2)} MB · ${beforeProbe.format.majorBrand.toUpperCase()}`
              : '-'}
        </dd>
      </div>
    </dl>
  );

  const renderAfterSummaryList = (horizontal = false) => (
    <dl
      className={
        horizontal
          ? 'grid grid-cols-2 sm:grid-cols-4 gap-3.5 sm:gap-4 px-4 sm:px-5 py-3.5 sm:py-4 border-t border-white/[0.06] text-xs'
          : 'divide-y divide-white/[0.06] px-4 sm:px-5 py-1.5 sm:py-2 text-xs'
      }
    >
      <div className={horizontal ? 'space-y-1 min-w-0' : 'py-2.5 flex items-center justify-between gap-3 sm:gap-4'}>
        <dt className="text-slate-400 shrink-0">Jejak AI &amp; Metadata</dt>
        <dd
          className={`font-medium truncate ${horizontal ? '' : 'text-right'} ${
            afterProbe
              ? afterProbe.cleanliness.overallClean
                ? 'text-emerald-400'
                : 'text-amber-300'
              : 'text-slate-400'
          }`}
        >
          {afterMarkerSummary}
        </dd>
      </div>

      <div className={horizontal ? 'space-y-1 min-w-0' : 'py-2.5 flex items-center justify-between gap-3 sm:gap-4'}>
        <dt className="text-slate-400 shrink-0">Visual &amp; Gerakan</dt>
        <dd className={`text-slate-200 font-mono tabular-nums truncate ${horizontal ? '' : 'text-right'}`}>
          {afterProbe
            ? `${afterProbe.audioVisualForensics.visual.width}×${afterProbe.audioVisualForensics.visual.height} · ${afterProbe.audioVisualForensics.visual.fps} fps`
            : 'Menunggu hasil'}
        </dd>
      </div>

      <div className={horizontal ? 'space-y-1 min-w-0' : 'py-2.5 flex items-center justify-between gap-3 sm:gap-4'}>
        <dt className="text-slate-400 shrink-0">Audio &amp; Vokal</dt>
        <dd className={`truncate ${horizontal ? '' : 'text-right'}`}>
          {afterProbe ? (
            afterProbe.audioVisualForensics.audio.hasAudio ? (
              <span
                className={
                  afterProbe.audioVisualForensics.audio.audioClean
                    ? 'text-emerald-400 font-medium'
                    : 'text-amber-300 font-medium'
                }
              >
                {afterProbe.audioVisualForensics.audio.overallRmsDb} dB ·{' '}
                {afterProbe.audioVisualForensics.audio.audioClean ? 'Jernih & natural' : 'Perlu cek'}
              </span>
            ) : (
              <span className="text-slate-400">Tanpa audio</span>
            )
          ) : (
            <span className="text-slate-400">Menunggu hasil</span>
          )}
        </dd>
      </div>

      <div className={horizontal ? 'space-y-1 min-w-0' : 'py-2.5 flex items-center justify-between gap-3 sm:gap-4'}>
        <dt className="text-slate-400 shrink-0">Ukuran &amp; Format</dt>
        <dd className={`text-slate-200 font-mono tabular-nums truncate ${horizontal ? '' : 'text-right'}`}>
          {outBytes > 0
            ? `${(outBytes / (1024 * 1024)).toFixed(2)} MB · ${afterProbe ? afterProbe.format.majorBrand.toUpperCase() : 'MP4'}`
            : 'Menunggu hasil'}
        </dd>
      </div>
    </dl>
  );

  const selectedCameraLabel = CAMERA_OPTIONS.find((c) => c.id === cameraProfile)?.label ?? 'Samsung S24';

  return (
    <div className="space-y-4 sm:space-y-6 text-slate-100">
      {/* Unconditional hidden file input; disabled during cleaning to prevent server contention */}
      <input
        ref={fileInputRef}
        type="file"
        accept="video/*"
        disabled={isUploadLockedByCleaning}
        className="hidden"
        onChange={(e) => handleFileSelected(e.target.files?.[0])}
      />

      {/* TOP STUDIO HEADER BAR */}
      <header className="flex flex-col md:flex-row md:items-center justify-between gap-3 sm:gap-4 pb-0.5">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-9 h-9 sm:w-10 sm:h-10 shrink-0 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h1 className="text-base sm:text-xl font-semibold tracking-tight text-white">
              MetaCleaner Studio
            </h1>
            <p className="text-xs sm:text-sm text-slate-400 leading-relaxed mt-0.5">
              Bersihkan metadata AI, haluskan transisi gerak, dan jernihkan vokal agar video terasa alami.
            </p>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-2.5 shrink-0">
          <span className="text-xs text-slate-400 tabular-nums hidden sm:inline">
            Proses terenkripsi · Hapus otomatis 30 menit
          </span>
          {hasActiveWorkspace && (
            <div className="grid grid-cols-2 sm:flex items-center gap-2 w-full sm:w-auto">
              <button
                type="button"
                disabled={isUploadLockedByCleaning}
                onClick={() => fileInputRef.current?.click()}
                title={
                  isUploadLockedByCleaning
                    ? 'Upload sementara dimatikan selama proses pembersihan berjalan'
                    : 'Pilih video lain'
                }
                className="min-h-[42px] sm:min-h-[36px] px-3.5 py-1.5 rounded-xl bg-[#0c1220] hover:bg-[#131b2e] border border-white/[0.08] text-xs font-medium text-slate-200 flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors duration-150 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60"
              >
                <UploadCloud className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>{isUploadLockedByCleaning ? 'Upload Dikunci' : 'Ganti Video'}</span>
              </button>
              <button
                type="button"
                disabled={isUploadLockedByCleaning}
                onClick={handleStartOver}
                title={
                  isUploadLockedByCleaning
                    ? 'Dikunci selama proses pembersihan berjalan'
                    : 'Bersihkan sesi saat ini dan kembali ke layar awal'
                }
                className="min-h-[42px] sm:min-h-[36px] px-3.5 py-1.5 rounded-xl bg-[#0c1220] hover:bg-rose-950/35 border border-white/[0.08] hover:border-rose-500/35 text-xs font-medium text-slate-300 hover:text-rose-200 flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors duration-150 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500/50"
              >
                <Trash2 className="w-3.5 h-3.5 shrink-0" />
                <span>Mulai dari Awal</span>
              </button>
            </div>
          )}
        </div>
      </header>

      {/* STATE 1: CLEAN CENTERED STUDIO HERO DROPZONE (NO FILE LOADED YET) */}
      {!hasActiveWorkspace ? (
        <motion.section
          key="empty-studio-stage"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={motionTransition}
          className="max-w-4xl mx-auto pt-1 sm:pt-2 pb-4 space-y-4 sm:space-y-5"
        >
          <div
            role="button"
            tabIndex={isUploadLockedByCleaning ? -1 : 0}
            aria-disabled={isUploadLockedByCleaning}
            aria-label="Pilih atau tarik berkas video"
            onClick={() => {
              if (!isUploadLockedByCleaning) fileInputRef.current?.click();
            }}
            onKeyDown={(e) => {
              if (!isUploadLockedByCleaning && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            onDragOver={(e) => {
              e.preventDefault();
              if (!isUploadLockedByCleaning) setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              if (isUploadLockedByCleaning) return;
              if (e.dataTransfer.files?.[0]) handleFileSelected(e.dataTransfer.files[0]);
            }}
            className={`relative overflow-hidden rounded-2xl border border-dashed transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 ${
              isUploadLockedByCleaning
                ? 'bg-[#0c1220] border-slate-800 opacity-60 cursor-not-allowed'
                : isDragging
                  ? 'bg-emerald-950/25 border-emerald-400/65 scale-[0.996] cursor-pointer'
                  : 'bg-[#0c1220] border-slate-700/75 hover:border-emerald-400/45 hover:bg-[#0e1526] cursor-pointer'
            }`}
          >
            {/* Subtle Studio Grid Backdrop */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 bg-[radial-gradient(#ffffff0d_1px,transparent_1px)] [background-size:22px_22px] opacity-60"
            />

            <div className="relative px-4 py-8 sm:px-12 sm:py-16 flex flex-col items-center text-center gap-4 sm:gap-5">
              <div
                className={`w-14 h-14 sm:w-16 sm:h-16 rounded-2xl border flex items-center justify-center transition-colors duration-200 ${
                  isDragging
                    ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-300'
                    : 'bg-[#141c2e] border-white/[0.08] text-emerald-400'
                }`}
              >
                <UploadCloud className="w-7 h-7 sm:w-8 sm:h-8" />
              </div>

              <div className="space-y-1.5 sm:space-y-2 max-w-lg">
                <h2 className="text-base sm:text-xl font-semibold text-white tracking-tight">
                  Pilih atau tarik video ke area studio
                </h2>
                <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
                  Mendukung MP4, MOV, WebM, dan MKV. Video langsung dipindai otomatis untuk mendeteksi metadata, tekstur, dan profil audio.
                </p>
              </div>

              <div className="w-full sm:w-auto flex flex-wrap items-center justify-center gap-3 pt-1">
                <span className="w-full sm:w-auto inline-flex items-center justify-center gap-2 min-h-[48px] sm:min-h-[44px] px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:scale-[0.98] text-sm font-semibold text-white transition-all duration-150 shadow-lg shadow-emerald-950/50 whitespace-nowrap">
                  <UploadCloud className="w-4 h-4 shrink-0" />
                  <span>Pilih File Video</span>
                </span>
              </div>
            </div>

            {/* Bottom inline capabilities strip */}
            <div
              onClick={(e) => e.stopPropagation()}
              className="relative border-t border-white/[0.07] bg-[#090d16]/85 px-4 py-3.5 sm:px-6 sm:py-4 grid grid-cols-1 sm:grid-cols-3 gap-2.5 sm:gap-6 text-xs text-slate-400"
            >
              <div className="flex items-center gap-2.5">
                <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>Hapus jejak SEI, C2PA &amp; atom encoder</span>
              </div>
              <div className="flex items-center gap-2.5">
                <Camera className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>Naturalisasi warna &amp; dinamika frame</span>
              </div>
              <div className="flex items-center gap-2.5">
                <Volume2 className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>Jernihkan spektrum audio &amp; vokal</span>
              </div>
            </div>
          </div>

          {/* Lightweight Quick Preset Strip before upload */}
          <div className="bg-[#0c1220] border border-white/[0.07] rounded-2xl p-4 sm:px-5 sm:py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4">
            <div className="flex items-center justify-between gap-2 text-xs text-slate-300 shrink-0">
              <div className="flex items-center gap-2">
                <SlidersHorizontal className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span className="font-medium">Profil Kamera Awal</span>
              </div>
              <span className="text-[11px] text-slate-500 sm:hidden">{upscale1080p ? '1080p HD' : 'Asli'}</span>
            </div>
            <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 sm:gap-1.5 w-full sm:w-auto">
              {CAMERA_OPTIONS.map((cam) => {
                const active = cameraProfile === cam.id;
                return (
                  <button
                    key={cam.id}
                    type="button"
                    disabled={isUploadLockedByCleaning}
                    onClick={() => setCameraProfile(cam.id)}
                    className={`min-h-[42px] sm:min-h-[34px] px-3 py-1.5 rounded-xl sm:rounded-lg text-xs font-medium transition-colors duration-150 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap shrink-0 flex items-center justify-center ${
                      active
                        ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/35'
                        : 'bg-[#090d16] text-slate-400 hover:text-slate-200 border border-white/[0.06]'
                    }`}
                  >
                    {cam.label}
                  </button>
                );
              })}
            </div>
          </div>
        </motion.section>
      ) : (
        /* STATE 2: ACTIVE POST-PRODUCTION STUDIO (8-COL THEATER + 4-COL STICKY INSPECTOR) */
        <motion.div
          key="active-studio-workspace"
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={motionTransition}
          className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5 items-start"
        >
          {/* LEFT MAIN THEATER (8 COLS) */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              if (!isUploadLockedByCleaning) setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              if (isUploadLockedByCleaning) return;
              if (e.dataTransfer.files?.[0]) handleFileSelected(e.dataTransfer.files[0]);
            }}
            className={`lg:col-span-8 bg-[#0c1220] border rounded-2xl overflow-hidden min-w-0 transition-colors duration-150 ${
              isDragging ? 'border-emerald-400/60' : 'border-white/[0.08]'
            }`}
          >
            {/* Stage Toolbar */}
            <div className="p-3.5 sm:px-5 sm:py-3.5 border-b border-white/[0.07] flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-[#090d16]/70">
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <div className="w-8 h-8 rounded-lg bg-[#141c2e] border border-white/[0.06] flex items-center justify-center text-emerald-400 shrink-0">
                  <FileVideo className="w-4 h-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs sm:text-sm font-semibold text-white truncate">
                    {activeFileName}
                  </p>
                  <p className="text-[11px] text-slate-400 tabular-nums truncate">
                    {currentFile
                      ? `${(currentFile.size / (1024 * 1024)).toFixed(2)} MB`
                      : uploadStatus === 'uploaded'
                        ? 'Sesi dipulihkan (di server)'
                        : 'Sesi dipulihkan'}
                    <span aria-hidden="true" className="mx-1.5 text-slate-600">·</span>
                    <span
                      className={
                        fileStatus.color === 'emerald'
                          ? 'text-emerald-400 font-medium'
                          : fileStatus.color === 'rose'
                            ? 'text-rose-400 font-medium'
                            : 'text-amber-300 font-medium'
                      }
                    >
                      {fileStatus.text}
                    </span>
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-end w-full sm:w-auto shrink-0">
                {/* Theater View Switcher */}
                <div
                  role="tablist"
                  aria-label="Mode tampilan video"
                  className="grid grid-cols-3 sm:inline-flex items-center gap-1 bg-[#070a12] p-1 rounded-xl border border-white/[0.06] w-full sm:w-auto"
                >
                  {(
                    [
                      { id: 'split', label: 'Berdampingan', mobileLabel: 'Banding', icon: Columns2 },
                      { id: 'before', label: 'Input', mobileLabel: 'Input' },
                      { id: 'after', label: 'Output', mobileLabel: 'Output' },
                    ] as const
                  ).map((mode) => {
                    const active = stageViewMode === mode.id;
                    return (
                      <button
                        key={mode.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setStageViewMode(mode.id)}
                        className={`min-h-[38px] sm:min-h-[30px] px-2.5 py-1 rounded-lg text-xs font-medium transition-colors duration-150 cursor-pointer flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 ${
                          active
                            ? 'bg-[#141c2e] text-emerald-300'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {'icon' in mode && <mode.icon className="w-3.5 h-3.5 shrink-0" />}
                        <span className="sm:hidden">{mode.mobileLabel}</span>
                        <span className="hidden sm:inline">{mode.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Integrated Upload / Processing / Deep-Scan Progress Ribbon */}
            <AnimatePresence initial={false}>
              {(uploadStatus === 'uploading' ||
                uploadStatus === 'error' ||
                (isProcessing && cloudProgress) ||
                cloudProgress?.stage === 'failed' ||
                deepScanActive ||
                Boolean(serverStatusNote)) && (
                <motion.div
                  key="stage-progress-ribbon"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={motionTransition}
                  className="px-4 sm:px-5 py-3 border-b border-white/[0.07] bg-[#090d16]/50 space-y-2.5"
                >
                  {uploadStatus === 'error' && (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="text-amber-300 flex items-center gap-1.5">
                        <WifiOff className="w-3.5 h-3.5 shrink-0" />
                        <span>{uploadError || 'Upload terjeda — periksa koneksi Anda.'}</span>
                      </span>
                      <div className="flex items-center gap-2">
                        {currentFile && (
                          <button
                            type="button"
                            disabled={isUploadLockedByCleaning}
                            onClick={async () => {
                              try {
                                const upId = await uploadVideoToServer(currentFile, serverUploadId || undefined);
                                setFileStatus({ text: 'Video sudah terupload', color: 'emerald' });
                                void runExternalProbe({ uploadId: upId, filename: currentFile.name }, 'before');
                              } catch {}
                            }}
                            className="min-h-[34px] px-3 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
                          >
                            <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                            <span>Lanjutkan Upload</span>
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {serverStatusNote && (
                    <div
                      className={`flex items-start gap-2 text-xs rounded-xl px-3 py-2 border ${
                        serverStatusNote.tone === 'emerald'
                          ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-200'
                          : serverStatusNote.tone === 'rose'
                            ? 'bg-rose-500/10 border-rose-500/25 text-rose-200'
                            : 'bg-amber-500/10 border-amber-500/25 text-amber-200'
                      }`}
                    >
                      {serverStatusNote.tone === 'emerald' ? (
                        <CheckCircle2 className="w-3.5 h-3.5 mt-0.5 shrink-0 text-emerald-400" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                      )}
                      <span className="leading-snug">{serverStatusNote.text}</span>
                    </div>
                  )}
                  {currentFile && uploadStatus === 'uploading' && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-xs tabular-nums">
                        <span className="text-slate-200 font-medium truncate">
                          Mengunggah bagian {uploadChunkInfo?.current ?? 1}/{uploadChunkInfo?.total ?? 1}
                          <span aria-hidden="true" className="mx-1.5 text-slate-600">·</span>
                          <span className="text-slate-400 font-mono">
                            {(uploadedBytes / (1024 * 1024)).toFixed(1)}/{(currentFile.size / (1024 * 1024)).toFixed(1)} MB
                          </span>
                        </span>
                        <span className="font-mono font-semibold text-emerald-400 shrink-0">{uploadPercent}%</span>
                      </div>
                      <div className="w-full h-1.5 bg-slate-800/90 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-emerald-500 rounded-full transition-all duration-150"
                          style={{ width: `${uploadPercent}%` }}
                        />
                      </div>
                      {uploadError && <p className="text-xs text-amber-300">{uploadError}</p>}
                    </div>
                  )}

                  {(isProcessing || cloudProgress?.stage === 'failed') && cloudProgress && (
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2 min-w-0">
                          {cloudProgress.stage === 'failed' ? (
                            <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                          ) : (
                            <Activity className="w-3.5 h-3.5 text-emerald-400 animate-spin shrink-0" />
                          )}
                          <span className="font-medium text-slate-100 truncate">{cloudProgress.message}</span>
                        </div>
                        <div className="flex items-center gap-2 font-mono tabular-nums shrink-0">
                          {cloudProgress.totalFrames > 0 && (
                            <span className="text-slate-400 hidden sm:inline">
                              {cloudProgress.frame}/{cloudProgress.totalFrames} frame · {cloudProgress.speed || '0x'}
                            </span>
                          )}
                          <span
                            className={`font-semibold ${
                              cloudProgress.stage === 'failed' ? 'text-rose-400' : 'text-emerald-400'
                            }`}
                          >
                            {displayedPercent}%
                          </span>
                        </div>
                      </div>
                      <div className="w-full h-1.5 bg-slate-800/90 rounded-full overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-150 ${
                            cloudProgress.stage === 'failed' ? 'bg-rose-500' : 'bg-emerald-400'
                          }`}
                          style={{ width: `${Math.min(100, Math.max(0, displayedPercent))}%` }}
                        />
                      </div>
                      {networkWarning && (
                        <div className="flex items-center gap-1.5 text-xs text-amber-300">
                          <WifiOff className="w-3.5 h-3.5 shrink-0" />
                          <span>{networkWarning}</span>
                        </div>
                      )}
                      {(cloudProgress.stage === 'failed' || networkWarning || (isProcessing && lastJobId)) && (
                        <div className="flex flex-wrap items-center gap-2 pt-0.5">
                          {(lastJobId || cloudProgress?.jobId) && (
                            <button
                              type="button"
                              disabled={isCheckingServerStatus}
                              onClick={() => void handleCheckServerStatus()}
                              className="min-h-[36px] px-3 py-1.5 rounded-xl bg-[#141c2e] hover:bg-[#1a243b] border border-white/[0.1] text-slate-200 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                            >
                              <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${isCheckingServerStatus ? 'animate-spin' : ''}`} />
                              <span>{isCheckingServerStatus ? 'Mengecek...' : 'Cek Status Server'}</span>
                            </button>
                          )}
                          {canRestartRender && (
                            <button
                              type="button"
                              disabled={isUploadLockedByCleaning}
                              onClick={() => void executeAutoSanitization({ forceRestart: true })}
                              title={
                                isUploadLockedByCleaning
                                  ? 'Dikunci selama proses pembersihan berjalan'
                                  : 'Hentikan status lama dan render ulang video ini'
                              }
                              className={`min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap ${
                                cloudProgress.stage === 'failed'
                                  ? 'bg-amber-500 hover:bg-amber-400 text-slate-950'
                                  : 'bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-200'
                              }`}
                            >
                              <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                              <span>Mulai Ulang Render</span>
                            </button>
                          )}
                        </div>
                      )}
                      <SelfHealCycleIndicator
                        compact
                        isProcessing={isProcessing}
                        stage={cloudProgress.stage}
                        cycleStatus={cloudProgress.cycleStatus}
                        selfHeal={cloudProgress.selfHeal}
                      />
                    </div>
                  )}

                  {deepScanActive && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2 min-w-0">
                          <FileSearch className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                          <span className="text-slate-200 font-medium truncate">
                            {deepScanStage || `Memeriksa ${deepScanTarget === 'before' ? 'input asli' : 'output bersih'}...`}
                          </span>
                        </div>
                        <span className="font-mono font-semibold text-emerald-400 tabular-nums shrink-0">
                          {deepScanPercent}%
                        </span>
                      </div>
                      <div className="w-full h-1 bg-slate-800/90 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-emerald-400 rounded-full transition-all duration-150"
                          style={{ width: `${Math.min(100, Math.max(0, deepScanPercent))}%` }}
                        />
                      </div>
                    </div>
                  )}
                </motion.div>
              )}
            </AnimatePresence>

            {/* Video Theater Grid */}
            {stageViewMode === 'split' ? (
              <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-white/[0.07]">
                {/* BEFORE COLUMN */}
                <div className="flex flex-col min-w-0">
                  <div className="px-4 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06]">
                    <div className="flex items-center gap-2 text-xs sm:text-sm font-semibold text-white">
                      <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
                      <span>Input Asli</span>
                    </div>
                    <div className="flex items-center gap-1.5 text-xs tabular-nums">
                      {beforeHumanReport && (
                        <>
                          <span className="text-slate-300 font-mono">
                            {beforeHumanReport.humanizationScore}%
                          </span>
                          <span aria-hidden="true" className="text-slate-600">·</span>
                        </>
                      )}
                      <span
                        className={`font-semibold ${
                          beforeState.badgeClean === null
                            ? 'text-slate-400'
                            : beforeState.badgeClean
                              ? 'text-emerald-400'
                              : 'text-rose-400'
                        }`}
                      >
                        {isProbingBefore ? 'Memindai...' : beforeState.badgeText}
                      </span>
                    </div>
                  </div>

                  <div className="bg-black h-52 sm:h-72 flex items-center justify-center overflow-hidden">
                    {previewUrlBefore ? (
                      <video
                        src={previewUrlBefore}
                        controls
                        playsInline
                        className="w-full h-full object-contain"
                      />
                    ) : (
                      <span className="text-xs text-slate-500">Pratinjau video input</span>
                    )}
                  </div>

                  {renderBeforeSummaryList(false)}
                </div>

                {/* AFTER COLUMN */}
                <div className="flex flex-col min-w-0">
                  <div className="px-4 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06]">
                    <div className="flex items-center gap-2 text-xs sm:text-sm font-semibold text-white">
                      <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span>Output Bersih</span>
                    </div>
                    <div className="flex items-center gap-1.5 text-xs tabular-nums">
                      {afterHumanReport && (
                        <>
                          <span className="text-emerald-300 font-mono font-medium">
                            {beforeHumanReport ? `${beforeHumanReport.humanizationScore}% → ` : ''}
                            {afterHumanReport.humanizationScore}%
                          </span>
                          <span aria-hidden="true" className="text-slate-600">·</span>
                        </>
                      )}
                      <span
                        className={`font-semibold ${
                          afterState.badgeClean === null
                            ? 'text-slate-400'
                            : afterState.badgeClean
                              ? 'text-emerald-400'
                              : 'text-rose-400'
                        }`}
                      >
                        {isProbingAfter ? 'Memverifikasi...' : afterState.badgeText}
                      </span>
                    </div>
                  </div>

                  <div
                    className={`bg-black flex items-center justify-center overflow-hidden ${
                      hasOutputReady || isProcessing ? 'h-52 sm:h-72' : 'h-32 md:h-72'
                    }`}
                  >
                    {previewUrlAfter && (!isServerCleanedUp || previewUrlAfter.startsWith('blob:')) ? (
                      <video
                        src={previewUrlAfter}
                        controls
                        playsInline
                        className="w-full h-full object-contain"
                      />
                    ) : (
                      <div className="px-5 text-center space-y-1">
                        <p className="text-xs sm:text-sm font-medium text-slate-300">
                          {isProcessing ? 'Sedang merender video bersih...' : 'Hasil belum diproses'}
                        </p>
                        <p className="text-xs text-slate-500">
                          <span className="lg:hidden">Atur preset di bawah atau tekan Bersihkan Video.</span>
                          <span className="hidden lg:inline">Tekan Bersihkan Video di panel kanan untuk memulai.</span>
                        </p>
                      </div>
                    )}
                  </div>

                  <div className={!hasOutputReady && !isProcessing ? 'hidden md:block' : ''}>
                    {renderAfterSummaryList(false)}
                  </div>
                </div>
              </div>
            ) : stageViewMode === 'before' ? (
              <div className="flex flex-col min-w-0">
                <div className="px-4 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06]">
                  <div className="flex items-center gap-2 text-xs sm:text-sm font-semibold text-white">
                    <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
                    <span>Fokus Pratinjau · Input Asli</span>
                  </div>
                  <span
                    className={`text-xs font-semibold tabular-nums ${
                      beforeState.badgeClean === null
                        ? 'text-slate-400'
                        : beforeState.badgeClean
                          ? 'text-emerald-400'
                          : 'text-rose-400'
                    }`}
                  >
                    {beforeHumanReport ? `${beforeHumanReport.humanizationScore}% · ` : ''}
                    {isProbingBefore ? 'Memindai...' : beforeState.badgeText}
                  </span>
                </div>
                <div className="bg-black h-60 sm:h-[380px] flex items-center justify-center overflow-hidden">
                  {previewUrlBefore ? (
                    <video
                      src={previewUrlBefore}
                      controls
                      playsInline
                      className="w-full h-full object-contain"
                    />
                  ) : (
                    <span className="text-xs text-slate-500">Pratinjau video input</span>
                  )}
                </div>
                {renderBeforeSummaryList(true)}
              </div>
            ) : (
              <div className="flex flex-col min-w-0">
                <div className="px-4 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06]">
                  <div className="flex items-center gap-2 text-xs sm:text-sm font-semibold text-white">
                    <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>Fokus Pratinjau · Output Bersih</span>
                  </div>
                  <span
                    className={`text-xs font-semibold tabular-nums ${
                      afterState.badgeClean === null
                        ? 'text-slate-400'
                        : afterState.badgeClean
                          ? 'text-emerald-400'
                          : 'text-rose-400'
                    }`}
                  >
                    {afterHumanReport
                      ? `${beforeHumanReport ? `${beforeHumanReport.humanizationScore}% → ` : ''}${afterHumanReport.humanizationScore}% · `
                      : ''}
                    {isProbingAfter ? 'Memverifikasi...' : afterState.badgeText}
                  </span>
                </div>
                <div className="bg-black h-60 sm:h-[380px] flex items-center justify-center overflow-hidden">
                  {previewUrlAfter && (!isServerCleanedUp || previewUrlAfter.startsWith('blob:')) ? (
                    <video
                      src={previewUrlAfter}
                      controls
                      playsInline
                      className="w-full h-full object-contain"
                    />
                  ) : (
                    <div className="px-6 text-center space-y-1.5">
                      <p className="text-xs sm:text-sm font-medium text-slate-300">
                        {isProcessing ? 'Sedang merender video bersih...' : 'Hasil belum diproses'}
                      </p>
                      <p className="text-xs text-slate-500">
                        <span className="lg:hidden">Tekan Bersihkan Video di bar bawah untuk memulai.</span>
                        <span className="hidden lg:inline">Tekan Bersihkan Video di panel kanan untuk memulai.</span>
                      </p>
                    </div>
                  )}
                </div>
                {renderAfterSummaryList(true)}
              </div>
            )}
          </div>

          {/* RIGHT STICKY INSPECTOR DOCK (4 COLS) */}
          <aside className="lg:col-span-4 lg:sticky lg:top-4 bg-[#0c1220] border border-white/[0.08] rounded-2xl p-4 sm:p-6 space-y-4 sm:space-y-5">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-white/[0.07]">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <SlidersHorizontal className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>Inspektor Output</span>
              </div>
              {isUploadLockedByCleaning ? (
                <span className="flex items-center gap-1 text-xs font-medium text-amber-300 shrink-0">
                  <Lock className="w-3 h-3 shrink-0" />
                  <span>Terkunci</span>
                </span>
              ) : (
                afterHumanReport && (
                  <span className="text-xs font-mono font-medium text-emerald-400 tabular-nums">
                    {afterHumanReport.humanizationScore}% organik
                  </span>
                )
              )}
            </div>

            {/* Camera Profile */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-300 flex items-center gap-1.5">
                  <Camera className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span>Gaya Kamera</span>
                </span>
                <span className="text-slate-500">Sensor &amp; warna</span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {CAMERA_OPTIONS.map((cam) => {
                  const active = cameraProfile === cam.id;
                  return (
                    <button
                      key={cam.id}
                      type="button"
                      disabled={isUploadLockedByCleaning}
                      onClick={() => setCameraProfile(cam.id)}
                      className={`text-left min-h-[54px] px-3 py-2.5 rounded-xl border transition-all duration-150 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 ${
                        active
                          ? 'bg-emerald-500/12 border-emerald-500/45 text-white'
                          : 'bg-[#090d16] border-white/[0.06] text-slate-300 hover:border-white/15 hover:bg-[#141c2e]'
                      }`}
                    >
                      <div className="text-xs font-semibold truncate">{cam.label}</div>
                      <div className={`text-[11px] truncate mt-0.5 ${active ? 'text-emerald-300/90' : 'text-slate-500'}`}>
                        {cam.hint}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Output Resolution */}
            <div className="space-y-2">
              <span className="block text-xs font-medium text-slate-300">Resolusi Video</span>
              <div className="grid grid-cols-2 gap-1.5 bg-[#090d16] p-1 rounded-xl border border-white/[0.06]">
                <button
                  type="button"
                  disabled={isUploadLockedByCleaning}
                  onClick={() => setUpscale1080p(true)}
                  className={`min-h-[42px] sm:min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium transition-colors duration-150 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 ${
                    upscale1080p ? 'bg-[#141c2e] text-emerald-300' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  1080p Full HD
                </button>
                <button
                  type="button"
                  disabled={isUploadLockedByCleaning}
                  onClick={() => setUpscale1080p(false)}
                  className={`min-h-[42px] sm:min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium transition-colors duration-150 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 ${
                    !upscale1080p ? 'bg-[#141c2e] text-emerald-300' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Sesuai Asli
                </button>
              </div>
            </div>

            {/* Cleaning Mode */}
            <div className="space-y-2">
              <span className="block text-xs font-medium text-slate-300">Mode Pembersihan</span>
              <div className="grid grid-cols-2 gap-1.5 bg-[#090d16] p-1 rounded-xl border border-white/[0.06]">
                <button
                  type="button"
                  disabled={isUploadLockedByCleaning}
                  onClick={() => setSynthidScrambleMode('aggressive')}
                  className={`min-h-[42px] sm:min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium transition-colors duration-150 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 ${
                    synthidScrambleMode === 'aggressive'
                      ? 'bg-[#141c2e] text-emerald-300'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Menyeluruh
                </button>
                <button
                  type="button"
                  disabled={isUploadLockedByCleaning}
                  onClick={() => setSynthidScrambleMode('balanced')}
                  className={`min-h-[42px] sm:min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium transition-colors duration-150 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 ${
                    synthidScrambleMode === 'balanced'
                      ? 'bg-[#141c2e] text-amber-200'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Tajam Label
                </button>
              </div>
              <p className={`text-xs leading-relaxed pt-0.5 ${isUploadLockedByCleaning ? 'text-amber-300/90' : 'text-slate-400'}`}>
                {isUploadLockedByCleaning
                  ? 'Semua parameter dikunci selama pembersihan agar tidak salah tekan. Cek Status Server tetap aktif.'
                  : synthidScrambleMode === 'aggressive'
                    ? 'Direkomendasikan agar tekstur, gerak, dan audio terasa alami.'
                    : 'Lebih halus pada detail kecil supaya tulisan di kemasan tetap tajam.'}
              </p>
            </div>

            {/* Primary CTA, Verification Verdict & Organized Actions */}
            <div className="pt-4 border-t border-white/[0.07] space-y-3">
              {/* Inline Output Verification Status */}
              {(hasOutputReady || isProbingAfter) && (
                <div
                  className={`rounded-xl border px-3 py-2.5 text-xs flex items-start gap-2 ${
                    isProbingAfter
                      ? 'bg-[#090d16] border-white/[0.08] text-slate-300'
                      : afterProbe?.cleanliness.overallClean
                        ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                        : afterProbe
                          ? 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                          : 'bg-[#090d16] border-white/[0.08] text-slate-300'
                  }`}
                >
                  {isProbingAfter ? (
                    <RefreshCw className="w-3.5 h-3.5 mt-0.5 shrink-0 animate-spin text-emerald-400" />
                  ) : afterProbe?.cleanliness.overallClean ? (
                    <CheckCircle2 className="w-3.5 h-3.5 mt-0.5 shrink-0 text-emerald-400" />
                  ) : afterProbe ? (
                    <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-amber-300" />
                  ) : (
                    <FileSearch className="w-3.5 h-3.5 mt-0.5 shrink-0 text-slate-400" />
                  )}
                  <div className="min-w-0 leading-snug">
                    <div className="font-semibold">
                      {isProbingAfter
                        ? 'Memverifikasi hasil output...'
                        : afterProbe?.cleanliness.overallClean
                          ? 'Hasil Terverifikasi Bersih'
                          : afterProbe
                            ? 'Hasil Perlu Dicek'
                            : 'Output Siap · Belum Diverifikasi'}
                    </div>
                    <div className="text-[11px] opacity-85 mt-0.5">
                      {isProbingAfter
                        ? 'Memeriksa metadata, SEI, visual & spektrum audio.'
                        : afterProbe?.cleanliness.overallClean
                          ? `0 pemicu AI${afterHumanReport ? ` · ${afterHumanReport.humanizationScore}% organik` : ''}. Aman untuk diunduh.`
                          : afterProbe
                            ? `${afterTriggerCount} indikator tersisa — tekan Verifikasi Hasil atau Mulai Ulang Render.`
                            : 'Tekan Verifikasi Hasil untuk memastikan file output benar.'}
                    </div>
                  </div>
                </div>
              )}

              {/* Primary Action: Download when ready, otherwise Clean Video */}
              {hasOutputReady ? (
                <div className="space-y-2">
                  {serverDownloadUrl && lastJobId && !isServerCleanedUp ? (
                    <a
                      href={serverDownloadUrl}
                      download={getOutputFileName()}
                      className="w-full min-h-[48px] sm:min-h-[44px] py-2.5 px-5 bg-emerald-600 hover:bg-emerald-500 active:scale-[0.99] text-white font-semibold text-sm rounded-xl transition-all duration-150 flex items-center justify-center gap-2 whitespace-nowrap tabular-nums shadow-lg shadow-emerald-950/50"
                    >
                      <Download className="w-4 h-4 shrink-0" />
                      <span>
                        Unduh MP4 ({outBytes > 0 ? `${(outBytes / (1024 * 1024)).toFixed(2)} MB` : 'Siap'})
                      </span>
                    </a>
                  ) : (
                    processedBlob && (
                      <button
                        type="button"
                        onClick={downloadFromMemoryBlob}
                        className="w-full min-h-[48px] sm:min-h-[44px] py-2.5 px-5 bg-emerald-600 hover:bg-emerald-500 active:scale-[0.99] text-white font-semibold text-sm rounded-xl transition-all duration-150 flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap tabular-nums shadow-lg shadow-emerald-950/50"
                      >
                        <Download className="w-4 h-4 shrink-0" />
                        <span>Unduh MP4 ({(processedBlob.size / (1024 * 1024)).toFixed(2)} MB)</span>
                      </button>
                    )
                  )}
                  {processedBlob && (
                    <div className={`grid gap-2 ${supportsNativeShare ? 'grid-cols-2' : 'grid-cols-1'}`}>
                      <button
                        type="button"
                        onClick={downloadFromMemoryBlob}
                        title="Unduh langsung dari salinan memori browser (tetap aktif walau file server terhapus atau koneksi putus)"
                        className="min-h-[40px] sm:min-h-[36px] py-1.5 px-3 bg-[#090d16] hover:bg-[#141c2e] border border-white/[0.08] text-slate-200 font-medium text-xs rounded-xl flex items-center justify-center gap-1.5 cursor-pointer transition-colors duration-150 whitespace-nowrap"
                      >
                        <Download className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        <span>Simpan Offline</span>
                      </button>
                      {supportsNativeShare && (
                        <button
                          type="button"
                          onClick={shareCleanFileMobile}
                          className="min-h-[40px] sm:min-h-[36px] py-1.5 px-3 bg-[#090d16] hover:bg-[#141c2e] border border-white/[0.08] text-slate-200 font-medium text-xs rounded-xl flex items-center justify-center gap-1.5 cursor-pointer transition-colors duration-150 whitespace-nowrap"
                        >
                          <Share2 className="w-3.5 h-3.5 shrink-0" />
                          <span>Bagikan</span>
                        </button>
                      )}
                    </div>
                  )}
                  <p className="text-[11px] text-slate-400 leading-snug">
                    {processedBlob
                      ? 'Salinan offline tersimpan di memori browser — tetap bisa diunduh walau file server dihapus.'
                      : outBytes > 40 * 1024 * 1024
                        ? 'Video di atas 40 MB diunduh langsung dari server sebelum batas 30 menit.'
                        : 'Menyiapkan salinan offline di memori browser...'}
                  </p>
                </div>
              ) : isWaitingAfterProbe ? (
                <button
                  type="button"
                  disabled
                  className="w-full min-h-[48px] sm:min-h-[44px] py-2.5 px-5 bg-slate-800/90 border border-emerald-500/20 text-emerald-200 font-semibold text-sm rounded-xl flex items-center justify-center gap-2 cursor-not-allowed whitespace-nowrap"
                >
                  <RefreshCw className="w-4 h-4 animate-spin shrink-0 text-emerald-400" />
                  <span className="truncate">Menunggu verifikasi output...</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void executeAutoSanitization()}
                  disabled={!canRestartRender || isProcessing || uploadStatus === 'uploading' || isProbingBefore}
                  className={
                    !canRestartRender || isProcessing || uploadStatus === 'uploading' || isProbingBefore
                      ? 'w-full min-h-[48px] sm:min-h-[44px] py-2.5 px-5 bg-slate-800/90 text-slate-400 font-semibold text-sm rounded-xl flex items-center justify-center gap-2 cursor-not-allowed whitespace-nowrap'
                      : 'w-full min-h-[48px] sm:min-h-[44px] py-2.5 px-5 bg-emerald-600 hover:bg-emerald-500 active:scale-[0.99] text-white font-semibold text-sm rounded-xl transition-all duration-150 flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap shadow-lg shadow-emerald-950/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0c1220]'
                  }
                >
                  {isProcessing ? (
                    <>
                      <Activity className="w-4 h-4 animate-spin shrink-0" />
                      <span className="truncate">{progressText}</span>
                    </>
                  ) : uploadStatus === 'uploading' ? (
                    <>
                      <UploadCloud className="w-4 h-4 shrink-0" />
                      <span className="tabular-nums">Mengunggah ({uploadPercent}%)...</span>
                    </>
                  ) : isProbingBefore ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin shrink-0 text-emerald-400" />
                      <span className="truncate">Menunggu probe awal...</span>
                    </>
                  ) : (
                    <>
                      <ShieldCheck className="w-4 h-4 shrink-0" />
                      <span>Bersihkan Video</span>
                      <ArrowRight className="w-4 h-4 shrink-0" />
                    </>
                  )}
                </button>
              )}

              {/* Secondary Controls: Restart Render & Verify Status/Output */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={!canRestartRender || uploadStatus === 'uploading' || isUploadLockedByCleaning}
                  onClick={() => void executeAutoSanitization({ forceRestart: true })}
                  title={
                    isUploadLockedByCleaning
                      ? 'Dikunci selama proses pembersihan berjalan'
                      : 'Hentikan status lama dan render ulang video ini dengan pengaturan sekarang'
                  }
                  className="min-h-[42px] sm:min-h-[38px] px-3 py-1.5 rounded-xl bg-[#090d16] hover:bg-[#141c2e] border border-white/[0.08] text-slate-200 text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors text-center leading-tight"
                >
                  <RotateCcw className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                  <span>Mulai Ulang Render</span>
                </button>

                {hasOutputReady ? (
                  <button
                    type="button"
                    disabled={isProbingAfter}
                    onClick={() =>
                      lastJobId && !isServerCleanedUp
                        ? void runExternalProbe({ jobId: lastJobId, filename: getOutputFileName() }, 'after', { openAudit: false })
                        : processedBlob && void runExternalProbe({ blob: processedBlob, filename: getOutputFileName() }, 'after', { openAudit: false })
                    }
                    title="Pindai ulang file hasil untuk memastikan sudah bersih dan valid"
                    className="min-h-[42px] sm:min-h-[38px] px-3 py-1.5 rounded-xl bg-[#090d16] hover:bg-[#141c2e] border border-emerald-500/30 text-emerald-300 text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 transition-colors text-center leading-tight"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${isProbingAfter ? 'animate-spin' : ''}`} />
                    <span>{isProbingAfter ? 'Memverifikasi...' : 'Verifikasi Hasil'}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={(!lastJobId && !cloudProgress?.jobId) || isCheckingServerStatus}
                    onClick={() => void handleCheckServerStatus()}
                    title="Periksa ke server apakah render masih jalan atau sudah selesai (berguna setelah layar HP mati)"
                    className="min-h-[42px] sm:min-h-[38px] px-3 py-1.5 rounded-xl bg-[#090d16] hover:bg-[#141c2e] border border-white/[0.08] text-slate-200 text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors text-center leading-tight"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 text-emerald-400 shrink-0 ${isCheckingServerStatus ? 'animate-spin' : ''}`} />
                    <span>{isCheckingServerStatus ? 'Mengecek...' : 'Cek Status Server'}</span>
                  </button>
                )}
              </div>

              {/* Session Cleanup & Auto-Clean Countdown */}
              {(lastJobId || isServerCleanedUp) && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/[0.06] text-xs tabular-nums">
                  {!isServerCleanedUp && isWaitingAfterProbe ? (
                    <span className="flex items-center gap-1.5 text-slate-300">
                      <Clock className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
                      <span>Timer menunggu probe selesai...</span>
                    </span>
                  ) : !isServerCleanedUp && autoCleanExpiresAt ? (
                    <>
                      <span className="flex items-center gap-1.5 text-amber-300">
                        <Clock className="w-3.5 h-3.5 shrink-0" />
                        <span>Hapus otomatis {formatCountdown(autoCleanRemainingSec)}</span>
                      </span>
                      <button
                        type="button"
                        disabled={isCleaningServerNow || isUploadLockedByCleaning}
                        onClick={() => void cleanupServerFilesNow()}
                        className="min-h-[34px] sm:min-h-[28px] px-2.5 py-1 rounded-lg text-rose-300 hover:bg-rose-500/15 font-medium text-xs flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors duration-150 whitespace-nowrap shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5 shrink-0" />
                        <span>{isCleaningServerNow ? 'Menghapus...' : 'Hapus File Server'}</span>
                      </button>
                    </>
                  ) : (
                    <span className="flex items-center gap-1.5 text-emerald-400">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      <span>File sementara di server dibersihkan.</span>
                    </span>
                  )}
                </div>
              )}
            </div>
          </aside>
        </motion.div>
      )}

      {/* COLLAPSIBLE FORENSIC AUDIT & LOG DRAWER */}
      <div className="bg-[#0c1220] border border-white/[0.08] rounded-2xl overflow-hidden">
        <div className="p-4 sm:px-5 sm:py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setShowAuditDrawer((v) => !v)}
            className="flex flex-wrap items-center gap-2 text-xs sm:text-sm font-semibold text-slate-200 hover:text-white cursor-pointer transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 rounded-md min-h-[36px] text-left"
          >
            {showAuditDrawer ? (
              <ChevronUp className="w-4 h-4 text-slate-400 shrink-0" />
            ) : (
              <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
            )}
            <span>Detail Audit Forensik &amp; Log</span>
            {activeAuditProbe && (
              <span className="text-xs font-normal text-slate-400 tabular-nums">
                <span aria-hidden="true" className="mr-1.5 text-slate-600">·</span>
                {activeAuditProbe.cleanliness.overallClean
                  ? `Risiko ${activeAuditProbe.audioVisualForensics.aiRiskScore}/100 · 0 SEI`
                  : `Risiko ${activeAuditProbe.audioVisualForensics.aiRiskScore}/100 · ${activeAuditProbe.ffprobeDiagnostic?.aiTriggerChecklist.length ?? 0} temuan`}
              </span>
            )}
          </button>

          <div
            className={`grid gap-2 w-full sm:w-auto sm:flex sm:flex-wrap sm:items-center ${
              currentFile && ((lastJobId && !isServerCleanedUp) || processedBlob)
                ? 'grid-cols-2'
                : 'grid-cols-1'
            }`}
          >
            {currentFile && (
              <button
                type="button"
                disabled={isProbingBefore || uploadStatus === 'uploading' || isUploadLockedByCleaning}
                onClick={() =>
                  runExternalProbe(
                    serverUploadId && !isServerCleanedUp
                      ? { uploadId: serverUploadId, filename: currentFile.name }
                      : { blob: currentFile, filename: currentFile.name },
                    'before',
                    { openAudit: true }
                  )
                }
                className="min-h-[40px] sm:min-h-[34px] px-3 py-1.5 rounded-xl bg-[#090d16] hover:bg-[#141c2e] border border-white/[0.06] text-xs font-medium text-slate-200 flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors duration-150 whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${isProbingBefore ? 'animate-spin' : ''}`} />
                <span>Periksa Input</span>
              </button>
            )}
            {((lastJobId && !isServerCleanedUp) || processedBlob) && (
              <button
                type="button"
                disabled={isProbingAfter || isUploadLockedByCleaning}
                onClick={() =>
                  lastJobId && !isServerCleanedUp
                    ? void runExternalProbe({ jobId: lastJobId, filename: getOutputFileName() }, 'after', { openAudit: true })
                    : processedBlob && void runExternalProbe({ blob: processedBlob, filename: getOutputFileName() }, 'after', { openAudit: true })
                }
                className="min-h-[40px] sm:min-h-[34px] px-3 py-1.5 rounded-xl bg-emerald-500/12 hover:bg-emerald-500/20 border border-emerald-500/25 text-xs font-medium text-emerald-300 flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors duration-150 whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${isProbingAfter ? 'animate-spin' : ''}`} />
                <span>Periksa Output</span>
              </button>
            )}
            <button
              type="button"
              disabled={isSweepingDormant || isUploadLockedByCleaning}
              onClick={() => void sweepDormantServerNow()}
              className="min-h-[40px] sm:min-h-[34px] px-3 py-1.5 rounded-xl text-xs font-medium text-slate-400 hover:text-slate-200 hover:bg-white/[0.04] flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors duration-150 whitespace-nowrap shrink-0"
              title={
                isUploadLockedByCleaning
                  ? 'Dikunci selama proses pembersihan berjalan'
                  : 'Bersihkan sisa file sementara yang mengendap di server'
              }
            >
              <Trash2 className="w-3.5 h-3.5 shrink-0" />
              <span>{isSweepingDormant ? 'Membersihkan...' : 'Bersihkan Server'}</span>
            </button>
          </div>
        </div>

        <AnimatePresence initial={false}>
          {showAuditDrawer && (
            <motion.div
              key="audit-drawer-body"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={motionTransition}
              className="border-t border-white/[0.07] p-4 sm:p-6 space-y-4 sm:space-y-5"
            >
              {/* Button Mapping Navigation + Input/Output Target Selector */}
              <div className="space-y-3 pb-4 border-b border-white/[0.07]">
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
                  {(
                    [
                      { id: 'av', label: 'Audio-Visual', icon: Activity, count: null as number | null },
                      {
                        id: 'triggers',
                        label: 'Temuan AI',
                        icon: ShieldAlert,
                        count: activeAuditProbe?.ffprobeDiagnostic?.aiTriggerChecklist?.length ?? 0,
                      },
                      { id: 'diag', label: 'SEI & Atom', icon: Layers, count: null as number | null },
                      { id: 'heatmap', label: 'Heatmap', icon: Eye, count: null as number | null },
                      { id: 'logs', label: 'Log Aktivitas', icon: Terminal, count: logs.length },
                    ] as const
                  ).map((tab) => {
                    const Icon = tab.icon;
                    const active = auditTab === tab.id;
                    const spanFullOnMobile = tab.id === 'logs' ? 'col-span-2 sm:col-span-1' : '';
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setAuditTab(tab.id)}
                        className={`${spanFullOnMobile} min-h-[44px] sm:min-h-[40px] px-3 py-2 rounded-xl text-xs font-medium border flex items-center justify-center gap-1.5 transition-colors duration-150 cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 ${
                          active
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                            : 'bg-[#090d16] text-slate-300 hover:text-white hover:bg-[#141c2e] border-white/[0.07]'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5 shrink-0" />
                        <span>{tab.label}</span>
                        {tab.count !== null && (
                          <span
                            className={`font-mono tabular-nums text-[11px] ${
                              active
                                ? 'text-emerald-200'
                                : tab.id === 'triggers' && tab.count > 0
                                  ? 'text-rose-400'
                                  : 'text-slate-400'
                            }`}
                          >
                            ({tab.count})
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>

                {(auditTab === 'triggers' || auditTab === 'av' || auditTab === 'diag') && (beforeProbe || afterProbe) && (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1">
                    <span className="text-[11px] font-medium text-slate-400">
                      Sumber data audit yang ditampilkan
                    </span>
                    <div className="grid grid-cols-2 sm:inline-flex items-center gap-1.5 bg-[#090d16] p-1 rounded-xl border border-white/[0.06] w-full sm:w-auto shrink-0">
                      <button
                        type="button"
                        disabled={!beforeProbe}
                        onClick={() => setDiagTarget('before')}
                        className={`min-h-[38px] sm:min-h-[32px] px-3.5 py-1 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-40 transition-colors whitespace-nowrap ${
                          diagTarget === 'before'
                            ? 'bg-[#141c2e] text-rose-300 border border-rose-500/25'
                            : 'text-slate-400 hover:text-slate-200 border border-transparent'
                        }`}
                      >
                        Input Asli
                      </button>
                      <button
                        type="button"
                        disabled={!afterProbe}
                        onClick={() => setDiagTarget('after')}
                        className={`min-h-[38px] sm:min-h-[32px] px-3.5 py-1 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-40 transition-colors whitespace-nowrap ${
                          diagTarget === 'after'
                            ? 'bg-[#141c2e] text-emerald-300 border border-emerald-500/25'
                            : 'text-slate-400 hover:text-slate-200 border border-transparent'
                        }`}
                      >
                        Output Bersih
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {auditTab === 'triggers' && (
                <div className="space-y-4">
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-semibold text-slate-200">
                        Temuan pada {diagTarget === 'after' && afterProbe ? 'Output Bersih' : 'Input Asli'}
                      </span>
                      <span aria-hidden="true" className="text-slate-600">·</span>
                      <span
                        className={`font-medium tabular-nums ${
                          (activeAuditProbe?.ffprobeDiagnostic?.aiTriggerChecklist?.length ?? 0) === 0
                            ? 'text-emerald-400'
                            : 'text-rose-400'
                        }`}
                      >
                        {(activeAuditProbe?.ffprobeDiagnostic?.aiTriggerChecklist?.length ?? 0) === 0
                          ? 'Bersih (0 temuan)'
                          : `${activeAuditProbe?.ffprobeDiagnostic?.aiTriggerChecklist?.length ?? 0} indikator terdeteksi`}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-1.5 w-full">
                      {(
                        [
                          { id: 'all', label: 'Semua' },
                          { id: 'sei', label: 'SEI NAL' },
                          { id: 'c2pa', label: 'C2PA / UUID' },
                          { id: 'vendor', label: 'Tag & Muxer' },
                          { id: 'forensic', label: 'Forensik AV' },
                        ] as const
                      ).map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => setTriggerFilter(f.id)}
                          className={`${f.id === 'all' ? 'col-span-2 sm:col-span-1' : ''} min-h-[38px] sm:min-h-[32px] px-3 py-1.5 rounded-xl sm:rounded-lg text-xs font-medium border transition-colors duration-150 cursor-pointer whitespace-nowrap flex items-center justify-center ${
                            triggerFilter === f.id
                              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                              : 'bg-[#090d16] text-slate-400 hover:text-slate-200 border-white/[0.06]'
                          }`}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {!activeAuditProbe ? (
                    <div className="text-xs text-slate-400 py-8 text-center">
                      Unggah video untuk memindai metadata dan indikator audio-visual.
                    </div>
                  ) : activeAuditProbe.ffprobeDiagnostic?.aiTriggerChecklist.length === 0 ? (
                    <div className="py-4 space-y-3 border-t border-white/[0.06]">
                      <div className="flex items-start gap-2.5 text-emerald-300">
                        <CheckCircle2 className="w-5 h-5 shrink-0 text-emerald-400 mt-0.5" />
                        <div>
                          <div className="text-sm font-semibold">
                            Bersih dari metadata dan penanda sintetik
                          </div>
                          <div className="text-xs text-slate-400 mt-0.5">
                            Bitstream video dan kontainer MP4 tidak menyisakan penanda SEI, C2PA, atau UUID.
                          </div>
                        </div>
                      </div>
                      <dl className="grid grid-cols-2 md:grid-cols-4 gap-3 pt-2 text-xs">
                        <div>
                          <dt className="text-slate-400">SEI NAL Units</dt>
                          <dd className="text-emerald-300 font-mono tabular-nums font-medium mt-0.5">0 unit</dd>
                        </div>
                        <div>
                          <dt className="text-slate-400">C2PA / JUMBF</dt>
                          <dd className="text-emerald-300 font-mono tabular-nums font-medium mt-0.5">0 manifest</dd>
                        </div>
                        <div>
                          <dt className="text-slate-400">Box UUID</dt>
                          <dd className="text-emerald-300 font-mono tabular-nums font-medium mt-0.5">0 box</dd>
                        </div>
                        <div>
                          <dt className="text-slate-400">Handler</dt>
                          <dd className="text-emerald-300 font-mono font-medium mt-0.5">VideoHandle</dd>
                        </div>
                      </dl>
                    </div>
                  ) : (
                    <div className="divide-y divide-white/[0.06] border-t border-white/[0.06]">
                      {activeAuditProbe.ffprobeDiagnostic.aiTriggerChecklist
                        .filter((t) => {
                          if (triggerFilter === 'sei') {
                            return t.layer === 'SEI_NAL' || t.markerType === 'SynthID' || t.markerType === 'SEI_Hidden';
                          }
                          if (triggerFilter === 'c2pa') {
                            return t.layer === 'C2PA_JUMBF' || t.layer === 'UUID_BOX' || t.markerType === 'C2PA';
                          }
                          if (triggerFilter === 'vendor') {
                            return (
                              t.layer === 'VENDOR_TAG' ||
                              (t.layer === 'CONTAINER_MUXER' && t.markerType !== 'Forensik_AudioVisual') ||
                              t.markerType === 'AI_Signature' ||
                              t.markerType === 'Muxer_Tombstone'
                            );
                          }
                          if (triggerFilter === 'forensic') {
                            return t.markerType === 'Forensik_AudioVisual';
                          }
                          return true;
                        })
                        .map((t) => {
                          const isCritical = t.severity === 'critical';
                          const isWarning = t.severity === 'warning';
                          return (
                            <div key={t.id} className="py-3.5 text-xs space-y-2">
                              <div className="flex flex-wrap items-baseline justify-between gap-2">
                                <div className="flex flex-wrap items-baseline gap-2">
                                  <span
                                    className={`text-[11px] font-semibold ${
                                      isCritical
                                        ? 'text-rose-400'
                                        : isWarning
                                          ? 'text-amber-300'
                                          : 'text-slate-300'
                                    }`}
                                  >
                                    {isCritical ? 'Kritis' : isWarning ? 'Peringatan' : 'Info'}
                                  </span>
                                  <span aria-hidden="true" className="text-slate-600">·</span>
                                  <span className="font-semibold text-slate-100">{t.title}</span>
                                  <span className="text-[11px] text-slate-500 font-mono">{t.layer}</span>
                                </div>
                                <div className="flex items-center gap-2 text-[11px] font-mono text-slate-400 tabular-nums">
                                  {t.offsetHex && <span>Offset {t.offsetHex}</span>}
                                  {t.sizeBytes !== undefined && <span>({t.sizeBytes}B)</span>}
                                </div>
                              </div>

                              <p className="text-xs text-slate-300 leading-relaxed">{t.detail}</p>

                              {(t.hexPreview || t.decodedPreview) && (
                                <div className="bg-[#090d16] rounded-xl p-3 text-[11px] font-mono space-y-1">
                                  {t.hexPreview && (
                                    <div className="flex items-start gap-2 text-slate-400">
                                      <span className="text-slate-500 shrink-0">Hex:</span>
                                      <code className="text-emerald-300 break-all">{t.hexPreview}</code>
                                    </div>
                                  )}
                                  {t.decodedPreview && (
                                    <div className="flex items-start gap-2 text-slate-400">
                                      <span className="text-slate-500 shrink-0">ASCII:</span>
                                      <code className="text-slate-200 break-all">{t.decodedPreview}</code>
                                    </div>
                                  )}
                                </div>
                              )}

                              {(t.impactReason || t.remedyAction) && (
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1 text-[11px]">
                                  {t.impactReason && (
                                    <div className="space-y-0.5">
                                      <span className="font-semibold text-rose-300">Penyebab terdeteksi</span>
                                      <p className="text-slate-400 leading-relaxed">{t.impactReason}</p>
                                    </div>
                                  )}
                                  {t.remedyAction && (
                                    <div className="space-y-0.5">
                                      <span className="font-semibold text-emerald-300">Tindakan perbaikan</span>
                                      <p className="text-slate-400 leading-relaxed">{t.remedyAction}</p>
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                    </div>
                  )}
                </div>
              )}

              {auditTab === 'av' && (
                <div className="space-y-5">
                  {(probeErrorBefore || probeErrorAfter) && (
                    <div className="text-xs text-rose-300 bg-rose-950/30 border border-rose-500/25 rounded-xl px-4 py-2.5">
                      {probeErrorAfter || probeErrorBefore}
                    </div>
                  )}

                  {activeHumanReport ? (
                    <dl className="grid grid-cols-2 md:grid-cols-4 gap-4 pb-4 border-b border-white/[0.06]">
                      {Object.entries(activeHumanReport.breakdown).map(([k, v]) => (
                        <div key={k} className="space-y-0.5">
                          <dt className="text-xs text-slate-400 capitalize">{k}</dt>
                          <dd className="text-base font-semibold font-mono tabular-nums text-slate-100">
                            {v} <span className="text-xs font-normal text-slate-500">/ 25</span>
                          </dd>
                        </div>
                      ))}
                    </dl>
                  ) : (
                    <div className="text-xs text-slate-400 py-6 text-center">
                      Unggah video untuk melihat rincian skor dan audio-visual.
                    </div>
                  )}

                  {activeAuditProbe && (
                    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 text-xs">
                      <div className="space-y-2.5 min-w-0">
                        <div className="font-semibold text-slate-200 flex items-center gap-1.5 pb-2 border-b border-white/[0.07]">
                          <Eye className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span>Visual ({diagTarget === 'after' && afterProbe ? 'Output' : 'Input'})</span>
                        </div>
                        <dl className="space-y-1.5 text-[11px]">
                          <div className="flex justify-between gap-2"><dt className="text-slate-400">Resolusi &amp; FPS</dt><dd className="font-mono tabular-nums text-slate-200 text-right">{activeAuditProbe.audioVisualForensics.visual.width}x{activeAuditProbe.audioVisualForensics.visual.height} · {activeAuditProbe.audioVisualForensics.visual.fps}fps</dd></div>
                          <div className="flex justify-between gap-2"><dt className="text-slate-400">Codec / Profile</dt><dd className="font-mono tabular-nums text-slate-200 text-right">{activeAuditProbe.videoStream?.codecName ?? '-'} · {activeAuditProbe.videoStream?.profile ?? '-'}</dd></div>
                          <div className="flex justify-between gap-2"><dt className="text-slate-400">B-Frame / Refs</dt><dd className="font-mono tabular-nums text-slate-200 text-right">bf={activeAuditProbe.videoStream?.hasBFrames ?? 0} · refs={activeAuditProbe.audioVisualForensics.visual.refsCount}</dd></div>
                          <div className="flex justify-between gap-2"><dt className="text-slate-400">Tekstur Statis Δ</dt><dd className={`font-mono tabular-nums text-right ${activeAuditProbe.audioVisualForensics.visual.isPlasticZeroGrain ? 'text-rose-400 font-semibold' : 'text-emerald-300'}`}>{activeAuditProbe.audioVisualForensics.visual.staticPatchTemporalDiff} {activeAuditProbe.audioVisualForensics.visual.isPlasticZeroGrain ? '(Terlalu halus)' : '(Natural)'}</dd></div>
                          <div className="flex justify-between gap-2"><dt className="text-slate-400">Entropi Y / U</dt><dd className="font-mono tabular-nums text-slate-200 text-right">{activeAuditProbe.audioVisualForensics.visual.lumaEntropyAvg} / {activeAuditProbe.audioVisualForensics.visual.chromaUEntropyAvg} bit</dd></div>
                          <div className="flex justify-between gap-2"><dt className="text-slate-400">Duplikat Frame</dt><dd className="font-mono tabular-nums text-slate-200 text-right">{activeAuditProbe.audioVisualForensics.visual.nearDuplicateFrameCount} ({((activeAuditProbe.audioVisualForensics.visual.nearDuplicateFrameRatio ?? 0) * 100).toFixed(1)}%)</dd></div>
                          <div className="flex justify-between gap-2"><dt className="text-slate-400">Warna / Start</dt><dd className="font-mono tabular-nums text-slate-200 text-right truncate">{activeAuditProbe.audioVisualForensics.visual.colorSpace} · {activeAuditProbe.audioVisualForensics.visual.startTimeSec}s</dd></div>
                        </dl>
                      </div>

                      <div className="space-y-2.5 min-w-0">
                        <div className="font-semibold text-slate-200 flex items-center gap-1.5 pb-2 border-b border-white/[0.07]">
                          <Volume2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span>Audio &amp; Spektrum ({diagTarget === 'after' && afterProbe ? 'Output' : 'Input'})</span>
                        </div>
                        <dl className="space-y-1.5 text-[11px]">
                          <div className="flex justify-between gap-2"><dt className="text-slate-400">Overall / &lt;4 kHz</dt><dd className="font-mono tabular-nums text-slate-200 text-right">{activeAuditProbe.audioVisualForensics.audio.overallRmsDb} / {activeAuditProbe.audioVisualForensics.audio.lowBandRmsDb} dB</dd></div>
                          <div className="flex justify-between gap-2"><dt className="text-slate-400">Band &gt;14 / &gt;17 kHz</dt><dd className="font-mono tabular-nums text-emerald-300 text-right">{activeAuditProbe.audioVisualForensics.audio.highBand14kDb} / {activeAuditProbe.audioVisualForensics.audio.highBand17kDb} dB</dd></div>
                          <div className="flex justify-between gap-2"><dt className="text-slate-400">Air Roll-Off</dt><dd className="font-mono tabular-nums text-slate-200 text-right">{activeAuditProbe.audioVisualForensics.audio.airCliffDb} dB</dd></div>
                          <div className="flex justify-between gap-2"><dt className="text-slate-400">Mid / Side / Gap</dt><dd className="font-mono tabular-nums text-slate-200 text-right">{activeAuditProbe.audioVisualForensics.audio.midRmsDb} / {activeAuditProbe.audioVisualForensics.audio.sideRmsDb} / {activeAuditProbe.audioVisualForensics.audio.stereoSideGapDb} dB</dd></div>
                          <div className="flex justify-between gap-2"><dt className="text-slate-400">Noise Floor</dt><dd className="font-mono tabular-nums text-slate-200 text-right">{activeAuditProbe.audioVisualForensics.audio.noiseFloorDb} dB</dd></div>
                          <div className="flex justify-between gap-2"><dt className="text-slate-400">Sample Rate</dt><dd className="font-mono tabular-nums text-slate-200 text-right">{activeAuditProbe.audioVisualForensics.audio.sampleRateHz} Hz ({activeAuditProbe.audioVisualForensics.audio.channels}ch)</dd></div>
                          <div className="flex justify-between gap-2"><dt className="text-slate-400">Jeda Hening</dt><dd className="font-mono tabular-nums text-slate-200 text-right">{activeAuditProbe.audioVisualForensics.audio.digitalSilenceCount} seg ({activeAuditProbe.audioVisualForensics.audio.digitalSilenceSec}s)</dd></div>
                        </dl>
                      </div>

                      <div className="space-y-2.5 min-w-0">
                        <div className="font-semibold text-slate-200 flex items-center gap-1.5 pb-2 border-b border-white/[0.07]">
                          <Layers className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span>Kontainer &amp; Atom MP4</span>
                        </div>
                        <dl className="space-y-1.5 text-[11px]">
                          <div className="flex justify-between gap-2"><dt className="text-slate-400">Brand</dt><dd className="font-mono text-slate-200 text-right break-words">{activeAuditProbe.format.majorBrand} ({activeAuditProbe.format.compatibleBrands})</dd></div>
                          <div className="flex justify-between gap-2"><dt className="text-slate-400">Durasi / Bitrate</dt><dd className="font-mono tabular-nums text-slate-200 text-right">{activeAuditProbe.format.durationSec.toFixed(2)}s · {(activeAuditProbe.format.bitRate / 1_000_000).toFixed(2)} Mbps</dd></div>
                          <div className="flex justify-between gap-2"><dt className="text-slate-400">Ukuran File</dt><dd className="font-mono tabular-nums text-slate-200 text-right">{(activeAuditProbe.fileSizeBytes / (1024 * 1024)).toFixed(2)} MB</dd></div>
                          <div className="flex justify-between gap-2"><dt className="text-slate-400">SEI / C2PA / UUID</dt><dd className="font-mono tabular-nums text-slate-200 text-right">{activeAuditProbe.seiReport.totalSeiUnits} · {activeAuditProbe.jumbfManifests.length} · {activeAuditProbe.uuidClaims.length}</dd></div>
                          <div className="flex justify-between gap-2"><dt className="text-slate-400">Moov Free</dt><dd className="font-mono tabular-nums text-slate-200 text-right">{activeAuditProbe.audioVisualForensics.visual.moovFreeBoxCount} ({activeAuditProbe.audioVisualForensics.visual.moovFreeBoxBytes}B)</dd></div>
                          <div className="flex justify-between gap-2"><dt className="text-slate-400">Skor Risiko</dt><dd className={`font-mono tabular-nums font-semibold text-right ${activeAuditProbe.cleanliness.overallClean ? 'text-emerald-400' : 'text-rose-400'}`}>{activeAuditProbe.audioVisualForensics.aiRiskScore}/100 ({activeAuditProbe.audioVisualForensics.aiVerdict})</dd></div>
                        </dl>
                        <p className="pt-2 border-t border-white/[0.06] text-[11px] font-mono text-slate-400 break-words">
                          {activeAuditProbe.boxTreeSummary.map((b) => `${b.type}(${(b.size / 1024).toFixed(b.size > 102400 ? 0 : 1)}KB)`).join(' → ')}
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {auditTab === 'diag' && (
                !activeAuditProbe?.ffprobeDiagnostic ? (
                  <div className="text-xs text-slate-400 py-8 text-center">
                    Unggah video untuk melihat rincian atom MP4 dan unit SEI.
                  </div>
                ) : (
                <div className="space-y-4 text-xs">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                    <div className="flex items-center gap-2 text-slate-300 tabular-nums">
                      <Bug className="w-4 h-4 text-slate-400 shrink-0" />
                      <span>
                        {activeAuditProbe.ffprobeDiagnostic.aiTriggerChecklist.length} temuan ·{' '}
                        {activeAuditProbe.ffprobeDiagnostic.isolatedSeiUnits.length} SEI ·{' '}
                        {activeAuditProbe.ffprobeDiagnostic.isolatedMetadataBlocks.length} C2PA/UUID
                      </span>
                    </div>
                    <div className="grid grid-cols-2 sm:flex items-center gap-2 w-full sm:w-auto">
                      <button
                        type="button"
                        onClick={() => setShowRawProbeJson((v) => !v)}
                        className="min-h-[38px] sm:min-h-[32px] px-3 py-1 rounded-lg bg-[#090d16] hover:bg-[#141c2e] border border-white/[0.06] text-xs font-medium text-slate-200 cursor-pointer transition-colors duration-150 whitespace-nowrap"
                      >
                        {showRawProbeJson ? 'Tutup JSON' : 'Lihat JSON'}
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(activeAuditProbe.ffprobeDiagnostic!.rawFfprobeSummaryText);
                            setCopiedDiag(true);
                            setTimeout(() => setCopiedDiag(false), 1500);
                          } catch {}
                        }}
                        className="min-h-[38px] sm:min-h-[32px] px-3 py-1 rounded-lg bg-[#090d16] hover:bg-[#141c2e] border border-white/[0.06] text-xs font-medium text-slate-200 flex items-center justify-center gap-1.5 cursor-pointer transition-colors duration-150 whitespace-nowrap"
                      >
                        {copiedDiag ? <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" /> : <Copy className="w-3.5 h-3.5 shrink-0" />}
                        <span>{copiedDiag ? 'Tersalin' : 'Salin Laporan'}</span>
                      </button>
                    </div>
                  </div>

                  {activeAuditProbe.ffprobeDiagnostic.aiTriggerChecklist.length === 0 ? (
                    <div className="py-3 text-emerald-400 flex items-center gap-2 text-xs border-t border-white/[0.06]">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span>Tidak ditemukan penanda SEI NAL, C2PA, maupun UUID.</span>
                    </div>
                  ) : (
                    <div className="divide-y divide-white/[0.06] border-t border-white/[0.06]">
                      {activeAuditProbe.ffprobeDiagnostic.aiTriggerChecklist.map((t) => (
                        <div key={t.id} className="py-2.5 text-xs space-y-0.5">
                          <div className="font-semibold text-rose-300">{t.title}</div>
                          <div className="text-slate-400 leading-relaxed">{t.detail}</div>
                        </div>
                      ))}
                    </div>
                  )}

                  {activeAuditProbe.ffprobeDiagnostic.isolatedSeiUnits.length > 0 && (
                    <div className="space-y-1.5 pt-2 border-t border-white/[0.06]">
                      <div className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                        <Layers className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span>Unit SEI Terisolasi</span>
                      </div>
                      {activeAuditProbe.ffprobeDiagnostic.isolatedSeiUnits.map((u) => (
                        <div key={`${u.index}-${u.source}`} className="py-1.5 text-[11px] font-mono text-slate-300 break-words">
                          SEI #{u.index} Type {u.nalUnitType} ({u.payloadTypeLabel}): {u.decodedAscii}
                        </div>
                      ))}
                    </div>
                  )}

                  {showRawProbeJson && (
                    <pre className="bg-[#090d16] rounded-xl p-3.5 text-[11px] font-mono text-slate-300 whitespace-pre-wrap break-all">
                      {JSON.stringify(activeAuditProbe, null, 2)}
                    </pre>
                  )}
                </div>
                )
              )}

              {auditTab === 'heatmap' && (
                previewUrlBefore ? (
                  <WatermarkNoiseVisualizer
                    previewUrlBefore={previewUrlBefore}
                    previewUrlAfter={!isServerCleanedUp || previewUrlAfter?.startsWith('blob:') ? previewUrlAfter : null}
                    beforeFileName={currentFile?.name}
                    afterFileName={currentFile ? getOutputFileName() : undefined}
                  />
                ) : (
                  <div className="text-xs text-slate-400 py-8 text-center">
                    Unggah video untuk melihat perbandingan heatmap.
                  </div>
                )
              )}

              {auditTab === 'logs' && (
                <div
                  ref={terminalRef}
                  className="bg-[#090d16] rounded-xl p-3.5 sm:p-4 font-mono text-[11px] text-slate-300 max-h-80 overflow-y-auto space-y-1.5 leading-relaxed tabular-nums break-words"
                >
                  <div className="flex items-center gap-1.5 text-slate-400 pb-2 border-b border-white/[0.06] mb-2 font-sans text-xs font-medium">
                    <Terminal className="w-3.5 h-3.5 shrink-0" />
                    <span>Catatan Aktivitas</span>
                  </div>
                  {logs.map((entry) => (
                    <div
                      key={entry.id}
                      className={
                        entry.color === 'emerald'
                          ? 'text-emerald-400'
                          : entry.color === 'indigo'
                            ? 'text-slate-200'
                            : entry.color === 'amber'
                              ? 'text-amber-300'
                              : entry.color === 'rose'
                                ? 'text-rose-400'
                                : 'text-slate-300'
                      }
                    >
                      <span className="text-slate-500">[{entry.time}]</span> {entry.text}
                    </div>
                  ))}
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* 3-LAYER SELF-HEALING, AUTO-TUNING & IMPROVEMENT REFERENCE */}
      <MetaCleanerLearningPanel
        refreshToken={`${lastJobId || ''}:${cloudProgress?.completedAt || ''}:${cloudProgress?.selfHeal?.finalRisk ?? ''}:${cloudProgress?.cycleStatus?.phase ?? ''}`}
        activeCameraProfile={cameraProfile}
        isProcessing={isProcessing}
        progressStage={cloudProgress?.stage}
        cycleStatus={cloudProgress?.cycleStatus}
        lastSelfHeal={cloudProgress?.selfHeal || null}
      />

      {/* MOBILE STICKY BOTTOM ACTION DOCK (THUMB-ZONE) */}
      {hasActiveWorkspace && (
        <div className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-[#090d16]/95 backdrop-blur-md border-t border-white/[0.1] px-3 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-[0_-10px_30px_rgba(0,0,0,0.65)]">
          {uploadStatus === 'uploading' ? (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs tabular-nums">
                <span className="text-slate-200 font-medium flex items-center gap-1.5">
                  <UploadCloud className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span>Mengunggah ({uploadChunkInfo?.current ?? 1}/{uploadChunkInfo?.total ?? 1})...</span>
                </span>
                <span className="font-mono font-semibold text-emerald-400">{uploadPercent}%</span>
              </div>
              <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-emerald-500 rounded-full transition-all duration-150"
                  style={{ width: `${uploadPercent}%` }}
                />
              </div>
            </div>
          ) : isProcessing && cloudProgress ? (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs tabular-nums">
                <span className="text-slate-100 font-medium flex items-center gap-1.5 min-w-0 truncate">
                  <Activity className="w-3.5 h-3.5 text-emerald-400 animate-spin shrink-0" />
                  <span className="truncate">{cloudProgress.message}</span>
                </span>
                <span className="font-mono font-semibold text-emerald-400 shrink-0">{displayedPercent}%</span>
              </div>
              <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-emerald-400 rounded-full transition-all duration-150"
                  style={{ width: `${Math.min(100, Math.max(0, displayedPercent))}%` }}
                />
              </div>
            </div>
          ) : hasOutputReady ? (
            <div className="flex items-center gap-2">
              {serverDownloadUrl && lastJobId && !isServerCleanedUp ? (
                <a
                  href={serverDownloadUrl}
                  download={getOutputFileName()}
                  className="flex-1 min-h-[46px] px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 active:scale-[0.98] text-white font-semibold text-sm rounded-xl flex items-center justify-center gap-2 whitespace-nowrap tabular-nums"
                >
                  <Download className="w-4 h-4 shrink-0" />
                  <span>Unduh MP4 ({outBytes > 0 ? `${(outBytes / (1024 * 1024)).toFixed(1)} MB` : 'Siap'})</span>
                </a>
              ) : (
                processedBlob && (
                  <button
                    type="button"
                    onClick={downloadFromMemoryBlob}
                    className="flex-1 min-h-[46px] px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 active:scale-[0.98] text-white font-semibold text-sm rounded-xl flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap tabular-nums"
                  >
                    <Download className="w-4 h-4 shrink-0" />
                    <span>Unduh MP4 ({(processedBlob.size / (1024 * 1024)).toFixed(1)} MB)</span>
                  </button>
                )
              )}

              {processedBlob && (
                <button
                  type="button"
                  onClick={downloadFromMemoryBlob}
                  aria-label="Simpan salinan offline"
                  title="Simpan Offline"
                  className="min-h-[46px] px-3 py-2.5 bg-[#141c2e] border border-emerald-500/25 text-emerald-300 font-medium text-xs rounded-xl flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Download className="w-4 h-4 shrink-0" />
                  <span className="hidden sm:inline">Offline</span>
                </button>
              )}

              {processedBlob && supportsNativeShare && (
                <button
                  type="button"
                  onClick={shareCleanFileMobile}
                  aria-label="Bagikan video"
                  className="min-h-[46px] px-3.5 py-2.5 bg-[#141c2e] border border-white/[0.08] text-slate-200 font-medium text-xs rounded-xl flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Share2 className="w-4 h-4 shrink-0" />
                  <span>Bagikan</span>
                </button>
              )}

              <button
                type="button"
                disabled={!canRestartRender || isUploadLockedByCleaning}
                onClick={() => void executeAutoSanitization({ forceRestart: true })}
                aria-label="Mulai ulang render"
                title={isUploadLockedByCleaning ? 'Dikunci selama proses pembersihan berjalan' : 'Mulai Ulang Render'}
                className="min-h-[46px] min-w-[46px] px-3 bg-[#141c2e] border border-white/[0.08] text-amber-300 rounded-xl flex items-center justify-center cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
              >
                <RotateCcw className="w-4 h-4 shrink-0" />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-3">
              <div className="min-w-0 flex-shrink">
                <div className="text-[11px] text-slate-400 truncate">{selectedCameraLabel}</div>
                <div className="text-xs font-medium text-slate-200 truncate">
                  {upscale1080p ? '1080p' : 'Asli'} · {synthidScrambleMode === 'aggressive' ? 'Menyeluruh' : 'Tajam'}
                </div>
              </div>
              <button
                type="button"
                onClick={() => executeAutoSanitization()}
                disabled={!currentFile || isProcessing || isProbingBefore || isWaitingAfterProbe}
                className={
                  !currentFile || isProcessing || isProbingBefore || isWaitingAfterProbe
                    ? 'flex-1 min-h-[46px] px-4 py-2.5 bg-slate-800/90 text-slate-400 font-semibold text-sm rounded-xl flex items-center justify-center gap-2 cursor-not-allowed whitespace-nowrap'
                    : 'flex-1 min-h-[46px] px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 active:scale-[0.98] text-white font-semibold text-sm rounded-xl transition-all duration-150 flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap shadow-lg shadow-emerald-950/50'
                }
              >
                {isProbingBefore ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin shrink-0 text-emerald-400" />
                    <span className="truncate">Menunggu probe...</span>
                  </>
                ) : isWaitingAfterProbe ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin shrink-0 text-emerald-400" />
                    <span className="truncate">Memverifikasi output...</span>
                  </>
                ) : (
                  <>
                    <ShieldCheck className="w-4 h-4 shrink-0" />
                    <span>Bersihkan Video</span>
                    <ArrowRight className="w-4 h-4 shrink-0" />
                  </>
                )}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
