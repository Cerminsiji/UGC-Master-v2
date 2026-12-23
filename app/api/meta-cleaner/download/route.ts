import { NextRequest, NextResponse } from 'next/server';
import * as fs from 'fs/promises';
import * as fsSync from 'fs';
import { Readable } from 'stream';
import {
  META_CLEANER_AUTO_CLEAN_MS,
  buildContentDispositionHeader,
  cleanupJobArtifacts,
  cleanupUploadArtifacts,
  getResultFilePath,
  readProgressSafe,
  readUploadMetaRaw,
  sanitizeDownloadFilename,
  sanitizeJobId,
  sweepDormantServerFiles,
  sweepExpiredMetaCleanerFiles,
} from '@/lib/meta-cleaner-progress';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  await sweepExpiredMetaCleanerFiles();

  const url = new URL(req.url);
  const jobId = sanitizeJobId(url.searchParams.get('jobId'));
  if (!jobId) {
    return NextResponse.json({ error: 'Parameter jobId tidak valid.' }, { status: 400 });
  }

  const filePath = getResultFilePath(jobId);
  if (!fsSync.existsSync(filePath)) {
    return NextResponse.json(
      {
        error:
          'File video hasil sudah dihapus otomatis (Auto-Clean 5 Menit) atau tidak ditemukan.',
      },
      { status: 404 }
    );
  }

  const stat = await fs.stat(filePath);
  const progress = await readProgressSafe(jobId);
  const expiresMs = progress?.expiresAt ? Date.parse(progress.expiresAt) : NaN;
  const isExpired = Number.isFinite(expiresMs)
    ? Date.now() >= expiresMs
    : Date.now() - stat.mtimeMs >= META_CLEANER_AUTO_CLEAN_MS;

  if (isExpired) {
    await cleanupJobArtifacts(jobId);
    return NextResponse.json(
      {
        error:
          'Masa simpan 30 menit berakhir — file video telah dibersihkan otomatis (Auto-Clean) dari server.',
      },
      { status: 410 }
    );
  }

  const totalSize = stat.size;
  const isInline = url.searchParams.get('inline') === '1';
  let fallbackOriginalName = progress?.outputFileName || progress?.originalFileName;
  if (!fallbackOriginalName && progress?.uploadId) {
    const uploadMeta = await readUploadMetaRaw(progress.uploadId);
    if (uploadMeta?.filename) {
      fallbackOriginalName = uploadMeta.filename;
    }
  }
  const safeFilename = sanitizeDownloadFilename(
    url.searchParams.get('filename'),
    fallbackOriginalName
  );
  const disposition = buildContentDispositionHeader(isInline, safeFilename);

  const rangeHeader = req.headers.get('range');
  if (rangeHeader && rangeHeader.startsWith('bytes=')) {
    const match = rangeHeader.replace('bytes=', '').match(/^(\d*)-(\d*)$/);
    if (match) {
      const start = match[1] ? parseInt(match[1], 10) : 0;
      const end = match[2] ? Math.min(totalSize - 1, parseInt(match[2], 10)) : totalSize - 1;
      if (start <= end && start < totalSize) {
        const chunkLen = end - start + 1;
        const stream = Readable.toWeb(fsSync.createReadStream(filePath, { start, end })) as ReadableStream;
        return new NextResponse(stream, {
          status: 206,
          headers: {
            'Content-Type': 'video/mp4',
            'Content-Range': `bytes ${start}-${end}/${totalSize}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': String(chunkLen),
            'Content-Disposition': disposition,
            'Cache-Control': 'no-store',
          },
        });
      }
    }
  }

  const fullStream = Readable.toWeb(fsSync.createReadStream(filePath)) as ReadableStream;
  return new NextResponse(fullStream, {
    status: 200,
    headers: {
      'Content-Type': 'video/mp4',
      'Content-Length': String(totalSize),
      'Accept-Ranges': 'bytes',
      'Content-Disposition': disposition,
      'Cache-Control': 'no-store',
    },
  });
}

export async function DELETE(req: NextRequest) {
  const url = new URL(req.url);
  const jobId = sanitizeJobId(url.searchParams.get('jobId'));
  const uploadId = sanitizeJobId(url.searchParams.get('uploadId'));
  const sweepMode = url.searchParams.get('sweep');

  if (!jobId && !uploadId && sweepMode !== 'dormant') {
    return NextResponse.json(
      { error: 'Parameter jobId, uploadId, atau sweep=dormant diperlukan.' },
      { status: 400 }
    );
  }

  if (jobId) {
    await cleanupJobArtifacts(jobId, {
      reasonMessage: 'File video dibersihkan manual dari server oleh pengguna.',
    });
  }
  if (uploadId) {
    await cleanupUploadArtifacts(uploadId);
  }

  const sweepResult =
    sweepMode === 'dormant'
      ? await sweepDormantServerFiles({ force: true, aggressiveTemp: true })
      : null;

  return NextResponse.json(
    {
      success: true,
      cleaned: true,
      ...(sweepResult ? sweepResult : {}),
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
