import { NextRequest, NextResponse } from 'next/server';
import {
  CAMERA_PROFILE_IDS,
  getLearningSummary,
  resetTuningState,
} from '@/lib/metacleaner-learning';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function isAllowedSameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get('origin');
  if (!origin) return true;
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host');
  if (!host) return false;
  try {
    const parsed = new URL(origin);
    return parsed.host === host;
  } catch {
    return false;
  }
}

export async function GET() {
  try {
    const summary = await getLearningSummary();
    return NextResponse.json(
      { success: true, learning: summary },
      {
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
      }
    );
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : 'Gagal membaca catatan auto-tuning.';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!isAllowedSameOrigin(req)) {
    return NextResponse.json(
      { success: false, error: 'Permintaan lintas origin ditolak.' },
      { status: 403 }
    );
  }

  try {
    const body = (await req.json().catch(() => ({}))) as {
      action?: string;
      cameraProfile?: string;
    };
    const action = body?.action;

    if (action === 'reset_all') {
      const summary = await resetTuningState('all');
      return NextResponse.json(
        { success: true, learning: summary },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    if (action === 'reset_profile') {
      const rawCam = String(body?.cameraProfile || '').toLowerCase().trim();
      if (!(CAMERA_PROFILE_IDS as readonly string[]).includes(rawCam)) {
        return NextResponse.json(
          { success: false, error: 'Profil kamera tidak valid.' },
          { status: 400 }
        );
      }
      const summary = await resetTuningState('profile', rawCam);
      return NextResponse.json(
        { success: true, learning: summary },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    return NextResponse.json(
      { success: false, error: 'Aksi tidak dikenal.' },
      { status: 400 }
    );
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : 'Gagal memperbarui catatan auto-tuning.';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
