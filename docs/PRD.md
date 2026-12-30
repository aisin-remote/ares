# ARES — PRD e-Kanban Supplier

Versi 2026-09-18 · sumber: dokumen PRD ARES (Claude Docs). File ini salinan untuk agen; perubahan dibuat di dokumen aslinya lalu diekspor ulang.

## 1. Ringkasan

ARES adalah sistem e-kanban supplier: setiap komponen yang dikonsumsi di line produksi dikumpulkan sampai hari cutoff, lalu PPIC menerbitkan order ke supplier, supplier mencetak Order Sheet dan kanban lewat portal, dan kedatangan barang diverifikasi dengan scan sebelum diposting sebagai Good Receipt ke SAP. ARES menggantikan sistem e-kanban buatan vendor Jepang yang dipakai saat ini.

**Masalah yang diselesaikan**

- Order ke supplier masih bergantung pada perhitungan dan input manual; jumlah order tidak mengikuti konsumsi aktual.
- Supplier menerima order lewat jalur yang tidak tercatat; tidak ada bukti kapan order diambil dan dikonfirmasi.
- Kecocokan barang datang dengan order diperiksa manual, selisih baru ketahuan saat stock opname.
- Sistem lama tertutup, tidak bisa disesuaikan, dan tidak siap untuk SAP baru.

**Sasaran**

| Sasaran | Ukuran |
| --- | --- |
| Order otomatis dari konsumsi | 100% order reguler terbit dari antrean konsumsi tanpa input PPIC |
| Supplier mandiri | Order Sheet + kanban diunduh supplier sendiri; waktu unduh tercatat |
| Verifikasi kedatangan | Setiap box discan; selisih (kurang/lebih) tampil saat itu juga |
| Posting SAP andal | Tidak ada GR hilang; GR gagal tampil di layar error dan bisa dikirim ulang |
| Layar scan cepat | Respons scan < 300 ms |

**Bukan cakupan (v1)**

- Pembuatan PO: PO tetap dibuat di SAP.
- Stok keuangan: SAP tetap system of record; stok WH di ARES bersifat operasional.
- Subcont, claim, delivery ke customer, laporan bea cukai: dipertimbangkan setelah v1.
- Kartu kanban bolak-balik (returnable): kanban ARES sekali pakai.

## 2. Pengguna dan hak akses

Lima peran, hak akses per aksi (bukan per halaman) dan disimpan di database, bukan di kode. Satu user boleh punya lebih dari satu peran; akun supplier terikat ke satu kode vendor.

| Peran | Siapa | Bertanggung jawab atas | Output |
| --- | --- | --- | --- |
| PPIC | Staf PPIC | Setting cutoff & kebijakan, koreksi antrean, order manual, memantau konfirmasi supplier, error posting SAP | Order Sheet terbit, setting, keputusan short shipment |
| Warehouse (Receiving) | Operator gudang | Scan Order Sheet & kanban saat kedatangan, menutup sesi scan, RDS partial | Receipt, kanban `RECEIVED`, GR ke SAP |
| Produksi | Operator line / sistem MES | Scan hasil produksi di line (memicu konsumsi per BOM) | Event konsumsi, stok WH turun |
| Supplier | Akun per vendor | Melihat order, mengunduh Order Sheet & kanban, konfirmasi pengiriman | Kanban tercetak, status `SHIPPED`, ETA |
| Admin | IT / MIS | User, peran, master, integrasi | Akun, mapping vendor, konfigurasi |

**Aksi yang dibatasi khusus**

| Aksi | Boleh |
| --- | --- |
| Menerbitkan order manual | PPIC |
| Mengubah antrean sebelum cutoff (tambah, kurangi) | PPIC |
| Membatalkan Order Sheet yang sudah diunduh supplier | PPIC, tercatat di audit |
| Menutup sesi scan dengan selisih | Warehouse; alasan wajib diisi |
| Kirim ulang GR yang gagal | PPIC, Admin |
| Melihat data vendor lain | Tidak ada peran supplier yang boleh; dibatasi di query, bukan hanya di menu |

Akun internal memakai SSO perusahaan bila tersedia. Akun supplier dibuat oleh Admin/PPIC, login dengan email dan password lokal, lalu memverifikasi OTP sekali pakai yang dikirim ke email terdaftar.

## 3. Konsep inti

ARES bekerja sebagai loop konsumsi: apa yang dipakai line produksi, itulah yang diorder ulang ke supplier pada cutoff berikutnya.

| Istilah | Arti di ARES |
| --- | --- |
| Vendor part | Pasangan part × supplier beserta qty per box, back number, rak tujuan, tipe box |
| Konsumsi | Pengurangan stok WH per komponen, dihitung dari scan hasil produksi × BOM (bukan per box) |
| Antrean order | Akumulasi konsumsi (pcs) per vendor part sejak cutoff terakhir, ditambah carry-over |
| Cutoff | Jam tutup antrean per supplier; saat cutoff antrean berubah jadi Order Sheet |
| Order Sheet | Dokumen order ke supplier untuk satu cutoff: header (supplier, tanggal kirim, cycle) + line (part, jumlah box) |
| Kanban | Label sekali pakai per box, dibuat saat Order Sheet terbit, dicetak supplier, discan saat kedatangan |
| Revisi | Versi baru Order Sheet untuk sisa yang belum diterima (short shipment / partial receipt) |

Seluruh tampilan, email, dan dokumen ekspor memakai istilah **Order Sheet**. Nama teknis lama `picklist` tetap dipakai pada route, permission, kode, dan tabel database untuk menjaga kompatibilitas integrasi.

**Siklus hidup Order Sheet**

```mermaid
stateDiagram-v2
    [*] --> ISSUED: cutoff / order manual
    ISSUED --> DOWNLOADED: supplier unduh
    DOWNLOADED --> SHIPPED: supplier konfirmasi kirim
    SHIPPED --> PARTIAL: sesi scan ditutup, ada kurang
    SHIPPED --> COMPLETE: semua box diterima
    PARTIAL --> RECOVERED: semua recovery diterima lengkap
    RECOVERED --> PARTIAL: penerimaan recovery dibatalkan
    ISSUED --> CANCELLED: PPIC batalkan
    DOWNLOADED --> CANCELLED: PPIC batalkan
```

Order Sheet `ISSUED` yang belum diunduh sampai batas waktu tampil sebagai peringatan di dashboard PPIC; `DOWNLOADED` yang belum `SHIPPED` sampai jam kirim tampil sebagai terlambat.

**Siklus hidup kanban (sekali pakai)**

```mermaid
stateDiagram-v2
    [*] --> PRINTED: Order Sheet terbit
    PRINTED --> SHIPPED: Order Sheet dikonfirmasi kirim
    SHIPPED --> RECEIVED: discan cocok saat kedatangan
    SHIPPED --> MISSING: sesi scan ditutup, kanban tidak datang
    MISSING --> RECEIVED: datang di revisi berikutnya
    RECEIVED --> [*]
    PRINTED --> CANCELLED: Order Sheet dibatalkan
```

Kanban berakhir di `RECEIVED`; ia tidak dipakai untuk scan keluar. Konsumsi dicatat lewat BOM (bagian 5.2), jadi kanban hanya alat verifikasi kedatangan dan jejak asal box.

**Konsumsi per BOM**

Scan satu hasil produksi part A di line memicu satu event konsumsi per komponen di BOM A: `qty_konsumsi = qty_produksi × qty_per`. Stok WH komponen turun sebesar itu dan antrean order vendor part komponen bertambah sebesar itu. Rak, jumlah box, dan kanban tidak terlibat di langkah ini.

## 4. Alur utama

Satu putaran penuh: konsumsi di line hari ini menjadi Order Sheet saat cutoff, barang datang di cycle berikutnya, dan GR terposting ke SAP setelah scan.

```mermaid
flowchart LR
    A[Scan produksi di line] --> B[Konsumsi per BOM<br/>stok WH turun]
    B --> C[Antrean order<br/>per vendor part]
    C --> D[Cutoff: Order Sheet + kanban terbit]
    D --> E[Portal: supplier unduh<br/>cetak, konfirmasi kirim]
    E --> F[Kedatangan: scan Order Sheet<br/>lalu tiap kanban]
    F --> G[Receipt + GR ke SAP<br/>via outbox]
    G --> A
```

| # | Langkah | Aktor | Sistem melakukan | Output |
| --- | --- | --- | --- | --- |
| 1 | Scan hasil produksi part jadi | MES (ditarik ARES via API) | Explode BOM, catat konsumsi tiap komponen, kurangi stok WH | Event konsumsi |
| 2 | Akumulasi antrean | ARES (otomatis) | Tambah pcs konsumsi ke antrean vendor part; PPIC bisa lihat & koreksi | Antrean per supplier |
| 3 | Cutoff | ARES (job terjadwal) | Konversi pcs ke box (aturan 6.1), ambil PO item dari cache, terbitkan Order Sheet + kanban per box, kirim email | Order Sheet `ISSUED`, kanban `PRINTED` |
| 3b | Order manual | PPIC | Pilih supplier aktif mana pun tanpa batas plant supplier, lalu isi jumlah box per part; plant dan nomor Order Sheet mengikuti plant Aisin PPIC | Order Sheet `ISSUED` |
| 4 | Unduh & cetak | Supplier | Catat waktu unduh pertama; PDF Order Sheet (barcode header) + PDF kanban (QR per box) | Order Sheet `DOWNLOADED` |
| 5 | Konfirmasi kirim | Supplier | Isi jumlah box dikirim per line, ETA, no. kendaraan; kurang dari order = short shipment (aturan 6.3) | Order Sheet & kanban `SHIPPED` |
| 6 | Kedatangan: buka sesi | Warehouse | Scan barcode Order Sheet; layar menampilkan line: part, box diorder, box discan | Sesi scan aktif |
| 7 | Scan kanban | Warehouse | Validasi tiap kanban (aturan 6.4); hijau cocok, kuning sudah, merah salah | Kanban `RECEIVED` |
| 8 | Tutup sesi | Warehouse | Ringkasan cocok/kurang/lebih; kurang jadi revisi (aturan 6.5); buat receipt | Receipt, Order Sheet `COMPLETE`/`PARTIAL` |
| 9 | Posting GR | ARES (worker) | Satu baris outbox per receipt; kirim ke SAP; simpan nomor dokumen SAP atau error | GR terposting / error log |
| 10 | Stok WH naik | ARES | Tambah stok WH sebesar pcs diterima | Stok WH |

Langkah 1 berasal dari aplikasi produksi (MES): ARES menarik hasil produksi lewat API aplikasi itu (bagian 8.2), lalu menghitung konsumsi per BOM. Layar scan produksi di ARES hanya cadangan.

## 5. Kebutuhan fungsional

Prioritas: **M** = wajib di v1, **S** = sebaiknya v1, **L** = setelah v1.

### 5.1 Master & setting (PPIC, Admin)

| ID | Kebutuhan | Prio |
| --- | --- | --- |
| F-01 | Supplier dan part berasal dari staging SAP. Daftar master dan pilihan hanya memuat sumber SAP yang terverifikasi. Pembuatan manual melalui menu Supplier, Part, dan Vendor Part ditutup; seed/Excel tidak membuat identitas master. Data lama di luar staging dinonaktifkan untuk order baru, ID dan riwayat tetap tersimpan. | M |
| F-02 | Vendor part berasal dari staging SAP dan menyimpan pengaturan penerimaan, kemasan, serta PO item default ARES. | M |
| F-02a | Menu Create Kanban untuk Admin membaca supplier, part, lokasi, dan master kanban dari staging. Admin mengisi qty per kanban dan wajib melengkapi back number maksimal 6 karakter bila TM_KANBAN.CHR_BACK_NO kosong atau master kanban belum dibuat, meskipun master part sudah memiliki back number. Qty dan back number tetap dapat diedit ulang setelah disimpan. Simpan memperbarui kedua nilai pada master yang ada atau membuat master supplier baru di staging, lalu menyelaraskan kemasan vendor part ARES. Perubahan dari form lama ditolak bila nilai sumber sudah berubah. | M |
| F-02b | Preview Kanban pada halaman edit memakai template PDF supplier dan isian qty/back number saat ini. Modal menampilkan seluruh kartu dengan mode fit-page tanpa tombol unduh; preview tidak menyimpan master, membuat serial/order, atau mengubah status unduhan supplier. QR diberi prefix PREVIEW dan tidak dapat dipakai untuk receiving. | M |
| F-03 | Data BOM dipakai untuk menghitung konsumsi hasil produksi; menu BOM di ARES dihilangkan. | M |
| F-04 | Setting cutoff per supplier: satu jadwal per supplier berisi hari cutoff (tanpa jam), lead time ke tanggal kirim, dan jam kedatangan | M |
| F-05 | Kalender hari libur dan aturan geser: cutoff jatuh di libur → maju ke hari kerja sebelumnya atau mundur ke sesudahnya (pilihan per supplier). Kalender dapat diisi dari scan PDF/gambar kalender kerja 12 bulan: tanggal dibaca dari letak kotak merah (libur nasional) dan hijau (cuti bersama), bukan dari daftar tertulisnya. Tanda lain (bingkai, setengah biru) hanya ditampilkan untuk dicek dan tidak dicentang otomatis. Hasil baca wajib lewat pratinjau yang bisa dikoreksi sebelum disimpan; upload ulang tidak menggandakan data. | M |
| F-06 | Kekurangan kirim otomatis membuat Order Sheet recovery dari order sebelumnya: plant + YYMMDD + NNN tetap, dua digit RR naik `01`, `02`, dan seterusnya | M |
| F-07 | Setting pembulatan box: `floor + carry-over` (default) atau `ceil` | S |
| F-08 | Setting batas waktu peringatan: belum unduh setelah N jam, belum konfirmasi H jam sebelum jam kirim | S |
| F-09 | Riwayat perubahan setting (siapa, kapan, nilai lama/baru) | M |

### 5.2 Konsumsi & antrean order

| ID | Kebutuhan | Prio |
| --- | --- | --- |
| F-10 | Job tarik hasil produksi dari API aplikasi produksi (MES) per interval, cursor sejak record terakhir, explode BOM → event konsumsi per komponen | M |
| F-11 | Kunci idempoten per record MES; layar scan produksi ARES hanya sebagai cadangan bila API MES tidak tersedia | M |
| F-12 | Antrean per vendor part: pcs terakumulasi, ekuivalen box, sisa carry-over, waktu cutoff berikutnya | M |
| F-13 | PPIC mengoreksi jumlah order dalam kanban penuh; part yang tidak diorder diisi 0 (opsi hold dihapus, keputusan pemilik proyek 2026-12-18). Sistem mengonversi kanban ke pcs berdasarkan qty/box, alasan wajib dan tercatat | M |
| F-13A | Master standar order massal per supplier-part dalam kanban: PPIC memilih supplier, mengisi seluruh part, lalu menyimpan sekaligus; antrean menampilkan selisih jumlah order terhadap standar sebagai penanda anomali | M |
| F-14 | Konsumsi setelah Order Sheet hari cutoff itu terbit otomatis masuk hari cutoff berikutnya | M |
| F-15 | Pembatalan/koreksi scan produksi (salah scan) membalik konsumsi selama antrean belum dicutoff | S |

### 5.3 Order

| ID | Kebutuhan | Prio |
| --- | --- | --- |
| F-16 | PPIC membuka halaman persiapan order per supplier dan cutoff untuk mengedit jumlah kanban seluruh part, lalu menyimpan draft atau menerbitkan setelah cutoff tercapai. Alasan wajib bila ada perubahan atau selisih standar; worker mengecek PO dan menerbitkan Order Sheet, lalu halaman detail dokumen terbuka | M |
| F-17 | Order manual: PPIC boleh memilih supplier aktif mana pun tanpa batas plant supplier; pilih tanggal kirim, lalu isi jumlah box pada daftar seluruh vendor part (0 = tidak dipesan), atau upload Excel; plant dan nomor Order Sheet mengikuti plant Aisin PPIC | M |
| F-18 | Vendor part tanpa PO item aktif: tidak diterbitkan, tampil sebagai *blocked* di dashboard PPIC dengan alasan | M |
| F-19 | Validasi open qty PO: outstanding Order Sheet per PO item ≤ open qty; melebihi → blocked | S |
| F-20 | Pembatalan Order Sheet oleh PPIC sebelum `SHIPPED`; pcs dikembalikan ke antrean bila berasal dari konsumsi | M |

### 5.4 Order Sheet & kanban

| ID | Kebutuhan | Prio |
| --- | --- | --- |
| F-21 | Penomoran Order Sheet 12 digit: initial plant (BODY=7, UNIT=8, ELECTRIC=9) + YYMMDD tanggal delivery + running 3 digit per plant/tanggal + recovery 2 digit; aman dari dua proses bersamaan | M |
| F-22 | Satu kanban per box dengan ID unik (ULID) dan serial berurutan per part; QR berisi ID kanban saja | M |
| F-23 | PDF Order Sheet: format supplier berisi header supplier/plant, shipping dan delivery, QR, tabel part/back no/box/pcs, barcode; CSV supplier tersedia dalam UTF-16LE tab-delimited | M |
| F-24 | PDF kanban: 3 kartu horizontal 180 × 80 mm per A4 berisi part, supplier part, back number besar, qty/box, supplier, dock, cycle, serial, QR, nomor Order Sheet | M |
| F-25 | Recovery Order Sheet: base order sama, dua digit terakhir menjadi urutan recovery, hanya memuat line yang belum diterima; kanban lama yang `MISSING` tetap berlaku | M |
| F-26 | Cetak ulang PDF oleh PPIC dan supplier; setiap unduhan tercatat | M |
| F-27 | PDF dibuat di worker dan disimpan; permintaan cetak ulang tidak menghitung ulang | S |

### 5.5 Portal supplier

| ID | Kebutuhan | Prio |
| --- | --- | --- |
| F-28 | Dashboard: order baru (belum unduh), order berjalan, terlambat konfirmasi, riwayat | M |
| F-29 | Unduh PDF Order Sheet, PDF kanban, dan CSV supplier; unduhan pertama menandai `DOWNLOADED` dengan waktu | M |
| F-30 | Konfirmasi kirim per Order Sheet: jumlah box dikirim per line, ETA, no. kendaraan, catatan; setelah konfirmasi terbit Delivery Sheet (DO# = nomor Order Sheet + RR, PO# dari SAP, qty kirim) | M |
| F-31 | Email otomatis saat Order Sheet terbit dan saat direvisi; ke semua akun vendor itu. Detail internal menampilkan riwayat permintaan, penerima, jumlah percobaan, status antre/proses/diterima SMTP/gagal/tidak dikirim, dan kirim ulang dengan izin `picklist.issue`. Penerimaan SMTP bukan bukti inbox atau dibaca. | M |
| F-32 | Riwayat penerimaan: box dikirim vs diterima per Order Sheet, selisih | S |
| F-33 | Ganti password, lupa password via email | M |

### 5.6 Receiving scan

| ID | Kebutuhan | Prio |
| --- | --- | --- |
| F-34 | Sesi scan dibuka dengan barcode Delivery Sheet (bukan Order Sheet); satu sesi per Order Sheet per perangkat | M |
| F-35 | Layar menampilkan line Order Sheet dengan counter box diorder / dikirim / discan, diperbarui tiap scan | M |
| F-36 | Validasi kanban (aturan 6.4) dengan umpan balik warna + bunyi dalam < 300 ms | M |
| F-37 | Tutup sesi: ringkasan cocok/kurang/lebih; kurang wajib alasan; hasil sesuai kebijakan short shipment | M |
| F-38 | Scan dobel tidak menggandakan data (kunci idempoten per kanban per sesi) | M |
| F-39 | Sesi yang terputus (perangkat mati) bisa dilanjutkan dari kanban terakhir | S |
| F-40 | Pembatalan receipt oleh PPIC sebelum GR terkirim; setelah terkirim, buat GR pembalik. Selama SAP belum memberi nomor dokumen GR (status Masuk staging), pembatalan dikunci. Recovery yang terbit dari receipt itu ikut dibatalkan dan kartunya kembali ke order asal; bila supplier sudah mengirim recovery-nya, pembatalan ditolak | S |

### 5.7 Stok WH

| ID | Kebutuhan | Prio |
| --- | --- | --- |
| F-41 | Stok WH per part = Σ receipt − Σ konsumsi ± penyesuaian; tampil pcs dan ekuivalen box | M |
| F-42 | Penyesuaian manual oleh PPIC dengan alasan; tercatat | S |
| F-43 | Laporan selisih stok WH ARES vs stok SAP per sloc (data SAP dari sinkron) | S |

### 5.8 Integrasi SAP

| ID | Kebutuhan | Prio |
| --- | --- | --- |
| F-44 | Tarik PO bulanan dari SAP (nomor PO, item, qty) ke cache ARES tiap tanggal tarik yang diatur Admin/PPIC (default 24), untuk order bulan berikutnya: PO berdasarkan CHR_CREATE_DATE2: dibuat tanggal 1–23 berlaku bulan yang sama, mulai tanggal 24 berlaku bulan berikutnya. Daftar PO dibaca langsung dari staging dengan rentang 24 bulan sebelumnya sampai 23 bulan terpilih. Menu PO Supplier memakai satu pilihan bulan untuk daftar dan tombol Tarik PO dari SAP. Pratinjau serta jadwal otomatis berada di Opsi lainnya; rincian hasil penarikan dibuka sesuai kebutuhan. Order Sheet memakai PO bulan tanggal kirimnya; sisa per item = qty PO − pesanan ARES yang tidak batal (F-19) | M |
| F-45 | Outbox GR: satu baris per receipt, status `PENDING/PROCESSING/STAGED/POSTED/FAILED/HELD`, percobaan, jadwal retry, error, nomor dokumen SAP | M |
| F-46 | Layar error posting: daftar `FAILED`, detail pesan, kirim ulang, tahan | M |
| F-47 | Kunci idempoten lintas sistem (nomor receipt) agar kirim ulang tidak dobel | M |
| F-48 | Sinkron master vendor, part, BOM dari SAP | S |

### 5.9 Laporan & dashboard

| ID | Kebutuhan | Prio |
| --- | --- | --- |
| F-49 | Dashboard PPIC: Order Sheet hari ini per status, supplier belum unduh/konfirmasi, order blocked, cutoff supplier yang sudah siap dijalankan, penerimaan lama (sebelum 2026-12-18) yang sudah ditutup tetapi belum dikonfirmasi, dan GR gagal | M |
| F-50 | Laporan kedatangan: per supplier per periode, tepat/terlambat, box kurang/lebih | M |
| F-51 | Laporan konsumsi & order: pcs konsumsi vs box diorder per part per periode | S |
| F-52 | Ekspor Excel di semua laporan | S |

**Definisi laporan performa supplier (F-50, 2026-10-22)**

- Periode memilih jadwal kirim order asal (revisi 0), maksimal 93 hari. Recovery satu nomor order digabung ke asal; order dibatalkan dikecualikan. Batas penilaian adalah waktu sekarang atau akhir periode WIB, mana yang lebih dahulu.
- Kedatangan memakai scan kanban OK pertama dari receipt tidak dibatalkan sebagai proxy receiving, bukan check-in truk/ETA. Tepat waktu bila scan ≤ jadwal asal + toleransi filter 0–120 menit (bawaan 0). Order belum tiba yang sudah jatuh tempo ikut denominator; sesi tanpa scan valid ditandai data belum cukup dan tidak dinilai. Order mendatang tidak masuk KPI.
- Kelengkapan = pcs diterima dari receipt CLOSED hingga batas penilaian, termasuk recovery, dibatasi kebutuhan asal per part. Kelebihan satu part tidak menutup kekurangan part lain; selisih lebih dan kurang ditampilkan terpisah. Sesi terbuka/batal tidak masuk kuantitas final.
- Waktu konfirmasi = konfirmasi supplier pada order asal dikurangi waktu penerbitan, hanya sampel nonnegatif hingga batas penilaian. Kosong/tidak konsisten dikeluarkan dari rata-rata dan jumlahnya ditampilkan. Event SHIPPED_AUTO ditampilkan terpisah sebagai receiving tanpa konfirmasi supplier.
- Hak baca `report.arrival.read` untuk PPIC/Admin; seluruh query dan unduhan CSV mengikuti pabrik sesi. CSV yang bisa dibuka di Excel tersedia; ekspor `.xlsx` F-52 tetap terpisah.

### 5.10 Administrasi

| ID | Kebutuhan | Prio |
| --- | --- | --- |
| F-53 | User, peran, permission per aksi; Admin/PPIC membuat akun supplier yang terikat vendor dan wajib memiliki email untuk OTP login | M |
| F-54 | Audit log semua perubahan dokumen dan setting: siapa, kapan, sebelum/sesudah. Detail order internal dan portal menampilkan timeline penerbitan, unduhan pertama, konfirmasi/koreksi kirim, recovery, serta aktivitas receiving; snapshot audit mentah tidak ditampilkan. Admin melihat jejak semua dokumen dan setting di Log Sistem, tab Aktivitas. | M |
| F-55 | Log Sistem (`/log`, khusus admin, keputusan pemilik proyek 2026-12-30): error API, worker, integrasi, dan halaman web; permintaan yang ditolak aturan; hasil proses otomatis. Error yang sama digabung menjadi satu baris berisi jumlah kejadian, saran penanganan, dan detail teknis tanpa kredensial; selesai sendiri saat prosesnya berhasil lagi atau ditandai selesai oleh admin. Tersimpan 90 hari. Payload ke SAP tetap di `TT_SAP_OUTBOX`. | S |

## 6. Aturan bisnis

Aturan ini adalah acuan tunggal untuk fungsi murni di `packages/domain`; setiap aturan punya unit test.

**6.1 Konversi antrean ke box (saat cutoff)**

1. `total_pcs = antrean_pcs + carry_over_pcs`.
2. Default `floor`: `box = floor(total_pcs / qty_per_box)`, `carry_over_baru = total_pcs mod qty_per_box`. Opsi `ceil` (F-07): `box = ceil(total_pcs / qty_per_box)`, carry-over 0.
3. `box = 0` → vendor part tidak masuk Order Sheet; carry-over tetap tersimpan.
4. Vendor part yang dikoreksi PPIC ke 0 (F-13) tidak masuk Order Sheet dan tidak menyisakan carry-over.
5. Semua vendor part satu supplier pada satu cutoff masuk satu Order Sheet.

**6.2 Cutoff dan kalender**

1. Cutoff hanya punya hari, tanpa jam (keputusan pemilik proyek 2026-10-23): PPIC biasa membuat Order Sheet pagi hari di hari cutoff. Hari cutoff dievaluasi pada zona waktu pabrik (Asia/Jakarta) dan disimpan UTC sebagai 00:00 WIB hari itu. Sejak 00:00 WIB tombol pembuatan Order Sheet aktif, notifikasi PPIC muncul, dan proses menunggu konfirmasi PPIC.
2. Sebelum diterbitkan, PPIC membuka halaman persiapan berisi seluruh part, jumlah kanban yang dapat diedit, akumulasi, standar dan selisihnya, serta pilihan tahan antrean. Perubahan dapat disimpan sebelum hari cutoff; penerbitan menunggu hari cutoff. Selisih terhadap standar wajib disertai alasan dan disimpan pada Order Sheet serta audit.
3. Tanggal kirim = tanggal cutoff + lead time supplier (hari kerja), jam kedatangan dari setting cutoff supplier.
4. Cutoff atau tanggal kirim yang jatuh di hari libur digeser sesuai pilihan supplier (F-05); antrean tidak hilang, hanya ikut cutoff hasil geser.
5. Cutoff tidak boleh dijalankan dua kali untuk pasangan supplier × tanggal; kunci di database, bukan di scheduler.
6. Konsumsi pada hari cutoff masuk cutoff hari itu selama Order Sheet-nya belum terbit; setelah terbit, konsumsi masuk hari cutoff berikutnya.

**6.3 Short shipment (konfirmasi supplier)**

1. Supplier mengonfirmasi `box_dikirim` per line, boleh kurang dari `box_diorder`, tidak boleh lebih.
2. Selisih menjadi line pada Order Sheet recovery berikutnya; bagian plant, tanggal, dan running order tetap sama, hanya dua digit terakhir (RR) naik `01`, `02`, dan seterusnya.
3. Kanban untuk box yang belum dikirim tetap `PRINTED` dan dipindahkan ke Order Sheet recovery tersebut.
4. Setelah `SHIPPED`, jumlah kirim tidak bisa diubah supplier; perubahan lewat PPIC dan tercatat.

**6.4 Validasi scan kanban**

| Kondisi | Hasil | Umpan balik |
| --- | --- | --- |
| Kanban milik Order Sheet sesi ini, status `SHIPPED`, belum discan | `RECEIVED`, counter naik | Hijau + bunyi pendek |
| Kanban sama discan lagi di sesi ini | Tidak ada perubahan | Kuning: "Sudah diterima HH:MM" |
| Kanban milik Order Sheet lain | Ditolak | Merah: "Kanban Order Sheet \<nomor>" |
| Kanban `CANCELLED` atau `RECEIVED` di sesi lain | Ditolak | Merah: alasan |
| Kode bukan kanban ARES | Ditolak | Merah: "Kode tidak dikenal" |
| Kanban `MISSING` dari revisi sebelumnya, Order Sheet sesi ini adalah revisinya | `RECEIVED` | Hijau |

Kanban `PRINTED` (supplier belum konfirmasi kirim) tetap boleh diterima; sistem mencatat konfirmasi otomatis dengan penanda *tanpa konfirmasi supplier* untuk laporan.

**6.5 Penutupan sesi scan**

1. Semua kanban `SHIPPED` discan → Order Sheet `COMPLETE`.
2. Ada kanban `SHIPPED` yang tidak discan → kanban itu `MISSING`, Order Sheet `PARTIAL`, alasan wajib; tindak lanjut mengikuti kebijakan F-06 (revisi Order Sheet atau kembali ke antrean).
3. Receipt dibuat per sesi ditutup, berisi pcs diterima per line; satu baris outbox GR per receipt. Menyimpan penerimaan di halaman scan sekaligus mengonfirmasinya dan meneruskan GR ke SAP; tidak ada langkah konfirmasi terpisah (keputusan pemilik proyek 2026-12-18).
4. Stok WH bertambah saat receipt dibuat, bukan saat GR terkonfirmasi SAP; GR gagal tidak mengubah stok WH tetapi tampil di error log sampai selesai.

5. Part tanpa kanban seperti ingot memakai pengaturan `Menggunakan kanban` nonaktif pada Master Vendor Part. Satuan part diatur ke `KG`, jumlah order dalam kg bulat, dan jumlah per box internal memakai 1. Metode penerimaan disalin ke line saat order terbit. Order tersebut memakai input qty manual dan dapat digabung dengan part yang memakai scan.
6. PPIC atau Admin membuka penerimaan dengan kode Delivery Sheet, mengisi qty aktual setiap part tanpa kanban, lalu menyimpannya. Qty tersimpan sebagai draft dan tercatat di audit. Penerimaan hanya dapat ditutup setelah seluruh qty manual diisi, termasuk angka 0 jika barang belum datang. Qty melebihi pengiriman ditolak.
7. Penutupan membuat receipt, menambah stok sesuai qty aktual, dan menyiapkan GR di SAP Outbox. Kekurangan manual wajib beralasan dan mengikuti recovery dengan RR berikutnya. Receipt Sheet dan ringkasan menampilkan satuan part. Pembatalan receipt membalik stok sebesar qty aktual yang sebelumnya diterima.
8. Bila recovery gagal terbit saat penutupan (mis. PO bulan kirimnya belum ada), isinya disimpan di receipt. PPIC melihatnya di notifikasi dan menerbitkannya dari detail Order Sheet; tanggal kirimnya paling cepat besok.
9. Order Sheet `PARTIAL` menjadi `RECOVERED` (tampil "Selesai (recovery)", dibedakan dari `COMPLETE`) setelah semua revisi sesudahnya selesai dan pcs yang diterima mencukupi. Bila penerimaan recovery dibatalkan, kembali `PARTIAL`. Bila recovery-nya dibatalkan atau gagal terbit, tetap `PARTIAL`.

**6.6 Order Sheet dan PO**

1. Setiap line Order Sheet menyimpan nomor PO dan item SAP untuk bulan tanggal kirim; PO berlaku dari awal sampai akhir bulan tersebut, bukan sampai receiving/GR pertama (keputusan PPIC 2026-11-02). PO bisa dipakai beberapa Order Sheet selama kapasitas cukup. Periode kosong/lintas bulan tidak boleh dipakai; tanpa PO bulan yang sesuai line tidak terbit (F-18).
2. Nomor Order Sheet tidak pernah dipakai ulang, termasuk setelah pembatalan.
3. Order Sheet yang sudah `SHIPPED` tidak bisa dibatalkan; penyelesaiannya lewat sesi scan.
4. Recovery dalam bulan yang sama mengutamakan PO asal. Recovery lintas bulan/tahun memilih PO baru milik supplier dan part yang sama sesuai bulan tanggal kirim recovery. Nomor Order Sheet tetap memakai base asal dengan RR bertambah; tanggal pada nomor asal tidak menentukan bulan PO recovery. Bila PO baru belum tersedia atau kapasitas kurang, transaksi konfirmasi/koreksi yang membuat recovery ditolak utuh dan bisa diulang setelah PO lengkap; tidak menerbitkan recovery tanpa PO. Referensi PO pada dokumen asal/GR sebelumnya tidak diubah.

**6.7 Konsumsi**

1. Konsumsi dihitung dari BOM yang berlaku pada waktu scan produksi.
2. Satu label produksi hanya bisa dikonsumsi sekali (kunci idempoten = ID label); scan ulang tidak menggandakan.
3. Koreksi konsumsi (F-15) hanya untuk konsumsi yang belum masuk Order Sheet; setelah itu koreksi lewat penyesuaian stok dan order manual.

## 7. Model data

16 tabel inti; nama tabel `TM_` (master) / `TT_` (transaksi) dengan kolom huruf besar mengikuti konvensi MIS, properti TypeScript camelCase lewat Drizzle. Semua tabel punya `ID`, `CREATED_AT`, `UPDATED_AT`; status memakai enum, bukan flag teks.

```mermaid
flowchart TD
    VP[TM_VENDOR_PARTS] --> Q[TT_ORDER_QUEUE]
    VP --> PL[TT_PICKLIST_L]
    PH[TT_PICKLIST_H] --> PL
    PL --> K[TM_KANBAN]
    K --> KE[TT_KANBAN_EVENT]
    PH --> R[TT_RECEIPT_H]
    R --> RL[TT_RECEIPT_L]
    R --> OB[TT_SAP_OUTBOX]
    C[TT_CONSUMPTION] --> Q
    C --> S[TT_STOCK_MUTATION]
    RL --> S
```

| Tabel | Isi | Kolom kunci |
| --- | --- | --- |
| TM\_VENDOR | Supplier (salinan SAP) | SAP\_VENDOR\_NO, NAME, ADDRESS, EMAIL, ACTIVE |
| TM\_PARTS | Part (salinan SAP) | SAP\_MATERIAL\_NO, PART\_NO, NAME, UOM |
| TM\_VENDOR\_PARTS | Part per supplier | PART\_ID, VENDOR\_ID, QTY\_PER\_BOX, BACK\_NO, RACK, BOX\_TYPE, PO\_ITEM\_DEFAULT, ACTIVE; unik (PART\_ID, VENDOR\_ID) |
| TM\_ORDER\_STANDARD | Standar order per supplier-part | VENDOR\_PART\_ID unik, STANDARD\_KANBAN, ACTIVE |
| TM\_BOM | Komponen per part jadi | PARENT\_PART\_ID, COMPONENT\_PART\_ID, QTY\_PER, EFFECTIVE\_FROM/TO |
| TM\_VENDOR\_CUTOFF | Jadwal cutoff | VENDOR\_ID, CUTOFF\_TIME, LEAD\_DAYS, ARRIVAL\_TIME, HOLIDAY\_SHIFT, SHORT\_SHIP\_POLICY, ROUNDING |
| TM\_HOLIDAY | Kalender libur | DATE, NAME |
| TT\_CONSUMPTION | Event konsumsi | SOURCE\_KEY (idempoten), PARENT\_PART\_ID, COMPONENT\_PART\_ID, QTY, LINE, OCCURRED\_AT, QUEUE\_ID |
| TT\_ORDER\_QUEUE | Antrean per vendor part per cutoff | VENDOR\_PART\_ID, CUTOFF\_AT, PCS, CARRY\_OVER\_PCS, HOLD, STATUS(OPEN/CLOSED) |
| TT\_QUEUE\_ADJUSTMENT | Koreksi PPIC | QUEUE\_ID, DELTA\_PCS, REASON, USER\_ID |
| TT\_PICKLIST\_H | Header order | NO, REVISION, TYPE(AUTO/MANUAL), VENDOR\_ID, CUTOFF\_AT, DELIVERY\_DATE, ARRIVAL\_TIME, STATUS, DOWNLOADED\_AT, SHIPPED\_AT, ETA, VEHICLE\_NO; unik (NO, REVISION) |
| TT\_PICKLIST\_L | Line order | PICKLIST\_ID, VENDOR\_PART\_ID, BOX\_ORDERED, BOX\_SHIPPED, BOX\_RECEIVED, PCS, SAP\_PO\_NO, SAP\_PO\_ITEM, STATUS |
| TM\_KANBAN | Satu box | ID (ULID, isi QR), PICKLIST\_LINE\_ID, SERIAL, STATUS, RECEIVED\_AT |
| TT\_KANBAN\_EVENT | Jejak kanban | KANBAN\_ID, TYPE, USER\_ID, DEVICE\_ID, AT, REF |
| TT\_RECEIPT\_H / TT\_RECEIPT\_L | Penerimaan per sesi scan | RECEIPT\_NO, PICKLIST\_ID, CLOSED\_AT, USER\_ID, NOTE; line: PICKLIST\_LINE\_ID, PCS\_RECEIVED, BOX\_RECEIVED |
| TT\_SCAN\_EVENT | Setiap scan | DEDUPE\_KEY unik, SESSION\_ID, CODE, RESULT, AT |
| TT\_STOCK\_MUTATION | Buku stok WH | PART\_ID, SLOC, DELTA\_PCS, TYPE(RECEIPT/CONSUMPTION/ADJUST), REF\_TABLE, REF\_ID |
| TT\_SAP\_OUTBOX | Antrean ke SAP | SOURCE\_TABLE, SOURCE\_ID, DOC\_TYPE, IDEMPOTENCY\_KEY unik, PAYLOAD, STATUS, ATTEMPTS, LAST\_ERROR, SAP\_DOC\_NO |
| TT\_PO\_HEADER / TT\_PO\_LINE | Cache PO SAP | SAP\_PO\_NO, SOURCE, VENDOR\_ID, VALID\_FROM/TO; line: ITEM, PART\_ID, OPEN\_QTY (= qty PO), ORDERED\_QTY, IS\_ACTIVE, SYNCED\_AT |
| TM\_SETTING | Setting global satu nilai per kunci | KEY unik, VALUE; mis. `PO_PULL_DAY` (F-44) |
| TM\_SEQUENCE | Penomoran | CODE, DATE\_KEY, LAST\_NO; dibaca dengan `SELECT … FOR UPDATE` |
| TM\_USER / TM\_ROLE / TM\_PERMISSION / TM\_USER\_ROLE | Akses | USER: VENDOR\_ID nullable (akun supplier) |
| TT\_AUDIT\_LOG | Jejak perubahan | ENTITY, ENTITY\_ID, ACTION, USER\_ID, BEFORE, AFTER, AT |
| TT\_EMAIL\_DELIVERY | Riwayat pengiriman email order | PICKLIST\_ID, DEDUPE\_KEY unik, KIND, STATUS, REQUESTED\_BY\_ID, RECIPIENTS, CC, ACCEPTED, ATTEMPTS, LAST\_ERROR, MESSAGE\_ID, ATTEMPTED\_AT, FINISHED\_AT |

Stok WH per part adalah `SUM(DELTA_PCS)` dari `TT_STOCK_MUTATION`, disajikan lewat view atau tabel saldo yang diperbarui per mutasi; tidak ada kolom stok yang diedit langsung.

## 8. Antarmuka & integrasi

ARES tidak pernah memanggil SAP dari dalam request; semua ke luar lewat outbox, semua dari luar lewat job sinkron. Empat kontrak SAP di bawah adalah pilihan ideal yang masih harus dikonfirmasi tim SAP (bagian 13).

**8.1 Kontrak SAP**

| Arah | Data | Mekanisme yang diusulkan | Frekuensi |
| --- | --- | --- | --- |
| SAP → ARES | PO open items per supplier (PO/SA, item, part, open qty, berlaku) | Tabel staging MS SQL atau OData `API_PURCHASEORDER_PROCESS_SRV` | Tiap jam + manual |
| SAP → ARES | Master vendor, material, BOM | Tabel staging / OData | Harian |
| ARES → SAP | Goods Receipt dari penerimaan supplier | Outbox → `A_DB_STG.dbo.TT_GOODS_MOVEMENT_H/L` dengan tipe `FGDL`. Referensi PO/Delivery dan kolom lain mengikuti [pemetaan SAP](SAP-MM-MAPPING.md#1-kesimpulan-untuk-implementasi). | Per receipt, worker |
| ARES → SAP | Pembatalan GR | Jalur staging menunggu konfirmasi tim SAP | Per pembatalan |

Asumsi: SAP menjalankan backflush konsumsi dari konfirmasi produksi (bukan dari ARES); ARES hanya mengirim penerimaan. Bila ternyata SAP mengharapkan goods issue dari ARES, itu menjadi doc type outbox tambahan tanpa mengubah alur.

Payload outbox GR (JSON, contoh):

```json
{
  "docType": "GR",
  "idempotencyKey": "RCP-260918-0007",
  "plant": "J901",
  "sloc": "WH00",
  "deliveryNote": "826091800100",
  "postingDate": "2026-09-18",
  "items": [
    { "poNo": "4500123456", "poItem": "00010", "material": "90311-12345", "qty": 200, "uom": "PC" }
  ]
}
```

**8.2 Hasil produksi dari aplikasi produksi (MES)**

ARES **menarik** hasil produksi dari API aplikasi produksi, lalu menghitung konsumsi per BOM sendiri. Aplikasi produksi tidak perlu tahu BOM maupun ARES.

| Hal | Ketentuan |
| --- | --- |
| Pemicu | Job `mes-sync` di worker tiap 1–5 menit (dapat diatur) + tombol tarik manual di layar PPIC |
| Permintaan | `GET <MES>/production-results?since=<cursor>&limit=500`; cursor = ID/waktu record terakhir yang sudah diproses, disimpan ARES |
| Data minimal per record | ID record unik, part jadi, qty, line, waktu produksi |
| Idempotensi | `sourceKey = MES:<ID record>`; record yang sudah ada dilewati |
| Kegagalan | API MES tidak tersedia → job mengulang dengan backoff; antrean tidak berubah; tunggakan dan waktu tarik terakhir tampil di dashboard |
| Koreksi | Record yang dibatalkan di MES (bila API menyediakannya) membalik konsumsi selama belum dicutoff (F-15) |

Contoh respons yang diharapkan dari MES:

```json
{
  "items": [
    { "id": "PR-20260918-000123", "partNo": "A-1000", "qty": 1, "line": "L3", "producedAt": "2026-09-18T08:41:12+07:00" }
  ],
  "nextCursor": "PR-20260918-000123"
}
```

Bila aplikasi produksi lebih mudah mendorong data, endpoint `POST /api/consumption` dengan isi record yang sama tetap disediakan sebagai alternatif; keduanya bermuara ke `TT_CONSUMPTION` yang sama.

**8.3 Spesifikasi kode**

| Kode | Simbologi | Isi | Alasan |
| --- | --- | --- | --- |
| Kanban | QR, error correction M | `ARES:K:<ULID>|<PART_NO>|<QTY_PER_KANBAN>` (contoh `ARES:K:01J8Z3M5X8Q9W2Y7V6T5R4S3P2|90312-38013|200`) | ID unik global untuk receiving ARES; part number dan qty per kanban terbaca scanner/sistem lain. ARES hanya memakai ID, detail tetap diambil dari DB; kartu lama tanpa part/qty tetap diterima |
| Order Sheet | Code128 | `ARES:P:<NO>-<REV>` | Identitas Order Sheet; tidak membuka sesi scan |
| Delivery Sheet | Code128 + QR | `ARES:D:<DO#>` | Membuka sesi scan; terbit setelah konfirmasi kirim, recovery ikut terbaca |
| Label produksi (jika dari ARES) | QR | `ARES:L:<ULID>` | Kunci idempoten konsumsi |

Prefix `ARES:` memungkinkan scanner menolak kode asing tanpa query.

**8.4 Email**

| Peristiwa | Penerima | Isi |
| --- | --- | --- |
| Order Sheet terbit / direvisi | Semua akun vendor | Nomor, tanggal & jam kirim, jumlah line & box, tautan portal |
| Belum diunduh setelah N jam (F-08) | Akun vendor, cc PPIC | Pengingat |
| GR gagal 3× | PPIC, Admin | Nomor receipt, pesan SAP |

**8.5 Realtime (opsional v1)**

SSE dari API untuk layar monitor receiving (Order Sheet yang sedang discan, progres) dan dashboard PPIC; tidak dipakai untuk logika.

## 9. Kebutuhan non-fungsional

| Aspek | Kebutuhan |
| --- | --- |
| Kinerja scan | Respons validasi kanban < 300 ms (p95) di jaringan pabrik; halaman scan tanpa aset berat, satu input selalu fokus |
| Kinerja halaman | Daftar & laporan dirender di server; halaman utama PPIC < 2 detik dengan 10.000 Order Sheet/bulan |
| Ketersediaan | Jam operasi gudang 24/6; deploy tanpa downtime untuk web; worker boleh restart (job idempoten) |
| Ketahanan integrasi | SAP/MS SQL mati tidak menghentikan scan; outbox menampung, retry dengan backoff, tunggakan tampil di dashboard |
| Keamanan | HTTPS; JWT berumur pendek untuk user, token perangkat terpisah untuk scanner/MES; permission per aksi di server; query supplier di-scope vendor di lapisan data |
| Audit | Semua perubahan dokumen, setting, dan scan tercatat dengan user, perangkat, waktu; log tidak bisa diedit |
| Idempotensi | Scan, konsumsi, cutoff, dan posting SAP masing-masing punya kunci unik di database |
| Zona waktu | Simpan UTC, tampil dan evaluasi cutoff di Asia/Jakarta |
| Perangkat | Scanner keyboard-wedge (USB/BT) di PC/tablet, browser Chromium; kamera HP tidak diwajibkan di v1 |
| Data | Retensi transaksi minimal 5 tahun; log integrasi 90 hari; backup harian DB |
| Kapasitas awal | 100 supplier, 3.000 vendor part, 2.000 kanban/hari, 20 stasiun scan bersamaan |
| Bahasa | Antarmuka Bahasa Indonesia; portal supplier Indonesia + Inggris |

## 10. Antarmuka pengguna

Tampilan ARES **identik** dengan Avicenna MES: sistem desain, kerangka halaman, komponen, dan aturan animasinya disalin apa adanya dari `apps/web` Avicenna; yang berubah hanya wordmark, menu, dan isi halaman. Tidak ada komponen UI baru selain yang memang belum ada di Avicenna.

**10.1 Yang disalin utuh dari Avicenna**

| Bagian | Sumber di Avicenna | Catatan untuk ARES |
| --- | --- | --- |
| Token warna, radius, bayangan, mode gelap, 5 aksen (hitam, biru, hijau, jingga, ungu) | `src/app/globals.css` (`@theme`, `data-theme`, `data-accent`) | Sama persis; latar hangat netral `#e6e0d8`, kartu putih `radius-card 1.5rem`, panel `2rem` |
| Font | Plus Jakarta Sans 400–800 via `next/font` | Sama |
| Skrip anti-kilat tema | `NO_FLASH` di `app/layout.tsx` | Sama, kunci localStorage diganti `ares.preferences` |
| Kerangka aplikasi | `components/shell/*`: `ShellFrame`, `Sidebar` (264 px / mode ikon 76 px), `Topbar` 76 px, `SettingsPanel`, `Breadcrumb` | Wordmark `ARES`, subjudul `e-Kanban Supplier`; item menu di 10.2 |
| Preferensi pengguna | `lib/preferences.ts`: tema, aksen, mode sidebar, bunyi scan | Sama |
| Primitif UI | `components/ui/*`: `Button` (solid/outline/ghost, pil), `Card` + `CardHeader` + `CardBody`, `Chip`, `StatusBadge`, `StatCard` + `CountUp`, `Table`/`Th`/`Td`/`Tr`/`EmptyState`, `IconBadge`, `IconButton`, `InfoRow`, `PageHeader` | Sama |
| Animasi | `a-rise`, `a-fade`, `a-stagger` (CSS); Motion hanya untuk pil navigasi, umpan balik sentuh, dropdown, baris realtime; `prefers-reduced-motion` dihormati | Sama; aturan "kemunculan pakai CSS, bukan JS" wajib |
| Stasiun scan | `components/scan/scan-station.tsx`, `station-bar.tsx`, `use-scan-sound.ts` (beep 880 Hz ok, 300+240 Hz tolak) | Dipakai untuk sesi receiving; kolom kanan berisi line Order Sheet |
| Halaman login | `app/login/page.tsx`: panel `max-w-[420px]`, `rounded-panel`, `a-stagger` | Sama; label `NPK` untuk internal, `Kode vendor / email` untuk supplier |
| Ikon | lucide-react, `strokeWidth` 1.8–2.2, ikon dalam lingkaran bergaris tipis | Sama |

**10.2 Kerangka dan navigasi**

Tiga route group seperti Avicenna, ditambah satu untuk supplier:

| Route group | Kerangka | Pengguna |
| --- | --- | --- |
| `(app)` | PPIC/Admin memakai sidebar + topbar (`ShellFrame`). Warehouse memakai `WarehouseFrame` satu kolom, maksimal 560 px, navigasi bawah; login langsung ke Receiving dengan form scan dan kartu sesi. | PPIC, Admin, Warehouse |
| `(station)` | Tanpa sidebar, `bg-surface`, satu tugas per layar. Warehouse tetap memakai susunan handheld maksimal 560 px pada semua ukuran layar; peran lain menyesuaikan lebar layar. | Warehouse (sesi scan receiving), Produksi (scan cadangan) |
| `(portal)` | `ShellFrame` yang sama, sidebar berisi menu supplier saja, wordmark `ARES · <nama vendor>` | Supplier |
| `login` | Panel tengah, tanpa kerangka | Semua |

Menu sidebar `(app)` (`nav-config.ts`):

| Grup | Item | Ikon lucide |
| --- | --- | --- |
| Operasi | Dashboard, Antrean order, Order Sheet, Sesi scan | `LayoutDashboard`, `ListOrdered`, `ClipboardList`, `ScanLine` |
| Logistik | Receiving, Stok WH, Konsumsi | `Truck`, `Boxes`, `Factory` |
| Integrasi | SAP outbox, Sinkron MES | `Share2`, `RefreshCw` |
| Laporan | Kedatangan, Konsumsi & order | `BarChart3`, `FileSpreadsheet` |
| Setting | Cutoff supplier, Kebijakan, Kalender libur | `Clock`, `SlidersHorizontal`, `CalendarDays` |
| Master data (dapat dilipat) | Supplier, Part, Vendor part, Standar Order, Create Kanban (Admin), User & peran | dari `ENTITY_DEFS` dan menu khusus Create Kanban |

Menu `(portal)`: Order baru, Order berjalan, Riwayat, Akun.

**10.3 Komposisi halaman (pola tetap)**

1. `PageHeader`: breadcrumb, judul 28 px extrabold, deskripsi berisi angka ("12 Order Sheet hari ini"), tombol aksi utama pil hitam di kanan.
2. Baris `StatCard` (3–4 kartu) untuk halaman dashboard dan daftar.
3. `Card` + `CardHeader` (ikon lingkaran + judul) berisi `Table`; kolom angka `tabular` rata kanan; `EmptyState` dengan kalimat ajakan; baris terbungkus `Reveal`/`a-stagger`.
4. Detail dokumen: `InfoRow` untuk header, `Chip`/`StatusBadge` untuk status (`ok` hijau, `warn` kuning, `ng` merah, `live` indigo, `muted`).
5. Form: input `h-12 rounded-2xl bg-surface`, label 14 px semibold, error `text-ng` dengan ikon `AlertCircle`.
6. Halaman transaksional `export const dynamic = 'force-dynamic'`; data dibaca di Server Component.

**10.4 Layar stasiun (receiving)**

Mengikuti tata letak `ScanStation`: kolom kiri input scan (autofocus permanen, klik di mana pun mengembalikan fokus), kolom tengah hasil besar (hijau `ACCEPTED`, kuning `DUPLICATE`, merah tolak) dengan pesan satu baris, kolom kanan daftar. Untuk ARES kolom kanan diganti tabel line Order Sheet: part, back number, box diorder / dikirim / discan, dan progres. `StationBar` di atas menampilkan nomor Order Sheet, supplier, jam kedatangan, tombol *Tutup sesi*. Bunyi mengikuti preferensi pengguna.

**10.5 Aturan yang tidak boleh dilanggar**

- Kontras teks tinggi dan ukuran dasar 14–15 px tidak dikecilkan; layar dilihat dari jarak jauh dan monitor tua.
- Tidak ada warna di luar token; semantik hanya `ok`, `warn`, `ng`, `live`.
- Kemunculan elemen memakai animasi CSS `backwards`, bukan Motion `initial={{opacity:0}}`, supaya halaman tetap tampil bila hidrasi gagal.
- Satu aksi utama per halaman memakai tombol solid; sisanya `outline`/`ghost`.
- Bahasa antarmuka Indonesia, gaya kalimat sama dengan Avicenna (kalimat pendek, tanpa jargon Inggris bila ada padanannya).

## 11. Arsitektur & stack

Mengikuti pola monorepo Avicenna MES: tiga proses, satu database, aturan **pekerjaan > 200 ms masuk antrean**.

```mermaid
flowchart LR
    W[apps/web<br/>Next 16: UI PPIC, portal, scan, report] -->|tulis via HTTP| A[apps/api<br/>NestJS 11: aturan bisnis, scan, worker, cron]
    W -->|baca langsung RSC| DB[(MySQL 8.4)]
    A --> DB
    A --> Q[(Valkey / BullMQ)]
    A -->|outbox writer| SAP[(MS SQL staging / SAP)]
    SAP -->|sync job| A
    A -->|mes-sync: tarik hasil produksi| M[API aplikasi produksi / MES]
    S[Scanner receiving] -->|API| A
```

| Lapisan | Pilihan | Catatan |
| --- | --- | --- |
| Monorepo | pnpm + Turborepo, TypeScript | `apps/web`, `apps/api`, `packages/db`, `packages/domain`, `packages/contracts` |
| Web | Next 16 App Router, React 19, Tailwind 4 | Route group `(app)` PPIC/WH, `(station)` scan, `(portal)` supplier; halaman transaksional `force-dynamic` |
| API | NestJS 11, zod pipe, JWT | Modul: master, consumption, queue, `picklist` (nama internal Order Sheet), portal, receiving, sap, notify, realtime |
| Data | Drizzle + MySQL 8.4 | Skema bagian 7; penomoran dengan `FOR UPDATE` dalam transaksi |
| Antrean | BullMQ + Valkey | Job: `cutoff` (repeatable per supplier), mes-sync (tarik hasil produksi), `sap-outbox`, `sap-sync`, `pdf-render`, `mail` |
| Domain | fungsi murni + Vitest | Aturan bagian 6: konversi box, kalender cutoff, validasi scan, state machine |
| PDF & kode | `@react-pdf/renderer`, `bwip-js` | Dirender di worker, disimpan; diunduh lewat API |
| Deploy | Docker on-prem: web, api, worker, MySQL, Valkey | Tanpa cloud; SAP di jaringan internal |

Pembagian baca/tulis: halaman membaca database langsung lewat Server Component; semua perubahan data lewat API. Perangkat (scanner, MES) hanya bicara ke API.

## 12. Tahapan rilis

Irisan vertikal tipis dulu, dipakai supplier pilot, baru dilebarkan. Estimasi untuk 2–3 developer, di luar waktu tunggu akses SAP.

| Fase | Cakupan | Kriteria selesai | Perkiraan |
| --- | --- | --- | --- |
| 0. Discovery | Konfirmasi kontrak SAP (bagian 13), daftar supplier & vendor part pilot, layout kartu kanban disetujui gudang | Dokumen kontrak SAP ditandatangani tim SAP; 2 supplier pilot setuju | 3 minggu |
| 1. MVP | Master & setting (F-01–F-06), order manual (F-17), Order Sheet & kanban PDF (F-21–F-24), portal unduh & konfirmasi (F-28–F-31), sesi scan & receipt (F-34–F-38), outbox GR ke SAP QA (F-45–F-47), audit (F-54) | 2 supplier pilot menjalankan 20 Order Sheet end-to-end; GR muncul di SAP QA; selisih scan terdeteksi | 8–10 minggu |
| 2. Loop otomatis | Scan produksi & API konsumsi (F-10–F-11), antrean & koreksi (F-12–F-14), job cutoff (F-16), short shipment (6.3), revisi (F-25), stok WH (F-41), dashboard PPIC (F-49) | Order reguler supplier pilot 100% dari cutoff selama 2 minggu tanpa input manual | 6–8 minggu |
| 3. Produksi penuh | Semua supplier, PO validation (F-19), pembatalan & GR balik (F-40), laporan (F-50–F-52), pengingat (F-08), sinkron master (F-48) | Sistem Jepang dimatikan; parallel run selesai | 6 minggu |
| 4. Lanjutan | Subcont/PSN, claim, delivery ke customer, kamera HP untuk scan | Ditentukan setelah fase 3 | — |

**Migrasi & cutover**

1. Hanya master yang dimigrasi (supplier, vendor part, BOM, cutoff); transaksi lama diarsipkan read-only.
2. Nomor Order Sheet mulai seri baru.
3. Parallel run per kelompok supplier 2 minggu: order dari sistem lama tetap jalan, penerimaan discan di ARES; stok WH ARES dibandingkan SAP tiap hari.
4. Cutover per kelompok supplier, bukan serentak.

## 13. Asumsi, risiko, pertanyaan terbuka

**Asumsi**

1. PO (atau scheduling agreement) dibuat dan dikelola di SAP; ARES hanya mereferensikannya.
2. SAP adalah system of record stok; stok WH di ARES operasional dan direkonsiliasi, bukan sumber laporan keuangan.
3. Backflush konsumsi ke SAP dilakukan dari konfirmasi produksi (MES/SAP), bukan oleh ARES.
4. Supplier mencetak kanban sendiri; tidak ada pencetakan terpusat di pabrik untuk v1.
5. Kanban sekali pakai; tidak ada kartu bolak-balik.
6. Aplikasi produksi (MES) menyediakan API hasil produksi per part jadi dengan ID record unik, dan ARES diberi akses untuk menariknya.

**Risiko**

| Risiko | Dampak | Mitigasi |
| --- | --- | --- |
| Akses SAP QA/kontrak staging terlambat | Fase 1 tidak bisa selesai | Mulai dengan `FakeSapGateway`; kontrak dikunci di fase 0 |
| Scan produksi tidak disiplin (lupa/dobel) | Order kurang atau lebih | Kunci idempoten, laporan konsumsi vs hasil produksi harian, koreksi antrean PPIC |
| BOM di SAP tidak akurat | Konsumsi salah komponen | Sinkron BOM harian, laporan komponen tanpa konsumsi > N hari |
| Supplier tidak membuka portal | Order Sheet tidak dicetak, barang datang tanpa kanban | Email + pengingat, jalur cetak oleh PPIC sebagai cadangan |
| Dua sistem memposting GR ke gudang sama (jika ada MES dengan receiving) | Dobel GR | Tetapkan ARES sebagai satu-satunya pemilik GR supplier |
| Konfigurasi cutoff salah (jam, libur) | Order tidak terbit | Simulasi cutoff (dry-run) di layar setting, peringatan jika supplier tanpa cutoff aktif |

**Pertanyaan terbuka**

- [ ] Bentuk komitmen di SAP: PO blanket bulanan atau scheduling agreement? (menentukan 8.1 dan F-19)
- [ ] Mekanisme integrasi: tabel staging MS SQL, OData langsung, atau middleware (CPI)?
- [ ] Plant dan storage location yang dipakai untuk GR (`J901`/`WH00` di contoh hanya placeholder).
- [ ] Apakah SAP membutuhkan goods issue dari ARES, atau backflush cukup dari konfirmasi produksi?
- [ ] Aplikasi produksi mana yang menyediakan API hasil produksi, dan kontraknya: endpoint, autentikasi, cursor/paginasi, ID record, seberapa sering boleh ditarik?
- [ ] Apakah API MES memberi tahu record yang dibatalkan/dikoreksi, agar konsumsi bisa dibalik (F-15)?
- [x] Ukuran fisik kartu kanban: 180 × 80 mm (pemilik proyek 2026-12-18). Printer supplier belum diketahui.

## 14. Glosarium

| Istilah | Arti |
| --- | --- |
| ARES | Nama sistem e-kanban supplier ini |
| Back number | Kode lokasi/identitas part yang dicetak besar di kanban untuk dibaca operator |
| BOM | Bill of material: daftar komponen dan qty per unit part jadi |
| Carry-over | Sisa pcs konsumsi yang belum genap satu box, dibawa ke cutoff berikutnya |
| Cutoff | Waktu tutup antrean konsumsi untuk satu supplier; memicu penerbitan Order Sheet |
| Cycle | Kedatangan ke-n dalam satu hari untuk satu supplier; dengan cutoff tanpa jam selalu 1 |
| GR | Good Receipt: posting penerimaan barang ke SAP terhadap PO item |
| Kanban | Label sekali pakai per box, berisi QR ID kanban |
| MES | Manufacturing execution system di line produksi |
| Outbox | Tabel antrean dokumen keluar ke SAP dengan status dan kunci idempoten |
| Order Sheet | Dokumen order ke supplier untuk satu cutoff; header + line |
| PO item | Baris purchase order di SAP yang dirujuk line Order Sheet |
| Receipt | Hasil satu sesi scan kedatangan; dasar posting GR |
| Revisi | Versi baru Order Sheet yang hanya memuat line/kanban yang belum diterima |
| Short shipment | Supplier mengirim lebih sedikit dari yang diorder |
| Vendor part | Pasangan part × supplier beserta atribut kanban |
| WH | Gudang komponen tempat barang supplier diterima dan disimpan |
