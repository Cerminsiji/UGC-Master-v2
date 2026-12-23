# 🎬 UGC Master — Creator Studio & MetaCleaner Pro

[![Next.js](https://img.shields.io/badge/Next.js-15-black?logo=next.js)](https://nextjs.org/)
[![React](https://img.shields.io/badge/React-19-149eca?logo=react)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178c6?logo=typescript)](https://www.typescriptlang.org/)
[![Python](https://img.shields.io/badge/Python-3.8%2B-3776ab?logo=python)](https://www.python.org/)
[![C99](https://img.shields.io/badge/Native-C99%20Humanizers-00599c?logo=c)](scripts/native/)
[![FFmpeg](https://img.shields.io/badge/FFmpeg-AIO%20Pipeline-007808?logo=ffmpeg)](https://ffmpeg.org/)
[![Docker](https://img.shields.io/badge/Docker-GHCR%20CI%2FCD-2496ed?logo=docker)](.github/workflows/docker-build.yml)

Platform produksi konten **UGC (*User Generated Content*)** berbasis AI sekaligus **Engine Sanitasi, Self-Healing & Audit Forensik Video (MetaCleaner Pro)** untuk menyusun storyboard referensi produk, koreografi TikTok Dance, *motion control*, hingga membersihkan jejak metadata SEI, C2PA, dan anomali visual/audio pada video AI.

---

## 📑 Daftar Isi

- [Pembaruan Terbaru (Changelog)](#-pembaruan-terbaru-changelog)
- [Fitur Utama](#-fitur-utama)
- [Arsitektur & Tech Stack](#-arsitektur--tech-stack)
- [Endpoint API](#-endpoint-api)
- [Struktur Proyek](#-struktur-proyek)
- [Prasyarat Sistem](#-prasyarat-sistem)
- [Menjalankan Secara Lokal](#-menjalankan-secara-lokal)
- [Konfigurasi Environment Variables](#-konfigurasi-environment-variables)
- [Deployment](#-deployment)
  - [Docker & Docker Compose](#1-docker--docker-compose)
  - [VPS / VDS (Ubuntu + PM2 + Nginx)](#2-vps--vds-ubuntu--pm2--nginx)
  - [Google Cloud Run](#3-google-cloud-run)
  - [GitHub Actions CI/CD (GHCR)](#4-github-actions-cicd-ghcr)
- [Pemeliharaan & Auto-Clean Server](#-pemeliharaan--auto-clean-server)
- [Troubleshooting](#-troubleshooting)

---

## 🆕 Pembaruan Terbaru (Changelog)

### Engine MetaCleaner Pro & Native Pipeline
- **Engine 3-Lapis Self-Healing & Auto-Tuning (`metacleaner-policy-v2.1`)**: Menjalankan siklus verifikasi ulang otomatis terhadap pemicu visual, audio, dan container serta menyimpan penyesuaian parameter per profil melalui `MetaCleanerLearningPanel` dan `SelfHealCycleIndicator` (`/api/meta-cleaner/learning`).
- **4 Profil Kamera OEM Berbeda**: Mendukung profil **`samsung`**, **`apple`**, **`xiaomi`**, dan **`neutral`** dengan karakter handler, brand MP4, `videoTimescale`, `bframes`, `refs`, serta kurva warna/grain yang dibedakan melalui `data/metacleaner-policy.json`.
- **Native C99 Humanizers**: Penambahan `scripts/native/frame_humanizer.c` dan `scripts/native/voice_humanizer.c` (dikompilasi via `scripts/build-native.sh`) untuk pemrosesan frame/cadence dan humanisasi vokal berkecepatan tinggi, lengkap dengan engine Python 3 (`scripts/ffmpeg_cleaner.py`) serta fallback Node.js FFmpeg.
- **Optimasi Performa Encode & Probe CPU**:
  - Penyesuaian parameter `libx264` di jalur Node maupun Python ke **`veryfast` (`me=hex`, `subme=5`, `b-adapt=1`, `rc-lookahead=15`, `weightp=1`, `trellis=0`)** sambil tetap mempertahankan parameter anti-AI (`ref`, `bframes`, `b-pyramid=normal`, `psy-rd`, `aq-mode=3`, `aq-strength`, `deblock=-1,-1`, `no-dct-decimate=1`, `no-fast-pskip=1`, `keyint`, `min-keyint`).
  - **Audit Video & Audio Berurutan (1 Thread)**: 4 tahap probe video di `lib/video-probe.ts` dan audit forensik dijalankan berurutan dengan `-threads 1` / `-filter_threads 1` agar tidak lagi memicu perebutan 4 proses dekode paralel.
  - **Target Thread Encoder/Filter 2 vCPU**: `CLOUD_ENC_THREADS` dan `CLOUD_FILTER_THREADS` menargetkan minimal **2 thread** (otomatis menyesuaikan hingga 4 sesuai kapasitas cgroup container), decoder pada streaming pipe 3-tahap dibatasi ke **1 thread**, dan seluruh `-threads 0` liar diganti dengan batas thread aman.
- **Perbaikan Glitch Visual & Stutter pada Native `frame_humanizer` (`scripts/native/frame_humanizer.c`)**:
  - **Validasi Reliabilitas Vektor Gerak (`estimate_mv`)**: Menambahkan baseline *zero-motion* resolusi penuh (`f_zero_sad`) dan penanda blok tidak reliabel (`mv_bad`, `avg_err > 18.0`) agar vektor gerak ambigu tidak menarik piksel dari area jauh dan memicu *tearing* blok.
  - **Blending Luma & Chroma Halus**: Mengganti batas potong biner chroma (`cdiff <= 14.0`) menjadi interpolasi kontinu yang selaras dengan reliabilitas luma (`w_diff * w_rel` dan `wc_diff * wc_rel`) dengan fallback ke frame terdekat tanpa *warp* blok untuk menghilangkan bercak warna.
  - **Guard `same_cadence` & Scene-Cut**: Video yang sudah mendekati frame rate target (`|in_fps - out_fps| <= 0.85`) langsung memancarkan frame *direct* tajam tanpa morphing MCFI meski ada pergeseran tempo `speedPts` kecil; rentang *alpha* langsung diperlebar (`<= 0.12 || >= 0.88`) dan ambang gerak cepat/pergantian adegan diturunkan (`dmean > 18.0 || dp90 > 42.0`).
  - **Cegah Drop Duplikat Palsu (`has_local_motion`)**: Mencegah objek kecil bergerak pada latar statis (seperti wajah, mulut, atau tangan) salah terbuang sebagai frame duplikat, sembari tetap membuang frame statis duplikat asli.
  - **Verifikasi & Kompilasi Ulang (`scripts/bin/frame_humanizer`)**: Dikompilasi ulang bersih (`0` warning/error, `chmod 755`). Pada uji sintetis, video 30 fps dengan drift `speedPts` (`warp` & `grain` aktif) meningkat dari `~27.86 dB` (min `24.91 dB`) menjadi **`39.89 dB`** (min `34.70 dB`), `24→30 fps` `testsrc2` meningkat ke rata-rata **`29.39 dB`** (min `26.78 dB`, sebelumnya `23.46 dB`), objek kontras tinggi bergerak `24→30 fps` mencapai **`37.40 dB`** (vs `35.83 dB` pada `fps=30` biasa), dan **`0` error decode**.
- **Sinkronisasi Cadence, Guard `preferMcfiDedup` & Self-Heal Audio (`node_fallback`)**:
  - **Pass 0 Cadence Lock**: `effSpeedPts` dikunci ke `1.0` saat sumber sudah berada di `28.5–31.5 fps` pada jalur pipe `frame_humanizer` agar durasi video dan audio tetap `1:1`.
  - **Guard `preferMcfiDedup`**: Perubahan otomatis ke mode deduplikasi MCFI di `lib/metacleaner-learning.ts` hanya diaktifkan jika `pulldown_duplicates` muncul minimal `2` kali atau masih menyisakan residual pasca-render; temuan tunggal ditandai `'monitoring'`.
  - **Self-Heal `audio_stereo_ms` & `audio_hiss`**: Cabang `needsAudio` di `/api/meta-cleaner` kini menerapkan filter pelebaran ruang asimetris (`aecho` untuk mono/terlalu sempit `>= 26.5 dB`), penyeimbangan ulang (`pan=stereo` untuk terlalu lebar/inverted `< 1.2 dB`), dan peredaman desis frekuensi tinggi (`treble`/`lowpass`) yang dapat dikombinasikan.

### Panel Beban Server Real-Time (`ServerResourceBar`)
- **Schema Terstruktur `schemaVersion: 1`** pada `GET /api/meta-cleaner/server-stats` (`Cache-Control: no-store`, validasi same-origin, formatter aman browser di `lib/server-metrics-format.ts`).
- **Metrik Container & Process Tree Terpisah**:
  - **CPU**: perhitungan delta `cgroup v2` / `cgroup v1` / OS ticks (`usedCores`, `% terpakai`, `% host`, `load average`, serta delta `throttling` per job).
  - **RAM**: memisahkan **RAM Container (cgroup)**, **Process Tree (PSS/RSS + jumlah proses)**, dan **RSS Proses Utama** (tidak dijumlahkan karena saling tumpang tindih).
  - **Temp / Disk**: ukuran byte eksak pada `os.tmpdir()` dan direktori job sementara (tanpa mengikuti symlink).
  - **GPU / VGA**: deteksi bersyarat `nvidia-smi` (atau fallback `CPU Mode`).
  - **Konteks & Peak per Job**: melacak puncak CPU, RAM container, process tree, temp, serta delta throttling selama job aktif berlangsung.
- **Label Bersih & Status Koneksi**: Badge **`Live` / `Stale` / `Jeda` / `Tidak tersedia`**, panel lipat **Sumber & Definisi Metrik**, label persentase/kapasitas netral (tanpa kata *kuota*/*limit*), serta unit test parser metrik di `lib/server-metrics.test.ts`.

### Stabilitas Upload, Pemulihan Sesi & Unduh Offline
- **Anti `Rate Exceeded` (HTTP 429)**:
  - `ServerResourceBar` memakai polling 15 detik, jeda refetch saat tab kembali aktif, guard request tunggal, dan *exponential backoff* (30s → 60s → 120s) dengan membaca header `Retry-After`.
  - Upload video MetaCleaner dipecah per **4 MB** dengan jeda **180 ms** antar-chunk, penanganan retry probe sadar-429, serta *backoff* SSE/resync (4s → 8s → 15s → 30s).
- **Perbaikan Pemulihan Sesi Berkelanjutan**: Guard *one-shot restore* agar job lama yang sudah selesai tidak terus memicu probe ulang saat ingin mengunggah video baru, menggunakan `cameraProfileRef`/`upscale1080pRef` terbaru, dan melewati probe `before` pada job yang sudah selesai.
- **Kontrol Render & Tata Letak Tombol 4 Zona**: Penambahan tombol **Mulai Ulang Render**, **Mulai dari Awal**, **Cek Status Server**, dan strip verifikasi hasil inline agar proses tetap terpantau walau koneksi sempat terputus atau layar ponsel mati.
- **Pemulihan Tombol `Simpan Offline` (Desktop & Mobile)**: Tombol unduh salinan offline kembali tampil selama `processedBlob` tersedia (bahkan saat tautan server masih aktif), batas cache memori browser dinaikkan dari 25 MB menjadi **40 MB**, dan otomatis terisi ulang saat pemulihan sesi maupun **Cek Status Server**, lengkap dengan keterangan status ketersediaan offline.
- **Alur Probe-Gated (Cleaning, Unduh & Timer 30 Menit)**: Proses **Bersihkan Video** menunggu probe awal selesai; tautan **Unduh Output** serta hitung mundur auto-clean **30 menit** baru dibuka/dimulai setelah probe verifikasi akhir selesai (menampilkan `Timer menunggu probe selesai...` selama menunggu).
- **Kunci Upload & Parameter Saat Cleaning Aktif**:
  - **Backend (`HTTP 423 Locked`)**: `GET /api/meta-cleaner/upload` mengembalikan `cleaningActive` dan `POST` menolak chunk dari `uploadId` berbeda dengan `423 Locked` (`code: CLEANING_IN_PROGRESS`, `Retry-After: 5`) sebelum buffer dibaca agar proses render tidak terganggu.
  - **Frontend**: Selama proses cleaning atau verifikasi akhir berlangsung, sistem upload (**Ganti Video**, dropzone, **Lanjutkan Upload**), seluruh parameter (**Gaya Kamera**, **Resolusi Video**, **Mode Pembersihan**), dan tombol aksi/ulang (**Mulai dari Awal**, **Mulai Ulang Render**, **Hapus File Server**, **Periksa Input/Output**, **Bersihkan Server**) dikunci dengan indikator **Terkunci**. Tombol **Cek Status Server** tetap aktif agar progres selalu bisa diperiksa.
- **Pemulihan Otomatis `ChunkLoadError`**: Import dinamis `StudioWorkspace` di `app/page.tsx` melakukan 1× retry otomatis (`400 ms`), dan `app/error.tsx` melakukan 1× reload otomatis dengan *cooldown* `15s` saat terjadi error chunk setelah pembaruan build.

### Akses Studio, Deployment & Kebersihan Repo
- **Perbaikan `PasswordGate`**: Layar muat singkat saat pemeriksaan sesi, pembacaan nilai *autofill* browser, tombol akses selalu aktif setelah halaman siap, dan pesan validasi bila sandi kosong.
- **Script `start` Universal**: Fallback otomatis di `package.json` untuk menjalankan `server.js`, `.next/standalone/server.js`, atau `next start -H 0.0.0.0 -p $PORT` dengan dukungan deteksi port proxy Cloud Run.
- **Pembersihan File Final**: Seluruh lampiran `.mp4`, `.txt`, dan `.json` uji coba maupun file `metacleaner-3lapis-acuan-*.json` di `public/assets/aistudio/` dan `/tmp` telah dihapus (logo aplikasi `logo__1__888708fe.png` dan konfigurasi inti `data/metacleaner-policy.json` tetap utuh).

---

## ✨ Fitur Utama

### 1. UGC Creator Studio & Storyboard Generator
- **AI Storyboard Generator & Reference Tracking**: Menyusun storyboard *scene-by-scene* (hook, problem, demo produk, CTA, framing kamera, pencahayaan, dan audio) yang mengikuti referensi visual maupun brief produk.
- **Direct Link Extractor & Auto-Detect Product**: Mengekstrak informasi produk/referensi langsung dari tautan atau deskripsi (`DirectLinkExtractorBar`).
- **TikTok Dance Studio & Motion Control**: Generator koreografi TikTok (`TikTokDanceStudio`) dan analisis video referensi gerak (`MotionControlPanel`).
- **Hook Generator, Scene Enhancer & Continuity Audit**: Variasi *hook* retensi tinggi (`HookGeneratorModal`), penyempurnaan tiap scene (`SceneCard`), serta audit konsistensi antar-scene.
- **Compliance Checker & Creator Utilities**: Deteksi kata/klaim berisiko, *drag-and-drop* urutan scene (`@dnd-kit`), **Teleprompter Mode**, **Script Table View**, **Rate Card Calculator**, **Caption Generator**, ekspor JSON/Print/PDF (`ExportModal`), dan penyimpanan proyek lokal (*LocalStorage* + *IndexedDB*).

### 2. MetaCleaner Pro & Audit Forensik AI
- **Real-Time Deep-Scan Metadata & Pemicu AI**: Progress bar langsung untuk memindai kontainer MP4/MOV, SEI NAL, C2PA/JUMBF, UUID, tag vendor, dan anomali audio-visual sebelum & sesudah pembersihan.
- **CSPRNG Bitstream Scrambler & Zero-SEI Scrubbing**: Mengacak payload tersembunyi (SynthID, SEI NAL Type 6 H.264 / Type 39–40 HEVC) dan atom provenance sebelum re-encoding.
- **Zero-Crop Non-Linear Warp & Humanisasi Visual/Audio**: Peta perpindahan interior tanpa crop tepi, penyesuaian frame rate CFR 30fps bersih, `cas` + *micro-grain* CMOS terkalibrasi, serta normalisasi vokal dan *room air* adaptif.
- **4 Profil Kamera OEM**: Pilihan profil **`samsung`**, **`apple`**, **`xiaomi`**, dan **`neutral`** dengan kebijakan kontinu di `data/metacleaner-policy.json`.
- **Self-Healing 3 Lapis & Unduh Offline**: Verifikasi otomatis pasca-render, tombol **Mulai Ulang Render**, **Mulai dari Awal**, **Cek Status Server**, serta tombol **Simpan Offline** (hingga 40 MB di memori browser) di desktop maupun mobile.
- **Panel Beban Server Real-Time**: Pemantauan CPU, throttling, RAM container/process tree/RSS, temp exact bytes, GPU, dan konteks/peak job langsung dari header aplikasi.

---

## 🛠️ Arsitektur & Tech Stack

| Lapisan | Teknologi |
|---|---|
| **Frontend** | Next.js 15 (App Router), React 19, TypeScript 5.9, Tailwind CSS v4, Lucide Icons, Motion, `@dnd-kit` |
| **Backend & AI** | Next.js API Routes (`Node.js` runtime), `@google/genai` (server-side Gemini API + rotasi multi-key) |
| **Media Pipeline** | Python 3 (`scripts/ffmpeg_cleaner.py`), Native C99 (`frame_humanizer` & `voice_humanizer`), serta Node.js FFmpeg fallback |
| **Binary Tools** | `ffmpeg` & `ffprobe` (mendukung `ffmpeg-static` / `ffprobe-static` maupun binary sistem) |
| **Container Parser** | `mp4box` + custom ISO-BMFF & H.264/HEVC NAL unit parser |
| **Monitoring** | Read-only `cgroup v2/v1` + `/proc` PSS/RSS + `os.tmpdir()` exact sizing (`schemaVersion: 1`) |

---

## 🔌 Endpoint API

| Endpoint | Method | Fungsi |
|---|---|---|
| `/api/generate-storyboard` | `POST` | Generate storyboard UGC utama dari brief & referensi |
| `/api/refine-storyboard` | `POST` | Revisi & penyempurnaan lanjutan storyboard |
| `/api/generate-dance-storyboard` | `POST` | Generate storyboard koreografi TikTok Dance |
| `/api/analyze-motion-video` | `POST` | Analisis video referensi untuk panduan *Motion Control* |
| `/api/auto-detect-product` | `POST` | Ekstraksi & deteksi produk otomatis dari link/input |
| `/api/generate-hooks` | `POST` | Generate variasi *hook* pembuka video |
| `/api/enhance-scene` | `POST` | Sempurnakan narasi & arahan visual per scene |
| `/api/audit-continuity` | `POST` | Audit konsistensi visual dan naratif antar-scene |
| `/api/generate-caption` | `POST` | Generate caption & hashtag media sosial |
| `/api/meta-cleaner/upload` | `GET` / `POST` / `DELETE` | Cek sesi upload & `cleaningActive`, unggah chunk 4 MB (`423 Locked` saat cleaning aktif), atau hapus file sementara |
| `/api/meta-cleaner` | `POST` | Jalankan pipeline pembersihan, humanisasi & self-healing video |
| `/api/meta-cleaner/progress` | `GET` / `POST` | Pantau progres encoding/SSE & status pemulihan job secara real-time |
| `/api/meta-cleaner/probe` | `POST` | Audit forensik bitstream, SEI, container, & visual/audio (berurutan 1 thread) |
| `/api/meta-cleaner/download` | `GET` / `DELETE` | Unduh video bersih (inline/attachment) & sweep file *dormant* di `/tmp` |
| `/api/meta-cleaner/learning` | `GET` / `POST` | Baca/perbarui histori auto-tuning & evaluasi kebijakan 3-lapis |
| `/api/meta-cleaner/server-stats` | `GET` | Metrik real-time CPU, RAM, temp, GPU & peak job (`schemaVersion: 1`) |
| `/api/health` | `GET` | Health check server (`200 OK`) |

---

## 📁 Struktur Proyek

```text
├── app/
│   ├── api/                        # Seluruh endpoint AI, MetaCleaner Pro & Server Stats
│   ├── globals.css
│   ├── layout.tsx
│   └── page.tsx
├── components/
│   ├── MetaCleanerPro.tsx          # Workspace utama sanitasi, upload chunk, offline cache & kontrol 4 zona
│   ├── MetaCleanerLearningPanel.tsx# Panel status auto-tuning & ekspor acuan kebijakan
│   ├── SelfHealCycleIndicator.tsx  # Indikator siklus self-healing 3 lapis
│   ├── ServerResourceBar.tsx       # Panel beban server real-time (Live/Stale/Jeda + 429 backoff)
│   ├── PasswordGate.tsx            # Gerbang akses studio dengan dukungan autofill
│   └── ...                         # StudioWorkspace, SceneCard, TikTokDanceStudio, ExportModal, dll.
├── data/
│   └── metacleaner-policy.json     # Kebijakan kalibrasi & 4 profil kamera OEM (v2.1)
├── lib/
│   ├── decision-engine.ts          # Engine keputusan adaptif profil kamera & parameter
│   ├── metacleaner-learning.ts     # Persistensi delta auto-tuning per profil
│   ├── video-probe.ts              # Audit forensik berurutan (1 thread) & parser BMFF/SEI
│   ├── bitstream-scrambler.ts      # CSPRNG bitstream watermark scrambler
│   ├── meta-cleaner-progress.ts    # Tracker progres atomik & auto-clean TTL
│   ├── server-metrics.ts           # Collector cgroup v2/v1, /proc PSS/RSS & JobPeakTracker
│   ├── server-metrics-format.ts    # Tipe & formatter browser-safe (schemaVersion: 1)
│   ├── server-metrics.test.ts      # Unit test parser & kalkulator metrik server
│   └── ...                         # Gemini client/key-pool, link extractor, helpers
├── scripts/
│   ├── native/
│   │   ├── frame_humanizer.c       # Humanizer video C99 (MCFI validasi MV, cadence guard, warp, grain)
│   │   └── voice_humanizer.c       # Humanizer audio C99 (LSF/formant & room air)
│   ├── bin/                        # Binary native hasil kompilasi (frame_humanizer & voice_humanizer)
│   ├── build-native.sh             # Script kompilasi binary C99 ke scripts/bin/
│   ├── ffmpeg_cleaner.py           # Pipeline utama Python 3 + FFmpeg
│   ├── decision_engine.py          # Engine keputusan Python
│   ├── frame_humanizer.py          # Wrapper/fallback frame humanizer Python
│   ├── voice_humanizer.py          # Wrapper/fallback voice humanizer Python
│   └── prepare-standalone.js       # Post-build helper untuk Next.js standalone output
├── utils/                          # Compliance checker & storage helpers (LocalStorage/IndexedDB)
├── .github/workflows/
│   └── docker-build.yml            # GitHub Actions CI/CD build & push ke GHCR
├── Dockerfile                      # Multi-stage Docker (Node + Python 3 + FFmpeg)
├── docker-compose.yml              # Konfigurasi compose siap produksi
├── server.js                       # Server entry point production
└── .env.example                    # Template environment variables
```

---

## 💻 Prasyarat Sistem

- **OS**: Linux (Ubuntu 20.04/22.04/24.04 LTS direkomendasikan), macOS, atau Windows (WSL2)
- **Node.js**: v20.x LTS atau lebih baru
- **Python**: v3.8+ (untuk menjalankan `scripts/ffmpeg_cleaner.py`)
- **GCC / CC (Opsional namun direkomendasikan)**: untuk mengompilasi native binary C99 (`frame_humanizer` & `voice_humanizer`)
- **FFmpeg & FFprobe**: v5.x / v6.x / v7.x
- **Resource Disarankan**: Minimal **2 vCPU** dan **4 GB RAM** (penting untuk mencegah CPU throttling saat encoding 1080p)

---

## 🚀 Menjalankan Secara Lokal

1. **Clone repositori**
   ```bash
   git clone https://github.com/USERNAME/REPO_NAME.git
   cd REPO_NAME
   ```

2. **Install dependensi**
   ```bash
   npm install
   ```

3. **Kompilasi binary native C99 (opsional di Linux/macOS dengan `gcc`)**
   ```bash
   bash scripts/build-native.sh
   ```

4. **Siapkan environment variables**
   ```bash
   cp .env.example .env.local
   ```
   Isi `GEMINI_API_KEY` dan `APP_URL` di `.env.local`:
   ```env
   GEMINI_API_KEY="AIzaSy..."
   APP_URL="http://localhost:3000"
   ```

5. **Jalankan server development**
   ```bash
   npm run dev
   ```
   Akses aplikasi di `http://localhost:3000`.

6. **Lint, unit test metrik server & build production**
   ```bash
   npm run lint
   npx tsc lib/server-metrics.ts lib/server-metrics-format.ts lib/server-metrics.test.ts --module commonjs --target es2022 --moduleResolution node --esModuleInterop --outDir /tmp/mc-metrics-test && node --test /tmp/mc-metrics-test/server-metrics.test.js && rm -rf /tmp/mc-metrics-test
   npm run build
   npm run start
   ```

---

## 🔐 Konfigurasi Environment Variables

| Variabel | Wajib | Keterangan |
|---|---|---|
| `GEMINI_API_KEY` | Ya | API Key utama Google Gemini (hanya diakses di server-side API Routes). |
| `GEMINI_API_KEYS` | Tidak | Daftar API key tambahan dipisahkan koma (atau `GEMINI_API_KEY_2`, `GEMINI_API_KEY_3`, dst.) untuk rotasi otomatis saat terkena limit `429`. |
| `APP_URL` | Ya | URL publik aplikasi (contoh: `http://localhost:3000` atau domain produksi). |
| `PORT` | Tidak | Port HTTP server (default: `3000`). |
| `HOSTNAME` | Tidak | Host binding (default: `0.0.0.0`). |
| `FFMPEG_BIN` | Tidak | Path manual ke binary `ffmpeg` jika ingin override binary bawaan. |
| `FFPROBE_BIN` | Tidak | Path manual ke binary `ffprobe` jika ingin override binary bawaan. |

> ⚠️ **Keamanan**: Jangan pernah memberi prefiks `NEXT_PUBLIC_` pada `GEMINI_API_KEY` dan pastikan file `.env` / `.env.local` tidak ikut ter-commit ke GitHub.

---

## 🌐 Deployment

### 1. Docker & Docker Compose

```bash
cp .env.example .env
# Edit .env lalu isi GEMINI_API_KEY & APP_URL

docker compose up -d --build
docker compose logs -f
```

### 2. VPS / VDS (Ubuntu + PM2 + Nginx)

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y curl git build-essential python3 ffmpeg nginx
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs
sudo npm install -g pm2

npm install
bash scripts/build-native.sh
npm run build
pm2 start server.js --name "ugc-master"
pm2 save
```

Pastikan blok Nginx mengizinkan ukuran upload video besar dan timeout encoding panjang:

```nginx
server {
    listen 80;
    server_name domain-anda.com;

    client_max_body_size 500M;
    client_body_timeout 300s;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_read_timeout 600s;
        proxy_send_timeout 600s;
    }
}
```

### 3. Google Cloud Run

```bash
gcloud builds submit --tag gcr.io/PROJECT_ID/ugc-master:latest
gcloud run deploy ugc-master \
  --image gcr.io/PROJECT_ID/ugc-master:latest \
  --platform managed \
  --region asia-southeast1 \
  --allow-unauthenticated \
  --memory 4Gi \
  --cpu 2 \
  --timeout 600 \
  --set-env-vars GEMINI_API_KEY="AIzaSy...",APP_URL="https://URL_CLOUD_RUN_ANDA"
```

> **Catatan CPU & RAM**: Batas CPU dan RAM diatur oleh container hosting (bukan dari kode aplikasi). Jika panel beban server menampilkan kapasitas `~1 vCPU` dan terjadi *CPU throttling* tinggi saat merender video, naikkan alokasi di **Cloud Run → Edit & deploy new revision → Container → CPU (`2 vCPU` atau lebih) & Memory (`4 GiB` atau lebih)**.

### 4. GitHub Actions CI/CD (GHCR)

File `.github/workflows/docker-build.yml` otomatis membangun Docker image (`linux/amd64`) dan melakukan push ke `ghcr.io/<username>/<repo>` saat ada *push* ke branch `main`/`master` atau tag semver (`v*.*.*`).

---

## 🧹 Pemeliharaan & Auto-Clean Server

- **Auto-Clean TTL (30 Menit)**: Video input/output sementara di `os.tmpdir()` dihapus otomatis setelah TTL berakhir. Gunakan tombol **Simpan Offline** sebelum 30 menit berakhir (atau otomatis tersimpan di memori browser untuk video ≤ 40 MB).
- **Background Sweeper**: Membersihkan file *dormant/orphan* di server secara berkala.
- **Sweep Manual via HTTP**:
  ```bash
  curl -X DELETE "http://127.0.0.1:3000/api/meta-cleaner/download?sweep=dormant"
  ```

---

## 🛟 Troubleshooting

- **CPU menyentuh 100% / Throttling tinggi saat render**: Pastikan container hosting memakai minimal **2 vCPU** (atau lebih di Cloud Run). Aplikasi sudah menargetkan 2 thread encoder/filter, `veryfast`, dan probe berurutan 1 thread agar penggunaan CPU lebih efisien.
- **HTTP 429 (`Rate exceeded`)**: Biarkan backoff otomatis berjalan beberapa detik; aplikasi sudah memperlambat polling panel server (15s), memberi jeda antar-chunk upload (180 ms), dan membatasi retry SSE/probe secara eksponensial.
- **Tombol `Simpan Offline` tidak muncul**: Cache memori browser dibatasi hingga **40 MB** untuk menjaga stabilitas RAM ponsel. Video di atas 40 MB diunduh langsung melalui tombol unduh server sebelum batas auto-clean 30 menit.
- **HTTP 413 (`Payload Too Large`)**: Pastikan `client_max_body_size 500M;` sudah dipasang di konfigurasi Nginx.
- **HTTP 423 (`CLEANING_IN_PROGRESS`) saat upload**: Normal terjadi bila ada proses pembersihan atau verifikasi yang masih aktif. Tunggu proses selesai (pantau dengan **Cek Status Server**) sebelum mengunggah video baru.
- **Muncul `fallbackReason: spawn python3 ENOENT` pada laporan**: Server deployment belum memiliki `python3`; build ulang dan deploy container menggunakan `Dockerfile` bawaan repo agar engine Python 3 dan binary native C99 aktif.
- **`ChunkLoadError` setelah deployment baru**: Aplikasi sudah mencoba retry & reload otomatis satu kali. Jika masih muncul, lakukan *hard refresh* (`Ctrl+Shift+R` / muat ulang penuh di ponsel).
- **Output video mengalami glitch/tearing atau patah-patah**: Pastikan binary native terbaru sudah terkompilasi dengan `bash scripts/build-native.sh` dan hapus cache binary sementara (`/tmp/mc_frame_humanizer*`) bila memakai image/container lama agar perbaikan validasi vektor gerak, chroma kontinu, `same_cadence`, dan `has_local_motion` aktif.
- **Health Check**: Jalankan `curl -I http://127.0.0.1:3000/api/health` (harus mengembalikan `200 OK`).
- **OOM saat render 1080p**: Gunakan minimal 4 GB RAM atau aktifkan *swap file* di VPS.
