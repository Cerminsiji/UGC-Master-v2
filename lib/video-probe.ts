import { execFile, spawn } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs/promises';
import * as fsSync from 'fs';
import * as path from 'path';

const execFileAsync = promisify(execFile);

export interface UuidClaimEntry {
  offset: number;
  size: number;
  uuidHex: string;
  parentPath: string;
  signatureMatches: string[];
}

export interface JumbfManifestEntry {
  boxType: string;
  offset: number;
  size: number;
  parentPath: string;
  signatureMatches: string[];
  previewAscii: string;
}

export interface VendorTagEntry {
  source: string;
  key: string;
  value: string;
  flagged: boolean;
}

export interface VisualAiForensics {
  fps: number;
  frameRateStr: string;
  width: number;
  height: number;
  colorPrimaries: string;
  colorTransfer: string;
  colorSpace: string;
  hasColorMatrixMismatch: boolean;
  isSub1080pDiffusionRes: boolean;
  nearDuplicateFrameCount: number;
  nearDuplicateFrameRatio: number;
  hasPulldownDuplicates: boolean;
  blendedGhostFrameCount?: number;
  blendedGhostFrameRatio?: number;
  cadenceSharpnessRatio?: number;
  hasBlendedGhostFrames?: boolean;
  moovFreeBoxCount: number;
  moovFreeBoxBytes: number;
  hasMoovFreeTombstone: boolean;
  hasBFrames: boolean;
  sampledVideoFrames?: number;
  bFrameSampleCount?: number;
  isAiFramerate: boolean;
  isZeroBFrames: boolean;
  lumaEntropyAvg: number;
  chromaUEntropyAvg: number;
  startTimeSec: number;
  refsCount: number;
  hasZeroCreationTime: boolean;
  hasFfmpegMuxerBrand: boolean;
  hasSpoofedMdtaBox: boolean;
  hasEmptyMetaTombstone: boolean;
  staticPatchTemporalDiff: number;
  isPlasticZeroGrain: boolean;
  visualAiFlags: string[];
  visualClean: boolean;
}

export interface AudioAiForensics {
  hasAudio: boolean;
  sampleRateHz: number;
  channels: number;
  digitalSilenceCount: number;
  digitalSilenceSec: number;
  overallRmsDb: number;
  noiseFloorDb: number;
  lowBandRmsDb: number;
  band8to11kDb?: number;
  highBand14kDb: number;
  highBand17kDb: number;
  airCliffDb: number;
  midRmsDb: number;
  sideRmsDb: number;
  stereoSideGapDb: number;
  hasVocoderCanyon?: boolean;
  audioAiFlags: string[];
  audioClean: boolean;
}

export interface AudioVisualForensicsReport {
  visual: VisualAiForensics;
  audio: AudioAiForensics;
  aiRiskScore: number;
  aiVerdict: 'CLEAN_ORGANIC' | 'SUSPICIOUS_SIGNALS' | 'HIGH_AI_RISK';
}

export interface IsolatedSeiUnit {
  index: number;
  source: 'ffprobe_side_data' | 'trace_headers' | 'mdat_nal';
  nalUnitType: number;
  payloadType: number;
  payloadTypeLabel: string;
  byteOffsetHex?: string;
  sizeBytes: number;
  uuid16Hex?: string;
  decodedAscii: string;
  rawHexPreview: string;
  matchedAiMarkers: string[];
  isAiTrigger: boolean;
  triggerReason: string;
}

export interface IsolatedMetadataBlock {
  id: string;
  category: 'C2PA_JUMBF' | 'UUID_CLAIM' | 'UDTA_META' | 'DATA_STREAM' | 'FFPROBE_TAG';
  boxOrStreamName: string;
  path: string;
  offsetHex: string;
  sizeBytes: number;
  uuidHex?: string;
  asciiPreview: string;
  matchedKeywords: string[];
  isAiTrigger: boolean;
  triggerReason: string;
}

export interface AiTriggerCheckItem {
  id: string;
  layer: 'SEI_NAL' | 'C2PA_JUMBF' | 'UUID_BOX' | 'VENDOR_TAG' | 'CONTAINER_MUXER';
  severity: 'critical' | 'warning' | 'info';
  title: string;
  detail: string;
  markerType?: 'SynthID' | 'C2PA' | 'SEI_Hidden' | 'AI_Signature' | 'Muxer_Tombstone' | 'Forensik_AudioVisual';
  offsetHex?: string;
  sizeBytes?: number;
  hexPreview?: string;
  decodedPreview?: string;
  impactReason?: string;
  remedyAction?: string;
}

export interface FfprobeDiagnosticReport {
  commandExecuted: string;
  rawFfprobeSummaryText: string;
  packetSideDataCount: number;
  dataStreamsCount: number;
  isolatedSeiUnits: IsolatedSeiUnit[];
  isolatedMetadataBlocks: IsolatedMetadataBlock[];
  aiTriggerChecklist: AiTriggerCheckItem[];
}

export interface ExternalProbeReport {
  probedAt: string;
  probeEngine: string;
  ffprobeBinary: string;
  fileSizeBytes: number;
  format: {
    formatName: string;
    majorBrand: string;
    minorVersion: string;
    compatibleBrands: string;
    durationSec: number;
    bitRate: number;
    nbStreams: number;
    tags: Record<string, string>;
  };
  videoStream: {
    codecName: string;
    profile: string;
    width: number;
    height: number;
    avgFrameRate: string;
    rFrameRate: string;
    pixFmt: string;
    nbFrames: number;
    hasBFrames: number;
    handlerName: string;
    tags: Record<string, string>;
  } | null;
  audioStream: {
    codecName: string;
    sampleRate: string;
    channels: number;
    handlerName: string;
    tags: Record<string, string>;
  } | null;
  seiReport: {
    totalSeiUnits: number;
    nalUnitType6Count: number;
    nalUnitType39Count: number;
    nalUnitType40Count: number;
    payloadTypes: number[];
    asciiTraces: string[];
    traceSamples: string[];
    traceMethod: string;
  };
  uuidClaims: UuidClaimEntry[];
  jumbfManifests: JumbfManifestEntry[];
  vendorTags: VendorTagEntry[];
  boxTreeSummary: Array<{ type: string; offset: number; size: number }>;
  audioVisualForensics: AudioVisualForensicsReport;
  ffprobeDiagnostic: FfprobeDiagnosticReport;
  cleanliness: {
    isZeroSei: boolean;
    isZeroUuid: boolean;
    isZeroJumbf: boolean;
    isZeroAiVendor: boolean;
    isVisualAiClean: boolean;
    isAudioAiClean: boolean;
    overallClean: boolean;
    flaggedReasons: string[];
  };
}

export function resolveMediaBinary(name: 'ffmpeg' | 'ffprobe'): string {
  const candidates: string[] = [];

  if (name === 'ffmpeg') {
    if (process.env.FFMPEG_PATH) candidates.push(process.env.FFMPEG_PATH);
    try {
      const staticFfmpeg = require('ffmpeg-static');
      const staticPath = typeof staticFfmpeg === 'string' ? staticFfmpeg : staticFfmpeg?.path;
      if (staticPath) candidates.push(staticPath);
    } catch {}
    try {
      const resolvedPkgDir = path.dirname(require.resolve('ffmpeg-static/package.json'));
      candidates.push(path.join(resolvedPkgDir, 'ffmpeg'));
    } catch {}
  } else {
    if (process.env.FFPROBE_PATH) candidates.push(process.env.FFPROBE_PATH);
    try {
      const staticProbe = require('ffprobe-static');
      const probePath = staticProbe?.path || (typeof staticProbe === 'string' ? staticProbe : null);
      if (probePath) candidates.push(probePath);
    } catch {}
    try {
      const resolvedPkgDir = path.dirname(require.resolve('ffprobe-static/package.json'));
      candidates.push(path.join(resolvedPkgDir, 'bin', process.platform, process.arch, 'ffprobe'));
    } catch {}
  }

  const roots = [
    process.cwd(),
    path.join(process.cwd(), '.next', 'standalone'),
    path.resolve(process.cwd(), '..', '..'),
    '/workspace',
    '/app/applet',
  ];

  for (const root of roots) {
    if (name === 'ffmpeg') {
      candidates.push(path.join(root, 'node_modules', 'ffmpeg-static', 'ffmpeg'));
    } else {
      candidates.push(
        path.join(root, 'node_modules', 'ffprobe-static', 'bin', process.platform, process.arch, 'ffprobe'),
        path.join(root, 'node_modules', 'ffprobe-static', 'bin', 'linux', 'x64', 'ffprobe')
      );
    }
  }

  candidates.push(`/usr/bin/${name}`, `/usr/local/bin/${name}`, `/bin/${name}`);

  for (const p of candidates) {
    if (!p) continue;
    try {
      if (fsSync.existsSync(p) && fsSync.statSync(p).isFile()) {
        try {
          fsSync.accessSync(p, fsSync.constants.X_OK);
        } catch {
          try {
            fsSync.chmodSync(p, 0o755);
          } catch {}
        }
        return p;
      }
    } catch {}
  }

  return name;
}

const STATIC_DIR_FFMPEG = path.join(process.cwd(), 'node_modules', 'ffmpeg-static');
const STATIC_DIR_FFPROBE = path.join(
  process.cwd(),
  'node_modules',
  'ffprobe-static',
  'bin',
  process.platform,
  process.arch
);

const EXEC_ENV = {
  ...process.env,
  PATH: `${STATIC_DIR_FFMPEG}:${STATIC_DIR_FFPROBE}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${process.env.PATH || ''}`,
};

const FLAGGED_KEYWORDS = [
  'synthid',
  'c2pa',
  'jumb',
  'trainedalgorithmicmedia',
  'veo',
  'sora',
  'kling',
  'runway',
  'pika',
  'luma',
  'hailuo',
  'midjourney',
  'deepmind',
  'google inc',
  'iso media file produced by',
  'created on:',
  'com.ai.generator',
  'ai-studio',
  'stable-video',
  'seedance',
  'elevenlabs',
  'lavf',
  'lavc',
  'x264 - core',
  'x264',
  'libx264',
  'ffmpeg',
  'libav',
  's264',
  'garena',
  'live-tech',
  'd8fec3d3',
];

const C2PA_UUID_HEX_PREFIXES = ['d8fec3d3', '63327061', '6a756d62'];

const ISO_CONTAINER_BOXES = new Set([
  'moov',
  'trak',
  'mdia',
  'minf',
  'stbl',
  'edts',
  'dinf',
  'udta',
  'meta',
  'ilst',
]);

function extractAsciiKeywords(buf: Uint8Array, extraTargets: string[] = []): string[] {
  const text = new TextDecoder('ascii', { fatal: false }).decode(buf);
  const lower = text.toLowerCase();
  const hits: string[] = [];
  for (const kw of [...FLAGGED_KEYWORDS, ...extraTargets]) {
    if (lower.includes(kw.toLowerCase()) && !hits.includes(kw)) {
      hits.push(kw);
    }
  }
  return hits;
}

function sanitizeAsciiPreview(buf: Uint8Array, maxLen = 120): string {
  const slice = buf.subarray(0, Math.min(buf.length, maxLen));
  let out = '';
  for (let i = 0; i < slice.length; i++) {
    const ch = slice[i];
    if (ch >= 32 && ch <= 126) {
      out += String.fromCharCode(ch);
    } else if (out.length > 0 && !out.endsWith(' ')) {
      out += ' ';
    }
  }
  return out.trim();
}

async function runTraceHeadersStream(
  ffmpegBin: string,
  filePath: string,
  codecName: string
): Promise<{
  seiCount: number;
  type6Count: number;
  type39Count: number;
  type40Count: number;
  payloadTypes: number[];
  traceAsciiStrings: string[];
  traceSamples: string[];
}> {
  return new Promise((resolve) => {
    let seiCount = 0;
    let type6Count = 0;
    let type39Count = 0;
    let type40Count = 0;
    const payloadTypeSet = new Set<number>();
    const traceSamples: string[] = [];
    const traceAsciiStrings: string[] = [];
    let currentUnitIsSei = false;
    let currentSeiBytes: number[] = [];

    const flushSeiAscii = () => {
      if (currentSeiBytes.length > 0) {
        const printable = currentSeiBytes
          .map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : ' '))
          .join('')
          .replace(/\s+/g, ' ')
          .trim();
        if (printable.length >= 3 && !traceAsciiStrings.includes(printable)) {
          traceAsciiStrings.push(printable.slice(0, 140));
        }
        currentSeiBytes = [];
      }
    };

    const proc = spawn(
      ffmpegBin,
      ['-hide_banner', '-loglevel', 'info', '-i', filePath, '-c:v', 'copy', '-bsf:v', 'trace_headers', '-f', 'null', '-'],
      { env: EXEC_ENV }
    );

    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {}
    }, 18000);

    let leftover = '';
    const processChunk = (chunk: Buffer) => {
      const text = leftover + chunk.toString('utf8');
      const lines = text.split(/\r?\n/);
      leftover = lines.pop() || '';
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;

        if (line.includes('nal_unit_type') || line.includes('Supplemental enhancement')) {
          flushSeiAscii();
          const m = line.match(/nal_unit_type\s*(?:=|\s+[01]+\s*=)\s*(\d+)/i);
          if (m) {
            const nType = Number(m[1]);
            if (
              nType === 6 ||
              (codecName.includes('hevc') && (nType === 39 || nType === 40)) ||
              (!codecName.includes('h264') && (nType === 39 || nType === 40))
            ) {
              currentUnitIsSei = true;
              seiCount++;
              if (nType === 6) type6Count++;
              if (nType === 39) type39Count++;
              if (nType === 40) type40Count++;
              if (traceSamples.length < 8) {
                traceSamples.push(line.slice(0, 180));
              }
            } else {
              currentUnitIsSei = false;
            }
          } else if (/Supplemental enhancement information/i.test(line)) {
            currentUnitIsSei = true;
            if (traceSamples.length < 8) {
              traceSamples.push(line.slice(0, 180));
            }
          }
        } else if (currentUnitIsSei && /payload_type/i.test(line)) {
          const pm = line.match(/payload_type\s*(?:=|[01]+\s*=)\s*(\d+)/i);
          if (pm) {
            payloadTypeSet.add(Number(pm[1]));
          }
          if (traceSamples.length < 10) {
            traceSamples.push(line.slice(0, 180));
          }
        } else if (currentUnitIsSei && /user_data_payload_byte\[\d+\]/i.test(line)) {
          const bm = line.match(/=\s*(\d+)\s*$/);
          if (bm && currentSeiBytes.length < 512) {
            currentSeiBytes.push(Number(bm[1]));
          }
        }
      }
    };

    proc.stderr.on('data', processChunk);
    proc.stdout.on('data', () => {});
    proc.on('close', () => {
      clearTimeout(timer);
      if (leftover) {
        processChunk(Buffer.from('\n'));
      }
      flushSeiAscii();
      resolve({
        seiCount,
        type6Count,
        type39Count,
        type40Count,
        payloadTypes: Array.from(payloadTypeSet).sort((a, b) => a - b),
        traceAsciiStrings,
        traceSamples,
      });
    });
    proc.on('error', () => {
      clearTimeout(timer);
      resolve({
        seiCount: 0,
        type6Count: 0,
        type39Count: 0,
        type40Count: 0,
        payloadTypes: [],
        traceAsciiStrings: [],
        traceSamples: [],
      });
    });
  });
}

function getSeiPayloadLabel(payloadType: number): string {
  switch (payloadType) {
    case 0:
      return 'buffering_period (0)';
    case 1:
      return 'pic_timing (1)';
    case 4:
      return 'user_data_registered_itu_t_t35 (4)';
    case 5:
      return 'user_data_unregistered (5)';
    case 6:
      return 'recovery_point (6)';
    case 137:
      return 'mastering_display_colour_volume (137)';
    case 144:
      return 'content_light_level_info (144)';
    default:
      return `sei_payload_type_${payloadType}`;
  }
}

function unescapeRbsp(buf: Uint8Array): Uint8Array {
  let hasEmulation = false;
  for (let i = 0; i + 2 < buf.length; i++) {
    if (buf[i] === 0x00 && buf[i + 1] === 0x00 && buf[i + 2] === 0x03) {
      hasEmulation = true;
      break;
    }
  }
  if (!hasEmulation) return buf;
  const out = new Uint8Array(buf.length);
  let w = 0;
  for (let r = 0; r < buf.length; r++) {
    if (r + 2 < buf.length && buf[r] === 0x00 && buf[r + 1] === 0x00 && buf[r + 2] === 0x03) {
      out[w++] = 0x00;
      out[w++] = 0x00;
      r += 2;
    } else {
      out[w++] = buf[r];
    }
  }
  return out.subarray(0, w);
}

function bytesToHexPreview(buf: Uint8Array, maxBytes = 24): string {
  if (!buf || buf.length === 0) return '-';
  const slice = buf.subarray(0, Math.min(buf.length, maxBytes));
  const hex = Array.from(slice)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join(' ');
  return buf.length > maxBytes ? `${hex}...` : hex;
}

function scanIsoBmffAndSei(buf: Buffer, codecName: string) {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const dec = new TextDecoder('ascii', { fatal: false });
  const boxTreeSummary: Array<{ type: string; offset: number; size: number }> = [];
  const uuidClaims: UuidClaimEntry[] = [];
  const jumbfManifests: JumbfManifestEntry[] = [];
  const mdatRanges: Array<{ start: number; end: number }> = [];
  const isolatedMetadataBlocks: IsolatedMetadataBlock[] = [];
  const isolatedSeiUnits: IsolatedSeiUnit[] = [];
  let hasZeroCreationTime = false;
  let hasMdtaHandler = false;
  let hasEmptyMetaTombstone = false;
  let ftypMajorBrand = '';
  let moovFreeBoxCount = 0;
  let moovFreeBoxBytes = 0;

  const walk = (start: number, end: number, parentPath: string, depth: number) => {
    if (depth > 8) return;
    let offset = start;
    while (offset + 8 <= end) {
      let size = view.getUint32(offset, false);
      const type = dec.decode(buf.subarray(offset + 4, offset + 8));
      let hdr = 8;

      if (size === 1) {
        if (offset + 16 > end) break;
        const hi = view.getUint32(offset + 8, false);
        const lo = view.getUint32(offset + 12, false);
        size = hi * 4294967296 + lo;
        hdr = 16;
      } else if (size === 0) {
        size = end - offset;
      }

      if (size < hdr || offset + size > end) break;

      if (depth === 0) {
        boxTreeSummary.push({ type, offset, size });
      }

      const currentPath = parentPath ? `${parentPath}/${type}` : type;
      const offsetHex = `0x${offset.toString(16).toUpperCase()}`;

      if (type === 'ftyp' && depth === 0 && offset + hdr + 4 <= offset + size) {
        ftypMajorBrand = dec.decode(buf.subarray(offset + hdr, offset + hdr + 4));
      } else if (type === 'hdlr' && offset + hdr + 12 <= offset + size) {
        const hdlrSub = dec.decode(buf.subarray(offset + hdr + 8, offset + hdr + 12));
        if (hdlrSub === 'mdta' && parentPath.includes('udta/meta')) {
          hasMdtaHandler = true;
          if (isolatedMetadataBlocks.length < 40) {
            isolatedMetadataBlocks.push({
              id: `box_${offsetHex}_mdta_hdlr`,
              category: 'UDTA_META',
              boxOrStreamName: 'hdlr(mdta)',
              path: currentPath,
              offsetHex,
              sizeBytes: size,
              asciiPreview: `mdta inside ${parentPath} (brand=${ftypMajorBrand || 'mp4'})`,
              matchedKeywords: ['mdta', 'use_metadata_tags'],
              isAiTrigger: true,
              triggerReason: 'Handler mdta di dalam udta/meta merupakan signature FFmpeg +use_metadata_tags spoofing',
            });
          }
        }
      } else if (type === 'mvhd' && offset + hdr + 12 <= offset + size) {
        const ver = buf[offset + hdr];
        if (ver === 0 && offset + hdr + 8 <= offset + size) {
          if (view.getUint32(offset + hdr + 4, false) === 0) {
            hasZeroCreationTime = true;
          }
        } else if (ver === 1 && offset + hdr + 12 <= offset + size) {
          if (
            view.getUint32(offset + hdr + 4, false) === 0 &&
            view.getUint32(offset + hdr + 8, false) === 0
          ) {
            hasZeroCreationTime = true;
          }
        }
      } else if (type === 'mdat' && depth === 0) {
        mdatRanges.push({ start: offset + hdr, end: offset + size });
      } else if (type === 'uuid') {
        const uuidSlice = buf.subarray(offset + hdr, Math.min(offset + hdr + 16, offset + size));
        const uuidHex = Array.from(uuidSlice)
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('');
        const bodySample = buf.subarray(offset + hdr, Math.min(offset + size, offset + hdr + 4096));
        const matches = extractAsciiKeywords(bodySample);
        const asciiPreview = sanitizeAsciiPreview(bodySample, 140);
        const isC2paUuid = C2PA_UUID_HEX_PREFIXES.some((p) => uuidHex.toLowerCase().startsWith(p));
        if (isC2paUuid) {
          if (!matches.includes('c2pa-uuid')) matches.unshift('c2pa-uuid');
          jumbfManifests.push({
            boxType: 'uuid(c2pa)',
            offset,
            size,
            parentPath: currentPath,
            signatureMatches: matches,
            previewAscii: asciiPreview,
          });
        }
        uuidClaims.push({
          offset,
          size,
          uuidHex,
          parentPath: currentPath,
          signatureMatches: matches,
        });
        if (isolatedMetadataBlocks.length < 40) {
          isolatedMetadataBlocks.push({
            id: `box_${offsetHex}_${type}`,
            category: isC2paUuid ? 'C2PA_JUMBF' : 'UUID_CLAIM',
            boxOrStreamName: isC2paUuid ? 'uuid (C2PA/JUMBF)' : 'uuid',
            path: currentPath,
            offsetHex,
            sizeBytes: size,
            uuidHex,
            asciiPreview: asciiPreview || '(binary UUID payload)',
            matchedKeywords: matches,
            isAiTrigger: true,
            triggerReason: isC2paUuid
              ? `C2PA Content Credentials UUID (${uuidHex.slice(0, 16)}...) memicu flag AI`
              : `Box UUID kustom (${uuidHex.slice(0, 16)}...) terdeteksi di container MP4`,
          });
        }
      } else if (type === 'c2pa' || type === 'jumb' || type === 'c2ma' || type === 'c2cl' || type === 'XMP_') {
        const bodySample = buf.subarray(offset + hdr, Math.min(offset + size, offset + hdr + 4096));
        const matches = extractAsciiKeywords(bodySample);
        const asciiPreview = sanitizeAsciiPreview(bodySample, 140);
        jumbfManifests.push({
          boxType: type,
          offset,
          size,
          parentPath: currentPath,
          signatureMatches: matches.length > 0 ? matches : [type],
          previewAscii: asciiPreview,
        });
        if (isolatedMetadataBlocks.length < 40) {
          isolatedMetadataBlocks.push({
            id: `box_${offsetHex}_${type}`,
            category: 'C2PA_JUMBF',
            boxOrStreamName: type,
            path: currentPath,
            offsetHex,
            sizeBytes: size,
            asciiPreview: asciiPreview || `(binary ${type} manifest)`,
            matchedKeywords: matches.length > 0 ? matches : [type],
            isAiTrigger: true,
            triggerReason: `Manifes provenance ${type.toUpperCase()} / C2PA terdeteksi`,
          });
        }
      } else if (type === 'udta' || type === 'meta' || type === 'ilst' || type === '©too' || type === '©enc' || type === 'tmcd') {
        const bodySample = buf.subarray(offset + hdr, Math.min(offset + size, offset + hdr + 2048));
        const matches = extractAsciiKeywords(bodySample);
        const asciiPreview = sanitizeAsciiPreview(bodySample, 140);
        const isEmptyMdirappl =
          (type === 'udta' || type === 'meta') &&
          size <= 128 &&
          bodySample.includes(Buffer.from('mdirappl'));
        const isEmptyIlst = type === 'ilst' && size <= 16;
        if (isEmptyMdirappl || isEmptyIlst) {
          if (!hasEmptyMetaTombstone && isolatedMetadataBlocks.length < 40) {
            isolatedMetadataBlocks.push({
              id: `box_${offsetHex}_empty_mdirappl_ilst`,
              category: 'UDTA_META',
              boxOrStreamName: type,
              path: currentPath,
              offsetHex,
              sizeBytes: size,
              asciiPreview: asciiPreview || `(empty ${type} tombstone)`,
              matchedKeywords: ['empty_mdirappl_ilst'],
              isAiTrigger: true,
              triggerReason: 'Empty udta/meta/ilst tombstone signature khas FFmpeg -map_metadata -1 terdeteksi',
            });
          }
          hasEmptyMetaTombstone = true;
        }
        if ((matches.length > 0 || type === 'tmcd') && isolatedMetadataBlocks.length < 40) {
          isolatedMetadataBlocks.push({
            id: `box_${offsetHex}_${type}`,
            category: 'UDTA_META',
            boxOrStreamName: type,
            path: currentPath,
            offsetHex,
            sizeBytes: size,
            asciiPreview: asciiPreview || '(metadata atom)',
            matchedKeywords: matches.length > 0 ? matches : [type],
            isAiTrigger: matches.length > 0 || type === 'tmcd',
            triggerReason:
              type === 'tmcd'
                ? 'Timecode track atom (tmcd) tertinggal'
                : `Atom ${type} memuat signature terflagging: ${matches.join(', ')}`,
          });
        }
        if (ISO_CONTAINER_BOXES.has(type)) {
          const nextOffset = type === 'meta' ? offset + hdr + 4 : offset + hdr;
          if (nextOffset < offset + size) {
            walk(nextOffset, offset + size, currentPath, depth + 1);
          }
        }
      } else if (type === 'free' || type === 'skip') {
        if (parentPath === 'moov' || parentPath.startsWith('moov/')) {
          moovFreeBoxCount++;
          moovFreeBoxBytes += size;
        }
      } else if (ISO_CONTAINER_BOXES.has(type)) {
        const nextOffset = type === 'meta' ? offset + hdr + 4 : offset + hdr;
        if (nextOffset < offset + size) {
          walk(nextOffset, offset + size, currentPath, depth + 1);
        }
      }

      offset += size;
    }
  };

  walk(0, buf.length, '', 0);

  // Extract exact video-track sample offsets (stco/co64 + stsc + stsz) so AAC audio bytes in mdat are NEVER misparsed as SEI NALs
  const videoSampleRanges: Array<{ start: number; end: number }> = [];
  try {
    const parseVideoTrakSamples = (moovStart: number, moovEnd: number) => {
      let mOff = moovStart;
      while (mOff + 8 <= moovEnd) {
        const mSz = view.getUint32(mOff, false);
        const mType = dec.decode(buf.subarray(mOff + 4, mOff + 8));
        if (mSz < 8 || mOff + mSz > moovEnd) break;
        if (mType === 'trak') {
          let isVideoTrak = false;
          let stcoOffsets: number[] = [];
          let stscEntries: Array<{ firstChunk: number; samplesPerChunk: number }> = [];
          let stszSizes: number[] = [];

          const walkTrak = (s: number, e: number, d: number) => {
            if (d > 6) return;
            let p = s;
            while (p + 8 <= e) {
              const sz = view.getUint32(p, false);
              const tp = dec.decode(buf.subarray(p + 4, p + 8));
              if (sz < 8 || p + sz > e) break;
              if (tp === 'hdlr' && p + 20 <= p + sz) {
                const handlerType = dec.decode(buf.subarray(p + 16, p + 20));
                if (handlerType === 'vide') isVideoTrak = true;
              } else if (tp === 'stco' && p + 16 <= p + sz) {
                const count = view.getUint32(p + 12, false);
                for (let i = 0; i < count && p + 16 + i * 4 + 4 <= p + sz; i++) {
                  stcoOffsets.push(view.getUint32(p + 16 + i * 4, false));
                }
              } else if (tp === 'co64' && p + 16 <= p + sz) {
                const count = view.getUint32(p + 12, false);
                for (let i = 0; i < count && p + 16 + i * 8 + 8 <= p + sz; i++) {
                  const hi = view.getUint32(p + 16 + i * 8, false);
                  const lo = view.getUint32(p + 16 + i * 8 + 4, false);
                  stcoOffsets.push(hi * 4294967296 + lo);
                }
              } else if (tp === 'stsc' && p + 16 <= p + sz) {
                const count = view.getUint32(p + 12, false);
                for (let i = 0; i < count && p + 16 + i * 12 + 12 <= p + sz; i++) {
                  stscEntries.push({
                    firstChunk: view.getUint32(p + 16 + i * 12, false),
                    samplesPerChunk: view.getUint32(p + 16 + i * 12 + 4, false),
                  });
                }
              } else if (tp === 'stsz' && p + 20 <= p + sz) {
                const fixedSz = view.getUint32(p + 12, false);
                const count = view.getUint32(p + 16, false);
                if (fixedSz > 0) {
                  for (let i = 0; i < count; i++) stszSizes.push(fixedSz);
                } else {
                  for (let i = 0; i < count && p + 20 + i * 4 + 4 <= p + sz; i++) {
                    stszSizes.push(view.getUint32(p + 20 + i * 4, false));
                  }
                }
              } else if (ISO_CONTAINER_BOXES.has(tp)) {
                walkTrak(p + 8, p + sz, d + 1);
              }
              p += sz;
            }
          };

          walkTrak(mOff + 8, mOff + mSz, 0);
          if (isVideoTrak && stcoOffsets.length > 0 && stszSizes.length > 0) {
            let sampleIdx = 0;
            for (let chunkIdx = 0; chunkIdx < stcoOffsets.length && sampleIdx < stszSizes.length; chunkIdx++) {
              const chunkNum = chunkIdx + 1;
              let spc = 1;
              for (let eIdx = stscEntries.length - 1; eIdx >= 0; eIdx--) {
                if (chunkNum >= stscEntries[eIdx].firstChunk) {
                  spc = stscEntries[eIdx].samplesPerChunk;
                  break;
                }
              }
              let curPos = stcoOffsets[chunkIdx];
              for (let sInChunk = 0; sInChunk < spc && sampleIdx < stszSizes.length; sInChunk++) {
                const sLen = stszSizes[sampleIdx++];
                if (curPos >= 0 && curPos + sLen <= buf.length) {
                  videoSampleRanges.push({ start: curPos, end: curPos + sLen });
                }
                curPos += sLen;
              }
            }
            return;
          }
        }
        mOff += mSz;
      }
    };

    const moovBox = boxTreeSummary.find((b) => b.type === 'moov');
    if (moovBox) {
      parseVideoTrakSamples(moovBox.offset + 8, Math.min(buf.length, moovBox.offset + moovBox.size));
    }
  } catch {}

  // Scan exact video-track samples (or fallback cleanly without mid-stream byte drift) for H.264 Type 6 / HEVC Type 39|40 SEI
  const isHevc = codecName.toLowerCase().includes('hevc') || codecName.toLowerCase().includes('h265');
  let binarySeiCount = 0;
  let binaryType6 = 0;
  let binaryType39 = 0;
  let binaryType40 = 0;
  const payloadTypes = new Set<number>();
  const asciiTraces = new Set<string>();

  const rangesToScan = videoSampleRanges.length > 0 ? videoSampleRanges : mdatRanges;
  for (const r of rangesToScan) {
    let pos = r.start;
    while (pos + 6 <= r.end) {
      const nalLen =
        ((buf[pos] << 24) >>> 0) +
        ((buf[pos + 1] << 16) >>> 0) +
        ((buf[pos + 2] << 8) >>> 0) +
        (buf[pos + 3] >>> 0);
      if (nalLen < 2 || pos + 4 + nalLen > r.end) {
        break;
      }
      const hdr0 = buf[pos + 4];
      const forbiddenBit = (hdr0 & 0x80) !== 0;

      let isSei = false;
      let payloadStart = pos + 5;
      let nalType = 0;

      if (!isHevc) {
        nalType = hdr0 & 0x1f;
        const nalRefIdc = (hdr0 >> 5) & 0x03;
        if (!forbiddenBit && nalType === 6 && nalRefIdc === 0 && pos + 5 < r.end) {
          isSei = true;
          payloadStart = pos + 5;
        }
      } else {
        nalType = (hdr0 >> 1) & 0x3f;
        if (!forbiddenBit && (nalType === 39 || nalType === 40) && pos + 6 < r.end) {
          isSei = true;
          payloadStart = pos + 6;
        }
      }

      if (isSei && payloadStart < pos + 4 + nalLen) {
        const rawPayload = buf.subarray(payloadStart, pos + 4 + nalLen);
        const rbsp = unescapeRbsp(rawPayload);
        let cursor = 0;

        while (cursor + 1 < rbsp.length && rbsp[cursor] !== 0x80) {
          let pType = 0;
          while (cursor < rbsp.length && rbsp[cursor] === 0xff) {
            pType += 255;
            cursor++;
          }
          if (cursor >= rbsp.length) break;
          pType += rbsp[cursor++];

          let pSize = 0;
          while (cursor < rbsp.length && rbsp[cursor] === 0xff) {
            pSize += 255;
            cursor++;
          }
          if (cursor >= rbsp.length) break;
          pSize += rbsp[cursor++];

          const actualSize = Math.min(pSize, rbsp.length - cursor);
          const msgPayload = rbsp.subarray(cursor, cursor + actualSize);
          cursor += actualSize;

          binarySeiCount++;
          if (!isHevc) binaryType6++;
          else if (nalType === 39) binaryType39++;
          else if (nalType === 40) binaryType40++;

          payloadTypes.add(pType);
          const hits = extractAsciiKeywords(msgPayload);
          for (const hit of hits) {
            asciiTraces.add(hit);
          }

          if (isolatedSeiUnits.length < 40) {
            let uuid16Hex: string | undefined;
            let triggerReason = '';

            if (pType === 5) {
              if (msgPayload.length >= 16) {
                uuid16Hex = Array.from(msgPayload.subarray(0, 16))
                  .map((b) => b.toString(16).padStart(2, '0'))
                  .join('');
              }
              const isC2pa = Boolean(uuid16Hex && (uuid16Hex.startsWith('d8fec3d3') || uuid16Hex.startsWith('63327061')));
              if (isC2pa && uuid16Hex) {
                triggerReason = `C2PA Content Credentials SEI (UUID: ${uuid16Hex.slice(0, 16)}...)`;
              } else if (hits.length > 0) {
                triggerReason = `SEI Unregistered memuat watermark: ${hits.join(', ')}`;
              } else {
                triggerReason = `SEI Unregistered User Data (UUID: ${uuid16Hex ? uuid16Hex.slice(0, 16) + '...' : 'unknown'})`;
              }
            } else if (pType === 4) {
              const countryCode = msgPayload[0];
              const providerCode = msgPayload.length >= 3 ? (msgPayload[1] << 8) | msgPayload[2] : 0;
              const isGoogle = countryCode === 0xb5 && providerCode === 0x003b;
              if (isGoogle || hits.some((h) => h.includes('synthid') || h.includes('deepmind') || h.includes('google'))) {
                triggerReason = `Google DeepMind SynthID / ITU-T T.35 Watermark (Country=0x${countryCode.toString(16)}, Provider=0x${providerCode.toString(16)})`;
              } else {
                triggerReason = `ITU-T T.35 Registered User Data SEI (Country=0x${countryCode ? countryCode.toString(16) : '00'}, Provider=0x${providerCode ? providerCode.toString(16) : '00'})`;
              }
            } else if (pType === 0) {
              triggerReason = 'SEI Buffering Period (Jejak timing non-kamera model difusi)';
            } else if (pType === 1) {
              triggerReason = 'SEI Picture Timing (Sinyal cadence frame sintetik)';
            } else {
              triggerReason = `SEI NAL Unit Type ${nalType} (${getSeiPayloadLabel(pType)})`;
            }

            const ascii = sanitizeAsciiPreview(msgPayload, 140);
            isolatedSeiUnits.push({
              index: isolatedSeiUnits.length + 1,
              source: 'mdat_nal',
              nalUnitType: nalType,
              payloadType: pType,
              payloadTypeLabel: getSeiPayloadLabel(pType),
              byteOffsetHex: `0x${pos.toString(16).toUpperCase()}`,
              sizeBytes: actualSize,
              uuid16Hex,
              decodedAscii: ascii || '(binary SEI payload)',
              rawHexPreview: bytesToHexPreview(msgPayload, 24),
              matchedAiMarkers: hits,
              isAiTrigger: true,
              triggerReason,
            });
          }
        }
      }
      pos += 4 + nalLen;
    }
  }

  const containerAsciiHits = new Set<string>();
  for (const b of boxTreeSummary) {
    if (b.type !== 'mdat' && b.size <= 4 * 1024 * 1024) {
      const boxSlice = buf.subarray(b.offset, Math.min(buf.length, b.offset + b.size));
      for (const hit of extractAsciiKeywords(boxSlice)) {
        containerAsciiHits.add(hit);
      }
    }
  }

  const hasSpoofedMdtaBox = hasMdtaHandler && ftypMajorBrand !== 'qt  ';

  return {
    boxTreeSummary,
    uuidClaims,
    jumbfManifests,
    hasZeroCreationTime,
    hasSpoofedMdtaBox,
    hasEmptyMetaTombstone,
    moovFreeBoxCount,
    moovFreeBoxBytes,
    binarySeiCount,
    binaryType6,
    binaryType39,
    binaryType40,
    binaryPayloadTypes: Array.from(payloadTypes),
    asciiTraces: Array.from(asciiTraces),
    containerAsciiHits: Array.from(containerAsciiHits),
    isolatedMetadataBlocks,
    isolatedSeiUnits,
  };
}

function parseFrameRateString(rateStr: string): number {
  if (!rateStr) return 0;
  if (rateStr.includes('/')) {
    const [numStr, denStr] = rateStr.split('/');
    const num = Number(numStr);
    const den = Number(denStr);
    if (num > 0 && den > 0) return num / den;
  }
  const n = Number(rateStr);
  return Number.isFinite(n) ? n : 0;
}

async function analyzeAudioVisualForensics(
  ffmpegBin: string,
  filePath: string,
  rawVideo: any,
  rawAudio: any,
  fmtTags: Record<string, string>,
  hasZeroCreationTime: boolean,
  hasSpoofedMdtaBox: boolean,
  hasEmptyMetaTombstone: boolean,
  moovFreeBoxCount: number,
  moovFreeBoxBytes: number,
  frameBStats?: { sampledVideoFrames: number; bFrameSampleCount: number }
): Promise<AudioVisualForensicsReport> {
  const frameRateStr = String(rawVideo?.r_frame_rate || rawVideo?.avg_frame_rate || '0');
  const fps = Number(parseFrameRateString(frameRateStr).toFixed(3));
  const width = Number(rawVideo?.width || 0);
  const height = Number(rawVideo?.height || 0);
  const colorPrimaries = String(rawVideo?.color_primaries || '');
  const colorTransfer = String(rawVideo?.color_transfer || '');
  const colorSpace = String(rawVideo?.color_space || '');
  const hasBFramesCount = Number(rawVideo?.has_b_frames ?? 0);
  const sampledVideoFrames = Number(frameBStats?.sampledVideoFrames ?? 0);
  const bFrameSampleCount = Number(frameBStats?.bFrameSampleCount ?? 0);
  const hasBFrames = hasBFramesCount > 0 && (sampledVideoFrames < 10 || bFrameSampleCount > 0);
  const startTimeSec = Number(Number(rawVideo?.start_time || 0).toFixed(4));
  const refsCount = Number(rawVideo?.refs ?? 1);
  const compatBrands = String(fmtTags?.compatible_brands || '').toLowerCase();
  const majorBrand = String(fmtTags?.major_brand || '').toLowerCase();
  const minorVer = String(fmtTags?.minor_version || '');
  const vHandlerName = String(rawVideo?.tags?.handler_name || '').toLowerCase();
  const hasFfmpegMuxerBrand =
    (compatBrands.includes('iso2') && minorVer === '512') ||
    (compatBrands.includes('avc1') && compatBrands.includes('mp41'));
  const hasAppleMp4HandlerMismatch =
    vHandlerName.includes('core media') && majorBrand !== 'qt' && majorBrand !== 'qt  ';

  const hasColorMatrixMismatch = Boolean(
    colorTransfer === 'iec61966-2-1' ||
      (colorPrimaries === 'bt709' &&
        ((colorTransfer && colorTransfer !== 'bt709' && colorTransfer !== 'unknown') ||
          (colorSpace && colorSpace !== 'bt709' && colorSpace !== 'unknown'))) ||
      (colorSpace === 'smpte170m' && colorPrimaries === 'bt709')
  );
  const shortSide = Math.min(width, height);
  const isSub1080pDiffusionRes = width > 0 && height > 0 && shortSide < 1080 && shortSide <= 768;
  const hasMoovFreeTombstone = moovFreeBoxBytes >= 16 || moovFreeBoxCount > 1;

  const hasAudio = Boolean(rawAudio);
  const sampleRateHz = Number(rawAudio?.sample_rate || 0);
  const channels = Number(rawAudio?.channels || 0);

  // Measure normalized luma/chroma entropy (14s @ 4fps) + consecutive frame delta (6s @ native fps) for pulldown duplicates
  let lumaEntropyAvg = 0;
  let chromaUEntropyAvg = 0;
  let nearDuplicateFrameCount = 0;
  let nearDuplicateFrameRatio = 0;
  let blendedGhostFrameCount = 0;
  let blendedGhostFrameRatio = 0;
  let cadenceSharpnessRatio = 1;
  let totalTripletFrames = 0;
  let totalDeltaFrames = 0;
  let roiMod5Ratio = 1;
  let roiCycle5Dip = false;
  let staticPatchTemporalDiff = -1;
  let digitalSilenceCount = 0;
  let digitalSilenceSec = 0;
  let overallRmsDb = -60;
  let noiseFloorDb = -80;
  let lowBandRmsDb = -60;
  let band8to11kDb = -80;
  let highBand14kDb = -80;
  let highBand17kDb = -80;
  let midRmsDb = -60;
  let sideRmsDb = -60;

  try {
    const [entDifRes, bgRes, roiRes, blendRawRes] = await Promise.all([
      execFileAsync(
        ffmpegBin,
        [
          '-hide_banner',
          '-threads',
          '2',
          '-filter_threads',
          '2',
          '-filter_complex_threads',
          '2',
          '-t',
          '14',
          '-i',
          filePath,
          '-filter_complex',
          '[0:v]split=2[v1][v2];[v1]fps=4,entropy,metadata=mode=print:file=-[ent];[v2]trim=duration=6,tblend=all_mode=difference,signalstats,metadata=mode=print:file=-[dif]',
          '-map',
          '[ent]',
          '-f',
          'null',
          '-',
          '-map',
          '[dif]',
          '-f',
          'null',
          '-',
        ],
        { env: EXEC_ENV, timeout: 18000, maxBuffer: 12 * 1024 * 1024 }
      ).catch((e) => ({ stdout: e?.stdout || '', stderr: e?.stderr || '' })),
      execFileAsync(
        ffmpegBin,
        [
          '-hide_banner',
          '-threads',
          '2',
          '-filter_threads',
          '2',
          '-t',
          '2.5',
          '-i',
          filePath,
          '-vf',
          'crop=min(iw/4\\,160):min(ih/4\\,160):16:16,tblend=all_mode=difference,signalstats,metadata=mode=print:file=-',
          '-an',
          '-f',
          'null',
          '-',
        ],
        { env: EXEC_ENV, timeout: 12000, maxBuffer: 4 * 1024 * 1024 }
      ).catch((e) => ({ stdout: e?.stdout || '', stderr: e?.stderr || '' })),
      execFileAsync(
        ffmpegBin,
        [
          '-hide_banner',
          '-threads',
          '2',
          '-filter_threads',
          '2',
          '-t',
          '6',
          '-i',
          filePath,
          '-vf',
          'crop=floor(iw*0.70/2)*2:floor(ih*0.56/2)*2:floor(iw*0.15/2)*2:floor(ih*0.22/2)*2,tblend=all_mode=difference,signalstats,metadata=mode=print:file=-',
          '-an',
          '-f',
          'null',
          '-',
        ],
        { env: EXEC_ENV, timeout: 15000, maxBuffer: 6 * 1024 * 1024 }
      ).catch((e) => ({ stdout: e?.stdout || '', stderr: e?.stderr || '' })),
      execFileAsync(
        ffmpegBin,
        [
          '-hide_banner',
          '-threads',
          '2',
          '-t',
          '6',
          '-i',
          filePath,
          '-vf',
          'scale=180:320:flags=bilinear',
          '-pix_fmt',
          'gray',
          '-f',
          'rawvideo',
          '-an',
          '-',
        ],
        { env: EXEC_ENV, encoding: 'buffer', timeout: 12000, maxBuffer: 14 * 1024 * 1024 }
      ).catch(() => ({ stdout: Buffer.alloc(0) })),
    ]);

    const combinedV = `${String(entDifRes.stdout || '')}\n${String(entDifRes.stderr || '')}`;
    const yMatches = Array.from(combinedV.matchAll(/lavfi\.entropy\.normalized_entropy\.normal\.Y=([\d.]+)/g)).map(
      (m) => Number(m[1])
    );
    const uMatches = Array.from(combinedV.matchAll(/lavfi\.entropy\.normalized_entropy\.normal\.U=([\d.]+)/g)).map(
      (m) => Number(m[1])
    );
    const difMatches = Array.from(combinedV.matchAll(/lavfi\.signalstats\.YAVG=([\d.]+)/g)).map((m) =>
      Number(m[1])
    );
    if (yMatches.length > 0) {
      lumaEntropyAvg = Number((yMatches.reduce((a, b) => a + b, 0) / yMatches.length).toFixed(4));
    }
    if (uMatches.length > 0) {
      chromaUEntropyAvg = Number((uMatches.reduce((a, b) => a + b, 0) / uMatches.length).toFixed(4));
    }
    if (difMatches.length > 0) {
      totalDeltaFrames = difMatches.length;
      nearDuplicateFrameCount = difMatches.filter((v) => v < 0.5).length;
      nearDuplicateFrameRatio = Number((nearDuplicateFrameCount / totalDeltaFrames).toFixed(4));
    }

    const bgCombined = `${String(bgRes.stdout || '')}\n${String(bgRes.stderr || '')}`;
    const bgVals = Array.from(bgCombined.matchAll(/lavfi\.signalstats\.YAVG=([\d.]+)/g)).map((m) =>
      Number(m[1])
    );
    if (bgVals.length >= 12) {
      const sortedBg = [...bgVals].sort((a, b) => a - b);
      // Use 25th percentile to ignore occasional subject/camera-pan intrusion in corner
      staticPatchTemporalDiff = Number(sortedBg[Math.floor(sortedBg.length * 0.25)].toFixed(3));
    }

    const roiCombined = `${String(roiRes.stdout || '')}\n${String(roiRes.stderr || '')}`;
    const roiVals = Array.from(roiCombined.matchAll(/lavfi\.signalstats\.YAVG=([\d.]+)/g)).map((m) =>
      Number(m[1])
    );
    if (roiVals.length >= 25) {
      const buckets: number[][] = [[], [], [], [], []];
      for (let i = 0; i < roiVals.length; i++) {
        buckets[i % 5].push(roiVals[i]);
      }
      const means = buckets.map((b) => (b.length > 0 ? b.reduce((s, x) => s + x, 0) / b.length : 0));
      const minIdx = means.reduce((best, val, idx, arr) => (val < arr[best] ? idx : best), 0);
      const minMean = means[minIdx];
      const others = means.filter((_, idx) => idx !== minIdx).sort((a, b) => a - b);
      const medianOther = others.length >= 4 ? (others[1] + others[2]) / 2 : others[Math.floor(others.length / 2)] || 0;
      if (medianOther > 0.05) {
        roiMod5Ratio = Number((minMean / medianOther).toFixed(4));
        if (roiMod5Ratio < 0.72) {
          roiCycle5Dip = true;
        }
      }
    }

    const rawGrayBuf = Buffer.isBuffer(blendRawRes?.stdout) ? blendRawRes.stdout : Buffer.alloc(0);
    const gw = 180;
    const gh = 320;
    const gFrameSize = gw * gh;
    const nFrames = Math.floor(rawGrayBuf.length / gFrameSize);
    if (nFrames >= 20) {
      const sharpArr: number[] = new Array(nFrames).fill(0);
      const rx0 = Math.floor(gw * 0.15);
      const rx1 = Math.floor(gw * 0.85);
      const ry0 = Math.floor(gh * 0.2);
      const ry1 = Math.floor(gh * 0.8);
      const roiPix = (rx1 - rx0) * (ry1 - ry0);
      for (let i = 0; i < nFrames; i++) {
        const base = i * gFrameSize;
        let g2 = 0;
        for (let y = ry0; y < ry1 - 1; y++) {
          const row = base + y * gw;
          const nrow = row + gw;
          for (let x = rx0; x < rx1 - 1; x++) {
            const dx = rawGrayBuf[row + x + 1] - rawGrayBuf[row + x];
            const dy = rawGrayBuf[nrow + x] - rawGrayBuf[row + x];
            g2 += dx * dx + dy * dy;
          }
        }
        sharpArr[i] = g2 / Math.max(1, (rx1 - rx0 - 1) * (ry1 - ry0 - 1));
      }
      const dpMeanArr: number[] = new Array(nFrames).fill(0);
      for (let i = 1; i < nFrames - 1; i++) {
        const b0 = (i - 1) * gFrameSize;
        const b1 = i * gFrameSize;
        const b2 = (i + 1) * gFrameSize;
        let dp = 0;
        let dn = 0;
        const db = [0, 0, 0, 0, 0, 0, 0];
        for (let y = ry0; y < ry1; y++) {
          for (let x = rx0; x < rx1; x++) {
            const off = y * gw + x;
            const v0 = rawGrayBuf[b0 + off];
            const v1 = rawGrayBuf[b1 + off];
            const v2 = rawGrayBuf[b2 + off];
            dp += Math.abs(v1 - v0);
            dn += Math.abs(v2 - v1);
            for (let a = 0; a < 7; a++) {
              const w1 = a + 2;
              const pred = (w1 * v0 + (10 - w1) * v2 + 5) / 10;
              db[a] += Math.abs(v1 - pred);
            }
          }
        }
        const dpMean = dp / Math.max(1, roiPix);
        const dnMean = dn / Math.max(1, roiPix);
        dpMeanArr[i] = dpMean;
        if (i === nFrames - 2) dpMeanArr[nFrames - 1] = dnMean;
        const mind = Math.min(dp, dn);
        const mindMean = mind / Math.max(1, roiPix);
        totalTripletFrames++;
        if (mindMean >= 1.25) {
          const minb = Math.min(...db);
          const br = minb / mind;
          const avgSh = 0.5 * (sharpArr[i - 1] + sharpArr[i + 1]);
          if ((br < 0.68 && sharpArr[i] < avgSh * 0.968) || br < 0.44) {
            blendedGhostFrameCount++;
          }
        }
      }
      // Compute scene-cut-immune mod-5 cadence sharpness using local relative ratios
      // (avoids bimodal global-median false positives on multi-scene cuts like wide -> close-up).
      const relBuckets: number[][] = [[], [], [], [], []];
      const winBuckets: number[][] = [[], [], [], [], []];
      for (let i = 2; i < nFrames - 2; i++) {
        const maxLocalDiff = Math.max(
          dpMeanArr[i - 1],
          dpMeanArr[i],
          dpMeanArr[i + 1],
          dpMeanArr[i + 2]
        );
        if (maxLocalDiff > 22.0) continue;
        const nbrMin = Math.min(sharpArr[i - 1], sharpArr[i + 1]);
        const nbrMax = Math.max(sharpArr[i - 1], sharpArr[i + 1]);
        if (nbrMin <= 1.0 || nbrMax / nbrMin > 1.35) continue;
        const ref = 0.5 * (sharpArr[i - 1] + sharpArr[i + 1]);
        relBuckets[i % 5].push(sharpArr[i] / ref);
        const win = [sharpArr[i - 2], sharpArr[i - 1], sharpArr[i], sharpArr[i + 1], sharpArr[i + 2]];
        const winMin = Math.min(...win);
        const winMax = Math.max(...win);
        if (winMin > 1.0 && winMax / winMin < 1.65) {
          win.sort((a, b) => a - b);
          winBuckets[i % 5].push(sharpArr[i] / win[2]);
        }
      }
      const trueMedian = (arr: number[]): number => {
        const s = [...arr].sort((a, b) => a - b);
        const m = Math.floor(s.length / 2);
        return s.length % 2 === 0 ? 0.5 * (s[m - 1] + s[m]) : s[m];
      };
      let relCadenceRatio = 1;
      if (relBuckets.every((b) => b.length >= 3)) {
        const rMeds = relBuckets.map(trueMedian);
        const maxR = Math.max(...rMeds);
        const minR = Math.min(...rMeds);
        if (maxR > 0) relCadenceRatio = minR / maxR;
      }
      let winCadenceRatio = 1;
      if (winBuckets.every((b) => b.length >= 3)) {
        const wMeds = winBuckets.map(trueMedian);
        const maxW = Math.max(...wMeds);
        const minW = Math.min(...wMeds);
        if (maxW > 0) winCadenceRatio = minW / maxW;
      }
      cadenceSharpnessRatio = Number(Math.min(relCadenceRatio, winCadenceRatio).toFixed(4));
      if (totalTripletFrames > 0) {
        blendedGhostFrameRatio = Number((blendedGhostFrameCount / totalTripletFrames).toFixed(4));
      }
    }
  } catch {}

  const hasPulldownDuplicates = (totalDeltaFrames >= 30 && nearDuplicateFrameRatio >= 0.10) || roiCycle5Dip;
  const hasBlendedGhostFrames =
    (totalTripletFrames >= 18 && blendedGhostFrameRatio >= 0.14) || cadenceSharpnessRatio < 0.91;
  const isPlasticZeroGrain = staticPatchTemporalDiff >= 0 && staticPatchTemporalDiff < 0.22;

  if (hasAudio) {
    try {
      const filterBranches = [
        '[0:a]silencedetect=noise=-55dB:d=0.05,astats=measure_perchannel=0[raw]',
        '[0:a]lowpass=f=4000,astats=measure_perchannel=0:measure_overall=RMS_level[low]',
        '[0:a]highpass=f=14500,highpass=f=14500,astats=measure_perchannel=0:measure_overall=RMS_level[hi14]',
        '[0:a]highpass=f=17500,highpass=f=17500,astats=measure_perchannel=0:measure_overall=RMS_level[hi17]',
      ];
      const mapArgs = [
        '-map', '[raw]', '-f', 'null', '-',
        '-map', '[low]', '-f', 'null', '-',
        '-map', '[hi14]', '-f', 'null', '-',
        '-map', '[hi17]', '-f', 'null', '-',
      ];
      if (channels >= 2) {
        filterBranches.push(
          '[0:a]pan=mono|c0=0.5*c0+0.5*c1,astats=measure_perchannel=0:measure_overall=RMS_level[mid]',
          '[0:a]pan=mono|c0=0.5*c0-0.5*c1,astats=measure_perchannel=0:measure_overall=RMS_level[side]'
        );
        mapArgs.push(
          '-map', '[mid]', '-f', 'null', '-',
          '-map', '[side]', '-f', 'null', '-'
        );
      }
      filterBranches.push(
        '[0:a]highpass=f=8500,lowpass=f=11500,astats=measure_perchannel=0:measure_overall=RMS_level[canyon811]'
      );
      mapArgs.push('-map', '[canyon811]', '-f', 'null', '-');

      const { stderr: aErr } = await execFileAsync(
        ffmpegBin,
        [
          '-hide_banner',
          '-threads',
          '2',
          '-filter_threads',
          '2',
          '-filter_complex_threads',
          '2',
          '-t',
          '18',
          '-i',
          filePath,
          '-filter_complex',
          filterBranches.join(';'),
          ...mapArgs,
        ],
        { env: EXEC_ENV, timeout: 15000, maxBuffer: 8 * 1024 * 1024 }
      ).catch((e) => ({ stdout: e?.stdout || '', stderr: e?.stderr || '' }));

      const errText = String(aErr || '');
      const silenceStarts = Array.from(errText.matchAll(/silence_start:/g)).length;
      const silenceDurs = Array.from(errText.matchAll(/silence_duration:\s*([\d.]+)/g)).map((m) => Number(m[1]));
      digitalSilenceCount = Math.max(silenceStarts, silenceDurs.length);
      digitalSilenceSec = Number(silenceDurs.reduce((a, b) => a + b, 0).toFixed(2));

      // Parse each Parsed_astats_<idx> block safely regardless of line count between Overall and RMS level dB
      const branchRms = new Map<number, number>();
      const linesA = errText.split(/\r?\n/);
      let currentBlockIdx: number | null = null;
      for (const line of linesA) {
        const hdrMatch = line.match(/\[Parsed_astats_(\d+)\s+@/);
        if (hdrMatch) {
          currentBlockIdx = Number(hdrMatch[1]);
        }
        if (currentBlockIdx !== null) {
          const rmsMatch = line.match(/RMS level dB:\s*([-\d.]+|-inf)/i);
          if (rmsMatch) {
            const val = rmsMatch[1] === '-inf' ? -96 : Number(rmsMatch[1]);
            if (Number.isFinite(val)) {
              branchRms.set(currentBlockIdx, val);
            }
          }
          const nfBlockMatch = line.match(/Noise floor dB:\s*([-\d.]+|-inf)/i);
          if (nfBlockMatch && currentBlockIdx === 1) {
            const nfVal = nfBlockMatch[1] === '-inf' ? -96 : Number(nfBlockMatch[1]);
            if (Number.isFinite(nfVal)) {
              noiseFloorDb = Number(nfVal.toFixed(2));
            }
          }
        }
      }

      // Filter node indices in filterBranches:
      // 0:silencedetect, 1:astats(raw), 2:lowpass, 3:astats(low), 4:hp14a, 5:hp14b, 6:astats(hi14),
      // 7:hp17a, 8:hp17b, 9:astats(hi17), [stereo: 10:pan(mid), 11:astats(mid), 12:pan(side), 13:astats(side)],
      // end: hp8500 -> lp11500 -> astats(canyon811) (idx 16 if stereo, 12 if mono)
      if (branchRms.has(1)) overallRmsDb = Number(branchRms.get(1)!.toFixed(2));
      if (branchRms.has(3)) lowBandRmsDb = Number(branchRms.get(3)!.toFixed(2));
      if (branchRms.has(6)) highBand14kDb = Number(branchRms.get(6)!.toFixed(2));
      if (branchRms.has(9)) highBand17kDb = Number(branchRms.get(9)!.toFixed(2));
      if (branchRms.has(11)) midRmsDb = Number(branchRms.get(11)!.toFixed(2));
      if (branchRms.has(13)) sideRmsDb = Number(branchRms.get(13)!.toFixed(2));
      const canyonIdx = channels >= 2 ? 16 : 12;
      if (branchRms.has(canyonIdx)) band8to11kDb = Number(branchRms.get(canyonIdx)!.toFixed(2));

      if (noiseFloorDb === -80) {
        const nfMatch = errText.match(/Noise floor dB:\s*([-\d.]+|-inf)/i);
        if (nfMatch) {
          noiseFloorDb = nfMatch[1] === '-inf' ? -96 : Number(Number(nfMatch[1]).toFixed(2));
        }
      }
    } catch {}
  }

  const airCliffDb = Number((lowBandRmsDb - highBand17kDb).toFixed(2));
  const maxAllowedAirCliff = lowBandRmsDb > -22.0 ? Math.min(43.0, 32.5 + (lowBandRmsDb + 22.0) * 0.8) : 32.5;
  const stereoSideGapDb = channels >= 2 ? Number((midRmsDb - sideRmsDb).toFixed(2)) : 99;
  const isAiFramerate =
    (fps >= 23.9 && fps <= 24.1) ||
    (height > width && Math.abs(fps - 25) < 0.2) ||
    Math.abs(fps - 16) < 0.2 ||
    Math.abs(fps - 12) < 0.2 ||
    Math.abs(fps - 8) < 0.2 ||
    Math.abs(fps - 15) < 0.2;
  const isZeroBFrames = !hasBFrames || (sampledVideoFrames >= 10 && bFrameSampleCount === 0);

  const visualAiFlags: string[] = [];
  if (isAiFramerate) {
    visualAiFlags.push(
      height > width && Math.abs(fps - 25) < 0.2
        ? `Framerate 25fps CFR non-smartphone pada video vertikal (${fps} fps • ciri konversi 24fps AI)`
        : `Framerate khas AI Diffusion (${fps} fps)`
    );
  }
  if (isZeroBFrames) {
    visualAiFlags.push(
      sampledVideoFrames >= 10
        ? `Zero B-Frames (GOP Sintetik non-kamera • ${bFrameSampleCount}/${sampledVideoFrames} B-slice)`
        : 'Zero B-Frames (GOP Sintetik non-kamera)'
    );
  }
  if (hasPulldownDuplicates) {
    visualAiFlags.push(
      roiCycle5Dip && nearDuplicateFrameRatio < 0.10
        ? `Anomali Cadence Pulldown 24->30fps Tersembunyi di ROI Tengah (Rasio Siklus-5=${(roiMod5Ratio * 100).toFixed(1)}% < 72%)`
        : `Anomali Cadence Pulldown / Duplikat Frame Periodik (${nearDuplicateFrameCount}/${totalDeltaFrames} = ${(nearDuplicateFrameRatio * 100).toFixed(1)}%)`
    );
  }
  if (hasBlendedGhostFrames) {
    visualAiFlags.push(
      `Frame Alpha-Blend / Double-Exposure Ghost Terdeteksi (${blendedGhostFrameCount}/${totalTripletFrames} = ${(blendedGhostFrameRatio * 100).toFixed(1)}%, Siklus Ketajaman=${(cadenceSharpnessRatio * 100).toFixed(1)}%)`
    );
  }
  if (isPlasticZeroGrain) {
    visualAiFlags.push(`Latar Belakang Tanpa Sensor Grain CMOS (Static Delta=${staticPatchTemporalDiff} < 0.22 • Ciri Diffusion/Over-Smooth)`);
  }
  if (hasColorMatrixMismatch) {
    visualAiFlags.push(`Color Space/Transfer Tidak Sinkron (${colorPrimaries || 'unset'}/${colorTransfer || 'unset'}/${colorSpace || 'unset'} • Non-Kamera)`);
  }
  if (isSub1080pDiffusionRes) {
    visualAiFlags.push(`Resolusi Sub-1080p Khas Output Diffusion AI (${width}x${height})`);
  }
  if (hasMoovFreeTombstone) {
    visualAiFlags.push(`Tombstone Free Atom di dalam moov (${moovFreeBoxCount} box, ${moovFreeBoxBytes}B • Ciri Stripping Manual)`);
  }
  if (lumaEntropyAvg > 0 && lumaEntropyAvg < 0.72) {
    visualAiFlags.push(`Tekstur piksel terdeteksi terlalu halus/sintetik (Entropy Y=${lumaEntropyAvg})`);
  }
  if (hasZeroCreationTime) {
    visualAiFlags.push('Creation Timestamp Kosong / 1904-01-01 (Ciri Stripping FFmpeg Bitexact)');
  }
  if (hasFfmpegMuxerBrand) {
    visualAiFlags.push(`Signature Muxer FFmpeg pada Header Brand (${compatBrands} • minor=${minorVer})`);
  }
  if (hasSpoofedMdtaBox) {
    visualAiFlags.push('Struktur udta/meta/mdta Anomali (Signature FFmpeg Spoofing di MP4)');
  }
  if (hasAppleMp4HandlerMismatch) {
    visualAiFlags.push(`Handler Apple QuickTime ("Core Media") di Container ${majorBrand.toUpperCase() || 'MP4'} (Anomali Spoofing)`);
  }
  if (hasEmptyMetaTombstone) {
    visualAiFlags.push('Kerangka Kosong udta/meta(mdirappl)/ilst (Ciri Stripping Metadata FFmpeg)');
  }
  if (startTimeSec > 0.04) {
    visualAiFlags.push(`PTS/ELST Start-Time Drift (${startTimeSec}s • Artefak Remux)`);
  }

  const audioAiFlags: string[] = [];
  let isContinuousNoPauseAudio = false;
  let hasSyntheticHiss = false;
  let hasInvertedStereoNoise = false;
  let hasInvertedHfSpike = false;
  if (hasAudio) {
    if (channels === 1) {
      audioAiFlags.push('Channel Audio Mono Tunggal (Ciri AI TTS / Non-Kamera Stereo)');
    } else if (stereoSideGapDb >= 27.5) {
      audioAiFlags.push(`Audio Pseudo-Stereo / Mono Duplikat (Mid-Side ${stereoSideGapDb} dB • Ciri AI TTS)`);
    } else if (stereoSideGapDb < 0.5 && overallRmsDb > -55) {
      hasInvertedStereoNoise = true;
      audioAiFlags.push(`Anomali Fase Stereo Terbalik / Side Noise Dominan (Mid-Side ${stereoSideGapDb} dB)`);
    }
    if (digitalSilenceCount > 0) {
      audioAiFlags.push(`Jeda Hening Digital Mutlak <-55dB (${digitalSilenceCount} segmen, ${digitalSilenceSec}s • Ciri AI TTS)`);
    }
    const isMutedRoomClip = lowBandRmsDb < -42.0;
    const reqMuted17 = Math.max(-84.0, lowBandRmsDb - 36.0);
    if (isMutedRoomClip) {
      if (highBand17kDb <= reqMuted17 && digitalSilenceCount > 0) {
        audioAiFlags.push(`Pemotongan Spektrum Vocoder AI >17kHz (${highBand17kDb} dB • cliff ${airCliffDb} dB)`);
      } else if (highBand17kDb > -62.0 && (airCliffDb < 1.5 || highBand14kDb - highBand17kDb < 1.5)) {
        hasInvertedHfSpike = true;
        audioAiFlags.push(
          airCliffDb < 1.5
            ? `Anomali Spektrum >17kHz Lebih Tinggi dari Vokal (cliff ${airCliffDb} dB • Injeksi HF Sintetik)`
            : `Anomali Spektrum >17.5kHz Shelf Noise Terbalik (hi14-hi17 ${(highBand14kDb - highBand17kDb).toFixed(2)} dB • Injeksi HF Sintetik)`
        );
      }
    } else if (highBand17kDb <= -78.0 && highBand14kDb <= -68.0) {
      audioAiFlags.push(`Pemotongan Spektrum Vocoder AI >17kHz (${highBand17kDb} dB • cliff ${airCliffDb} dB)`);
    } else if (highBand17kDb > -62.0 && ((airCliffDb < -1.0 && highBand17kDb > -54) || highBand14kDb - highBand17kDb < 1.5)) {
      hasInvertedHfSpike = true;
      audioAiFlags.push(
        airCliffDb < -1.0
          ? `Anomali Spektrum >17kHz Lebih Tinggi dari Vokal (cliff ${airCliffDb} dB • Injeksi HF Sintetik)`
          : `Anomali Spektrum >17.5kHz Shelf Noise Terbalik (hi14-hi17 ${(highBand14kDb - highBand17kDb).toFixed(2)} dB • Injeksi HF Sintetik)`
      );
    }
    const hasBrightStationaryHiss =
      noiseFloorDb >= -36.5 && (band8to11kDb >= -48.0 || highBand14kDb >= -49.5);
    const hasSuspiciousFlatHf =
      highBand14kDb > lowBandRmsDb - 2.5 || airCliffDb < 2.5 || highBand14kDb >= -43.5;
    hasSyntheticHiss =
      hasBrightStationaryHiss ||
      noiseFloorDb >= -31.5 ||
      (noiseFloorDb >= -41.5 && overallRmsDb < -29.5 && overallRmsDb - noiseFloorDb < 5.5 && hasSuspiciousFlatHf);
    if (noiseFloorDb <= -55) {
      audioAiFlags.push(`Noise Floor Audio Sintetik (${noiseFloorDb} dB)`);
    } else if (hasBrightStationaryHiss) {
      audioAiFlags.push(
        `Noise Latar / Hiss Statis Terdeteksi (NF=${noiseFloorDb} dB, 8.5-11.5k=${band8to11kDb} dB, >14k=${highBand14kDb} dB)`
      );
    } else if (hasSyntheticHiss) {
      audioAiFlags.push(`Noise Floor Terlalu Tinggi / Hiss White-Noise Sintetik (${noiseFloorDb} dB)`);
    }
  }

  const hasVocoderCanyon =
    hasAudio &&
    lowBandRmsDb >= -42.0 &&
    band8to11kDb > -90 &&
    highBand14kDb > -65 &&
    highBand14kDb - band8to11kDb >= 2.2;
  if (hasVocoderCanyon) {
    audioAiFlags.push(
      `Vocoder Canyon 8.5-11.5kHz (${band8to11kDb} dB < >14k ${highBand14kDb} dB • Injeksi HF Terpisah)`
    );
  }

  let riskScore = 0;
  if (isAiFramerate) riskScore += 24;
  if (isZeroBFrames) riskScore += 10;
  if (hasPulldownDuplicates) riskScore += 16;
  if (hasBlendedGhostFrames) riskScore += 20;
  if (isPlasticZeroGrain) riskScore += 14;
  if (hasColorMatrixMismatch) riskScore += 12;
  if (isSub1080pDiffusionRes) riskScore += 10;
  if (hasMoovFreeTombstone) riskScore += 12;
  if (lumaEntropyAvg > 0 && lumaEntropyAvg < 0.72) riskScore += 12;
  if (hasZeroCreationTime) riskScore += 14;
  if (hasFfmpegMuxerBrand) riskScore += 12;
  if (hasSpoofedMdtaBox) riskScore += 12;
  if (hasAppleMp4HandlerMismatch) riskScore += 12;
  if (hasEmptyMetaTombstone) riskScore += 12;
  if (startTimeSec > 0.04) riskScore += 10;
  if (hasAudio && (channels === 1 || stereoSideGapDb >= 27.5 || hasInvertedStereoNoise)) riskScore += 16;
  if (hasAudio && digitalSilenceCount > 0) riskScore += 20;
  if (
    hasAudio &&
    ((lowBandRmsDb < -42.0
      ? highBand17kDb <= Math.max(-84.0, lowBandRmsDb - 36.0) && digitalSilenceCount > 0
      : highBand17kDb <= -78.0 && highBand14kDb <= -68.0) ||
      hasInvertedHfSpike ||
      hasVocoderCanyon)
  ) {
    riskScore += 20;
  }
  if (hasAudio && (noiseFloorDb <= -55 || hasSyntheticHiss)) {
    riskScore += 16;
  }
  riskScore = Math.min(100, riskScore);

  const visualClean = visualAiFlags.length === 0;
  const audioClean = !hasAudio || audioAiFlags.length === 0;
  const aiVerdict: AudioVisualForensicsReport['aiVerdict'] =
    riskScore >= 40 ? 'HIGH_AI_RISK' : riskScore >= 15 ? 'SUSPICIOUS_SIGNALS' : 'CLEAN_ORGANIC';

  return {
    visual: {
      fps,
      frameRateStr,
      width,
      height,
      colorPrimaries,
      colorTransfer,
      colorSpace,
      hasColorMatrixMismatch,
      isSub1080pDiffusionRes,
      nearDuplicateFrameCount,
      nearDuplicateFrameRatio,
      hasPulldownDuplicates,
      blendedGhostFrameCount,
      blendedGhostFrameRatio,
      cadenceSharpnessRatio,
      hasBlendedGhostFrames,
      moovFreeBoxCount,
      moovFreeBoxBytes,
      hasMoovFreeTombstone,
      hasBFrames,
      sampledVideoFrames,
      bFrameSampleCount,
      isAiFramerate,
      isZeroBFrames,
      lumaEntropyAvg,
      chromaUEntropyAvg,
      startTimeSec,
      refsCount,
      hasZeroCreationTime,
      hasFfmpegMuxerBrand,
      hasSpoofedMdtaBox,
      hasEmptyMetaTombstone,
      staticPatchTemporalDiff,
      isPlasticZeroGrain,
      visualAiFlags,
      visualClean,
    },
    audio: {
      hasAudio,
      sampleRateHz,
      channels,
      digitalSilenceCount,
      digitalSilenceSec,
      overallRmsDb,
      noiseFloorDb,
      lowBandRmsDb,
      band8to11kDb,
      highBand14kDb,
      highBand17kDb,
      airCliffDb,
      midRmsDb,
      sideRmsDb,
      stereoSideGapDb,
      hasVocoderCanyon,
      audioAiFlags,
      audioClean,
    },
    aiRiskScore: riskScore,
    aiVerdict,
  };
}

function isFlaggedValue(key: string, value: string): boolean {
  const combined = `${key} ${value}`.toLowerCase();
  return FLAGGED_KEYWORDS.some((kw) => combined.includes(kw));
}

export async function probeVideoFile(filePath: string): Promise<ExternalProbeReport> {
  const ffprobeBin = resolveMediaBinary('ffprobe');
  const ffmpegBin = resolveMediaBinary('ffmpeg');
  const stat = await fs.stat(filePath);

  let parsedProbe: any = {};
  try {
    const { stdout } = await execFileAsync(
      ffprobeBin,
      ['-v', 'error', '-show_format', '-show_streams', '-show_chapters', '-of', 'json', filePath],
      { env: EXEC_ENV, timeout: 15000, maxBuffer: 10 * 1024 * 1024 }
    );
    parsedProbe = JSON.parse(stdout || '{}');
  } catch {
    parsedProbe = {};
  }

  const fmt = parsedProbe.format || {};
  const fmtTags: Record<string, string> = fmt.tags || {};
  const streams: any[] = Array.isArray(parsedProbe.streams) ? parsedProbe.streams : [];
  const rawVideo = streams.find((s) => s.codec_type === 'video') || null;
  const rawAudio = streams.find((s) => s.codec_type === 'audio') || null;

  const codecName = String(rawVideo?.codec_name || 'h264');

  // Run ffprobe frame-level side_data + pict_type inspection to catch SEI / ITU-T T.35 & verify actual B-frames
  let ffprobeFramesSideData: Array<{ frameIndex: number; ptsTime: string; sideData: any }> = [];
  let sampledVideoFrames = 0;
  let bFrameSampleCount = 0;
  const ffprobeCommandStr = `ffprobe -v error -show_format -show_streams -show_frames -select_streams v:0 -read_intervals %+#45 -of json`;
  try {
    const { stdout: frameProbeOut } = await execFileAsync(
      ffprobeBin,
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_frames',
        '-read_intervals',
        '%+#45',
        '-of',
        'json',
        filePath,
      ],
      { env: EXEC_ENV, timeout: 15000, maxBuffer: 15 * 1024 * 1024 }
    );
    const frameJson = JSON.parse(frameProbeOut || '{}');
    const frames: any[] = Array.isArray(frameJson.frames) ? frameJson.frames : [];
    sampledVideoFrames = frames.length;
    frames.forEach((fr, idx) => {
      if (String(fr.pict_type || '').toUpperCase() === 'B') {
        bFrameSampleCount += 1;
      }
      if (Array.isArray(fr.side_data_list)) {
        for (const sd of fr.side_data_list) {
          ffprobeFramesSideData.push({
            frameIndex: idx,
            ptsTime: String(fr.pkt_pts_time || fr.best_effort_timestamp_time || '0'),
            sideData: sd,
          });
        }
      }
    });
  } catch {
    ffprobeFramesSideData = [];
  }

  const [traceRes, fileBuf] = await Promise.all([
    runTraceHeadersStream(ffmpegBin, filePath, codecName),
    fs.readFile(filePath),
  ]);

  const bmff = scanIsoBmffAndSei(fileBuf, codecName);
  const avForensics = await analyzeAudioVisualForensics(
    ffmpegBin,
    filePath,
    rawVideo,
    rawAudio,
    fmtTags,
    bmff.hasZeroCreationTime,
    bmff.hasSpoofedMdtaBox,
    bmff.hasEmptyMetaTombstone,
    bmff.moovFreeBoxCount,
    bmff.moovFreeBoxBytes,
    { sampledVideoFrames, bFrameSampleCount }
  );

  const vendorTags: VendorTagEntry[] = [];
  const pushTags = (source: string, tagsObj: Record<string, string> | undefined) => {
    if (!tagsObj) return;
    for (const [k, v] of Object.entries(tagsObj)) {
      const val = String(v ?? '');
      vendorTags.push({
        source,
        key: k,
        value: val,
        flagged: isFlaggedValue(k, val),
      });
    }
  };

  pushTags('format', fmtTags);
  pushTags('video_stream', rawVideo?.tags);
  pushTags('audio_stream', rawAudio?.tags);

  const combinedPayloadTypes = Array.from(
    new Set([...traceRes.payloadTypes, ...bmff.binaryPayloadTypes])
  ).sort((a, b) => a - b);

  const combinedAsciiTraces = Array.from(
    new Set([...bmff.asciiTraces, ...bmff.containerAsciiHits, ...traceRes.traceAsciiStrings])
  );

  const type6Count = Math.max(traceRes.type6Count, bmff.binaryType6);
  const type39Count = Math.max(traceRes.type39Count, bmff.binaryType39);
  const type40Count = Math.max(traceRes.type40Count, bmff.binaryType40);
  const totalSeiUnits = Math.max(traceRes.seiCount, bmff.binarySeiCount, type6Count + type39Count + type40Count);

  // Merge ffprobe side_data SEI entries + trace_headers fallback if mdat scan found fewer
  const isolatedSeiUnits: IsolatedSeiUnit[] = [...bmff.isolatedSeiUnits];
  for (const item of ffprobeFramesSideData) {
    const sdType = String(item.sideData?.side_data_type || 'Unknown Side Data');
    const isSeiSd = /sei|unregistered|t\.35|user_data/i.test(sdType);
    if (isSeiSd && isolatedSeiUnits.length < 36) {
      const jsonDump = JSON.stringify(item.sideData);
      const matches = FLAGGED_KEYWORDS.filter((kw) => jsonDump.toLowerCase().includes(kw));
      isolatedSeiUnits.unshift({
        index: 0,
        source: 'ffprobe_side_data',
        nalUnitType: codecName.includes('hevc') ? 39 : 6,
        payloadType: sdType.toLowerCase().includes('unregistered') ? 5 : 4,
        payloadTypeLabel: `${sdType} (Frame #${item.frameIndex} @${item.ptsTime}s)`,
        sizeBytes: jsonDump.length,
        decodedAscii: jsonDump.slice(0, 140),
        rawHexPreview: '-',
        matchedAiMarkers: matches,
        isAiTrigger: true,
        triggerReason: `ffprobe frame side_data mendeteksi ${sdType}`,
      });
    }
  }
  if (isolatedSeiUnits.length === 0 && traceRes.seiCount > 0) {
    traceRes.traceSamples.forEach((sample, idx) => {
      isolatedSeiUnits.push({
        index: idx + 1,
        source: 'trace_headers',
        nalUnitType: codecName.includes('hevc') ? 39 : 6,
        payloadType: traceRes.payloadTypes[0] ?? 5,
        payloadTypeLabel: getSeiPayloadLabel(traceRes.payloadTypes[0] ?? 5),
        sizeBytes: 0,
        decodedAscii: traceRes.traceAsciiStrings[idx] || sample,
        rawHexPreview: '-',
        matchedAiMarkers: traceRes.traceAsciiStrings.slice(0, 3),
        isAiTrigger: true,
        triggerReason: 'Terdeteksi oleh ffmpeg -bsf:v trace_headers',
      });
    });
  }
  isolatedSeiUnits.forEach((u, idx) => {
    u.index = idx + 1;
  });

  // Add ffprobe non-AV data/timecode streams & flagged format/stream tags to isolatedMetadataBlocks
  const isolatedMetadataBlocks: IsolatedMetadataBlock[] = [...bmff.isolatedMetadataBlocks];
  const dataStreams = streams.filter((s) => s.codec_type !== 'video' && s.codec_type !== 'audio');
  for (const ds of dataStreams) {
    isolatedMetadataBlocks.push({
      id: `stream_${ds.index}_${ds.codec_tag_string || ds.codec_type}`,
      category: 'DATA_STREAM',
      boxOrStreamName: `Stream #${ds.index} (${ds.codec_type}/${ds.codec_tag_string || ds.codec_name || 'data'})`,
      path: `ffprobe/streams[${ds.index}]`,
      offsetHex: `stream:${ds.index}`,
      sizeBytes: 0,
      asciiPreview: JSON.stringify(ds.tags || {}).slice(0, 140),
      matchedKeywords: [String(ds.codec_tag_string || ds.codec_type || 'data')],
      isAiTrigger: true,
      triggerReason: `Track data/timecode tambahan (${ds.codec_tag_string || ds.codec_type}) terdeteksi oleh ffprobe`,
    });
  }
  for (const vt of vendorTags) {
    if (vt.flagged) {
      isolatedMetadataBlocks.push({
        id: `tag_${vt.source}_${vt.key}`,
        category: 'FFPROBE_TAG',
        boxOrStreamName: `${vt.source}.${vt.key}`,
        path: `ffprobe/${vt.source}/tags/${vt.key}`,
        offsetHex: 'header',
        sizeBytes: vt.value.length,
        asciiPreview: `${vt.key}=${vt.value}`,
        matchedKeywords: FLAGGED_KEYWORDS.filter((kw) => `${vt.key} ${vt.value}`.toLowerCase().includes(kw)),
        isAiTrigger: true,
        triggerReason: `Tag metadata ffprobe terflagging AI/Encoder: ${vt.key}="${vt.value}"`,
      });
    }
  }

  const flaggedReasons: string[] = [];
  const aiTriggerChecklist: FfprobeDiagnosticReport['aiTriggerChecklist'] = [];

  if (isolatedSeiUnits.length > 0) {
    for (const u of isolatedSeiUnits.slice(0, 15)) {
      const isSynthId = u.payloadType === 4 || u.matchedAiMarkers.some(m => m.includes('synthid') || m.includes('google'));
      const isC2pa = u.uuid16Hex?.startsWith('d8fec3d3') || u.uuid16Hex?.startsWith('63327061');
      const mType: AiTriggerCheckItem['markerType'] = isSynthId ? 'SynthID' : isC2pa ? 'C2PA' : 'SEI_Hidden';

      aiTriggerChecklist.push({
        id: `trig_sei_${u.index}`,
        layer: 'SEI_NAL',
        severity: 'critical',
        title: `SEI NAL Unit #${u.index}: ${u.payloadTypeLabel}`,
        detail: u.triggerReason,
        markerType: mType,
        offsetHex: u.byteOffsetHex || '0x00',
        sizeBytes: u.sizeBytes,
        hexPreview: u.rawHexPreview,
        decodedPreview: u.decodedAscii,
        impactReason: isSynthId
          ? 'Watermark SynthID / ITU-T T.35 tersembunyi di dalam aliran NAL video dan terbaca oleh neural bitstream scanner platform.'
          : isC2pa
            ? 'UUID Unregistered SEI berisi hash signature provenance C2PA Content Credentials.'
            : 'Metadata SEI NAL Type 6/39/40 non-standar menjadi fingerprint detektor AI otomatis platform (TikTok, Meta, Google).',
        remedyAction: 'Scrambling CSPRNG byte-level + filter_units remove SEI + CFR 30fps re-encoding.',
      });
    }
  } else if (totalSeiUnits > 0) {
    const msg = `SEI NAL Units terdeteksi (${totalSeiUnits} unit${combinedPayloadTypes.length ? `, payload_type=${combinedPayloadTypes.join(',')}` : ''})`;
    flaggedReasons.push(msg);
    aiTriggerChecklist.push({
      id: 'trig_sei_summary',
      layer: 'SEI_NAL',
      severity: 'critical',
      title: `${totalSeiUnits} SEI NAL Unit (${type6Count > 0 ? 'H.264 Type 6' : 'HEVC Type 39/40'})`,
      detail: `Payload types: [${combinedPayloadTypes.join(', ') || 'unregistered'}]${combinedAsciiTraces.length ? ` • Jejak: ${combinedAsciiTraces.slice(0, 3).join(', ')}` : ''}`,
      markerType: 'SEI_Hidden',
      impactReason: 'SEI NAL unit tertinggal di dalam bitstream terdeteksi oleh parser bitstream platform.',
      remedyAction: 'Scrambling CSPRNG + Filter Units Zero-SEI Bitstream Strip.',
    });
  }

  for (const u of bmff.uuidClaims.slice(0, 8)) {
    const isC2pa = u.uuidHex.toLowerCase().startsWith('d8fec3d3');
    aiTriggerChecklist.push({
      id: `trig_uuid_box_${u.offset}`,
      layer: 'UUID_BOX',
      severity: 'critical',
      title: `Box UUID Claim Tertinggal (${u.uuidHex.slice(0, 16)}...)`,
      detail: `Offset 0x${u.offset.toString(16).toUpperCase()} • Ukuran ${u.size}B • Path: ${u.parentPath}`,
      markerType: isC2pa ? 'C2PA' : 'AI_Signature',
      offsetHex: `0x${u.offset.toString(16).toUpperCase()}`,
      sizeBytes: u.size,
      hexPreview: u.uuidHex.slice(0, 32),
      decodedPreview: u.signatureMatches.join(', ') || '(UUID Payload)',
      impactReason: 'Box UUID kustom di kontainer MP4 sering memuat metadata provenance generator AI.',
      remedyAction: 'Overwriting entropy CSPRNG dan eksisi fisik box MP4.',
    });
  }

  for (const j of bmff.jumbfManifests.slice(0, 8)) {
    aiTriggerChecklist.push({
      id: `trig_jumbf_${j.offset}`,
      layer: 'C2PA_JUMBF',
      severity: 'critical',
      title: `Manifes C2PA Content Credentials: ${j.boxType}`,
      detail: `Offset 0x${j.offset.toString(16).toUpperCase()} • Ukuran ${j.size}B • Path: ${j.parentPath}`,
      markerType: 'C2PA',
      offsetHex: `0x${j.offset.toString(16).toUpperCase()}`,
      sizeBytes: j.size,
      decodedPreview: j.previewAscii,
      impactReason: 'Manifes C2PA/JUMBF secara terbuka menyatakan bahwa aset dibuat dengan model AI (Trained Algorithmic Media).',
      remedyAction: 'Eksisi biner box C2PA dan rekalkulasi chunk offset stco/co64.',
    });
  }

  const flaggedVendorEntries = vendorTags.filter((t) => t.flagged);
  for (const vt of flaggedVendorEntries.slice(0, 8)) {
    aiTriggerChecklist.push({
      id: `trig_vendor_${vt.source}_${vt.key}`,
      layer: 'VENDOR_TAG',
      severity: 'critical',
      title: `Tag Encoder/Vendor AI: ${vt.key}`,
      detail: `${vt.source}.${vt.key}="${vt.value}"`,
      markerType: 'AI_Signature',
      decodedPreview: `${vt.key}="${vt.value}"`,
      impactReason: 'Platform membaca tag Lavf/libx264/AI generator untuk mengidentifikasi konten non-kamera smartphone.',
      remedyAction: 'Reset format tags (-map_metadata -1) + hardware camera OEM stamping.',
    });
  }

  if (combinedAsciiTraces.length > 0) {
    flaggedReasons.push(`Jejak ASCII di bitstream/container: ${combinedAsciiTraces.join(', ')}`);
  }

  for (const vf of avForensics.visual.visualAiFlags) {
    flaggedReasons.push(`[Visual AI] ${vf}`);
    aiTriggerChecklist.push({
      id: `trig_vis_${aiTriggerChecklist.length}`,
      layer: 'CONTAINER_MUXER',
      severity: 'warning',
      title: 'Anomali Forensik Visual / Muxer MP4',
      detail: vf,
      markerType: 'Forensik_AudioVisual',
      impactReason: 'Karakteristik visual (framerate sintetis, 0 B-Frames, atau tekstur plastik tanpa grain) ditandai oleh detektor visual.',
      remedyAction: 'Injeksi noise Bayer CMOS, 180° shutter blend, dan perbaikan cadence 30fps CFR.',
    });
  }
  for (const af of avForensics.audio.audioAiFlags) {
    flaggedReasons.push(`[Audio AI] ${af}`);
    aiTriggerChecklist.push({
      id: `trig_aud_${aiTriggerChecklist.length}`,
      layer: 'CONTAINER_MUXER',
      severity: 'warning',
      title: 'Anomali Forensik Audio / Vocoder AI',
      detail: af,
      markerType: 'Forensik_AudioVisual',
      impactReason: 'Audio TTS AI memiliki jeda hening digital mutlak dan pemotongan spektrum tajam di atas 16kHz.',
      remedyAction: 'Dual-mic room reflection + injeksi thermal mic air band 17.5-21kHz.',
    });
  }

  // Build readable raw ffprobe diagnostic summary text
  const rawSummaryLines: string[] = [
    `$ ${ffprobeCommandStr}`,
    `[FORMAT] name=${fmt.format_name || 'mp4'} | brand=${fmtTags.major_brand || '-'} (minor=${fmtTags.minor_version || '-'}, compat=${fmtTags.compatible_brands || '-'}) | streams=${fmt.nb_streams || streams.length} | duration=${Number(fmt.duration || 0).toFixed(3)}s`,
    `[FORMAT.TAGS] ${Object.entries(fmtTags).map(([k, v]) => `${k}="${v}"`).join(', ') || '(none)'}`,
    ...streams.map(
      (s) =>
        `[STREAM #${s.index}] type=${s.codec_type} codec=${s.codec_name} handler="${s.tags?.handler_name || '-'}" fps=${s.r_frame_rate || '-'} b_frames=${s.has_b_frames ?? '-'}${s.codec_type === 'video' && sampledVideoFrames > 0 ? ` (sampled B=${bFrameSampleCount}/${sampledVideoFrames})` : ''} start=${s.start_time ?? '0'} tags=${JSON.stringify(s.tags || {})}`
    ),
    `[FRAME SIDE_DATA] count=${ffprobeFramesSideData.length}${ffprobeFramesSideData.length > 0 ? ' -> ' + ffprobeFramesSideData.slice(0, 3).map((x) => `${x.sideData?.side_data_type}@${x.ptsTime}s`).join(', ') : ' (none)'}`,
    `[BITSTREAM SEI] total=${totalSeiUnits} (H264_T6=${type6Count}, HEVC_T39=${type39Count}, HEVC_T40=${type40Count}) payload_types=[${combinedPayloadTypes.join(',') || 'none'}]`,
    ...isolatedSeiUnits.slice(0, 6).map(
      (u) => `  - SEI #${u.index} [${u.source}] nal=${u.nalUnitType} pt=${u.payloadType} size=${u.sizeBytes}B uuid=${u.uuid16Hex || '-'} ascii="${u.decodedAscii}"`
    ),
    `[C2PA/UUID/META BOXES] total=${isolatedMetadataBlocks.length} (UUID=${bmff.uuidClaims.length}, JUMBF=${bmff.jumbfManifests.length}, DATA_STREAMS=${dataStreams.length})`,
    ...isolatedMetadataBlocks.slice(0, 8).map(
      (b) => `  - [${b.category}] ${b.boxOrStreamName} @${b.offsetHex} (${b.sizeBytes}B) -> ${b.triggerReason}`
    ),
  ];

  const isZeroSei = totalSeiUnits === 0;
  const isZeroUuid = bmff.uuidClaims.length === 0;
  const isZeroJumbf = bmff.jumbfManifests.length === 0;
  const isZeroAiVendor = flaggedVendorEntries.length === 0 && combinedAsciiTraces.length === 0;
  const isVisualAiClean = avForensics.visual.visualClean;
  const isAudioAiClean = avForensics.audio.audioClean;

  if (isZeroSei && isZeroUuid && isZeroJumbf && isZeroAiVendor && isVisualAiClean && isAudioAiClean) {
    avForensics.aiRiskScore = 0;
    avForensics.aiVerdict = 'CLEAN_ORGANIC';
  } else {
    let totalRiskScore = avForensics.aiRiskScore;
    if (totalSeiUnits > 0) totalRiskScore += 30;
    if (bmff.jumbfManifests.length > 0 || bmff.uuidClaims.length > 0) totalRiskScore += 30;
    if (flaggedVendorEntries.length > 0 || combinedAsciiTraces.length > 0) totalRiskScore += 25;
    avForensics.aiRiskScore = Math.min(100, totalRiskScore);
    avForensics.aiVerdict =
      avForensics.aiRiskScore >= 40
        ? 'HIGH_AI_RISK'
        : avForensics.aiRiskScore >= 15
          ? 'SUSPICIOUS_SIGNALS'
          : 'CLEAN_ORGANIC';
  }

  return {
    probedAt: new Date().toISOString(),
    probeEngine: 'ffprobe + ffmpeg trace_headers + Audio-Visual AI Forensics + ISO-BMFF Scanner',
    ffprobeBinary: ffprobeBin,
    fileSizeBytes: stat.size,
    format: {
      formatName: String(fmt.format_name || 'mp4'),
      majorBrand: String(fmtTags.major_brand || ''),
      minorVersion: String(fmtTags.minor_version || ''),
      compatibleBrands: String(fmtTags.compatible_brands || ''),
      durationSec: Number(fmt.duration || 0),
      bitRate: Number(fmt.bit_rate || 0),
      nbStreams: Number(fmt.nb_streams || streams.length || 0),
      tags: fmtTags,
    },
    videoStream: rawVideo
      ? {
          codecName,
          profile: String(rawVideo.profile || ''),
          width: Number(rawVideo.width || 0),
          height: Number(rawVideo.height || 0),
          avgFrameRate: String(rawVideo.avg_frame_rate || ''),
          rFrameRate: String(rawVideo.r_frame_rate || ''),
          pixFmt: String(rawVideo.pix_fmt || ''),
          nbFrames: Number(rawVideo.nb_frames || 0),
          hasBFrames: Number(rawVideo.has_b_frames ?? 0),
          handlerName: String(rawVideo.tags?.handler_name || ''),
          tags: rawVideo.tags || {},
        }
      : null,
    audioStream: rawAudio
      ? {
          codecName: String(rawAudio.codec_name || ''),
          sampleRate: String(rawAudio.sample_rate || ''),
          channels: Number(rawAudio.channels || 0),
          handlerName: String(rawAudio.tags?.handler_name || ''),
          tags: rawAudio.tags || {},
        }
      : null,
    seiReport: {
      totalSeiUnits,
      nalUnitType6Count: type6Count,
      nalUnitType39Count: type39Count,
      nalUnitType40Count: type40Count,
      payloadTypes: combinedPayloadTypes,
      asciiTraces: combinedAsciiTraces,
      traceSamples: traceRes.traceSamples,
      traceMethod: 'ffmpeg -bsf:v trace_headers + payload ASCII decoder',
    },
    uuidClaims: bmff.uuidClaims,
    jumbfManifests: bmff.jumbfManifests,
    vendorTags,
    boxTreeSummary: bmff.boxTreeSummary,
    audioVisualForensics: avForensics,
    ffprobeDiagnostic: {
      commandExecuted: ffprobeCommandStr,
      rawFfprobeSummaryText: rawSummaryLines.join('\n'),
      packetSideDataCount: ffprobeFramesSideData.length,
      dataStreamsCount: dataStreams.length,
      isolatedSeiUnits,
      isolatedMetadataBlocks,
      aiTriggerChecklist,
    },
    cleanliness: {
      isZeroSei,
      isZeroUuid,
      isZeroJumbf,
      isZeroAiVendor,
      isVisualAiClean,
      isAudioAiClean,
      overallClean:
        isZeroSei &&
        isZeroUuid &&
        isZeroJumbf &&
        isZeroAiVendor &&
        isVisualAiClean &&
        isAudioAiClean,
      flaggedReasons,
    },
  };
}
