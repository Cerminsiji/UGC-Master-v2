import { UGCTemplateCategory, VoiceToneOption } from '../types';

export const UGC_CATEGORIES: UGCTemplateCategory[] = [
  {
    id: 'affiliate',
    name: 'Affiliate',
    iconName: 'ShoppingBag',
    badgeText: 'AFFILIATE',
    description: 'Format penjualan produk cepat untuk TikTok Shop & Shopee Video dengan fokus hook dan CTA keranjang belanja (klik keranjang di bawah).',
    recommendedDuration: 30,
    defaultScenes: [
      {
        cameraAngle: 'POV / Handheld',
        visualAction: 'Kreator langsung mendemonstrasikan perbandingan sebelum vs sesudah memakai produk di depan kamera dengan ekspresi takjub.',
        popupText: 'BANDINGIN BEDANYA DALAM 10 DETIK! ✨',
        soundEffect: 'Finger snap click & Sparkle chime',
        dialogVO: 'Jujur awalnya aku kira produk ini cuma viral sesaat, sampai akhirnya aku tes sendiri dan lihat perubahannya!',
        notesMood: 'Gaya teks: Bold Neon Yellow. Energi tinggi, pencahayaan studio hangat.',
        duration: 2
      },
      {
        cameraAngle: 'Close-up B-Roll',
        visualAction: 'Tangan memperlihatkan tekstur produk, segel asli, dan logo BPOM resmi.',
        popupText: 'KUALITAS BUKAN ABAL-ABAL ✨',
        soundEffect: 'Swoosh & sparkle chime',
        dialogVO: 'Awalnya aku skeptis karena harganya murah, tapi pas pegang langsung kerasa kualitas bahannya premium pol.',
        notesMood: 'Gaya teks: Minimalist Clean. Fokus tajam pada detail fisik produk.',
        duration: 3
      },
      {
        cameraAngle: 'Over the Shoulder / POV',
        visualAction: 'Demonstrasi pemakaian produk secara langsung, memperlihatkan kemudahan penggunaan.',
        popupText: 'HASIL DALAM 1 MENIT 😍',
        soundEffect: 'Tape slicing crisp & Ting',
        dialogVO: 'Cukup dipakai dikit aja secara merata, langsung kelihatan perubahannya tanpa ribet.',
        notesMood: 'Gaya teks: Dynamic Bouncy. Transisi cepat snap finger.',
        duration: 3
      },
      {
        cameraAngle: 'Medium Close-up',
        visualAction: 'Kreator menunjukkan hasil nyata di depan cermin atau layar dengan senyum puas.',
        popupText: 'SUDAH BPOM & AMAN 100% ✅',
        soundEffect: 'Bell counter ding',
        dialogVO: 'Pantas aja review-nya udah ribuan bintang lima, beneran ngebantu banget buat sehari-hari.',
        notesMood: 'Gaya teks: Green Trust Badge. Ekspresi meyakinkan.',
        duration: 3
      },
      {
        cameraAngle: 'Medium Shot',
        visualAction: 'Kreator tersenyum memegang produk sambil menunjuk ke arah keranjang di bawah.',
        popupText: 'KLIK KERANJANG DI BAWAH SEKARANG! 🛒👇',
        soundEffect: 'Cha-ching cash register & Applause',
        dialogVO: 'Mumpung lagi promo diskon gede dan ada gratis ongkir, langsung klik keranjang di bawah ya!',
        notesMood: 'Gaya teks: CTA Pulsing. Panah mengarah ke keranjang di bawah.',
        duration: 3
      }
    ]
  },
  {
    id: 'unboxing',
    name: 'Unboxing',
    iconName: 'Package',
    badgeText: 'UNBOXING',
    description: 'Pengalaman membuka paket estetik dengan detail barang, kualitas packaging, dan first impression.',
    recommendedDuration: 30,
    defaultScenes: [
      {
        cameraAngle: 'Flat Lay / Top-down',
        visualAction: 'Kardus paket rapi di atas meja kayu estetik, cutter membelah selotip paket dengan mulus.',
        popupText: 'PAKET VIRAL AKHIRNYA SAMPAI 📦',
        soundEffect: 'Tape slicing crisp & Fast whoosh',
        dialogVO: 'Akhirnya paket yang udah aku tungguin seminggu ini sampai juga di rumah!',
        notesMood: 'Gaya teks: Minimalist Subtitle. Pencahayaan natural soft morning sunlight.',
        duration: 3
      },
      {
        cameraAngle: 'Close-up Macro',
        visualAction: 'Membuka lapisan bubble wrap tebal dan mengeluarkan kotak kemasan mewah dengan perlahan.',
        popupText: 'PACKAGING 10/10 RAPI BANGET 😍',
        soundEffect: 'Paper crinkle ASMR & Bubble pop',
        dialogVO: 'Jujur packagingnya niat banget, bubble wrap tebal dan sama sekali gak ada penyok.',
        notesMood: 'Gaya teks: Elegant Serif. Warna warm pastel.',
        duration: 3
      },
      {
        cameraAngle: 'Extreme Close-up',
        visualAction: 'Membuka segel kotak produk dan memperlihatkan isi produk pertama kali dari dekat.',
        popupText: 'FIRST LOOK: MEWAH POL! ✨',
        soundEffect: 'Sparkle magic ting & Sachet tear',
        dialogVO: 'Begitu dibuka, aromanya langsung wangi dan finishing produknya kelihatan mahal.',
        notesMood: 'Gaya teks: Shimmering Gold Caption. Efek lighting pantulan estetik.',
        duration: 3
      },
      {
        cameraAngle: 'POV / Handheld',
        visualAction: 'Mencoba tes produk pertama kali (swatch tekstur / menyalakan gadget / mencocokkan outfit).',
        popupText: 'SESUAI EKSPEKTASI BANGET 🔥',
        soundEffect: 'Click snap & Level up victory',
        dialogVO: 'Pas dicoba langsung bekerja sempurna, persis kayak yang sering seliweran di FYP.',
        notesMood: 'Gaya teks: Checklist checklist badge.',
        duration: 3
      },
      {
        cameraAngle: 'Medium Shot',
        visualAction: 'Kreator memegang box dan produk sambil memberikan jempol puas ke lensa kamera.',
        popupText: 'WORTH IT BUAT DIBELI! LINK DI BIO 🛒',
        soundEffect: 'Cha-ching cash register',
        dialogVO: 'Buat harga under 100 ribu ini worth it pol! Link belinya udah aku taruh di keranjang ya.',
        notesMood: 'Gaya teks: Dynamic Pop CTA.',
        duration: 3
      }
    ]
  },
  {
    id: 'tutorial',
    name: 'Tutorial',
    iconName: 'PlaySquare',
    badgeText: 'TUTORIAL',
    description: 'Panduan langkah demi langkah cara pemakaian atau trik jitu yang mudah diikuti audiens.',
    recommendedDuration: 45,
    defaultScenes: [
      {
        cameraAngle: 'Medium Shot',
        visualAction: 'Kreator berbicara langsung ke kamera dengan gesture tangan interaktif menghentikan scrolling audiens.',
        popupText: 'JANGAN SALAH PAKAI! IKUTI 3 STEP INI 💡',
        soundEffect: 'Ding notification & Swoosh',
        dialogVO: 'Banyak yang salah pakai produk ini makanya hasilnya gak maksimal. Sini aku ajarin 3 langkah benarnya!',
        notesMood: 'Gaya teks: Educational modern card. Nada bicara edukatif ramah.',
        duration: 3
      },
      {
        cameraAngle: 'Over the Shoulder / POV',
        visualAction: 'Langkah 1: Menunjukkan takaran pemakaian yang tepat dan membersihkan permukaan.',
        popupText: 'STEP 1: TAKARAN CUKUP 2-3 TETES',
        soundEffect: 'Cream squeeze squish & Ting',
        dialogVO: 'Langkah pertama, jangan kebanyakan. Cukup 2 sampai 3 tetes aja udah meng-cover seluruh area.',
        notesMood: 'Gaya teks: Step badge number 1.',
        duration: 4
      },
      {
        cameraAngle: 'Close-up Macro',
        visualAction: 'Langkah 2: Tangan memperagakan gerakan memijat atau meratakan searah jarum jam.',
        popupText: 'STEP 2: RATAKAN PERLAHAN',
        soundEffect: 'Soft whoosh & Water swirl',
        dialogVO: 'Langkah kedua, ratakan secara memutar perlahan sampai benar-benar meresap sempurna.',
        notesMood: 'Gaya teks: Step badge number 2. Video speed 1.1x dinamis.',
        duration: 4
      },
      {
        cameraAngle: 'Close-up B-Roll',
        visualAction: 'Langkah 3 / Rahasia Pro Tip: Memberikan tips trik tambahan yang jarang orang tahu.',
        popupText: 'STEP 3: RAHASIA TAHAN SEHARIAN 🤫',
        soundEffect: 'Whisper sound & Level up chime',
        dialogVO: 'Pro tip: tunggu 3 menit sebelum lanjut ke tahap berikutnya biar efeknya tahan seharian penuh.',
        notesMood: 'Gaya teks: Golden Tip alert.',
        duration: 4
      },
      {
        cameraAngle: 'Medium Shot',
        visualAction: 'Hasil akhir yang sempurna dibandingkan dengan cara yang salah, kreator tersenyum riang.',
        popupText: 'HASILNYA AUTO MAKSIMAL! SAVE YA 📌',
        soundEffect: 'Success fanfare & Cha-ching',
        dialogVO: 'Lihat hasilnya, langsung mulus dan rapi kan? Jangan lupa save video ini biar gak lupa ya!',
        notesMood: 'Gaya teks: Bookmark CTA pill.',
        duration: 3
      }
    ]
  },
  {
    id: 'review',
    name: 'Review',
    iconName: 'MessageSquare',
    badgeText: 'REVIEW',
    description: 'Ulasan jujur produk dengan kelebihan, kekurangan, dan rekomendasi pemakaian nyata.',
    recommendedDuration: 40,
    defaultScenes: [
      {
        cameraAngle: 'Medium Close-up',
        visualAction: 'Kreator memegang produk dengan ekspresi serius nan jujur tanpa filter lebay.',
        popupText: 'JUJUR REVIEW SETELAH 30 HARI 🤔',
        soundEffect: 'Dramatic bass drop & Dun dun dun',
        dialogVO: 'Setelah sebulan penuh aku pakai produk viral ini tiap hari, ini review jujur tanpa endorse.',
        notesMood: 'Gaya teks: Bold Red/White. Suasana autentik dan kredibel.',
        duration: 3
      },
      {
        cameraAngle: 'Close-up B-Roll',
        visualAction: 'Kamera menyorot detail tekstur, formula, dan hasil pemakaian nyata di hari ke-1 vs hari ke-30.',
        popupText: 'KELEBIHAN: CEPAT MERESAP & RINGAN ✅',
        soundEffect: 'Sparkle magic ting',
        dialogVO: 'Poin plus pertamanya, dia cepet banget meresap dan gak bikin greasy sama sekali.',
        notesMood: 'Gaya teks: Green Pro Checklist.',
        duration: 4
      },
      {
        cameraAngle: 'POV Handheld',
        visualAction: 'Menunjukkan sedikit catatan atau minus kecil agar review terkesan sangat objektif dan terpercaya.',
        popupText: 'CATATAN: WANGINYA SOFT, GAK MENYENGAT ℹ️',
        soundEffect: 'Record scratch freeze',
        dialogVO: 'Cuma ada satu catatan: wanginya soft banget, jadi buat kalian yang suka wangi strong mungkin perlu adaptasi.',
        notesMood: 'Gaya teks: Neutral Grey Notice.',
        duration: 3
      },
      {
        cameraAngle: 'Macro Split-Screen',
        visualAction: 'Memperlihatkan perbandingan sebelum dan sesudah dengan foto dokumentasi hari ke-1.',
        popupText: 'HASILNYA NYATA DALAM 4 MINGGU 📈',
        soundEffect: 'Level up victory chime',
        dialogVO: 'Tapi dari segi hasil dan efektivitas, ini salah satu pembelian terbaik aku tahun ini.',
        notesMood: 'Gaya teks: Comparison Chart overlay.',
        duration: 4
      },
      {
        cameraAngle: 'Medium Shot',
        visualAction: 'Kreator memberikan rating bintang dan kesimpulan akhir yang meyakinkan.',
        popupText: 'FINAL RATING: 9.8 / 10 ⭐⭐⭐⭐⭐',
        soundEffect: 'Cha-ching cash register & Ting',
        dialogVO: 'Overall aku kasih nilai 9.8 dari 10. Yang mau coba, checkout selagi masih ada diskon di bawah ya!',
        notesMood: 'Gaya teks: Golden Star Graphic. CTA tombol beli.',
        duration: 3
      }
    ]
  },
  {
    id: 'komedi',
    name: 'Komedi / Sketsa',
    iconName: 'Smile',
    badgeText: 'KOMEDI / SKETSA',
    description: 'Format sketsa drama lucu & relatable yang menyelipkan solusi produk secara natural.',
    recommendedDuration: 45,
    defaultScenes: [
      {
        cameraAngle: 'Medium Shot',
        visualAction: 'Karakter A berakting panik di depan cermin menghadapi masalah konyol sehari-hari sebelum berangkat.',
        popupText: 'KETIKA DISURUH BURU-BURU BERANGKAT 😭',
        soundEffect: 'Vine boom & Cartoon laugh',
        dialogVO: 'Aduh gawat telat! Mana muka kusam, rambut lepek, kerjaan numpuk lagi!',
        notesMood: 'Gaya teks: Meme Comic Font. Ekspresi mimik wajah over-acting lucu.',
        duration: 3
      },
      {
        cameraAngle: 'Wide Shot',
        visualAction: 'Karakter B tiba-tiba muncul dari balik pintu membawa produk penyelamat dengan gaya pahlawan.',
        popupText: 'TENANG! PAKAI SENJATA RAHASIA INI 😎',
        soundEffect: 'Heroic fanfare / Tadaa & Swoosh',
        dialogVO: 'Makanya jangan panik dulu! Nih cobain senjata andalan gue yang serba sat-set!',
        notesMood: 'Gaya teks: Glowing comic bubble superhero.',
        duration: 3
      },
      {
        cameraAngle: 'Close-up POV',
        visualAction: 'Karakter A mengaplikasikan produk secara kilat dengan efek suara komedi cepat.',
        popupText: 'CUMA BUTUH 10 DETIK AJA ⚡',
        soundEffect: 'Fast whip whoosh & Bubble pop',
        dialogVO: 'Tinggal semprot dan usap dikit doang, gak nyampe semenit langsung seger!',
        notesMood: 'Gaya teks: Fast motion countdown overlay.',
        duration: 3
      },
      {
        cameraAngle: 'Medium Close-up',
        visualAction: 'Karakter A kaget menatap cermin, ekspresi terkesima dan tersenyum percaya diri.',
        popupText: 'MUKA AUTO SEGAR TANPA OMELEAN BOS 🤣',
        soundEffect: 'Heavenly choir sound & Ting',
        dialogVO: 'Buset! Beneran auto glowing sekejap mata! Kok bisa seampuh ini dah?!',
        notesMood: 'Gaya teks: Comic shock jaw-drop.',
        duration: 3
      },
      {
        cameraAngle: 'Medium Shot Karakter Berdua',
        visualAction: 'Karakter A dan B tos tangan, lalu kompak menunjuk ke keranjang di bawah sambil tertawa.',
        popupText: 'BELI SEBELUM KEHABISAN DI BAWAH YA 🛒',
        soundEffect: 'Cha-ching cash register & Air horn blast',
        dialogVO: 'Klik keranjang di bawah lah! Buruan checkout sebelum teman kantor lu pada ikutan borong!',
        notesMood: 'Gaya teks: Bouncy comic CTA.',
        duration: 3
      }
    ]
  },
  {
    id: 'daily_vlog',
    name: 'Daily Vlog',
    iconName: 'Video',
    badgeText: 'DAILY VLOG',
    description: 'Cerita keseharian estetik (Day in my life) yang menyatukan produk ke dalam rutinitas.',
    recommendedDuration: 40,
    defaultScenes: [
      {
        cameraAngle: 'Medium Wide Shot',
        visualAction: 'Montage estetik bangun pagi, membuka tirai jendela, cahaya matahari pagi masuk ke kamar.',
        popupText: 'A PRODUCTIVE DAY IN MY LIFE ☀️',
        soundEffect: 'Acoustic lofi beat & Birds chirp',
        dialogVO: 'Temenin aku siap-siap buat ngejalanin hari yang super padat hari ini yuk.',
        notesMood: 'Gaya teks: Aesthetic handwritten font. Tone warna warm cozy.',
        duration: 3
      },
      {
        cameraAngle: 'POV / Close-up',
        visualAction: 'Menyiapkan meja kerja, membuka laptop, dan mengambil produk dari dalam tas jinjing rapi.',
        popupText: 'STARTER PACK WAJIB TIAP HARI 💼',
        soundEffect: 'Bag zipper & Gentle tap sound',
        dialogVO: 'Kunci biar energiku gak drop dari pagi sampai sore adalah selalu bawa barang ini di tas.',
        notesMood: 'Gaya teks: Clean Minimalist Pill.',
        duration: 3
      },
      {
        cameraAngle: 'Close-up Macro',
        visualAction: 'Mengkonsumsi atau menggunakan produk saat istirahat kerja dengan ekspresi santai dan rileks.',
        popupText: 'BOOSTER ENERGI SEHARIAN ☕',
        soundEffect: 'Pouring water swirl & Exhale breath',
        dialogVO: 'Rasanya enak, bikin mood langsung balik lagi dan fokus kerja jadi makin maksimal.',
        notesMood: 'Gaya teks: Soft glowing white caption.',
        duration: 4
      },
      {
        cameraAngle: 'Medium Shot',
        visualAction: 'Kreator menyelesaikan pekerjaan dengan senyum puas dan membereskan meja kerja.',
        popupText: 'TETAP SEGAR SAMPAI MALAM ✨',
        soundEffect: 'Camera shutter & Ting',
        dialogVO: 'Udah jam 5 sore tapi badan tetap enteng dan muka gak kuyu sama sekali.',
        notesMood: 'Gaya teks: Golden hour aesthetic overlay.',
        duration: 3
      },
      {
        cameraAngle: 'POV Menunjuk Produk',
        visualAction: 'Kamera menyorot produk di samping kopi estetik, jempol kreator menunjuk ke keranjang di bawah.',
        popupText: 'KLIK KERANJANG DI BAWAH NO 1 YA 🛒',
        soundEffect: 'Cha-ching cash register & Bell ding',
        dialogVO: 'Yang mau samaan rahasia produktif aku, langsung klik keranjang di bawah ya.',
        notesMood: 'Gaya teks: Minimalist cozy CTA.',
        duration: 3
      }
    ]
  },
  {
    id: 'grwm',
    name: 'GRWM',
    iconName: 'Sparkles',
    badgeText: 'GRWM',
    description: 'Get Ready With Me: Obrolan santai sambil dandan, styling baju, atau skincare routine.',
    recommendedDuration: 50,
    defaultScenes: [
      {
        cameraAngle: 'Front Camera / Vanity Mirror',
        visualAction: 'Kreator mengenakan bando lucu menatap cermin rias sambil menyapa ramah audiens.',
        popupText: 'GRWM FOR WEEKEND DATE 💕',
        soundEffect: 'Makeup brush sound & Soft pop',
        dialogVO: 'GRWM yuk sambil aku spill rahasia kenapa makeup-ku bisa tahan seharian gak luntur!',
        notesMood: 'Gaya teks: Pastel aesthetic cursive. Lighting ring light lembut.',
        duration: 3
      },
      {
        cameraAngle: 'Extreme Close-up',
        visualAction: 'Kamera menyorot tekstur produk di punggung tangan sebelum diaplikasikan ke wajah.',
        popupText: 'TEKSTURNYA RINGAN & CEPAT BLUR ✨',
        soundEffect: 'Cream squeeze squish & Swoosh',
        dialogVO: 'Kalian lihat deh teksturnya, watery banget dan pas dibaurkan langsung nge-blur pori-pori.',
        notesMood: 'Gaya teks: Shimmering Dewy Text.',
        duration: 4
      },
      {
        cameraAngle: 'Close-up 45° Angle',
        visualAction: 'Meratakan produk ke kulit wajah, memperlihatkan perbedaan setengah wajah sebelum vs sesudah.',
        popupText: 'HALF FACE COMPARISON 😱',
        soundEffect: 'Sparkle magic ting & Gasp',
        dialogVO: 'Ini bagian yang udah dipakein dan ini yang belum. Kelihatan banget bedanya, glowing natural!',
        notesMood: 'Gaya teks: Split side comparison line.',
        duration: 4
      },
      {
        cameraAngle: 'Medium Close-up',
        visualAction: 'Melengkapi look dengan lip tint dan aksesoris, pose cantik di depan cermin.',
        popupText: 'FINISHING TOUCH: FRESH LOOK 💄',
        soundEffect: 'Camera flash click & Ting',
        dialogVO: 'Tinggal tambah lip tint dikit, look-nya langsung fresh dan flawless seharian.',
        notesMood: 'Gaya teks: Heart pulse animation.',
        duration: 3
      },
      {
        cameraAngle: 'Medium Shot',
        visualAction: 'Final reveal outfit lengkap dengan senyum memikat, menunjukkan produk ke kamera.',
        popupText: 'SEMUA PRODUK DI KERANJANG DI BAWAH 🛒',
        soundEffect: 'Cha-ching cash register & Cheer',
        dialogVO: 'Gimana look hari ini? Produk yang aku pakai ada di keranjang di bawah mumpung ready stock ya!',
        notesMood: 'Gaya teks: Romantic soft CTA.',
        duration: 3
      }
    ]
  },
  {
    id: 'problem_solution',
    name: 'Problem & Solution',
    iconName: 'Zap',
    badgeText: 'PROBLEM & SOLUTION',
    description: 'Pola iklan terkuat: sorot rasa sakit / masalah spesifik audiens lalu hadirkan solusi instan.',
    recommendedDuration: 35,
    defaultScenes: [
      {
        cameraAngle: 'Close-up Frustrated',
        visualAction: 'Seseorang mengeluhkan masalah nyata (misal: perut buncit / jerawat meradang / kulit kusam), ekspresi lelah.',
        popupText: 'PERNAH GAK SIH MERASA GINI? 😫',
        soundEffect: 'Heartbeat thud tension & Dramatic bass',
        dialogVO: 'Udah coba berbagai macam cara tapi masalah satu ini gak pernah ada ujungnya?',
        notesMood: 'Gaya teks: Bold Red Warning. Suasana redup dramatis.',
        duration: 2
      },
      {
        cameraAngle: 'Medium Shot',
        visualAction: 'Menunjukkan rasa frustrasi saat mencoba solusi lama yang gagal atau bikin boncos.',
        popupText: 'BUANG UANG & WAKTU SIA-SIA 💸',
        soundEffect: 'Record scratch freeze & Sigh',
        dialogVO: 'Habis jutaan rupiah tapi hasilnya nihil, malah bikin frustrasi sendiri.',
        notesMood: 'Gaya teks: Crossed-out text red.',
        duration: 3
      },
      {
        cameraAngle: 'Medium Shot - Transition',
        visualAction: 'Transisi snap finger cepat ke produk solusi dengan cahaya studio terang benderang.',
        popupText: 'SAMPAI AKHIRNYA NEMU INI! 🔑',
        soundEffect: 'Finger snap click & Heroic fanfare',
        dialogVO: 'Sampai akhirnya temanku nyaranin formula ini yang langsung bekerja ke akar masalahnya.',
        notesMood: 'Gaya teks: Glowing Green Emerald. Suasana cerah penuh harapan.',
        duration: 3
      },
      {
        cameraAngle: 'Macro / Split Screen',
        visualAction: 'Memperlihatkan bukti transformasi nyata dan kemudahan pemakaian sehari-hari.',
        popupText: 'HASIL NYATA DALAM 7 HARI 📈',
        soundEffect: 'Sparkle magic ting & Level up victory',
        dialogVO: 'Cuma dalam 7 hari pemakaian rutin, perubahannya nyata banget dan badan jadi jauh lebih enteng.',
        notesMood: 'Gaya teks: Trust badge BPOM / Halal certified.',
        duration: 4
      },
      {
        cameraAngle: 'Medium Close-up',
        visualAction: 'Talent tersenyum bangga memegang produk dengan gestur mengajak checkout.',
        popupText: 'GARANSI UANG KEMBALI + DISKON 🛒',
        soundEffect: 'Cha-ching cash register & Applause',
        dialogVO: 'Ada garansi uang kembali juga lho. Buruan checkout di keranjang di bawah sebelum harganya naik!',
        notesMood: 'Gaya teks: Urgent CTA Flash Sale.',
        duration: 3
      }
    ]
  },
  {
    id: 'before_after',
    name: 'Before & After',
    iconName: 'ArrowLeftRight',
    badgeText: 'BEFORE AFTER',
    description: 'Transformasi dramatis sebelum vs sesudah memakai produk yang memicu konversi tinggi.',
    recommendedDuration: 35,
    defaultScenes: [
      {
        cameraAngle: 'Medium Shot',
        visualAction: 'Bapak bertubuh buncit garuk kepala sambil nelpon di depan cermin, kancing baju meregang sempit.',
        popupText: 'DIET GAGAL MULU, BAJU GAK MUAT?! 😫',
        soundEffect: 'Phone ring & sigh',
        dialogVO: 'Diet gagal mulu, kancing kemeja pada lepas, pusing!',
        notesMood: 'Gaya teks: Chat Bubble. Pencahayaan redup dramatis.',
        duration: 2
      },
      {
        cameraAngle: 'Close-up Frustrated',
        visualAction: 'Bapak menatap timbangan digital dengan ekspresi lelah dan putus asa.',
        popupText: 'COBAIN DIET EKSTREM MALAH LEMAS 😭',
        soundEffect: 'Record scratch freeze & Dramatic dun dun dun',
        dialogVO: 'Udah coba nahan makan seharian malah maag kambuh dan badan lemas gak bertenaga.',
        notesMood: 'Gaya teks: Warning Red tag. Nuansa murung.',
        duration: 2
      },
      {
        cameraAngle: 'Close-up B-Roll',
        visualAction: 'Menunjukkan kemasan Sago Green Coffee sachet praktis di tangan dengan latar cerah.',
        popupText: 'UNTUNG NEMU SAGO GREEN COFFEE ☕',
        soundEffect: 'Swoosh & sparkle chime',
        dialogVO: 'Untung temen kantor ngenalin kopi hijau alami ini yang praktis tinggal seduh.',
        notesMood: 'Gaya teks: Dynamic Bouncy. Fokus tajam pada produk.',
        duration: 2
      },
      {
        cameraAngle: 'POV / Medium Shot',
        visualAction: 'Menyeduh sachet kopi hijau dengan air panas, aroma mengepul nikmat diaduk dengan sendok.',
        popupText: 'RASA ENAK & BIKIN KENYANG TAHAN LAMA 😋',
        soundEffect: 'Pouring water swirl & Stirring cup ting',
        dialogVO: 'Tiap pagi tinggal seduh, rasanya enak gak pahit, dan nafsu makan auto terkontrol seharian.',
        notesMood: 'Gaya teks: Warm clean caption. Efek uap estetik.',
        duration: 3
      },
      {
        cameraAngle: 'Wide Shot',
        visualAction: 'Bapak tampil bugar dan percaya diri, mengenakan kaos pas badan dengan perut kempes rata.',
        popupText: 'TURUN 8 KG PERUT KEMPES! 💪',
        soundEffect: 'Level up victory chime & Bell ding',
        dialogVO: 'Sekarang lingkar pinggang susut 8 cm, badan jauh lebih enteng dan segar!',
        notesMood: 'Gaya teks: Green energetic transformation badge.',
        duration: 3
      },
      {
        cameraAngle: 'Medium Close-up',
        visualAction: 'Bapak tersenyum memegang produk sambil menunjuk ke keranjang di bawah.',
        popupText: 'PROMO BELI 2 GRATIS 1 + FREE ONGKIR 🛒',
        soundEffect: 'Cha-ching cash register & Applause',
        dialogVO: 'Cobain deh klik keranjang di bawah mumpung ada promo beli 2 gratis 1 dan gratis ongkir!',
        notesMood: 'Gaya teks: Flashing CTA button.',
        duration: 3
      }
    ]
  },
  {
    id: 'life_hacks',
    name: 'Life Hacks',
    iconName: 'Lightbulb',
    badgeText: 'LIFE HACKS',
    description: 'Trik rahasia atau cara cerdas yang jarang orang tahu untuk mempermudah hidup.',
    recommendedDuration: 30,
    defaultScenes: [
      {
        cameraAngle: 'POV Eye-Level',
        visualAction: 'Tangan mendemonstrasikan trik cerdas yang belum pernah terpikirkan sebelumnya di depan kamera.',
        popupText: 'RAHASIA YANG GAK DIKASIH TAHU TOKO! 🤫',
        soundEffect: 'Whisper sound & Mystery chime',
        dialogVO: 'Kebanyakan orang gak tahu trik rahasia ini buat bikin barang jadi 10x lebih awet!',
        notesMood: 'Gaya teks: Secret file alert. Kecepatan transisi snappy.',
        duration: 2
      },
      {
        cameraAngle: 'Close-up Macro',
        visualAction: 'Menunjukkan kesalahan fatal yang selama ini dilakukan 90% orang.',
        popupText: 'JANGAN PERNAH LAKUKAN INI ❌',
        soundEffect: 'Wah-wah fail horn & Record scratch',
        dialogVO: 'Kalo kalian masih pakai cara lama ini, siap-siap barang kalian cepat rusak.',
        notesMood: 'Gaya teks: Red cross warning.',
        duration: 3
      },
      {
        cameraAngle: 'POV Handheld',
        visualAction: 'Menunjukkan teknik mudah dengan produk yang menyelesaikan masalah rumit dalam 3 detik.',
        popupText: 'HACK: CUKUP PASANG DI SINI ⚡',
        soundEffect: 'Click snap & Fast whip whoosh',
        dialogVO: 'Kalian cukup pasang alat kecil ini di bagian sudut, dan lihat keajaibannya.',
        notesMood: 'Gaya teks: Yellow hazard tag.',
        duration: 3
      },
      {
        cameraAngle: 'Close-up Detail',
        visualAction: 'Hasil luar biasa memukau, perbandingan sebelum dan sesudah trik diaplikasikan.',
        popupText: 'HASILNYA 10X LEBIH KUAT & RAPI 😍',
        soundEffect: 'Sparkle magic ting & Ting',
        dialogVO: 'Lihat, jadi rapi banget dan hemat jutaan rupiah dari biaya servis!',
        notesMood: 'Gaya teks: Clean success badge.',
        duration: 3
      },
      {
        cameraAngle: 'Medium Shot',
        visualAction: 'Kreator memberi jempol ke kamera sambil menunjukkan kemasan produk yang murah meriah.',
        popupText: 'SAVE & SHARE KE TEMENMU! 📌',
        soundEffect: 'Cha-ching cash register & Bell ding',
        dialogVO: 'Gampang banget kan? Save video ini dan checkout alatnya di keranjang di bawah ya!',
        notesMood: 'Gaya teks: Bookmark CTA.',
        duration: 3
      }
    ]
  },
  {
    id: 'asmr',
    name: 'ASMR / Satisfying',
    iconName: 'Headphones',
    badgeText: 'ASMR / SATISFYING',
    description: 'Fokus pada suara renyah (tapping, peeling, pouring) yang menenangkan dan visual satisfying.',
    recommendedDuration: 30,
    defaultScenes: [
      {
        cameraAngle: 'Macro Extreme Close-up',
        visualAction: 'Kuku mengetuk perlahan permukaan box kemasan dengan mikrofon dekat menghasilkan suara renyah.',
        popupText: 'WEAR HEADPHONES 🎧 (ASMR TAPPING)',
        soundEffect: 'Gentle box tapping ASMR & Crisp click',
        dialogVO: '(Suara bisikan lembut) Pasang headset kalian... dengarkan suara ini...',
        notesMood: 'Gaya teks: Soft glowing cursive. Lighting studio moody cinematic.',
        duration: 3
      },
      {
        cameraAngle: 'Close-up Angle 45°',
        visualAction: 'Mengelupas segel plastik secara perlahan dan memuaskan (peeling satisfaction).',
        popupText: 'SATISFYING PLASTIC PEELING ✨',
        soundEffect: 'Crisp plastic peel sound & Soft swoosh',
        dialogVO: '(Tanpa suara bicara - murni sound effect peeling renyah)',
        notesMood: 'Gaya teks: Minimalist corner badge.',
        duration: 3
      },
      {
        cameraAngle: 'Close-up Sachet / Bottle',
        visualAction: 'Merobek sachet atau membuka tutup botol dengan suara klik renyah di depan mikrofon.',
        popupText: 'CRISP SACHET TEAR ✂️',
        soundEffect: 'Sachet tear crisp & Paper crinkle ASMR',
        dialogVO: '(Suara bisikan pelan) Wanginya langsung semerbak...',
        notesMood: 'Gaya teks: Floating soft text.',
        duration: 3
      },
      {
        cameraAngle: 'Flat Lay Top-down',
        visualAction: 'Menuang cairan atau menekan pompa produk dengan tekstur creamy yang sangat memuaskan.',
        popupText: 'CREAMY TEXTURE SQUISH 🧼',
        soundEffect: 'Cream squeeze squish & Pouring water swirl',
        dialogVO: '(Suara desah puas lembut) Teksturnya beneran se-smooth ini...',
        notesMood: 'Gaya teks: Elegant white subtitle.',
        duration: 3
      },
      {
        cameraAngle: 'Medium Close-up',
        visualAction: 'Kreator tersenyum tenang memegang produk dengan gestur damai menunjuk ke bawah.',
        popupText: 'SO CRISP & CLEAN! KLIK KERANJANG DI BAWAH 🛒',
        soundEffect: 'Bell counter ding & Sparkle magic ting',
        dialogVO: 'Sensasi relaksasi terbaik. Link produk original ada di keranjang di bawah ya.',
        notesMood: 'Gaya teks: Glowing zen badge.',
        duration: 3
      }
    ]
  },
  {
    id: 'haul',
    name: 'Haul',
    iconName: 'ShoppingBag',
    badgeText: 'HAUL',
    description: 'Memamerkan beberapa barang belanjaan dalam satu video dengan rating dan rekomendasi.',
    recommendedDuration: 45,
    defaultScenes: [
      {
        cameraAngle: 'Wide Shot',
        visualAction: 'Kreator duduk di lantai dikelilingi banyak kantong belanjaan dan kardus paket dengan ekspresi heboh.',
        popupText: 'HAUL BELANJAAN UNDER 100K 🛍️',
        soundEffect: 'Shopping mall chime & Air horn blast',
        dialogVO: 'Racun belanjaan minggu ini under 100 ribu tapi dapet barang se-mewah dan se-banyak ini!',
        notesMood: 'Gaya teks: Colorful shopping tags. High energy & vibrant.',
        duration: 3
      },
      {
        cameraAngle: 'Medium Close-up',
        visualAction: 'Menunjukkan barang ke-1 dengan fit check dan menunjukkan detail jahitan/kualitas.',
        popupText: 'ITEM 1: KUALITAS BUTIK BANGET (RP 45.000) 👗',
        soundEffect: 'Camera shutter & Pop sound',
        dialogVO: 'Item pertama ini bahannya jatuh banget, gak nerawang dan jahitannya rapi pol.',
        notesMood: 'Gaya teks: Price tag overlay Rp 45.000.',
        duration: 4
      },
      {
        cameraAngle: 'Close-up Macro',
        visualAction: 'Menunjukkan barang ke-2 (aksesoris/skincare) dengan demonstrasi fungsi langsung.',
        popupText: 'ITEM 2: DUPES BRAND MAHAL 😱',
        soundEffect: 'Sparkle magic ting & Swoosh',
        dialogVO: 'Item kedua ini beneran dupes brand mahal tapi harganya cuma sepertiganya doang!',
        notesMood: 'Gaya teks: Golden Luxury Badge.',
        duration: 4
      },
      {
        cameraAngle: 'Medium Shot',
        visualAction: 'Pilihan favorit utama yang paling direkomendasikan untuk dibeli pertama kali.',
        popupText: 'ITEM 3: JUARA UMUM MINGGU INI 🔥',
        soundEffect: 'Level up victory chime',
        dialogVO: 'Dan yang paling wajib kalian checkout adalah nomor 3 ini, asli kepake banget sehari-hari.',
        notesMood: 'Gaya teks: Best Choice Crown.',
        duration: 3
      },
      {
        cameraAngle: 'Medium Shot',
        visualAction: 'Kreator memegang semua barang favorit sambil menunjuk daftar keranjang di bawah.',
        popupText: 'SEMUA LINK DI KERANJANG DI BAWAH 🛒',
        soundEffect: 'Cha-ching cash register & Applause',
        dialogVO: 'Favorit kalian yang nomor berapa nih? Langsung klik keranjang di bawah sebelum stoknya ludes!',
        notesMood: 'Gaya teks: Numbered list CTA.',
        duration: 3
      }
    ]
  },
  {
    id: 'battle_comparison',
    name: 'Battle / Adu Produk',
    iconName: 'ArrowLeftRight',
    badgeText: 'BATTLE / COMPARE',
    description: 'Uji head-to-head split screen membandingkan produk andalan dengan alternatif mahal atau produk lama secara objektif.',
    recommendedDuration: 35,
    defaultScenes: [
      {
        cameraAngle: 'Split-Screen Multi-Angle (Dua Sudut Sekaligus)',
        visualAction: 'Tangan meletakkan dua produk berdampingan di meja terang; satu berlabel harga mahal (kiri) dan produk andalan (kanan).',
        popupText: 'YANG MAHAL VS YANG INI: MENANG MANA? ⚖️',
        soundEffect: 'Boxing bell ring & Heavy cinematic swoosh',
        dialogVO: 'Banyak yang nanya mending beli versi ratusan ribu atau yang ini? Yuk kita adu langsung di kamera!',
        notesMood: 'Gaya teks: VS Battle Neon Split. Kontras kiri-kanan tajam.',
        duration: 3
      },
      {
        cameraAngle: 'Extreme Close-up / Macro (Tekstur & Detail)',
        visualAction: 'Ronde 1: Kamera makro menguji tekstur, ketahanan, atau daya serap keduanya secara bersamaan di atas permukaan bersih.',
        popupText: 'RONDE 1: UJI TEKSTUR & HASIL 🔍',
        soundEffect: 'Camera shutter & Fast whip whoosh',
        dialogVO: 'Ronde pertama soal tekstur dan kenyamanan, lihat sendiri yang kanan malah lebih cepat rata dan gak lengket.',
        notesMood: 'Gaya teks: Scoreboard 0-1 Overlay. Pencahayaan studio jernih.',
        duration: 4
      },
      {
        cameraAngle: 'POV Hands-Only (Hanya Tangan & Produk)',
        visualAction: 'Ronde 2: Uji ketahanan/durability atau hasil pemakaian nyata setelah beberapa jam.',
        popupText: 'RONDE 2: TEST KETAHANAN NYATA 🧪',
        soundEffect: 'Heartbeat thud tension & Ding notification',
        dialogVO: 'Di tes ketahanan, yang harganya seperempatnya ini justru bertahan jauh lebih awet tanpa geser.',
        notesMood: 'Gaya teks: Live Test Meter. Fokus tajam tanpa filter.',
        duration: 4
      },
      {
        cameraAngle: 'Medium Close-up (Dada ke Atas)',
        visualAction: 'Kreator menyimpulkan pemenang mutlak sambil mengangkat produk juara ke dekat lensa dengan senyum puas.',
        popupText: 'PEMENANG MUTLAK: HEMAT 70%! 🏆',
        soundEffect: 'Level up victory chime & Cha-ching cash register',
        dialogVO: 'Kesimpulannya jelas ya, buat apa bayar mahal kalau kualitasnya udah kejawab di keranjang di bawah!',
        notesMood: 'Gaya teks: Winner Crown Badge. CTA jelas.',
        duration: 3
      }
    ]
  },
  {
    id: 'storytime_viral',
    name: 'Storytime / Curhat Viral',
    iconName: 'MessageSquare',
    badgeText: 'STORYTIME',
    description: 'Bercerita pengalaman personal (ditanya teman, tragedi sebelum acara, plot twist) yang mengalir natural tanpa terasa seperti iklan.',
    recommendedDuration: 45,
    defaultScenes: [
      {
        cameraAngle: '0.5x Ultra-Wide Gen-Z Selfie',
        visualAction: 'Kreator merekam dekat dengan sudut 0.5x ekspresif sambil memegang produk, wajah antusias ingin bercerita.',
        popupText: 'BARUSAN KEJADIAN DI KANTOR... 😳💬',
        soundEffect: 'iPhone notification ping & Soft pop',
        dialogVO: 'Gak nyangka banget barusan pas meeting, tiga orang langsung nanyain aku pakai apa hari ini!',
        notesMood: 'Gaya teks: TikTok Reply Comment Style. Lighting kamar estetik.',
        duration: 3
      },
      {
        cameraAngle: 'POV / Handheld (First-Person)',
        visualAction: 'Flashback singkat: kreator menunjukkan kondisi lama yang bikin gak pede sebelum kenal produk.',
        popupText: 'PADAHAL DULU SEMUVAH INI... 🤦‍♀️',
        soundEffect: 'Record scratch freeze & Swoosh',
        dialogVO: 'Padahal bulan lalu aku tuh sempet minder banget gara-gara masalah ini gak kelar-kelar.',
        notesMood: 'Gaya teks: Retro Flashback Gray. Transisi whip pan.',
        duration: 3
      },
      {
        cameraAngle: 'Over the Shoulder (OTS)',
        visualAction: 'Kreator mengeluarkan produk dari tas lalu menunjukkan momen pemakaiannya di sela aktivitas.',
        popupText: 'PLOT TWIST SEJAK RUTIN PAKAI INI ✨',
        soundEffect: 'Bag zipper & Sparkle magic ting',
        dialogVO: 'Sampai akhirnya iseng nyobain satu ini, dan beneran ngerubah mood seharian tanpa drama.',
        notesMood: 'Gaya teks: Warm Storyteller Caption. Warna hangat cozy.',
        duration: 4
      },
      {
        cameraAngle: 'Front Camera / Selfie Mode (Curhat Langsung)',
        visualAction: 'Kreator mengangguk yakin ke kamera, mencondongkan kemasan produk agar label terbaca jelas.',
        popupText: 'SPILL BIAR GAK PENASARAN! 👇🛒',
        soundEffect: 'Cha-ching cash register & Bubble pop sound',
        dialogVO: 'Daripada aku balesin DM satu-satu, langsung aja cek di keranjang di bawah sebelum kehabisan ya!',
        notesMood: 'Gaya teks: Clean Bubble CTA.',
        duration: 3
      }
    ]
  },
  {
    id: 'pov_mini_drama',
    name: 'POV Mini Drama',
    iconName: 'Video',
    badgeText: 'POV DRAMA',
    description: 'Adegan POV orang pertama (sudut pandang pasangan, bos, atau sahabat) dengan ketegangan ringan & twist produk.',
    recommendedDuration: 35,
    defaultScenes: [
      {
        cameraAngle: 'POV / Handheld (First-Person)',
        visualAction: 'Sudut pandang orang pertama mendekati meja/pintu, ada karakter lain memperhatikan dengan ekspresi heran.',
        popupText: 'POV: KETAHUAN PAKE BARANG RAHASIA 👀',
        soundEffect: 'Footsteps & Dramatic bass drop',
        dialogVO: 'Bentar-bentar, kok bisa sih dari pagi sampai sore tampilan lo tetap rapi dan wangi banget?!',
        notesMood: 'Gaya teks: Bold POV White Bar. Kamera handheld imersif.',
        duration: 3
      },
      {
        cameraAngle: 'Snap-Zoom Product Punch',
        visualAction: 'Kamera zoom cepat ke tangan yang mengangkat produk andalan dari meja kerja dengan gerakan percaya diri.',
        popupText: 'RAHASIANYA CUMA BENDA INI ⚡',
        soundEffect: 'Whip pan swoosh & Finger snap click',
        dialogVO: 'Nih, modal bawa satu ini doang di tas! Gak perlu ribet bawa macem-macem lagi.',
        notesMood: 'Gaya teks: Kinetic Punch Subtitle.',
        duration: 3
      },
      {
        cameraAngle: 'Match-Cut Hand Transition',
        visualAction: 'Transisi tangan menutup lensa lalu terbuka dengan demo langsung pemakaian produk di tempat.',
        popupText: '10 DETIK AUTO BERES! ✅',
        soundEffect: 'Match-cut whoosh & Ting',
        dialogVO: 'Cara pakainya sat-set banget, gak nyampe semenit hasilnya langsung kelihatan.',
        notesMood: 'Gaya teks: Seamless Transition Tag.',
        duration: 3
      },
      {
        cameraAngle: 'Medium Shot (Setengah Badan)',
        visualAction: 'Karakter kedua ikut memegang produk sambil mengacungkan jempol ke arah keranjang bawah.',
        popupText: 'IKUTAN CHECKOUT SEKARANG 🛒🔥',
        soundEffect: 'Cha-ching cash register & Pop',
        dialogVO: 'Pantesan! Spill dong belinya di mana? Udah aku sematin di keranjang di bawah tuh!',
        notesMood: 'Gaya teks: Dual Character CTA.',
        duration: 3
      }
    ]
  },
  {
    id: 'live_flash_deal',
    name: 'Flash Deal & Live Energy',
    iconName: 'Zap',
    badgeText: 'FLASH DEAL',
    description: 'Format promo cepat bergaya host Live Shopping TikTok/Shopee untuk dorong urgensi checkout stok terbatas & voucher.',
    recommendedDuration: 25,
    defaultScenes: [
      {
        cameraAngle: 'Front Camera / Selfie Mode (Curhat Langsung)',
        visualAction: 'Kreator bersemangat memegang produk tepat di sebelah wajah, cahaya terang crisp seperti studio live commerce.',
        popupText: 'RESTOCK TERBATAS! HARGA TURUN HARI INI 🚨',
        soundEffect: 'Urgent alarm ping & Heavy cinematic swoosh',
        dialogVO: 'Yang kemarin nungguin promo spesialnya turun, hari ini stoknya baru aja dibuka lagi!',
        notesMood: 'Gaya teks: Flashing Red & Yellow Urgent Ticker.',
        duration: 2
      },
      {
        cameraAngle: 'Extreme Close-up / Macro (Tekstur & Detail)',
        visualAction: 'Kamera zoom ke segel keaslian, kelengkapan paket, dan bonus yang didapat dalam 1x checkout.',
        popupText: 'DAPET FULL SET + BONUS GRATIS! 🎁',
        soundEffect: 'Sparkle magic ting & Camera shutter click',
        dialogVO: 'Dengan harga segini udah dapet paket lengkap original plus kualitas se-oke ini.',
        notesMood: 'Gaya teks: Value Bundle Checklist.',
        duration: 3
      },
      {
        cameraAngle: 'Over the Shoulder (OTS)',
        visualAction: 'Demo super cepat 3 detik menunjukkan manfaat paling terasa produk langsung di depan layar.',
        popupText: 'TERBUKTI BINTANG 4.9+ RIBUAN ULASAN ⭐',
        soundEffect: 'Level up victory chime',
        dialogVO: 'Gak heran ribuan orang langsung repeat order karena hasilnya emang konsisten.',
        notesMood: 'Gaya teks: Rating 4.9 Star Badge.',
        duration: 3
      },
      {
        cameraAngle: 'Low Angle (Hero / Powerful)',
        visualAction: 'Kreator menunjuk tegas ke keranjang bawah dengan gestur hitung mundur sebelum promo habis.',
        popupText: 'AMANKAN SEBELUM VOUCHER HABIS! 🛒⏳',
        soundEffect: 'Cha-ching cash register & Timer ding',
        dialogVO: 'Cek voucher gratis ongkirnya sekarang di keranjang di bawah sebelum sold out lagi!',
        notesMood: 'Gaya teks: Countdown CTA Pulsing.',
        duration: 3
      }
    ]
  },
  {
    id: 'myth_busting',
    name: 'Mitos vs Fakta (Bedah Klaim)',
    iconName: 'ShieldAlert',
    badgeText: 'MITOS VS FAKTA',
    description: 'Membongkar salah kaprah populer atau keraguan netizen dengan pembuktian uji langsung dan fakta komposisi produk.',
    recommendedDuration: 35,
    categoryHashtags: ['#MitosVsFakta', '#ReviewJujur', '#EdukasiProduk', '#TesLangsung'],
    defaultScenes: [
      {
        cameraAngle: '0.5x Ultra-Wide Gen-Z Selfie (Ekspresif & Dekat)',
        visualAction: 'Kreator mengangkat alis skeptis sambil menunjuk klaim populer pada kemasan produk di dekat lensa kamera.',
        popupText: 'KATANYA CUMA GIMMICK? KITA BEDAH! 🔍',
        soundEffect: 'Record scratch freeze & Dramatic dun dun dun',
        dialogVO: 'Banyak yang bilang produk kayak gini cuma menang iklan doang, beneran ngaruh gak sih di pemakaian nyata?',
        notesMood: 'Gaya teks: Bold Contrast Fact-Check.',
        duration: 3
      },
      {
        cameraAngle: 'Extreme Close-up / Macro (Tekstur & Detail)',
        visualAction: 'Kamera makro menguji langsung ketahanan, tekstur, atau detail komposisi produk di atas meja terang.',
        popupText: 'FAKTA #1: UJI LANGSUNG TANPA FILTER 🧪',
        soundEffect: 'Camera shutter click & Fast whip whoosh',
        dialogVO: 'Pas aku tes langsung, faktanya bahan dan teksturnya jauh lebih ringan dan cepet meresap dibanding dugaan awal.',
        notesMood: 'Gaya teks: Clean Editorial Fact Card.',
        duration: 4
      },
      {
        cameraAngle: 'Over the Shoulder (OTS)',
        visualAction: 'Menunjukkan hasil pemakaian nyata setelah beberapa jam tanpa retouch.',
        popupText: 'BUKTI SETELAH PEMAKAIAN NYATA ✅',
        soundEffect: 'Sparkle magic ting & Bubble pop sound',
        dialogVO: 'Yang bikin kaget, hasilnya konsisten dan gak bikin efek samping aneh-aneh kayak rumor yang beredar.',
        notesMood: 'Gaya teks: Verified Green Check.',
        duration: 4
      },
      {
        cameraAngle: 'Medium Close-up (Dada ke Atas)',
        visualAction: 'Kreator mengangguk yakin dan mengarahkan jari ke keranjang di bawah.',
        popupText: 'MITOS TERBANTAHKAN! CEK DI BAWAH 🛒',
        soundEffect: 'Cha-ching cash register & Level up victory chime',
        dialogVO: 'Jadi mitosnya resmi terbantahkan ya. Cek detail varian aslinya langsung di keranjang di bawah.',
        notesMood: 'Gaya teks: Trust Badge CTA.',
        duration: 3
      }
    ]
  },
  {
    id: 'comment_reply',
    name: 'Balas Komentar Netizen (Q&A)',
    iconName: 'MessageCircle',
    badgeText: 'REPLY KOMEN',
    description: 'Format menjawab langsung pertanyaan/keraguan paling sering dari kolom komentar TikTok & Reels secara interaktif.',
    recommendedDuration: 30,
    categoryHashtags: ['#SpillProduk', '#BalasKomen', '#TanyaNetizen', '#RekomendasiViral'],
    defaultScenes: [
      {
        cameraAngle: 'Front Camera / Selfie Mode (Curhat Langsung)',
        visualAction: 'Kreator menunjuk area stiker komentar netizen di bagian atas layar lalu mengangkat produk ke depan lensa.',
        popupText: 'BALAS KOMEN: "KAK SPILL & AWETNYA?" 💬',
        soundEffect: 'Comment pop-up bloop & iPhone ping',
        dialogVO: 'Buat kakak yang kemarin komen nanyain ini beneran awet atau gak, sini aku jawab sambil tes langsung!',
        notesMood: 'Gaya teks: TikTok Reply Comment Sticker.',
        duration: 3
      },
      {
        cameraAngle: 'POV Hands-Only (Hanya Tangan & Produk)',
        visualAction: 'Tangan mendemonstrasikan poin yang ditanyakan netizen dari sudut pandang orang pertama secara jujur.',
        popupText: 'JAWABAN JUJUR: INI BUKTINYA 👀',
        soundEffect: 'Fast whip whoosh & Crisp click',
        dialogVO: 'Kalau dipakai rutin tiap hari, satu kemasan ini bisa tahan sebulan lebih dan hasilnya stabil banget.',
        notesMood: 'Gaya teks: Minimalist Q&A Card.',
        duration: 4
      },
      {
        cameraAngle: 'Extreme Close-up / Macro (Tekstur & Detail)',
        visualAction: 'Menunjukkan segel, tanggal kedaluwarsa/garansi, dan cara cek produk original.',
        popupText: 'PASTIKAN BELI YANG ORI DI SINI ✅',
        soundEffect: 'Sparkle magic ting & Bell counter ding',
        dialogVO: 'Pastikan juga ambil dari toko resminya biar dapet kualitas asli dan garansi penuh.',
        notesMood: 'Gaya teks: Trust Badge Original.',
        duration: 3
      },
      {
        cameraAngle: 'Medium Shot (Setengah Badan)',
        visualAction: 'Kreator tersenyum ramah menunjuk tautan keranjang di bawah layar.',
        popupText: 'LINK RESMI SUDAH DI SEMATKAN 👇🛒',
        soundEffect: 'Cha-ching cash register',
        dialogVO: 'Link yang aku pakai udah ku-sematin di keranjang di bawah, mumpung stok variannya masih lengkap!',
        notesMood: 'Gaya teks: Friendly CTA Bubble.',
        duration: 3
      }
    ]
  },
  {
    id: 'routine_ritual',
    name: 'Morning / Night Routine Ritual',
    iconName: 'Sun',
    badgeText: 'ROUTINE RITUAL',
    description: 'Montase rutinitas pagi/malam estetik menenangkan yang menyelipkan produk sebagai bagian wajib self-care atau gaya hidup.',
    recommendedDuration: 40,
    categoryHashtags: ['#MorningRoutine', '#NightRoutine', '#SelfCareIndonesia', '#AestheticVlog'],
    defaultScenes: [
      {
        cameraAngle: 'Walk-and-Talk Gimbal Follow (Jalan Santai Estetik)',
        visualAction: 'Cahaya pagi hangat masuk dari tirai jendela, kreator berjalan santai menuju meja rias/kerja yang bersih.',
        popupText: '5 MENIT RITUAL ANTI-BURU-BURU ☀️',
        soundEffect: 'Wind gust breeze & Acoustic chime',
        dialogVO: 'Mulai hari dengan mood tenang ternyata sesimpel nyiapin lima menit buat rutinitas wajib ini.',
        notesMood: 'Gaya teks: Golden Hour Sunlight & Clean Serif.',
        duration: 4
      },
      {
        cameraAngle: 'Flat Lay / Top-down (Meja Estetik)',
        visualAction: 'Tangan mengambil produk secara lembut dari nampan keramik estetik dengan bayangan pagi natural.',
        popupText: 'STEP UTAMA YANG GAK PERNAH SKIP ✨',
        soundEffect: 'Magnetic lid snap click & Soft pop',
        dialogVO: 'Dari semua step yang aku punya, bagian ini yang paling gak pernah aku lewatin karena efeknya instan.',
        notesMood: 'Gaya teks: Minimalist Handwritten.',
        duration: 4
      },
      {
        cameraAngle: 'Mirror Reflection Shot (Kaca GRWM)',
        visualAction: 'Pantulan cermin memperlihatkan kreator mengaplikasikan produk dengan rileks dan senyum tenang.',
        popupText: 'NYAMAN, RINGAN & AUTO FRESH 🌿',
        soundEffect: 'Spray mist hiss crisp & Sparkle magic ting',
        dialogVO: 'Sensasinya seger banget di awal, bikin siap beraktivitas seharian tanpa rasa risih.',
        notesMood: 'Gaya teks: Soft Glow Aesthetic.',
        duration: 4
      },
      {
        cameraAngle: 'Close-up (Face / Ekspresi)',
        visualAction: 'Kreator mengangkat kemasan produk di dekat jendela berawan lembut dan menatap kamera hangat.',
        popupText: 'STOK RUTINITAS DI KERANJANG BAWAH 🛒',
        soundEffect: 'Bell counter ding & Soft swoosh',
        dialogVO: 'Kalau lagi nyari produk buat ngelengkapin rutinitas kamu, cek aja di keranjang di bawah ya.',
        notesMood: 'Gaya teks: Cozy Lifestyle CTA.',
        duration: 3
      }
    ]
  },
  {
    id: 'dupe_hunter',
    name: 'Dupe Hunter (Hemat Rasa Mewah)',
    iconName: 'Gem',
    badgeText: 'DUPE HUNTER',
    description: 'Berburu alternatif produk viral berharga jauh lebih terjangkau dengan performa, finishing, atau kemasan setara versi mahal.',
    recommendedDuration: 30,
    categoryHashtags: ['#DupeAlert', '#HematCerdas', '#RacunHemat', '#WorthItBanget'],
    defaultScenes: [
      {
        cameraAngle: 'Split-Screen Multi-Angle (Dua Sudut Sekaligus)',
        visualAction: 'Layar terbagi memperlihatkan opsi mahal di kiri vs produk hemat andalan di kanan dengan pencahayaan crisp.',
        popupText: 'HARGA SEPEREMPATNYA, KUALITAS SAMA?! 🤯',
        soundEffect: 'Vine boom / Bass drop & Cash register',
        dialogVO: 'Serius masih mau keluar duit ratusan ribu kalau ternyata ada versi hematnya yang performanya nyaris kembar?',
        notesMood: 'Gaya teks: Split Price Comparison Alert.',
        duration: 3
      },
      {
        cameraAngle: 'Macro Droplet / Swatch Texture (Ultra Detail)',
        visualAction: 'Kamera makro memperlihatkan tekstur, detail material, atau finish produk saat diuji berdampingan.',
        popupText: 'TES TEKSTUR & FINISHING: 99% MIRIP! 💎',
        soundEffect: 'Camera shutter click & Sparkle magic ting',
        dialogVO: 'Lihat dari dekat deh, mulai dari detail finishing sampai kenyamanannya pas dipakai beneran gak kalah jauh.',
        notesMood: 'Gaya teks: Luxury Gold Badge.',
        duration: 4
      },
      {
        cameraAngle: 'POV / Handheld (First-Person)',
        visualAction: 'Tangan menunjukkan hasil pemakaian nyata dan mengetuk label harga hemat di layar.',
        popupText: 'HEMAT PULUHAN RIBU TIAP BULAN 💸',
        soundEffect: 'Level up victory chime & Finger snap click',
        dialogVO: 'Sisa budget-nya bisa kamu alihkan buat kebutuhan lain tanpa harus turunin standar kualitas.',
        notesMood: 'Gaya teks: Smart Buyer Calculator Tag.',
        duration: 3
      },
      {
        cameraAngle: 'Low Angle (Hero / Powerful)',
        visualAction: 'Kreator mengangkat produk dengan bangga dan menunjuk tombol keranjang bawah.',
        popupText: 'AMANKAN DUPE TERBAIK DI BAWAH! 🛒🔥',
        soundEffect: 'Cha-ching cash register & Applause',
        dialogVO: 'Mumpung belum viral dan kehabisan stok, langsung amankan di keranjang di bawah sekarang!',
        notesMood: 'Gaya teks: Bold Neon CTA.',
        duration: 3
      }
    ]
  },
  {
    id: 'cek_keranjang_viral',
    name: 'Cek Keranjang / Spill Harga Coret',
    iconName: 'Flame',
    badgeText: 'GMV VIRAL',
    description: 'Format konversi cepat khas TikTok Shop & Shopee Video: hook harga coret/voucher aktif, bukti fisik 3 detik, dan dorongan klik keranjang instan.',
    recommendedDuration: 20,
    categoryHashtags: ['#CekKeranjang', '#SpillHargaCoret', '#RacunShopee', '#TikTokShopFinds'],
    defaultScenes: [
      {
        cameraAngle: 'Snap-Zoom Product Punch (Zoom Cepat Beat Drop)',
        visualAction: 'Produk langsung disodorkan ke dekat kamera dari tangan kanan sambil tangan kiri menunjukkan ekspresi kaget melihat promo aktif.',
        popupText: 'HARGA CORET + VOUCHER MASIH NYALA! 🔥',
        soundEffect: 'Sub-bass beat drop hit & Notification ping',
        dialogVO: 'Yang dari kemarin nungguin turun harga, barusan banget ini kepotong promo plus gratis ongkir!',
        notesMood: 'Gaya teks: Flashing Red Urgent. Tempo cepat, cahaya terang bersih.',
        duration: 4
      },
      {
        cameraAngle: 'Extreme Close-up / Macro (Tekstur & Detail)',
        visualAction: 'Kamera makro memperlihatkan detail asli produk, segel/label, dan finishing material agar penonton yakin barang original.',
        popupText: 'BUKTI FISIK ASLI • NO TIPU-TIPU ✅',
        soundEffect: 'Camera shutter click & Crisp pop',
        dialogVO: 'Biar gak dikira abal-abal, lihat sendiri detail bodi dan kualitas aslinya rapi banget.',
        notesMood: 'Gaya teks: Clean Trust Badge. Fokus tajam tanpa goyang ekstrem.',
        duration: 5
      },
      {
        cameraAngle: 'POV / Handheld (First-Person)',
        visualAction: 'Demonstrasi singkat 1 fungsi utama paling menonjol langsung bekerja nyata di depan layar dalam sekali klik/oles.',
        popupText: 'SEKALI COBA LANGSUNG KERASA ⚡',
        soundEffect: 'Fast whip whoosh & Sparkle magic ting',
        dialogVO: 'Dipakainya juga praktis banget, langsung kerasa hasilnya dari pemakaian pertama.',
        notesMood: 'Gaya teks: Dynamic Bouncy. Pencahayaan natural ruangan konsisten.',
        duration: 6
      },
      {
        cameraAngle: 'Handheld Checkout Point (Arah Keranjang Kiri-Bawah)',
        visualAction: 'Kreator mengangkat produk tegak sambil menunjuk tegas ke ikon keranjang kiri-bawah layar.',
        popupText: 'AMANKAN DI KERANJANG SEBELUM NAIK! 🛒👇',
        soundEffect: 'Cha-ching cash register & Cashier barcode beep',
        dialogVO: 'Stok promonya tipis banget, langsung amankan sekarang lewat keranjang di bawah ya!',
        notesMood: 'Gaya teks: Pulsing CTA Button. Fokus konversi tinggi.',
        duration: 5
      }
    ]
  },
  {
    id: 'split_battle_harga',
    name: 'Battle Harga vs Kualitas (Worth It Check)',
    iconName: 'Scale',
    badgeText: 'WORTH IT VS',
    description: 'Uji head-to-head produk mahal vs pilihan hemat affiliate untuk memicu komentar, watch time tinggi, dan klik keranjang.',
    recommendedDuration: 30,
    categoryHashtags: ['#AduKualitas', '#WorthItCheck', '#BattleProduk', '#SmartBuyer'],
    defaultScenes: [
      {
        cameraAngle: 'Dual-Box Price & Quality Split',
        visualAction: 'Layar terbelah menampilkan pembanding harga mahal di kiri vs produk rekomendasi hemat di kanan secara sejajar.',
        popupText: 'YANG MAHAL VS INI: MENANG MANA? ⚖️',
        soundEffect: 'Record scratch freeze & Vine boom',
        dialogVO: 'Sama-sama viral, tapi harganya beda jauh. Yuk kita adu langsung biar gak salah checkout!',
        notesMood: 'Gaya teks: Split-Screen Battle Scoreboard. Kontras tajam.',
        duration: 4
      },
      {
        cameraAngle: 'Extreme Close-up / Macro (Tekstur & Detail)',
        visualAction: 'Detail tekstur, bobot, atau jahitan kedua produk dibandingkan berdampingan dari jarak dekat.',
        popupText: 'RONDE 1: DETAIL & MATERIAL 🔍',
        soundEffect: 'Camera shutter click & Bell counter ding',
        dialogVO: 'Ronde pertama soal kualitas fisik: jujur ini rapi banget, gak kelihatan murahan sama sekali.',
        notesMood: 'Gaya teks: Minimalist Clean Scoreboard.',
        duration: 6
      },
      {
        cameraAngle: 'Fixed Tripod Raw Test (Tanpa Filter & Cut)',
        visualAction: 'Kamera statis merekam uji fungsi nyata tanpa cut untuk membuktikan performa asli.',
        popupText: 'RONDE 2: TES NYATA TANPA FILTER 🧪',
        soundEffect: 'Heartbeat thud tension & Level up victory chime',
        dialogVO: 'Pas dites langsung tanpa filter, performanya bahkan nyaris imbang dengan yang harganya berkali lipat.',
        notesMood: 'Gaya teks: Clean Trust Badge. Pencahayaan rata dan jujur.',
        duration: 8
      },
      {
        cameraAngle: 'Medium Close-up (Dada ke Atas)',
        visualAction: 'Kreator menampilkan papan skor jujur dan mengangkat pemenang value terbaik menghadap kamera.',
        popupText: 'SKOR AKHIR: 9.6/10 • JELAS HEMAT! 🏆',
        soundEffect: 'Heroic fanfare / Tadaa',
        dialogVO: 'Kalau budget-nya bisa dihemat segini tapi hasilnya tetap maksimal, jelas aku pilih yang ini.',
        notesMood: 'Gaya teks: Glowing Green Emerald.',
        duration: 6
      },
      {
        cameraAngle: 'Handheld Checkout Point (Arah Keranjang Kiri-Bawah)',
        visualAction: 'Produk diangkat sejajar dada lalu jari menunjuk ke arah keranjang bawah.',
        popupText: 'PILIHAN HEMATNYA ADA DI BAWAH 🛒👇',
        soundEffect: 'Cha-ching cash register',
        dialogVO: 'Link pemenang value terbaiknya udah ku-taruh di keranjang bawah, cek sebelum promo selesai!',
        notesMood: 'Gaya teks: Bold Neon Yellow CTA.',
        duration: 6
      }
    ]
  },
  {
    id: 'shopee_racun_bundle',
    name: 'Racun Bundle & Checkout Payday',
    iconName: 'Tag',
    badgeText: 'PAYDAY DEAL',
    description: 'Spesial kampanye tanggal kembar (10.10/11.11/12.12), gajian (25), dan promo bundle hemat untuk lonjakan GMV harian.',
    recommendedDuration: 25,
    categoryHashtags: ['#PaydaySale', '#PromoTanggalKembar', '#RacunAffiliate', '#BundleHemat'],
    defaultScenes: [
      {
        cameraAngle: 'Shelf Pickup POV (Ambil dari Rak/Meja)',
        visualAction: 'Tangan cepat mengambil paket bundle produk dari meja rapi yang penuh kotak siap kirim.',
        popupText: 'EDISI PAYDAY: DAPAT BUNDLE HEMAT! 🎁',
        soundEffect: 'Shopping mall chime & Fast whip whoosh',
        dialogVO: 'Cuma pas momen gajian & tanggal kembar aja paket bundle se-hemat ini keluar lagi!',
        notesMood: 'Gaya teks: Live Commerce Price Ticker. Terang & penuh energi.',
        duration: 4
      },
      {
        cameraAngle: 'Flat Lay / Top-down (Meja Estetik)',
        visualAction: 'Isi paket bundle ditata rapi satu per satu dari tampak atas sehingga penonton melihat semua item/bonus.',
        popupText: 'SATU CHECKOUT DAPAT SEMUA INI 📦',
        soundEffect: 'Bubble pop sound & Sparkle magic ting',
        dialogVO: 'Dengan satu kali checkout, kamu udah langsung dapet paket lengkap yang kalau beli satuan jauh lebih mahal.',
        notesMood: 'Gaya teks: Dynamic Bouncy.',
        duration: 7
      },
      {
        cameraAngle: 'Quick Try-On Jump-Cut (Ganti Varian Cepat)',
        visualAction: 'Transisi cepat menunjukkan varian terlaris atau kegunaan utama produk secara ringkas dan jelas.',
        popupText: 'VARIAN TERLARIS CEPAT LUDES! ⚡',
        soundEffect: 'Finger snap click & Camera flash click & Ting',
        dialogVO: 'Favoritku yang varian ini karena paling kepake buat rutinitas harian dan gak ribet.',
        notesMood: 'Gaya teks: Kinetic Typography Fast-Cut.',
        duration: 7
      },
      {
        cameraAngle: 'Handheld Checkout Point (Arah Keranjang Kiri-Bawah)',
        visualAction: 'Kreator tersenyum membawa paket bundle lalu menunjuk ke keranjang bawah layar.',
        popupText: 'KLAIM VOUCHER & CHECKOUT SEKARANG 🛒',
        soundEffect: 'Cha-ching cash register & Applause & cheering crowd',
        dialogVO: 'Mumpung voucher promo masih bisa ditumpuk, buruan checkout lewat keranjang di bawah hari ini!',
        notesMood: 'Gaya teks: Flashing Red Urgent CTA.',
        duration: 7
      }
    ]
  },
  {
    id: 'test_ketahanan_extrim',
    name: 'Uji Ketahanan & Stress Test Real',
    iconName: 'ShieldCheck',
    badgeText: 'STRESS TEST',
    description: 'Pembuktian ekstrem tanpa rekayasa (tahan air, gosok tisu, transferproof, daya tahan) untuk meruntuhkan keraguan pembeli.',
    recommendedDuration: 25,
    categoryHashtags: ['#StressTest', '#UjiKetahanan', '#ReviewJujur', '#BuktiNyata'],
    defaultScenes: [
      {
        cameraAngle: 'Dutch Angle (Tilted / Shock Dramatis)',
        visualAction: 'Pembukaan tegang: tangan mendekatkan alat uji (tisu/air/kertas) ke produk yang sedang dipakai.',
        popupText: 'TES NYATA: TAHAN ATAU LANGSUNG GAGAL? 💦',
        soundEffect: 'Dramatic dun dun dun & Heartbeat thud tension',
        dialogVO: 'Katanya awet dan tahan dipakai seharian—daripada cuma baca klaim, mending langsung kita siksa!',
        notesMood: 'Gaya teks: High-Contrast Bold Alert.',
        duration: 4
      },
      {
        cameraAngle: 'Fixed Tripod Raw Test (Tanpa Filter & Cut)',
        visualAction: 'Pengujian langsung tanpa jump-cut: produk disemprot air, diusap tisu, atau dinyalakan maksimal.',
        popupText: 'NO CUT • NO FILTER • LIVE TEST 🔍',
        soundEffect: 'Spray mist hiss crisp & Sub-bass beat drop hit',
        dialogVO: 'Ini tanpa cut dan tanpa filter sama sekali ya, kalian bisa lihat sendiri reaksinya detik ini juga.',
        notesMood: 'Gaya teks: Clean Editorial Magazine.',
        duration: 7
      },
      {
        cameraAngle: 'Extreme Close-up / Macro (Tekstur & Detail)',
        visualAction: 'Zoom super dekat ke permukaan produk atau hasil tes yang tetap rapi/bersih/kokoh.',
        popupText: 'LIHAT HASILNYA: AMAN TERKENDALI! ✅',
        soundEffect: 'Sparkle magic ting & Success fanfare',
        dialogVO: 'Gila sih, setelah dites langsung kayak tadi hasilnya tetap rapi dan gak mengecewakan sama sekali.',
        notesMood: 'Gaya teks: Trust Badge Verified.',
        duration: 5
      },
      {
        cameraAngle: 'Close-up (Face / Ekspresi)',
        visualAction: 'Ekspresi puas sambil memverifikasi detail kemasan asli agar pembeli yakin aman dipakai harian.',
        popupText: 'LULUS UJI • RATING 9.7/10 ⭐',
        soundEffect: 'Level up victory chime',
        dialogVO: 'Kalau udah lolos uji segila ini, buat pemakaian harian jelas tenang banget.',
        notesMood: 'Gaya teks: Glowing Green Emerald.',
        duration: 4
      },
      {
        cameraAngle: 'Handheld Checkout Point (Arah Keranjang Kiri-Bawah)',
        visualAction: 'Produk ditampilkan tegak menghadap lensa sambil menunjuk keranjang di bawah.',
        popupText: 'PRODUK ASLINYA DI KERANJANG BAWAH 🛒',
        soundEffect: 'Cha-ching cash register',
        dialogVO: 'Pastikan beli yang asli biar hasilnya sama, link resminya udah ku-sematin di keranjang bawah!',
        notesMood: 'Gaya teks: Dynamic Bouncy CTA.',
        duration: 5
      }
    ]
  },
  {
    id: 'gmv_anti_gimmick',
    name: 'Anti-Gimmick / Brutal Honest Rating',
    iconName: 'Star',
    badgeText: 'HIGH TRUST',
    description: 'Menyebut 1 kekurangan kecil yang wajar di awal untuk menaikkan kredibilitas 3× lipat sebelum mengungkap 3 kelebihan telak.',
    recommendedDuration: 30,
    categoryHashtags: ['#ReviewJujur', '#NoEndorse', '#AntiGimmick', '#WajibTahu'],
    defaultScenes: [
      {
        cameraAngle: 'Front Camera / Selfie Mode (Curhat Langsung)',
        visualAction: 'Kreator menatap lurus kamera sambil memegang produk, ekspresi jujur sedikit mengernyit di awal.',
        popupText: 'JUJUR: ADA 1 KEKURANGANNYA… 🤔',
        soundEffect: 'Skeptical eyebrow pop & Comment pop-up bloop',
        dialogVO: 'Biar adil, aku bahas kekurangannya dulu sebelum kalian mutusin buat checkout barang ini.',
        notesMood: 'Gaya teks: TikTok Reply Comment Sticker. Raw smartphone natural.',
        duration: 5
      },
      {
        cameraAngle: 'Over the Shoulder (OTS)',
        visualAction: 'Menunjukkan catatan kecil/kekurangan wajar produk (misal: ukuran mungil/harus pre-order/stok warna cepat habis) secara objektif.',
        popupText: 'MINUSNYA: CUMA INI DOANG ⚠️',
        soundEffect: 'Subtle soft tap & Ting',
        dialogVO: 'Minusnya menurutku satu: stok varian favoritnya cepet banget habis kalau lagi rame promo.',
        notesMood: 'Gaya teks: Minimalist Clean.',
        duration: 6
      },
      {
        cameraAngle: 'Before-After Wipe Cut (Geser Transisi Hasil)',
        visualAction: 'Transisi geser memperlihatkan peningkatan nyata setelah produk digunakan dalam rutinitas harian.',
        popupText: 'TAPI KELEBIHANNYA BIKIN KAGET! ⚡',
        soundEffect: 'Fast whip whoosh & Sparkle magic ting',
        dialogVO: 'Tapi di luar itu, performa dan kenyamanannya beneran di atas ekspektasi buat harga segini.',
        notesMood: 'Gaya teks: Glowing Green Emerald.',
        duration: 7
      },
      {
        cameraAngle: 'Macro Droplet / Swatch Texture (Ultra Detail)',
        visualAction: 'Shot makro kualitas bahan/formula untuk memvalidasi rating tinggi yang diberikan kreator.',
        popupText: 'KENAPA TETAP WORTH IT 9.5/10 ⭐',
        soundEffect: 'Camera shutter click & Level up victory chime',
        dialogVO: 'Detail finishing dan hasil pakainya konsisten banget, pantesan banyak yang repeat order.',
        notesMood: 'Gaya teks: Clean Trust Badge.',
        duration: 6
      },
      {
        cameraAngle: 'Handheld Checkout Point (Arah Keranjang Kiri-Bawah)',
        visualAction: 'Kreator tersenyum mantap dan mengarahkan jari ke keranjang bawah.',
        popupText: 'CEK ULASAN & STOKNYA DI BAWAH 🛒',
        soundEffect: 'Cha-ching cash register',
        dialogVO: 'Coba cek sendiri ulasan pembelinya di keranjang bawah, kalau cocok langsung amankan!',
        notesMood: 'Gaya teks: Bold Neon Yellow CTA.',
        duration: 6
      }
    ]
  },
  {
    id: 'before_checkout_checklist',
    name: 'Wajib Tahu Sebelum Checkout (Buyer Guide)',
    iconName: 'ListChecks',
    badgeText: 'BUYER GUIDE',
    description: 'Panduan cepat siapa yang cocok vs kurang cocok, tips pilih varian/ukuran agar penonton merasa dibantu lalu langsung beli.',
    recommendedDuration: 30,
    categoryHashtags: ['#TipsBelanja', '#SebelumCheckout', '#RekomendasiJujur', '#CheckoutGuide'],
    defaultScenes: [
      {
        cameraAngle: 'Medium Close-up (Dada ke Atas)',
        visualAction: 'Kreator memegang produk di dekat dada dengan ekspresi ramah membantu dan teks peringatan elegan.',
        popupText: 'WAJIB CEK INI SEBELUM CHECKOUT! 📋',
        soundEffect: 'Ding notification / iPhone ping',
        dialogVO: 'Jangan langsung checkout dulu sebelum kamu tahu varian mana yang paling pas buat kebutuhanmu.',
        notesMood: 'Gaya teks: Step-by-Step Progress Bar. Rapi & bersih.',
        duration: 5
      },
      {
        cameraAngle: 'Flat Lay / Top-down (Meja Estetik)',
        visualAction: 'Menata produk beserta label/opsi ukuran atau varian agar penonton mudah membandingkan.',
        popupText: '1. SIAPA YANG PALING COCOK? ✅',
        soundEffect: 'Bubble pop sound',
        dialogVO: 'Produk ini paling cocok buat kamu yang butuh solusi praktis harian tanpa ribet.',
        notesMood: 'Gaya teks: Minimalist Clean.',
        duration: 6
      },
      {
        cameraAngle: 'Extreme Close-up / Macro (Tekstur & Detail)',
        visualAction: 'Menyorot detail fitur kunci dan cara memilih opsi terbaik (warna/size/takaran).',
        popupText: '2. TIPS PILIH VARIAN / SIZE 💡',
        soundEffect: 'Camera shutter click & Finger snap click',
        dialogVO: 'Kalau bingung pilih varian, mulai dari opsi paling best seller ini karena paling fleksibel dipakai.',
        notesMood: 'Gaya teks: Clean Editorial Magazine.',
        duration: 7
      },
      {
        cameraAngle: 'POV / Handheld (First-Person)',
        visualAction: 'Menunjukkan bukti hasil pemakaian rapi dalam 1 aksi sederhana agar penonton langsung yakin.',
        popupText: '3. HASILNYA LANGSUNG KELIHATAN ⚡',
        soundEffect: 'Sparkle magic ting',
        dialogVO: 'Dengan takaran atau cara pakai yang pas, hasilnya langsung kelihatan rapi dan awet seharian.',
        notesMood: 'Gaya teks: Glowing Green Emerald.',
        duration: 6
      },
      {
        cameraAngle: 'Handheld Checkout Point (Arah Keranjang Kiri-Bawah)',
        visualAction: 'Kreator mengangkat produk dengan senyum hangat dan menunjuk keranjang bawah.',
        popupText: 'PILIH VARIANMU DI KERANJANG! 🛒👇',
        soundEffect: 'Cha-ching cash register & Comment pop-up bloop',
        dialogVO: 'Kalau masih bingung varian, tulis di komentar atau langsung cek opsinya di keranjang bawah ya!',
        notesMood: 'Gaya teks: Pulsing CTA Button.',
        duration: 6
      }
    ]
  }
];

export const CAMERA_ANGLE_PRESETS = [
  'Hands-Only / Tangan Saja (Faceless / Tanpa Wajah)',
  'POV Hands-Only (Hanya Tangan & Produk)',
  'Top-Down Hands-Only (Tangan di Atas Meja)',
  'Hand Swatch & Application (Tangan Mengoles Produk)',
  'Unboxing Hands-Only (Buka Paket Tangan Saja)',
  '0.5x Ultra-Wide Gen-Z Selfie (Ekspresif & Dekat)',
  'Match-Cut Hand Transition (Tutup Lensa & Reveal)',
  'Snap-Zoom Product Punch (Zoom Cepat Beat Drop)',
  'Mirror Fit-Check Full Body (OOTD Kaca)',
  'Walk-and-Talk Gimbal Follow (Jalan Santai Estetik)',
  'Whip-Pan Outfit / Result Reveal (Transisi Putar)',
  'Macro Droplet / Swatch Texture (Ultra Detail)',
  'Dolly Zoom / Vertigo Reveal (Dramatis)',
  'Time-Lapse Transformation Cut (Harian / Progres)',
  'Macro Pour / Spray Slow-Motion (Cairan & Mist)',
  'Split-Frame Reaction & Product Demo',
  'Overhead Desk Tour Pan (Meja Rapi)',
  'Eye-Level (Natural Eye)',
  'Close-up (Face / Ekspresi)',
  'Extreme Close-up / Macro (Tekstur & Detail)',
  'POV / Handheld (First-Person)',
  'Over the Shoulder (OTS)',
  'Flat Lay / Top-down (Meja Estetik)',
  'Low Angle (Hero / Powerful)',
  'High Angle (Vulnerable / Aesthetic)',
  'Bird\'s Eye View (Overhead 90°)',
  'Worm\'s Eye View (Ground-Level Dramatis)',
  'Dutch Angle (Tilted / Shock Dramatis)',
  'Front Camera / Selfie Mode (Curhat Langsung)',
  'Medium Shot (Setengah Badan)',
  'Medium Close-up (Dada ke Atas)',
  'Wide Shot (Ruangan / Full Body)',
  'Side Profile 45° (Angle Samping)',
  'Mirror Reflection Shot (Kaca GRWM)',
  '360° Product Orbit / Spin (Putaran Produk)',
  'Panning & Whip Pan (Transisi Cepat)',
  'Tracking Following Shot (Gerak Mengikuti)',
  'Split-Screen Multi-Angle (Dua Sudut Sekaligus)',
  'Slow Zoom-In Push (Dramatis Fokus)',
  'Crash Zoom-Out (Efek Kaget / Reveal)',
  'Handheld Checkout Point (Arah Keranjang Kiri-Bawah)',
  'Before-After Wipe Cut (Geser Transisi Hasil)',
  'Fixed Tripod Raw Test (Tanpa Filter & Cut)',
  'Shelf Pickup POV (Ambil dari Rak/Meja)',
  'Dual-Box Price & Quality Split',
  'Quick Try-On Jump-Cut (Ganti Varian Cepat)'
];

export interface CameraAngleStyleOption {
  id: string;
  name: string;
  badge: string;
  description: string;
  recommendedAngles: string[];
}

export const CAMERA_ANGLE_STYLES: CameraAngleStyleOption[] = [
  {
    id: 'hands_only_faceless',
    name: 'Hands-Only / Hanya Tangan (Faceless UGC)',
    badge: '100% Tanpa Wajah',
    description: 'Kamera hanya menyorot pergerakan tangan dan produk secara fokus (tanpa menampakkan muka/wajah talent). Cocok untuk kreator pemalu/faceless, unboxing, demo tekstur, skincare swatch, dan tutorial.',
    recommendedAngles: [
      'Hands-Only / Tangan Saja (Faceless / Tanpa Wajah)',
      'POV Hands-Only (Hanya Tangan & Produk)',
      'Top-Down Hands-Only (Tangan di Atas Meja)',
      'Hand Swatch & Application (Tangan Mengoles Produk)',
      'Extreme Close-up / Macro (Tekstur & Detail)',
      'Flat Lay / Top-down (Meja Estetik)'
    ]
  },
  {
    id: 'dinamis_auto',
    name: 'Dinamis & Multi-Angle (Viral Fast-Cut)',
    badge: 'Rekomendasi FYP',
    description: 'Kombinasi cepat antara Hook POV, Close-up produk, Over-the-shoulder, dan Front camera selfie.',
    recommendedAngles: ['POV / Handheld (First-Person)', 'Extreme Close-up / Macro (Tekstur & Detail)', 'Over the Shoulder (OTS)', 'Medium Shot (Setengah Badan)', 'Front Camera / Selfie Mode (Curhat Langsung)']
  },
  {
    id: 'pov_handheld',
    name: 'POV & Handheld Dominan (Teman Curhat)',
    badge: 'Kreator POV',
    description: 'Sudut pandang orang pertama memegang dan mencoba produk secara langsung, terkesan teman sendiri.',
    recommendedAngles: ['POV / Handheld (First-Person)', 'Over the Shoulder (OTS)', 'Close-up (Face / Ekspresi)', 'Medium Close-up (Dada ke Atas)']
  },
  {
    id: 'macro_detail',
    name: 'Macro & Extreme Close-up Detail (Tekstur & Formula)',
    badge: 'Tekstur & Kualitas',
    description: 'Sorotan super tajam ke tekstur, packaging mewah, butiran/tetesan, swatch, dan build quality.',
    recommendedAngles: ['Extreme Close-up / Macro (Tekstur & Detail)', 'Flat Lay / Top-down (Meja Estetik)', 'Slow Zoom-In Push (Dramatis Fokus)', 'Split-Screen Multi-Angle (Dua Sudut Sekaligus)']
  },
  {
    id: 'flat_lay_desk',
    name: 'Flat Lay & Top-Down (Unboxing Meja Estetik)',
    badge: 'Aesthetic Table',
    description: 'Kamera dari atas meja estetik, rapi, memperlihatkan unboxing dan peletakan paket secara elegan.',
    recommendedAngles: ['Flat Lay / Top-down (Meja Estetik)', 'Bird\'s Eye View (Overhead 90°)', 'Extreme Close-up / Macro (Tekstur & Detail)', 'Over the Shoulder (OTS)']
  },
  {
    id: 'front_camera_vlog',
    name: 'Front Camera / Selfie Talk (Vlog Santai)',
    badge: 'Curhat & Review',
    description: 'Kamera depan HP vertikal menatap mata penonton, ekspresi mimik wajah natural dan interaktif.',
    recommendedAngles: ['Front Camera / Selfie Mode (Curhat Langsung)', 'Eye-Level (Natural Eye)', 'Close-up (Face / Ekspresi)', 'Side Profile 45° (Angle Samping)']
  },
  {
    id: 'cinematic_commercial',
    name: 'Cinematic Commercial & 360° Orbit (Iklan Mewah)',
    badge: 'Commercial Studio',
    description: 'Pergerakan kamera halus tracking, orbit spin 360°, panning, lighting dramatis, dan slow-push.',
    recommendedAngles: ['360° Product Orbit / Spin (Putaran Produk)', 'Tracking Following Shot (Gerak Mengikuti)', 'Low Angle (Hero / Powerful)', 'Slow Zoom-In Push (Dramatis Fokus)', 'Panning & Whip Pan (Transisi Cepat)']
  },
  {
    id: 'low_angle_hero',
    name: 'Low-Angle & Dynamic Hero Shot (Keren & Berwibawa)',
    badge: 'Hero Shot',
    description: 'Sudut kamera rendah mendongak ke atas, memberikan kesan produk mewah, kokoh, dan berkelas.',
    recommendedAngles: ['Low Angle (Hero / Powerful)', 'Worm\'s Eye View (Ground-Level Dramatis)', 'Medium Shot (Setengah Badan)', 'Tracking Following Shot (Gerak Mengikuti)']
  },
  {
    id: 'dutch_chaos',
    name: 'Dutch Angle & Shock Dramatis (Hook Heboh)',
    badge: 'Visual Shock',
    description: 'Sudut kamera miring sengaja untuk efek kehebohan visual, rasa panik/FOMO masalah, dan transisi dramatis.',
    recommendedAngles: ['Dutch Angle (Tilted / Shock Dramatis)', 'Crash Zoom-Out (Efek Kaget / Reveal)', 'POV / Handheld (First-Person)', 'Close-up (Face / Ekspresi)']
  },
  {
    id: 'mirror_grwm',
    name: 'Mirror Reflection Shot & GRWM (Get Ready With Me)',
    badge: 'Lifestyle OOTD',
    description: 'Pantulan cermin aesthetic memperlihatkan outfit, aplikasi makeup, parfum, atau skincare harian.',
    recommendedAngles: ['Mirror Reflection Shot (Kaca GRWM)', 'Mirror Fit-Check Full Body (OOTD Kaca)', 'Side Profile 45° (Angle Samping)', 'Eye-Level (Natural Eye)', 'Close-up (Face / Ekspresi)']
  },
  {
    id: 'genz_ultrawide_fast',
    name: 'Gen-Z 0.5x Ultra-Wide & Match-Cut Fast Pace',
    badge: 'Viral FYP 2026',
    description: 'Gaya rekaman kamera 0.5x dekat dipadu match-cut tutup lensa dan snap-zoom mengikuti beat musik viral.',
    recommendedAngles: ['0.5x Ultra-Wide Gen-Z Selfie (Ekspresif & Dekat)', 'Match-Cut Hand Transition (Tutup Lensa & Reveal)', 'Snap-Zoom Product Punch (Zoom Cepat Beat Drop)', 'Whip-Pan Outfit / Result Reveal (Transisi Putar)']
  },
  {
    id: 'split_battle_compare',
    name: 'Split-Screen Battle & Walk-and-Talk',
    badge: 'Comparison & Story',
    description: 'Kombinasi layar belah dua untuk uji produk vs kompetitor dan kamera jalan santai bercerita natural.',
    recommendedAngles: ['Split-Screen Multi-Angle (Dua Sudut Sekaligus)', 'Walk-and-Talk Gimbal Follow (Jalan Santai Estetik)', 'Macro Droplet / Swatch Texture (Ultra Detail)', 'Over the Shoulder (OTS)']
  },
  {
    id: 'soft_aesthetic_daylight',
    name: 'Soft Aesthetic & Golden Hour (Clean Girl / Cozy)',
    badge: 'Aesthetic Glow',
    description: 'Cahaya jendela pagi/sore hangat, panning lembut, komposisi bersih menenangkan ala clean-girl & daily routine.',
    recommendedAngles: ['Walk-and-Talk Gimbal Follow (Jalan Santai Estetik)', 'Flat Lay / Top-down (Meja Estetik)', 'Mirror Reflection Shot (Kaca GRWM)', 'Slow Zoom-In Push (Dramatis Fokus)']
  },
  {
    id: 'studio_macro_tech',
    name: 'Crisp Studio Commercial & Tech Detail (Minimalis Tajam)',
    badge: 'Studio Tech',
    description: 'Meja setup rapi, gerakan kamera presisi mengitari gadget/botol, sorotan slow-motion mist & detail material.',
    recommendedAngles: ['Overhead Desk Tour Pan (Meja Rapi)', 'Macro Pour / Spray Slow-Motion (Cairan & Mist)', '360° Product Orbit / Spin (Putaran Produk)', 'Extreme Close-up / Macro (Tekstur & Detail)']
  },
  {
    id: 'live_dual_energy',
    name: 'Live Commerce Host & Dynamic Framing (Checkout Cepat)',
    badge: 'Live Energy',
    description: 'Framing interaktif khas live host dengan split-frame reaksi + demo langsung dan snap-zoom menuju etalase.',
    recommendedAngles: ['Split-Frame Reaction & Product Demo', 'Front Camera / Selfie Mode (Curhat Langsung)', 'Snap-Zoom Product Punch (Zoom Cepat Beat Drop)', 'Low Angle (Hero / Powerful)']
  },
  {
    id: 'narrative_cinematic_broll',
    name: 'Narrative B-Roll & Storytelling Montage (Film Pendek)',
    badge: 'Cinematic Story',
    description: 'Rangkaian B-roll emosional, time-lapse progres pemakaian, dan transisi whip-pan untuk cerita transformasi nyata.',
    recommendedAngles: ['Time-Lapse Transformation Cut (Harian / Progres)', 'Dolly Zoom / Vertigo Reveal (Dramatis)', 'Side Profile 45° (Angle Samping)', 'Tracking Following Shot (Gerak Mengikuti)']
  },
  {
    id: 'affiliate_checkout_zoom',
    name: 'Checkout Rush & Voucher Pop Framing (GMV Boost)',
    badge: 'GMV Rush',
    description: 'Komposisi konversi agresif khas TikTok Shop & Shopee Video dengan snap-zoom produk, ruang voucher di atas, dan pointer keranjang kiri-bawah.',
    recommendedAngles: ['Snap-Zoom Product Punch (Zoom Cepat Beat Drop)', 'Extreme Close-up / Macro (Tekstur & Detail)', 'POV / Handheld (First-Person)', 'Handheld Checkout Point (Arah Keranjang Kiri-Bawah)']
  },
  {
    id: 'brutal_honest_fixed',
    name: 'Fixed Tripod Honest Test (Raw Tanpa Filter)',
    badge: 'Raw Trust',
    description: 'Kamera statis jujur tanpa efek berlebih untuk membuktikan produk bekerja asli—tingkat kepercayaan pembeli tertinggi.',
    recommendedAngles: ['Fixed Tripod Raw Test (Tanpa Filter & Cut)', 'Front Camera / Selfie Mode (Curhat Langsung)', 'Extreme Close-up / Macro (Tekstur & Detail)', 'Medium Close-up (Dada ke Atas)']
  },
  {
    id: 'before_after_swipe',
    name: 'Wipe / Snap Before-After Split (Bukti Instan)',
    badge: 'Proof Wipe',
    description: 'Transisi geser dan layar terbelah yang menonjolkan perubahan visual seketika dari kondisi awal ke hasil akhir.',
    recommendedAngles: ['Before-After Wipe Cut (Geser Transisi Hasil)', 'Dual-Box Price & Quality Split', 'Close-up (Face / Ekspresi)', 'Handheld Checkout Point (Arah Keranjang Kiri-Bawah)']
  },
  {
    id: 'payday_haul_fast',
    name: 'Quick-Haul Unboxing & Try-On Cut (Racun Massal)',
    badge: 'Haul Cut',
    description: 'Ritme cepat pamer banyak varian/bundle sekaligus untuk promo tanggal kembar dan gajian tanpa bikin penonton bosan.',
    recommendedAngles: ['Shelf Pickup POV (Ambil dari Rak/Meja)', 'Flat Lay / Top-down (Meja Estetik)', 'Quick Try-On Jump-Cut (Ganti Varian Cepat)', 'Handheld Checkout Point (Arah Keranjang Kiri-Bawah)']
  },
  {
    id: 'phone_back_pov_shelf',
    name: 'Store / Shelf POV Pickup (Nemu Harta Karun)',
    badge: 'Finds POV',
    description: 'Sensasi sudut pandang menemukan barang viral tersembunyi langsung dari rak/meja untuk efek FOMO & rasa penasaran.',
    recommendedAngles: ['Shelf Pickup POV (Ambil dari Rak/Meja)', 'POV / Handheld (First-Person)', 'Slow Zoom-In Push (Dramatis Fokus)', 'Extreme Close-up / Macro (Tekstur & Detail)']
  },
  {
    id: 'side_by_side_stress',
    name: 'Dual-Camera Macro Stress Test (Uji Nyata)',
    badge: 'Stress Cam',
    description: 'Kombinasi kotak perbandingan harga/kualitas dan bidikan tripod statis untuk tes air, tisu, transfer, dan ketahanan.',
    recommendedAngles: ['Dual-Box Price & Quality Split', 'Fixed Tripod Raw Test (Tanpa Filter & Cut)', 'Macro Droplet / Swatch Texture (Ultra Detail)', 'Dutch Angle (Tilted / Shock Dramatis)']
  }
];

export const VOICE_TONE_OPTIONS: VoiceToneOption[] = [
  {
    id: 'bestie_curhat',
    name: 'Santai, Mengalir & Natural (Teman Curhat)',
    badge: 'Bestie Natural',
    pacing: 'Sedang • Hangat',
    description: 'Ngobrol akrab kayak lagi curhat ke sahabat sendiri, tanpa nada jualan kaku.',
    directive: 'Gunakan diksi percakapan sehari-hari Indonesia ("aku/kamu", "jujur", "deh", "sih"), kalimat mengalir santai seolah sedang voice note ke teman dekat.',
    sampleOpener: 'Jujur awalnya aku gak ekspek bakal kepake sesering ini sih...'
  },
  {
    id: 'spill_fyp_enerjik',
    name: 'Spill Racun Enerjik & Hype (Fast-Cut FYP)',
    badge: 'Spill FYP',
    pacing: 'Cepat • Antusias',
    description: 'Tempo lincah, ekspresif, cocok untuk video racun belanja dengan cut cepat dan beat musik.',
    directive: 'Gunakan tempo kalimat pendek-pendek, enerjik, antusias tinggi, ekspresi kagum otentik tanpa terdengar dibuat-buat.',
    sampleOpener: 'Fix kalian wajib masukin ini ke wishlist sebelum stoknya ilang lagi!'
  },
  {
    id: 'skeptis_plot_twist',
    name: 'Skeptis Jadi Yakin (Review Jujur Tanpa Endorse)',
    badge: 'Plot Twist',
    pacing: 'Sedang • Kritis',
    description: 'Dimulai dari rasa ragu atau komentar objektif lalu berubah takjub setelah uji coba nyata.',
    directive: 'Mulai dengan nada kritis/ragu, tampilkan observasi jujur (termasuk detail minus kecil bila perlu), lalu tutup dengan konklusi meyakinkan berbasis bukti.',
    sampleOpener: 'Tadinya ku-kira cuma menang viral doang, ternyata pas dites seminggu...'
  },
  {
    id: 'storytelling_emosional',
    name: 'Storytelling Emosional & Problem Solver',
    badge: 'Storytime',
    pacing: 'Mengalir • Empatik',
    description: 'Membangun kedekatan lewat cerita kegelisahan sebelum menemukan solusi nyata.',
    directive: 'Gunakan alur cerita awal-konflik-pencerahan, sentuh rasa frustrasi spesifik audiens secara empatik sebelum masuk ke manfaat produk.',
    sampleOpener: 'Dulu tiap mau berangkat selalu keteteran, sampai akhirnya nemu jalan keluar ini.'
  },
  {
    id: 'edukatif_expert',
    name: 'Edukatif, Kredibel & Berwibawa (Dokter / Expert)',
    badge: 'Expert / Lab',
    pacing: 'Tenang • Jelas',
    description: 'Berbasis fakta, komposisi bahan, mekanisme kerja, dan uji pemakaian yang rapi.',
    directive: 'Gunakan bahasa informatif yang mudah dipahami, sebut alasan logis/cara kerja produk secara tenang, objektif, dan terpercaya tanpa overclaim.',
    sampleOpener: 'Biar gak asal fomo, yuk pahami dulu kenapa formulanya bekerja seefektif ini.'
  },
  {
    id: 'genz_witty',
    name: 'Gen-Z Witty, Sat-Set & Sarkas Halus',
    badge: 'Gen-Z Sat-Set',
    pacing: 'Cepat • Snappy',
    description: 'Singkat, punchy, pakai humor tipis dan bahasa anak muda kekinian yang langsung ke inti.',
    directive: 'Gunakan gaya bahasa Gen-Z yang lincah ("sat-set", "literally", "valid no debat"), kalimat padat bebas basa-basi, dan transisi witty.',
    sampleOpener: 'No drama no ribet, 10 detik kelar dan hasilnya udah cakep.'
  },
  {
    id: 'asmr_bisik',
    name: 'Soft-Spoken, ASMR Bisik & Sensory',
    badge: 'ASMR Sensory',
    pacing: 'Pelan • Intimate',
    description: 'Suara pelan/bisikan dekat mic menonjolkan bunyi kemasan, tekstur, dan rasa rileks.',
    directive: 'Buat kalimat pendek bernada lembut/bisikan di dekat mic, arahkan perhatian penonton ke suara foley (klik, crinkle, tuang, oles) dan sensasi tekstur.',
    sampleOpener: '(Bisik pelan) Dengerin bunyi segelnya dulu... terus lihat teksturnya pas disentuh.'
  },
  {
    id: 'live_commerce_urgent',
    name: 'Live Commerce Host & FOMO Mendesak',
    badge: 'Live Host',
    pacing: 'Cepat • Persuasif',
    description: 'Vokal bertenaga khas host live shopping, menyorot nilai bundle, voucher, dan kelangkaan stok.',
    directive: 'Gunakan energi host live shopping yang hangat namun mendesak: soroti value promo, bonus, dan urgensi stok menipis secara natural.',
    sampleOpener: 'Yang kemarin kehabisan pas live, barusan etalasenya baru restock lagi nih!'
  },
  {
    id: 'komedi_sketsa',
    name: 'Komedi Ekspresif, Blunder & Drama Sketsa',
    badge: 'Komedi Viral',
    pacing: 'Dinamis • Ekspresif',
    description: 'Penuh punchline lucu, ekspresi kaget, atau dialog dua sisi yang memancing komentar.',
    directive: 'Buat dialog jenaka, reaksi kaget spontan, atau percakapan dua karakter kontras yang menghibur sambil menonjolkan fungsi produk.',
    sampleOpener: 'Lah kok bisa secepet itu?! Kenapa gak bilang dari kemarin sih!'
  },
  {
    id: 'quiet_luxury',
    name: 'Quiet Luxury, Elegan & Berkelas',
    badge: 'High-End Chic',
    pacing: 'Tenang • Berkelas',
    description: 'Pemilihan kata rapi, berwibawa, halus, fokus pada craftsmanship dan pengalaman premium.',
    directive: 'Gunakan diksi elegan, tenang, tidak berteriak, tonjolkan detail material, ketahanan, dan kesan mewah yang effortless.',
    sampleOpener: 'Detail kecil kayak gini yang bikin pemakaian harian terasa jauh lebih refined.'
  },
  {
    id: 'smart_buyer_math',
    name: 'Smart Buyer & Hitung-Hitungan Hemat',
    badge: 'Value Logic',
    pacing: 'Lugas • Rasional',
    description: 'Menyentuh logika penghematan biaya/waktu per hari dan perbandingan kualitas vs harga.',
    directive: 'Sajikan hitungan logis biaya per hari atau perbandingan nilai vs alternatif mahal sehingga audiens merasa cerdas jika membeli.',
    sampleOpener: 'Kalau dihitung cuma seribuan sehari, tapi awetnya bisa berbulan-bulan.'
  },
  {
    id: 'reply_netizen_qa',
    name: 'Balas Komentar Netizen (Q&A Interaktif)',
    badge: 'Reply Comment',
    pacing: 'Interaktif • Akrab',
    description: 'Terasa seperti langsung menjawab pertanyaan spesifik di kolom komentar.',
    directive: 'Buka dan alirkan kalimat seperti merespons langsung pertanyaan netizen ("Buat yang kemarin nanya..."), lalu tunjukkan bukti nyatanya.',
    sampleOpener: 'Buat yang kemarin nanya tahan berapa jam di kolom komentar, nih buktinya!'
  },
  {
    id: 'soft_aesthetic_poetic',
    name: 'Soft Aesthetic, Hangat & Poetic Lifestyle',
    badge: 'Cozy Aesthetic',
    pacing: 'Lembut • Hangat',
    description: 'Kalimat puitis ringan yang menyatu dengan daily vlog menenangkan dan visual golden hour.',
    directive: 'Gunakan kalimat hangat, puitis ringan, menenangkan, fokus pada mood baik dan kenyamanan rutinitas sehari-hari.',
    sampleOpener: 'Hal kecil di pagi hari yang selalu berhasil bikin mood balik lagi.'
  },
  {
    id: 'direct_hard_selling',
    name: 'To-The-Point Hard Selling (Langsung Bukti)',
    badge: 'Direct CTA',
    pacing: 'Tegas • Padat',
    description: 'Tanpa basa-basi, detik 1 langsung lihat masalah + solusi + keunggulan + ajakan checkout.',
    directive: 'Langsung ke inti masalah, tunjukkan fungsi utama secara padat dan jelas, serta akhiri dengan CTA konversi yang kuat.',
    sampleOpener: 'Butuh solusi yang langsung kelihatan hasilnya tanpa ribet? Ini jawabannya.'
  }
];

export interface ExtendedPersonaOption {
  id: string;
  name: string;
  genderGroup: 'Affiliate & Live' | 'Wanita' | 'Pria' | 'Niche & Profesi' | 'Semua';
  icon: string;
  badge: string;
  description: string;
  sampleGreeting: string;
}

export const EXTENDED_PERSONAS: ExtendedPersonaOption[] = [
  // KELOMPOK AFFILIATE & LIVE (HIGH-GMV SHOPEE & TIKTOK 2026)
  {
    id: 'Host Live Commerce Enerjik (Flash Sale Closer)',
    name: 'Host Live Commerce Enerjik (Flash Sale Closer)',
    genderGroup: 'Affiliate & Live',
    icon: '🎙️',
    badge: 'Top Closer',
    description: 'Vokal antusias khas host live shopping, sat-set menyorot promo, bonus bundle, voucher, dan stok tipis agar penonton langsung checkout.',
    sampleGreeting: 'Yang kemarin kehabisan pas live, barusan etalasenya kebuka lagi lengkap sama voucher gratis ongkir!'
  },
  {
    id: 'Affiliator Racun Shopee Video (Ratu Voucher)',
    name: 'Affiliator Racun Shopee Video (Ratu Voucher)',
    genderGroup: 'Affiliate & Live',
    icon: '🛍️',
    badge: 'Shopee GMV',
    description: 'Jago racun hemat Shopee Video: jeli harga coret, cashback, gratis ongkir, ulasan bintang 5, dan alur bukti cepat.',
    sampleGreeting: 'Fix racun Shopee minggu ini! Harga coretnya lagi miring parah plus bisa tumpuk voucher di bawah.'
  },
  {
    id: 'Reviewer Jujur Anti-Endorse (Brutal Honest)',
    name: 'Reviewer Jujur Anti-Endorse (Brutal Honest)',
    genderGroup: 'Affiliate & Live',
    icon: '⚖️',
    badge: 'High Trust',
    description: 'Berani sebut 1 kekurangan wajar di awal agar kepercayaan melonjak 3× lipat sebelum membongkar bukti kelebihan nyatanya.',
    sampleGreeting: 'Biar adil aku spill dulu minusnya yang bikin agak kaget, baru abis itu lihat hasil uji nyatanya!'
  },
  {
    id: 'Pemburu Promo & Tanggal Kembar (Smart Buyer)',
    name: 'Pemburu Promo & Tanggal Kembar (Smart Buyer)',
    genderGroup: 'Affiliate & Live',
    icon: '🏷️',
    badge: 'Deal Hunter',
    description: 'Logika hitung-hitungan hemat biaya per hari, jago berburu bundle payday & tanggal kembar 10.10/11.11/12.12.',
    sampleGreeting: 'Kalau dihitung cuma seribuan sehari tapi awet berbulan-bulan, mending amankan pas promo payday sekarang!'
  },
  {
    id: 'Kakak Spill Barang Viral (FYP Trendsetter)',
    name: 'Kakak Spill Barang Viral (FYP Trendsetter)',
    genderGroup: 'Affiliate & Live',
    icon: '🔥',
    badge: 'Viral FYP',
    description: 'Gaya akrab cepat & ekspresif seperti kakak/bestie yang selalu duluan nemu produk FYP sebelum sold out.',
    sampleGreeting: 'Sumpah kenapa baru lewat FYP aku sekarang?! Udah ditanyain tiga temen gara-gara kelihatan cakep banget!'
  },
  {
    id: 'Bunda Review Dapur & Rumah Tangga (Best Seller)',
    name: 'Bunda Review Dapur & Rumah Tangga (Best Seller)',
    genderGroup: 'Affiliate & Live',
    icon: '🏠',
    badge: 'Home GMV',
    description: 'Top converter kategori home & living: fokus kepraktisan kerja rumah, rapi estetik, awet dipakai keluarga, dan ramah kantong.',
    sampleGreeting: 'Bunda wajib punya satu di rumah! Kerja beres-beres yang tadinya bikin capek jadi kelar sat-set.'
  },
  {
    id: 'Kreator Unboxing & Try-On Cepat (Multi-Varian)',
    name: 'Kreator Unboxing & Try-On Cepat (Multi-Varian)',
    genderGroup: 'Affiliate & Live',
    icon: '📦',
    badge: 'Haul Fast',
    description: 'Pacing lincah bongkar paket lalu langsung coba beberapa varian warna/ukuran agar pembeli yakin memilih tanpa ragu.',
    sampleGreeting: 'Aku borong tiga varian sekaligus biar kalian bisa lihat bedanya langsung sebelum checkout!'
  },
  {
    id: 'Expert Perbandingan & Edukasi Bahan (Trust Closer)',
    name: 'Expert Perbandingan & Edukasi Bahan (Trust Closer)',
    genderGroup: 'Affiliate & Live',
    icon: '🔬',
    badge: 'Proof First',
    description: 'Tenang, tajam, berbasis perbandingan spesifikasi/kandungan & hasil uji sehingga produk terasa wajib dibeli secara rasional.',
    sampleGreeting: 'Jangan asal tergiur iklan. Yuk bandingin kandungan dan hasil tesnya langsung biar duitmu gak kebuang.'
  },

  // KELOMPOK WANITA
  {
    id: 'Wanita Muda / Gen Z',
    name: 'Wanita Muda / Gen Z',
    genderGroup: 'Wanita',
    icon: '👱‍♀️',
    badge: 'Gen Z Trendy',
    description: 'Mahasiswi / remaja aktif, gaya bicara ceria, ekspresif, bahasa gaul santai, vibes FYP TikTok.',
    sampleGreeting: 'Jujur nyesel baru tahu produk ini sekarang, pantesan temen-temen kampus pada pakai semua!'
  },
  {
    id: 'Hijaber Trendy / Muslimah Modern',
    name: 'Hijaber Trendy / Muslimah Modern',
    genderGroup: 'Wanita',
    icon: '🧕',
    badge: 'Muslimah Chic',
    description: 'Anggun, sopan, modis, estetik, islami modern, terpercaya, dan sangat relatable.',
    sampleGreeting: 'Assalamu\'alaikum sahabat! Mau spill rahasia praktis buat rutinitas harian yang aman & halal.'
  },
  {
    id: 'Ibu Muda / Mama Hemat Cerdas',
    name: 'Ibu Muda / Mama Hemat Cerdas',
    genderGroup: 'Wanita',
    icon: '👩‍👧',
    badge: 'Smart Mom',
    description: 'Fokus kepraktisan keluarga, solusi rumah tangga, teliti budget, ramah dan solutif.',
    sampleGreeting: 'Emak-emak wajib kumpul! Nemuin solusi yang bikin hemat waktu dan dompet tetap aman.'
  },
  {
    id: 'Wanita Karir / Corporate Office',
    name: 'Wanita Karir / Corporate Office',
    genderGroup: 'Wanita',
    icon: '👩‍💼',
    badge: 'Corporate SCBD',
    description: 'Pekerja kantor padat aktivitas, profesional santai, butuh produk sat-set efisien.',
    sampleGreeting: 'Buat yang kerjanya 9 to 5 kayak aku, produk satu ini beneran penyelamat hidup!'
  },
  {
    id: 'Beauty & Skincare Junkie',
    name: 'Beauty & Skincare Junkie',
    genderGroup: 'Wanita',
    icon: '✨',
    badge: 'Skincare Expert',
    description: 'Pakar kandungan, bedah formula, review tekstur mendalam, skin barrier & glowing goals.',
    sampleGreeting: 'Jangan asal fomo! Ini hasil aku uji langsung ingredients-nya selama 2 minggu.'
  },
  {
    id: 'Ibu Hamil & Menyusui (Busui)',
    name: 'Ibu Hamil & Menyusui (Busui)',
    genderGroup: 'Wanita',
    icon: '🤱',
    badge: 'Busui Friendly',
    description: 'Peduli keamanan formula lembut, tanpa zat kimia keras, aman untuk janin & bayi, penuh perhatian.',
    sampleGreeting: 'Bunda yang lagi hamil atau menyusui, wajib tahu produk aman yang no-toxic ini!'
  },
  {
    id: 'Fashion Stylist / OOTD Enthusiast',
    name: 'Fashion Stylist / OOTD Enthusiast',
    genderGroup: 'Wanita',
    icon: '👗',
    badge: 'Fashion & Style',
    description: 'Percaya diri tinggi, padu padan warna outfit, tips visual proporsi tubuh, up-to-date tren.',
    sampleGreeting: 'Spill outfit dan rahasia styling hari ini yang bikin look auto kelihatan mahal!'
  },
  {
    id: 'Gadis Desa / Hidup Asri & Alami',
    name: 'Gadis Desa / Hidup Asri & Alami',
    genderGroup: 'Wanita',
    icon: '🌿',
    badge: 'Natural & Organik',
    description: 'Vibes sejuk, bersahaja, jujur apa adanya, dekat alam, mengutamakan bahan herbal alami.',
    sampleGreeting: 'Dari alam langsung buat kalian yang pengen hasil sehat alami tanpa efek samping aneh-aneh.'
  },

  // KELOMPOK PRIA
  {
    id: 'Pria Dewasa / Bapak Relatable',
    name: 'Pria Dewasa / Bapak Relatable',
    genderGroup: 'Pria',
    icon: '👨',
    badge: 'Bapak Santai',
    description: 'Masalah perut buncit, lelah kerja, humoris, to-the-point, no ribet.',
    sampleGreeting: 'Kancing kemeja udah pada mau lepas? Tenang, ini trik santai yang beneran ampuh.'
  },
  {
    id: 'Pria Muda / Gen Z Bro',
    name: 'Pria Muda / Gen Z Bro',
    genderGroup: 'Pria',
    icon: '👦',
    badge: 'Kasual & Sat-set',
    description: 'Cowok muda santai, suka nongkrong, OOTD simpel, bahasa lugas dan blak-blakan.',
    sampleGreeting: 'Bro, daripada lu buang duit buat barang abal-abal, cobain yang udah pasti worth it.'
  },
  {
    id: 'Pria Grooming & Maskulin',
    name: 'Pria Grooming & Maskulin',
    genderGroup: 'Pria',
    icon: '🧔',
    badge: 'Gentleman Clean',
    description: 'Perawatan pria, parfum wangi, rapi, karismatik, percaya diri tinggi.',
    sampleGreeting: 'First impression cowok itu dari wangi dan kerapihan. Ini senjata rahasia harian gue.'
  },
  {
    id: 'Cowok Gym & Fitness Bro',
    name: 'Cowok Gym & Fitness Bro',
    genderGroup: 'Pria',
    icon: '💪',
    badge: 'Gym & Muscle',
    description: 'Disiplin latihan, meal prep, intake nutrisi, progres pembentukan tubuh, semangat bugar.',
    sampleGreeting: 'Progress badan lu stuck? Jangan cuma ngegym, perhatiin nutrisi ini bro!'
  },
  {
    id: 'Otomotif & Bikers / Car Enthusiast',
    name: 'Otomotif & Bikers / Car Enthusiast',
    genderGroup: 'Pria',
    icon: '🏍️',
    badge: 'Rider & Auto',
    description: 'Detailing kendaraan kinclong, modifikasi fungsional, performa mesin, bahasa komunitas rider.',
    sampleGreeting: 'Buat yang sayang sama tunggangan motor atau mobil, ini racun perawatan paling kinclong.'
  },

  // KELOMPOK NICHE & PROFESI
  {
    id: 'Dokter / Tenaga Medis / Ahli Edukasi',
    name: 'Dokter / Tenaga Medis / Ahli Edukasi',
    genderGroup: 'Niche & Profesi',
    icon: '🩺',
    badge: 'Edukasi Ilmiah & BPOM',
    description: 'Fakta medis terpercaya, validasi BPOM/Kemenkes, netral, objektif, menjunjung bukti ilmiah.',
    sampleGreeting: 'Sebagai tenaga medis, saya sering ditanya soal produk ini. Mari kita bedah faktanya secara klinis.'
  },
  {
    id: 'Mahasiswa Hemat / Anak Kosan',
    name: 'Mahasiswa Hemat / Anak Kosan',
    genderGroup: 'Niche & Profesi',
    icon: '🎒',
    badge: 'Hemat Anak Kos',
    description: 'Solusi hemat akhir bulan, serbaguna, instan praktis, ramah kantong pelajar.',
    sampleGreeting: 'Anak kos merapat! Nemu barang sakti seharga nasi padang yang faedahnya luar biasa!'
  },
  {
    id: 'Tech & Gadget Enthusiast',
    name: 'Tech & Gadget Enthusiast',
    genderGroup: 'Niche & Profesi',
    icon: '🎧',
    badge: 'Setup & Gadget',
    description: 'Setup meja minimalis, fungsional, analisis spek tajam, kualitas audio & build.',
    sampleGreeting: 'Buat upgrade setup desk kalian, periferal yang satu ini punya fitur gila di kelas harganya.'
  },
  {
    id: 'Gamer & Streamer',
    name: 'Gamer & Streamer',
    genderGroup: 'Niche & Profesi',
    icon: '🎮',
    badge: 'Gaming & RGB',
    description: 'Suasana RGB neon, headset, reaksi heboh spontan, bahasa gamer, no-lag performance.',
    sampleGreeting: 'Yo what\'s up chat! Pas lagi push rank kemarin gue nemu device yang bikin gameplay makin licin!'
  },
  {
    id: 'UMKM / Owner Brand & Pejuang Usaha',
    name: 'UMKM / Owner Brand & Pejuang Usaha',
    genderGroup: 'Niche & Profesi',
    icon: '📦',
    badge: 'Karya Lokal & UMKM',
    description: 'Cerita di balik layar pembuatan, packing rapi dengan cinta, bangga buatan anak bangsa.',
    sampleGreeting: 'Dari garasi kecil sampai bisa kirim ribuan paket, terima kasih udah dukung produk lokal ini!'
  },
  {
    id: 'Foodie & Kuliner / Home Chef',
    name: 'Foodie & Kuliner / Home Chef',
    genderGroup: 'Niche & Profesi',
    icon: '🍳',
    badge: 'Review Rasa & ASMR',
    description: 'Doyan ngemil, review jujur cita rasa, ekspresi mengunyah ASMR dan masak praktis.',
    sampleGreeting: 'Dengerin suara renyahnya! Rasanya nendang pol dan gak pelit bumbu sama sekali.'
  },
  {
    id: 'Traveler / Backpacker & Petualang',
    name: 'Traveler / Backpacker & Petualang',
    genderGroup: 'Niche & Profesi',
    icon: '✈️',
    badge: 'Outdoor & Jalan-jalan',
    description: 'Ringkas, tahan banting, anti-ribet saat bepergian, esensial koper & ransel.',
    sampleGreeting: 'Barang wajib yang selalu gue bawa pas solo traveling. Gak makan tempat dan super penyelamat!'
  },
  {
    id: 'Pet Parent / Pecinta Hewan',
    name: 'Pet Parent / Pecinta Hewan',
    genderGroup: 'Niche & Profesi',
    icon: '🐾',
    badge: 'Cat & Dog Parent',
    description: 'Penyayang anabul, perhatian pada gizi, kebersihan bulu, kesehatan & tingkah lucu hewan peliharaan.',
    sampleGreeting: 'Anabul kalian rewel? Semenjak dikasih ini makannya jadi lahap dan bulunya makin lebat!'
  },
  {
    id: 'Minimalis & Eco-Friendly Lifestyle',
    name: 'Minimalis & Eco-Friendly Lifestyle',
    genderGroup: 'Niche & Profesi',
    icon: '🌱',
    badge: 'Mindful Living',
    description: 'Zero waste, mindful spending, kualitas awet jangka panjang, bersih dan fungsional.',
    sampleGreeting: 'Gak perlu beli banyak barang, cukup satu yang berkualitas dan ramah lingkungan kayak gini.'
  },

  {
    id: 'Kreator Faceless / Hanya Tangan (Tanpa Muka)',
    name: 'Kreator Faceless / Hanya Tangan (Tanpa Muka)',
    genderGroup: 'Niche & Profesi',
    icon: '🤲',
    badge: '100% Tangan Saja (Faceless)',
    description: 'Kreator yang 100% fokus visual pada tangan memegang produk, unboxing meja, swatch tekstur, tanpa menampakkan wajah talent sama sekali.',
    sampleGreeting: 'Nemu produk yang packaging dan teksturnya beneran se-satisfying ini pas dicoba langsung di tangan!'
  },

  // NETRAL UNIVERSAL
  {
    id: 'Semua (Netral Universal)',
    name: 'Semua (Netral Universal)',
    genderGroup: 'Semua',
    icon: '👥',
    badge: 'Universal',
    description: 'Gaya umum bersahabat, luwes untuk segala jenis produk, umur, dan audiens.',
    sampleGreeting: 'Halo semuanya! Hari ini aku mau review jujur produk yang lagi banyak diomongin orang.'
  }
];

// Richly categorized SFX library
export const SFX_CATEGORIES = [
  {
    category: 'Meme & Reaksi Viral',
    items: [
      'Vine boom / Bass drop',
      'Record scratch freeze',
      'Dramatic dun dun dun',
      'Cartoon slide whistle',
      'Wah-wah fail horn',
      'Air horn blast',
      'Gasp sound effect',
      'Bruh sound effect',
      'Cartoon laugh & chuckle',
      'Heroic fanfare / Tadaa',
      'Anime gasp & sparkle',
      'Skeptical eyebrow pop'
    ]
  },
  {
    category: 'ASMR & Foley Nyata',
    items: [
      'Tape slicing crisp',
      'Paper crinkle ASMR',
      'Sachet tear crisp',
      'Cream squeeze squish',
      'Pouring water swirl',
      'Stirring cup ting',
      'Gentle box tapping ASMR',
      'Crisp plastic peel sound',
      'Keyboard typing clicky',
      'Whisper mic brush',
      'Crunchy bite ASMR',
      'Glass clink ting',
      'Magnetic lid snap click',
      'Spray mist hiss crisp',
      'Fabric rustle fit-check'
    ]
  },
  {
    category: 'Transisi & Beat Drop',
    items: [
      'Fast whip whoosh',
      'Heavy cinematic swoosh',
      'Sub-bass beat drop hit',
      'Riser tension swoosh',
      'Match-cut hand slap whoosh',
      'Finger snap click',
      'Camera shutter click',
      'Camera flash click & Ting',
      'Glitch distortion static',
      'Wind gust breeze',
      'Bubble pop sound'
    ]
  },
  {
    category: 'Komersial, Notifikasi & Konversi',
    items: [
      'Cha-ching cash register',
      'Cashier barcode beep',
      'Ding notification / iPhone ping',
      'Comment pop-up bloop',
      'Bell counter ding',
      'Level up victory chime',
      'Sparkle magic ting',
      'Success fanfare',
      'Heartbeat thud tension',
      'Applause & cheering crowd',
      'Shopping mall chime'
    ]
  }
];

export const SFX_PRESETS = SFX_CATEGORIES.flatMap((c) => c.items);

// Rich VO Delivery Tones for Indonesian UGC (Varied & Non-Monotonous)
export const VO_TONE_PRESETS = [
  {
    name: 'Spontan Kaget ("Beneran Se-ngaruh Ini?!")',
    badge: 'Reaksi Asli',
    example: 'Bentar deh... kok baru kali ini aku nemu yang hasilnya langsung kelihatan di pemakaian pertama?!',
    style: 'Spontan, natural tanpa nada iklan, seperti baru sadar pas lagi ngerekam.'
  },
  {
    name: 'Storytelling Curhat Sahabat',
    badge: 'Curhat',
    example: 'Jujur awalnya aku skeptis banget karena sering lewat FYP, eh pas nyoba sendiri malah keterusan...',
    style: 'Emosional, hangat, terkesan curhat rahasia ke teman dekat.'
  },
  {
    name: 'Balas Komentar / Q&A Netizen',
    badge: 'Reply Netizen',
    example: 'Buat yang kemarin nanyain di kolom komentar awetnya berapa lama, nih aku tes langsung depan kalian!',
    style: 'Interaktif, membangun percakapan dua arah dengan audiens TikTok/Reels.'
  },
  {
    name: 'Plot Twist / Skeptis Jadi Cinta',
    badge: 'Plot Twist',
    example: 'Tadinya udah hampir aku kasih ke adek karena kirain biasa aja, untung sempet ku-tes dua kali lagi!',
    style: 'Memiliki kejutan di tengah kalimat untuk mempertahankan retensi penonton.'
  },
  {
    name: 'Smart Buyer / Hitung-Hitungan Hemat',
    badge: 'Value Logic',
    example: 'Kalau diitung-itung cuma modal dua ribuan per hari, tapi kualitasnya ngalahin yang harganya tiga kali lipat.',
    style: 'Rasional, menyentuh logika penghematan tanpa terkesan murahan.'
  },
  {
    name: 'Hard-Selling FOMO & Restock',
    badge: 'FOMO Hype',
    example: 'Minggu lalu ludes dalam dua jam! Mumpung stoknya baru muncul lagi di etalase, mending amankan sekarang.',
    style: 'Energi tinggi, tempo cepat, mendesak audiens segera checkout.'
  },
  {
    name: 'ASMR Bisik Intimate',
    badge: 'ASMR',
    example: '(Bisik pelan di dekat mic) Dengerin suara klik segelnya... terus lihat teksturnya pas jatuh di kulit.',
    style: 'Suara bisikan halus, tempo tenang, menonjolkan detail sensori & foley.'
  },
  {
    name: 'Review Lab / Bedah Fakta Objektif',
    badge: 'Edukatif',
    example: 'Setelah aku cek komposisi dan uji ketahanannya selama 14 hari, ada dua hal yang bikin produk ini unggul.',
    style: 'Kredibel, tenang, jelas, nada informatif tanpa gimmick berlebihan.'
  },
  {
    name: 'Gen-Z Fast Cut & Sat-Set',
    badge: 'Gen-Z Cepat',
    example: 'No drama, no ribet: tinggal buka, pakai 10 detik, hasilnya udah rapi siap keluar rumah.',
    style: 'Lugas, ritme cepat mengikuti fast-cut transisi video pendek.'
  },
  {
    name: 'Reverse Psychology (Larangan Unik)',
    badge: 'Anti-Nyesel',
    example: 'Serius, jangan beli ini dulu kalau kamu belum siap ditanyain temen sekantor pakai produk apa!',
    style: 'Pancingan psikologis terbalik yang memicu rasa penasaran tinggi.'
  },
  {
    name: 'Bapak-Bapak / Ibu-Ibu Relatable',
    badge: 'Keluarga',
    example: 'Kelihatannya sepele, tapi semenjak ada barang ini di rumah urusan pagi-pagi gak pernah keteteran lagi.',
    style: 'Sederhana, jujur, hangat, fokus ke solusi nyata sehari-hari.'
  },
  {
    name: 'Sketsa Komedi / Dialog Dua Karakter',
    badge: 'Lucu / Sketsa',
    example: 'Lah kok bisa semulus itu?! Bilang kek dari kemarin, gak perlu gue capek-capek cari ke mana-mana!',
    style: 'Ekspresif, humoris, memancing tawa dan kolom komentar ramai.'
  },
  {
    name: 'Live Commerce Energy (Closing Cepat)',
    badge: 'Live Host',
    example: 'Voucher gratis ongkirnya masih nyala di keranjang bawah tuh, klik sekarang sebelum etalasenya ke-lock!',
    style: 'Vokal lantang, antusias, mengarahkan jari penonton langsung klik keranjang.'
  },
  {
    name: 'Soft Aesthetic / Poetic Lifestyle',
    badge: 'Aesthetic',
    example: 'Hal kecil di pagi hari yang bikin suasana hati jauh lebih tenang sebelum mulai aktivitas padat.',
    style: 'Lembut, menenangkan, cocok untuk video daily vlog atau produk estetik.'
  }
];

export const POPUP_TEXT_CATEGORIES = [
  {
    category: 'Hook Pembuka Anti-Klise',
    items: [
      'AWALNYA KIRA CUMA GIMMICK... 🤨',
      'JANGAN BELI SEBELUM LIHAT INI! ⚠️',
      'DITANYAIN 3 TEMEN SEKANTOR! 💬',
      'NYESEL BARU TAHU SEKARANG 🤦‍♀️',
      'TES LANGSUNG TANPA FILTER 🔍',
      'YANG MAHAL VS INI: MENANG MANA? ⚖️',
      'AKHIRNYA KEBAGIAN RESTOCK! 😭🎉'
    ]
  },
  {
    category: 'Bukti, Tekstur & Reaksi',
    items: [
      'LIHAT DETAIL TEKSTURNYA! ✨',
      '10 DETIK AUTO KELIHATAN BEDANYA ⚡',
      'REAL TEST HARI KE-1 VS KE-14 📈',
      'RINGAN & CEPAT MERESAP ✅',
      'PACKAGING 10/10 NIAT BANGET 📦',
      'BUILD QUALITY BUKAN KALENG-KALENG 💎',
      'PAKAI HEADSET: ASMR NYATA 🎧'
    ]
  },
  {
    category: 'Value, Edukasi & Perbandingan',
    items: [
      'MODAL RECEH KUALITAS BUTIK 💸',
      'STEP 1: CUKUP TAKARAN SEGINI 💡',
      'KESALAHAN 90% ORANG ❌',
      'DUPES VERSI HEMAT 70%! 🔥',
      'RATING JUJUR: 9.6 / 10 ⭐',
      'AMAN BPOM & HALAL RESMI ✅'
    ]
  },
  {
    category: 'Urgensi & CTA Konversi',
    items: [
      'KLIK KERANJANG DI BAWAH SEKARANG! 🛒👇',
      'CEK VOUCHER FREE ONGKIR DI BAWAH 🏷️',
      'STOK MENIPIS! AMANKAN HARI INI ⏳',
      'SIMPAN VIDEO BIAR GAK LUPA 📌',
      'LINK PRODUK ORI NO 1 DI BAWAH 🛒'
    ]
  }
];

export const POPUP_TEXT_PRESETS = POPUP_TEXT_CATEGORIES.flatMap((c) => c.items);

export const MOOD_PRESETS = [
  'Gaya teks: Chat Bubble. Pencahayaan redup dramatis.',
  'Gaya teks: Dynamic Bouncy. Fokus terang pada produk.',
  'Gaya teks: Bold Neon Yellow. Energi tinggi, pencahayaan studio hangat.',
  'Gaya teks: Minimalist Clean. Fokus tajam pada tekstur produk.',
  'Gaya teks: Meme Comic Font. Ekspresi mimik wajah over-acting lucu.',
  'Gaya teks: Aesthetic handwritten font. Tone warna warm cozy.',
  'Gaya teks: Pastel aesthetic cursive. Lighting ring light lembut.',
  'Gaya teks: Shimmering text. Tone mewah elegan.',
  'Gaya teks: Glowing Green Emerald. Suasana cerah dan penuh harapan.',
  'Gaya teks: Soft glowing cursive. Lighting studio moody cinematic.',
  'Gaya teks: Flashing Red Urgent. Countdown flash sale 24 jam.',
  'Gaya teks: Trust Badge BPOM / Halal. Kredibilitas tinggi.',
  'Gaya teks: TikTok Reply Comment Sticker. Raw iPhone handheld natural.',
  'Gaya teks: Kinetic Typography Fast-Cut. Beat-synced pop animation.',
  'Gaya teks: Split-Screen Battle Scoreboard. Kontras tajam kiri vs kanan.',
  'Gaya teks: Y2K Camcorder Date Stamp. Flash langsung + retro film grain.',
  'Gaya teks: Clean Editorial Magazine. Softbox daylight & shadow lembut.',
  'Gaya teks: High-Contrast Dark Luxury. Rim light keemasan fokus kemasan.',
  'Gaya teks: Green Screen Reaction Overlay. Gaya kreator respons berita/komentar.',
  'Gaya teks: Step-by-Step Progress Bar. Warna pastel bersih & rapi.',
  'Gaya teks: Golden Hour Sunlight. Hangat natural dari jendela samping.',
  'Gaya teks: Neon Cyberpunk Accent. RGB biru-magenta latar meja gaming.',
  'Gaya teks: Polaroid Frame Memory. Nuansa nostalgia storytime lembut.',
  'Gaya teks: Live Commerce Price Ticker. Terang jernih, fokus detail barang.'
];

export interface GmvViralComboPreset {
  id: string;
  label: string;
  platform: 'TikTok Shop' | 'Shopee Video';
  badge: string;
  category: string;
  cameraAngleStyle: string;
  persona: string;
  tone: string;
  targetDuration: number;
  videoGoal: string;
  description: string;
}

export const GMV_VIRAL_COMBO_PRESETS: GmvViralComboPreset[] = [
  {
    id: 'tiktok_gmv_rush',
    label: 'TikTok GMV Rush',
    platform: 'TikTok Shop',
    badge: '20s • Cepat',
    category: 'Cek Keranjang / Spill Harga Coret',
    cameraAngleStyle: 'Checkout Rush & Voucher Pop Framing (GMV Boost)',
    persona: 'Host Live Commerce Enerjik (Flash Sale Closer)',
    tone: 'Live Commerce Host & FOMO Mendesak',
    targetDuration: 20,
    videoGoal: 'Konversi Checkout Cepat',
    description: 'Hook harga coret 3 detik, bukti fisik makro, dan CTA keranjang cepat.'
  },
  {
    id: 'shopee_ratu_voucher',
    label: 'Shopee Racun Voucher',
    platform: 'Shopee Video',
    badge: '25s • Bundle',
    category: 'Racun Bundle & Checkout Payday',
    cameraAngleStyle: 'Quick-Haul Unboxing & Try-On Cut (Racun Massal)',
    persona: 'Affiliator Racun Shopee Video (Ratu Voucher)',
    tone: 'Spill Racun Enerjik & Hype (Fast-Cut FYP)',
    targetDuration: 25,
    videoGoal: 'Konversi Checkout Cepat',
    description: 'Cocok untuk promo payday, tanggal kembar & tumpuk voucher gratis ongkir.'
  },
  {
    id: 'honest_trust_closer',
    label: 'Review Jujur High-Trust',
    platform: 'TikTok Shop',
    badge: '30s • Anti-Gimmick',
    category: 'Anti-Gimmick / Brutal Honest Rating',
    cameraAngleStyle: 'Fixed Tripod Honest Test (Raw Tanpa Filter)',
    persona: 'Reviewer Jujur Anti-Endorse (Brutal Honest)',
    tone: 'Skeptis Jadi Yakin (Review Jujur Tanpa Endorse)',
    targetDuration: 30,
    videoGoal: 'Edukasi & Bangun Kepercayaan',
    description: 'Sebut 1 minus wajar di awal untuk trust tinggi lalu buktikan kualitas asli.'
  },
  {
    id: 'stress_test_viral',
    label: 'Uji Ketahanan Viral',
    platform: 'TikTok Shop',
    badge: '25s • Proof',
    category: 'Uji Ketahanan & Stress Test Real',
    cameraAngleStyle: 'Dual-Camera Macro Stress Test (Uji Nyata)',
    persona: 'Expert Perbandingan & Edukasi Bahan (Trust Closer)',
    tone: 'Edukatif, Kredibel & Berwibawa (Dokter / Expert)',
    targetDuration: 25,
    videoGoal: 'Konversi Checkout Cepat',
    description: 'Tes air/tisu/transfer tanpa cut & tanpa filter untuk meruntuhkan keraguan.'
  },
  {
    id: 'battle_worth_it',
    label: 'Battle Harga vs Kualitas',
    platform: 'Shopee Video',
    badge: '30s • Komentar',
    category: 'Battle Harga vs Kualitas (Worth It Check)',
    cameraAngleStyle: 'Wipe / Snap Before-After Split (Bukti Instan)',
    persona: 'Pemburu Promo & Tanggal Kembar (Smart Buyer)',
    tone: 'Smart Buyer & Hitung-Hitungan Hemat',
    targetDuration: 30,
    videoGoal: 'FYP Viral / Awareness',
    description: 'Adu produk mahal vs hemat agar komentar ramai & CTR keranjang melonjak.'
  },
  {
    id: 'faceless_asmr_gmv',
    label: 'Faceless Tangan GMV',
    platform: 'Shopee Video',
    badge: '25s • Tanpa Wajah',
    category: 'Wajib Tahu Sebelum Checkout (Buyer Guide)',
    cameraAngleStyle: 'Hands-Only / Hanya Tangan (Faceless UGC)',
    persona: 'Kreator Faceless / Hanya Tangan (Tanpa Muka)',
    tone: 'Santai, Mengalir & Natural (Teman Curhat)',
    targetDuration: 25,
    videoGoal: 'Demo Tekstur / ASMR',
    description: '100% tangan & produk rapi di meja—aman untuk kreator tanpa tampil wajah.'
  }
];
