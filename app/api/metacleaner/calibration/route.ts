import { NextRequest, NextResponse } from 'next/server';
import {
  loadCalibrationDatabase,
  saveCalibrationDatabase,
  addManualLabel,
  getCalibrationStats,
  type ManualLabelRecord,
} from '@/lib/calibration-db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const action = searchParams.get('action');

    if (action === 'stats') {
      const stats = getCalibrationStats();
      return NextResponse.json({ success: true, stats });
    }

    if (action === 'export') {
      const db = loadCalibrationDatabase();
      return NextResponse.json(db, {
        headers: {
          'Content-Disposition': 'attachment; filename="metacleaner_calibration_export.json"',
        },
      });
    }

    const db = loadCalibrationDatabase();
    return NextResponse.json({ success: true, database: db, stats: getCalibrationStats() });
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error.message || 'Gagal memuat database kalibrasi' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { action } = body;

    if (action === 'label') {
      const labelRecord: ManualLabelRecord = {
        sample_id: body.sample_id,
        attempt_id: body.attempt_id,
        label: body.label,
        notes: body.notes || '',
        platform_test_result: body.platform_test_result || '',
        labeled_at: new Date().toISOString(),
      };
      addManualLabel(labelRecord);
      return NextResponse.json({ success: true, message: 'Label berhasil disimpan' });
    }

    if (action === 'import') {
      const importedDb = body.database;
      if (!importedDb || !Array.isArray(importedDb.samples)) {
        return NextResponse.json({ success: false, error: 'Format database JSON tidak valid' }, { status: 400 });
      }
      saveCalibrationDatabase(importedDb);
      return NextResponse.json({ success: true, message: 'Database kalibrasi berhasil diimpor' });
    }

    if (action === 'delete') {
      const { sample_id } = body;
      const db = loadCalibrationDatabase();
      db.samples = db.samples.filter((s) => s.id !== sample_id);
      db.input_profiles = db.input_profiles.filter((p) => p.sample_id !== sample_id);
      db.cleaning_attempts = db.cleaning_attempts.filter((a) => a.sample_id !== sample_id);
      db.manual_labels = db.manual_labels.filter((l) => l.sample_id !== sample_id);
      saveCalibrationDatabase(db);
      return NextResponse.json({ success: true, message: 'Sampel berhasil dihapus' });
    }

    return NextResponse.json({ success: false, error: 'Aksi tidak dikenal' }, { status: 400 });
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error.message || 'Gagal memproses permintaan kalibrasi' }, { status: 500 });
  }
}
