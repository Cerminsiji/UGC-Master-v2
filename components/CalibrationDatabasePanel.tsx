'use client';

import React, { useState, useEffect, useRef } from 'react';
import {
  Activity,
  CheckCircle2,
  Database,
  Download,
  Filter,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  AlertTriangle,
  Award,
  Layers,
} from 'lucide-react';

export default function CalibrationDatabasePanel() {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filterSource, setFilterSource] = useState('all');
  const [filterStatus, setFilterStatus] = useState('all');
  const [selectedSample, setSelectedSample] = useState<any | null>(null);
  const [activeTab, setActiveTab] = useState<'samples' | 'stats' | 'import_export'>('samples');
  const [noteInput, setNoteInput] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const fetchDatabase = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/metacleaner/calibration');
      const json = await res.json();
      if (json.success) {
        setData({ ...(json.database || {}), stats: json.stats });
      } else {
        setError(json.error || 'Gagal memuat database');
      }
    } catch (err: any) {
      setError(err.message || 'Terjadi kesalahan jaringan');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchDatabase();
  }, []);

  const handleLabel = async (sampleId: string, attemptId: string, label: string) => {
    setFeedback(null);
    try {
      const res = await fetch('/api/metacleaner/calibration', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'label',
          sample_id: sampleId,
          attempt_id: attemptId,
          label,
          notes: noteInput,
        }),
      });
      const json = await res.json();
      if (json.success) {
        setNoteInput('');
        setFeedback({ type: 'success', text: json.message || 'Label berhasil disimpan.' });
        fetchDatabase();
      } else {
        setFeedback({ type: 'error', text: json.error || 'Gagal menyimpan label.' });
      }
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Terjadi kesalahan jaringan.' });
    }
  };

  const handleDelete = async (sampleId: string) => {
    setFeedback(null);
    try {
      const res = await fetch('/api/metacleaner/calibration', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete', sample_id: sampleId }),
      });
      const json = await res.json();
      if (json.success) {
        setConfirmDeleteId(null);
        if (selectedSample?.id === sampleId) setSelectedSample(null);
        setFeedback({ type: 'success', text: 'Sampel kalibrasi dihapus.' });
        fetchDatabase();
      } else {
        setFeedback({ type: 'error', text: json.error || 'Gagal menghapus sampel.' });
      }
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Terjadi kesalahan jaringan.' });
    }
  };

  const handleExport = () => {
    const link = document.createElement('a');
    link.href = '/api/metacleaner/calibration?action=export';
    link.download = 'metacleaner_calibration_export.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setFeedback(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await fetch('/api/metacleaner/calibration', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'import', database: parsed }),
      });
      const json = await res.json();
      if (json.success) {
        setFeedback({ type: 'success', text: json.message || 'Database kalibrasi berhasil diimpor!' });
        fetchDatabase();
      } else {
        setFeedback({ type: 'error', text: json.error || 'Gagal mengimpor database.' });
      }
    } catch (err: any) {
      setFeedback({ type: 'error', text: `File JSON tidak valid: ${err.message}` });
    }
  };

  if (loading && !data) {
    return (
      <div className="flex h-64 items-center justify-center text-slate-400">
        <RefreshCw className="mr-2 h-5 w-5 animate-spin" /> Memuat Database Kalibrasi...
      </div>
    );
  }

  const samples = data?.samples || [];
  const profiles = data?.input_profiles || [];
  const attempts = data?.cleaning_attempts || [];
  const measurements = data?.output_measurements || [];
  const labels = data?.manual_labels || [];

  const filteredSamples = samples.filter((s: any) => {
    if (filterSource !== 'all' && s.source_type !== filterSource) return false;
    if (filterStatus !== 'all' && s.status !== filterStatus) return false;
    return true;
  });

  const stats = {
    total: samples.length,
    success: labels.filter((l: any) => l.label === 'berhasil').length,
    labeled: labels.length,
    successRate: labels.length > 0 ? ((labels.filter((l: any) => l.label === 'berhasil').length / labels.length) * 100).toFixed(1) : '0.0',
  };

  return (
    <div className="mx-auto max-w-7xl space-y-6 p-6">
      {(error || feedback) && (
        <div
          className={`flex items-center justify-between rounded-xl border px-4 py-3 text-sm ${
            error || feedback?.type === 'error'
              ? 'border-rose-500/40 bg-rose-950/50 text-rose-200'
              : 'border-emerald-500/40 bg-emerald-950/50 text-emerald-200'
          }`}
        >
          <span>{error || feedback?.text}</span>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setFeedback(null);
            }}
            className="ml-4 text-xs underline opacity-80 hover:opacity-100"
          >
            Tutup
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-800 bg-slate-900/80 p-6 shadow-xl backdrop-blur-md">
        <div>
          <h1 className="flex items-center text-2xl font-bold tracking-tight text-white">
            <Database className="mr-3 h-7 w-7 text-indigo-400" /> Database Kalibrasi MetaCleaner
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Pusat data tertutup (Closed-Loop) untuk pembelajaran parameter pembersihan video organik berbasis bukti empiris.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={fetchDatabase}
            className="flex items-center rounded-lg bg-slate-800 px-4 py-2 text-sm font-medium text-slate-200 transition hover:bg-slate-700"
          >
            <RefreshCw className="mr-2 h-4 w-4" /> Segarkan
          </button>
          <button
            onClick={handleExport}
            className="flex items-center rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-indigo-500"
          >
            <Download className="mr-2 h-4 w-4" /> Ekspor JSON
          </button>
          <button
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-emerald-500"
          >
            <Upload className="mr-2 h-4 w-4" /> Impor JSON
          </button>
          <input ref={fileInputRef} type="file" accept=".json" className="hidden" onChange={handleImport} />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 shadow">
          <div className="text-sm font-medium text-slate-400">Total Sampel Job</div>
          <div className="mt-2 text-3xl font-bold text-white">{stats.total}</div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 shadow">
          <div className="text-sm font-medium text-slate-400">Total Berlabel</div>
          <div className="mt-2 text-3xl font-bold text-indigo-400">{stats.labeled}</div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 shadow">
          <div className="text-sm font-medium text-slate-400">Label Berhasil</div>
          <div className="mt-2 text-3xl font-bold text-emerald-400">{stats.success}</div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 shadow">
          <div className="text-sm font-medium text-slate-400">Tingkat Keberhasilan</div>
          <div className="mt-2 text-3xl font-bold text-amber-400">{stats.successRate}%</div>
        </div>
      </div>

      <div className="flex space-x-2 border-b border-slate-800">
        <button
          onClick={() => setActiveTab('samples')}
          className={`border-b-2 px-4 py-2.5 text-sm font-medium transition ${
            activeTab === 'samples'
              ? 'border-indigo-500 text-indigo-400'
              : 'border-transparent text-slate-400 hover:text-slate-200'
          }`}
        >
          Daftar Sampel & Attempt
        </button>
        <button
          onClick={() => setActiveTab('stats')}
          className={`border-b-2 px-4 py-2.5 text-sm font-medium transition ${
            activeTab === 'stats'
              ? 'border-indigo-500 text-indigo-400'
              : 'border-transparent text-slate-400 hover:text-slate-200'
          }`}
        >
          Statistik & Archetype
        </button>
      </div>

      {activeTab === 'samples' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-4 rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="flex items-center gap-2">
              <Filter className="h-4 w-4 text-slate-400" />
              <span className="text-sm text-slate-300">Filter Sumber:</span>
              <select
                value={filterSource}
                onChange={(e) => setFilterSource(e.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm text-white"
              >
                <option value="all">Semua Sumber</option>
                <option value="google_flow">Google Flow</option>
                <option value="veo">Veo</option>
                <option value="kling">Kling</option>
                <option value="runway">Runway</option>
                <option value="kamera">Kamera Asli</option>
                <option value="screen_record">Screen Record</option>
              </select>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-sm text-slate-300">Status:</span>
              <select
                value={filterStatus}
                onChange={(e) => setFilterStatus(e.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm text-white"
              >
                <option value="all">Semua Status</option>
                <option value="pending_label">Pending Label</option>
                <option value="success">Success</option>
                <option value="residual_pattern">Residual Pattern</option>
                <option value="quality_damaged">Quality Damaged</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
            <div className="space-y-3 lg:col-span-1">
              <h3 className="text-sm font-semibold text-slate-300">Daftar Sampel ({filteredSamples.length})</h3>
              <div className="max-h-[600px] space-y-2 overflow-y-auto pr-2">
                {filteredSamples.length === 0 ? (
                  <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-8 text-center text-sm text-slate-500">
                    Belum ada data sampel kalibrasi. Lakukan proses cleaning video untuk mulai merekam data.
                  </div>
                ) : (
                  filteredSamples.map((s: any) => {
                    const sampleLabel = labels.find((l: any) => l.sample_id === s.id);
                    return (
                      <div
                        key={s.id}
                        onClick={() => setSelectedSample(s)}
                        className={`cursor-pointer rounded-xl border p-4 transition ${
                          selectedSample?.id === s.id
                            ? 'border-indigo-500 bg-indigo-950/30'
                            : 'border-slate-800 bg-slate-900/50 hover:border-slate-700'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-mono text-indigo-300">{s.id.slice(0, 8)}...</span>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                              s.status === 'success'
                                ? 'bg-emerald-950 text-emerald-300 border border-emerald-800'
                                : s.status === 'pending_label'
                                ? 'bg-amber-950 text-amber-300 border border-amber-800'
                                : 'bg-rose-950 text-rose-300 border border-rose-800'
                            }`}
                          >
                            {sampleLabel ? sampleLabel.label : s.status}
                          </span>
                        </div>
                        <div className="mt-2 text-sm font-medium text-white">
                          {s.width}x{s.height} • {s.fps}fps • {s.source_type}
                        </div>
                        <div className="mt-1 text-xs text-slate-400">
                          Archetype: <span className="text-slate-200">{s.archetype}</span> | Mode: <span className="text-slate-200">{s.mode}</span>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-6 lg:col-span-2">
              {selectedSample ? (
                <div className="space-y-6">
                  <div className="flex items-center justify-between border-b border-slate-800 pb-4">
                    <div>
                      <h2 className="text-lg font-bold text-white">Detail Sampel: {selectedSample.id}</h2>
                      <p className="text-xs text-slate-400">Dibuat pada: {new Date(selectedSample.created_at).toLocaleString()}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      {confirmDeleteId === selectedSample.id ? (
                        <>
                          <button
                            type="button"
                            onClick={() => handleDelete(selectedSample.id)}
                            className="flex items-center rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500"
                          >
                            Konfirmasi Hapus
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-700"
                          >
                            Batal
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(selectedSample.id)}
                          className="flex items-center rounded-lg border border-rose-800 bg-rose-950/50 px-3 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-900"
                        >
                          <Trash2 className="mr-1.5 h-3.5 w-3.5" /> Hapus Sampel
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-4 text-sm">
                    <div className="rounded-lg border border-slate-800 bg-slate-950/40 p-3">
                      <div className="text-xs text-slate-400">Sumber & Format</div>
                      <div className="mt-1 font-medium text-white">{selectedSample.source_type} ({selectedSample.codec})</div>
                    </div>
                    <div className="rounded-lg border border-slate-800 bg-slate-950/40 p-3">
                      <div className="text-xs text-slate-400">Resolusi & Durasi</div>
                      <div className="mt-1 font-medium text-white">{selectedSample.width}x{selectedSample.height} @ {selectedSample.fps}fps ({selectedSample.duration_sec?.toFixed(1)}s)</div>
                    </div>
                  </div>

                  {(() => {
                    const sampleAttempts = attempts.filter((a: any) => a.sample_id === selectedSample.id);
                    const sampleProfile = profiles.find((p: any) => p.sample_id === selectedSample.id);
                    const sampleMeasurement = measurements.find((m: any) => sampleAttempts.some((a: any) => a.id === m.attempt_id));
                    const currentLabel = labels.find((l: any) => l.sample_id === selectedSample.id);

                    return (
                      <div className="space-y-4">
                        {sampleProfile && (
                          <div className="rounded-lg border border-slate-800 bg-slate-950/40 p-4">
                            <h4 className="text-xs font-semibold uppercase tracking-wider text-indigo-400">Input Profile Metrics</h4>
                            <div className="mt-2 grid grid-cols-3 gap-3 text-xs text-slate-300">
                              <div>Luma Mean: <span className="text-white">{sampleProfile.luma_mean?.toFixed(1)}</span></div>
                              <div>Entropy: <span className="text-white">{sampleProfile.entropy?.toFixed(3)}</span></div>
                              <div>Motion Score: <span className="text-white">{sampleProfile.motion_score?.toFixed(2)}</span></div>
                              <div>Noise Score: <span className="text-white">{sampleProfile.noise_score?.toFixed(2)}</span></div>
                              <div>Audio Class: <span className="text-white">{sampleProfile.audio_class}</span></div>
                              <div>Noise Floor: <span className="text-white">{sampleProfile.noise_floor?.toFixed(1)} dB</span></div>
                            </div>
                          </div>
                        )}

                        {sampleAttempts.length > 0 && (
                          <div className="rounded-lg border border-slate-800 bg-slate-950/40 p-4">
                            <h4 className="text-xs font-semibold uppercase tracking-wider text-indigo-400">Cleaning Attempt Parameters</h4>
                            <div className="mt-2 grid grid-cols-2 gap-3 text-xs text-slate-300">
                              <div>CRF: <span className="text-white">{sampleAttempts[0].crf}</span></div>
                              <div>Preset: <span className="text-white">{sampleAttempts[0].encoder_preset}</span></div>
                              <div>Warp Strength: <span className="text-white">{sampleAttempts[0].warp_strength}</span></div>
                              <div>CAS Strength: <span className="text-white">{sampleAttempts[0].cas_strength}</span></div>
                              <div>Grain Post: <span className="text-white">{sampleAttempts[0].grain_post}</span></div>
                              <div>Psy-RD: <span className="text-white">{sampleAttempts[0].psy_rd}</span></div>
                            </div>
                          </div>
                        )}

                        {sampleMeasurement && (
                          <div className="rounded-lg border border-slate-800 bg-slate-950/40 p-4">
                            <h4 className="text-xs font-semibold uppercase tracking-wider text-indigo-400">Output Measurements & Validation</h4>
                            <div className="mt-2 grid grid-cols-3 gap-3 text-xs text-slate-300">
                              <div>Validation: <span className="text-emerald-400 font-semibold">{sampleMeasurement.validation_status}</span></div>
                              <div>Residual Reduction: <span className="text-white">{sampleMeasurement.residual_pattern_reduction_percent}%</span></div>
                              <div>Audio Present: <span className="text-white">{sampleMeasurement.audio_present ? 'Ya' : 'Tidak'}</span></div>
                            </div>
                          </div>
                        )}

                        <div className="rounded-lg border border-slate-800 bg-slate-950/40 p-4 space-y-3">
                          <h4 className="text-xs font-semibold uppercase tracking-wider text-indigo-400">Beri Label Manual / Hasil Uji</h4>
                          {currentLabel && (
                            <div className="text-xs text-emerald-400">
                              Label aktif saat ini: <strong>{currentLabel.label}</strong> ({new Date(currentLabel.labeled_at).toLocaleString()})
                            </div>
                          )}
                          <input
                            type="text"
                            placeholder="Catatan pengguna / platform test result..."
                            value={noteInput}
                            onChange={(e) => setNoteInput(e.target.value)}
                            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
                          />
                          <div className="flex flex-wrap gap-2 pt-1">
                            {[
                              { key: 'berhasil', label: 'Berhasil', color: 'bg-emerald-600 hover:bg-emerald-500' },
                              { key: 'pola_masih_ada', label: 'Pola Masih Ada', color: 'bg-amber-600 hover:bg-amber-500' },
                              { key: 'kurang_kuat', label: 'Kurang Kuat', color: 'bg-blue-600 hover:bg-blue-500' },
                              { key: 'terlalu_agresif', label: 'Terlalu Agresif', color: 'bg-purple-600 hover:bg-purple-500' },
                              { key: 'teks_rusak', label: 'Teks Rusak', color: 'bg-rose-600 hover:bg-rose-500' },
                              { key: 'audio_rusak', label: 'Audio Rusak', color: 'bg-orange-600 hover:bg-orange-500' },
                              { key: 'kualitas_turun', label: 'Kualitas Turun', color: 'bg-red-600 hover:bg-red-500' },
                            ].map((btn) => (
                              <button
                                key={btn.key}
                                onClick={() => handleLabel(selectedSample.id, sampleAttempts[0]?.id || '1', btn.key)}
                                className={`rounded-lg px-3 py-1.5 text-xs font-medium text-white transition ${btn.color}`}
                              >
                                {btn.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              ) : (
                <div className="flex h-96 flex-col items-center justify-center text-center text-slate-500">
                  <Database className="mb-3 h-12 w-12 text-slate-600" />
                  <p>Pilih salah satu sampel di sebelah kiri untuk melihat profil input, parameter attempt, dan memberikan label pengujian.</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'stats' && (
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-6">
            <h3 className="text-base font-bold text-white mb-4">Statistik Archetype Video</h3>
            <div className="space-y-3">
              {data?.stats?.archetypeStats &&
                Object.entries(data.stats.archetypeStats).map(([arch, info]: [string, any]) => (
                  <div key={arch} className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/40 p-3">
                    <span className="text-sm font-medium text-white">{arch}</span>
                    <span className="text-xs text-slate-400">Total Sampel: <strong className="text-white">{info.total}</strong></span>
                  </div>
                ))}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-6">
            <h3 className="text-base font-bold text-white mb-4">Informasi Pembelajaran Closed-Loop</h3>
            <p className="text-sm text-slate-300 leading-relaxed">
              Sistem kalibrasi MetaCleaner mencocokkan profil input baru dengan sampel perpustakaan historis menggunakan metrik kemiripan multi-dimensi (sumber, resolusi, motion, luma, dan pola sisa). Keputusan parameter ditarik secara empiris dari attempt berlabel <span className="text-emerald-400 font-semibold">Berhasil</span>, memastikan parameter beradaptasi langsung berdasarkan hasil nyata di lapangan.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
