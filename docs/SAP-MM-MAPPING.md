# Pemetaan integrasi MM → ARES berdasarkan kode VB

Ditinjau 2 November 2026. Sumber: `D:/fabian/00_Project/AI Project/MM/VB for GR.zip` (empat `Form1.vb`) dan berkas `create_*.sql`/master sloc di folder MM, dibandingkan dengan kode ARES. Ini hasil pemeriksaan kode, bukan kontrak SAP yang sudah disahkan atau bukti uji ke SAP. Program VB tidak dijalankan dan database tidak diubah. Workbook contoh data belum dianalisis.

## 1. Kesimpulan untuk implementasi

Kontrak receiving supplier dikonfirmasi kembali 4 Desember 2026: GR berbasis PO ditulis ke **`dbo.TT_PURCHASE_RECEIPT_H` dan `dbo.TT_PURCHASE_RECEIPT_L`** pada database `STAGING_DATABASE`. Trial saat ini memakai `aisinbisa_sap_stagging`. PO tetap dibaca dari `TT_PO_HEADER` dan `TT_PO_LINE`.

| Tabel | Kolom | Nilai untuk request ARES |
|---|---|---|
| `TT_PURCHASE_RECEIPT_H` | `CHR_PDS_NO` | Nomor Order Sheet lengkap, maksimal 12 karakter |
| `TT_PURCHASE_RECEIPT_H` | `INT_PDS_PROCSEQ` | Proses berikutnya per Order Sheet, dialokasikan dalam transaksi staging |
| `TT_PURCHASE_RECEIPT_H` | `CHR_REQ_DATE`, `CHR_RECEIPT_DATE`, `CHR_CREATE_DATE` | Tanggal tutup sesi dalam WIB, format yyyyMMdd; VB memakai CREATE_DATE untuk tanggal dokumen SAP |
| `TT_PURCHASE_RECEIPT_H` | `CHR_PONO_R3`, `CHR_SUPPLIER_ID` | PO dan supplier dari snapshot penerimaan |
| `TT_PURCHASE_RECEIPT_H` | `CHR_UPLOAD`, `CHR_FLG_INS_R3`, `CHR_FLG_DEL` | `0` untuk request baru |
| `TT_PURCHASE_RECEIPT_H` | `CHR_REMARKS`, `CHR_NUB_PC` | `ARES-GR:<nomor receipt>` dan `ARES` untuk identitas retry |
| `TT_PURCHASE_RECEIPT_H` | `CHR_SUPPLIER_NAME` | Nama supplier ARES, maksimal 60 karakter |
| `TT_PURCHASE_RECEIPT_H` | `INT_NUB_BIN` | Cycle Order Sheet, sama dengan `INT_NUB_BIN` header order. Data lama selalu 1, termasuk order bin 3; arti pastinya masih dikonfirmasi tim SAP |
| `TT_PURCHASE_RECEIPT_H` | `INT_NUB_RETRIBE_BIN`, `CHR_RETRIBE_DELIVERY_DATE` | `1` dan tanggal kirim Order Sheet recovery bila penerimaan kurang (tanggal kosong bila recovery gagal terbit); selain itu `0` dan kosong. Pola data lama: penerimaan sebagian `1`, penerimaan terakhir `0` |
| `TT_PURCHASE_RECEIPT_H` | `CHR_RPTNO_R3`, `CHR_RPTNO_R3_Y` | Kosong. Diisi SAP dengan nomor dan tahun material document GR setelah posting (data lama terisi hanya bila `CHR_UPLOAD='X'`); bukan nomor delivery. ARES membacanya tiap menit: terisi → outbox `POSTED` dengan `<nomor>/<tahun>` |
| `TT_PURCHASE_RECEIPT_H` | `CHR_ERROR_FLAG_R3`, `CHR_ERROR_MSG_R3` | Kosong saat dikirim. Data lama sukses: `S` + "Success Create <nomor>". Flag selain `S` tanpa nomor dibaca ARES sebagai ditolak SAP (outbox `FAILED`, pesan ditampilkan); kode gagal masih dikonfirmasi |
| `TT_PURCHASE_RECEIPT_L` | `CHR_PDS_NO`, `INT_PDS_PROCSEQ` | Sama dengan header |
| `TT_PURCHASE_RECEIPT_L` | `INT_PDS_LINENO` | Urutan item positif pada snapshot, mulai 1 |
| `TT_PURCHASE_RECEIPT_L` | `CHR_PART_NO`, `INT_RECQTY` | Material dan qty aktual diterima; angka bulat, termasuk kg manual |
| `TT_PURCHASE_RECEIPT_L` | `INT_SUM_RECQTY` | Akumulasi qty item PO/material dalam Order Sheet yang sama, termasuk proses ini, mengecualikan receipt berflag hapus |
| `TT_PURCHASE_RECEIPT_L` | `CHR_PONO_R3`, `CHR_PONO_LINE_R3`, `INT_PO_LINENO` | PO, item PO lima digit, dan bentuk angka item PO |
| `TT_PURCHASE_RECEIPT_L` | `CHR_RECEIPT_BOX`, `CHR_RECEIPT_PART`, `CHR_BACK_NO` | Box diterima (0 untuk manual), qty aktual dan back number |
| `TT_PURCHASE_RECEIPT_L` | `CHR_LOCATION` | SLOC pada item PO staging |

Penulisan H/L atomik dalam satu transaksi SQL Server dengan application lock. Retry mencocokkan header/detail lama tanpa mereset flag upload, hasil posting, atau qty akumulasi yang sudah tersimpan. PO, supplier, material, satuan dan batas qty diperiksa kembali di staging sebelum request baru ditulis. Qty nol tidak diangkat ke GR. Pengiriman mengikuti `SAP_GATEWAY=mssql` dan `STAGING_PUSH_ENABLED=true`.

Pemantauan tersedia di **Setting → Status Pengiriman SAP** (URL tetap `/sap`), khusus Admin untuk seluruh pabrik. Akses baca, pemeriksaan, retry, dan hold outbox dibatasi di API, bukan hanya di sidebar. Halaman ini tidak lagi memuat panel tarik master. Tombol SAP Outbox dan keterangan menunggu kirim di receiving dihapus; ringkasan receiving menampilkan langkah konfirmasi. Detail Order Sheet tetap menampilkan status pengiriman. STAGED ditampilkan terpisah dari POSTED, dan nomor dokumen FAKE ditandai sebagai simulasi.

Alur konfirmasi (7 Desember 2026): **Simpan penerimaan → periksa ringkasan → Konfirmasi penerimaan → antrean SAP → staging**. Simpan menutup sesi dan menyimpan hasil lokal; belum mengantrekan GR. `POST /receipts/:id/confirm` memakai permission `receipt.close`, memeriksa status CLOSED dan scope plant, lalu menyimpan `TT_RECEIPT_H.CONFIRMED_AT` dan `CONFIRMED_BY_ID` bersama audit dalam satu transaksi. Pengulangan konfirmasi tidak mengganti waktu/petugas pertama atau menggandakan audit. Jika Redis gagal setelah commit, pengumpul berkala akan mengambilnya.

Pengumpul, validasi retry/HELD, serta writer memeriksa konfirmasi. Outbox GR lama yang masih PENDING tetapi belum dikonfirmasi ditahan sebelum menyentuh staging. Migrasi `0036_receipt_confirmation` wajib dijalankan sebelum API/web baru; receipt lama tidak dikonfirmasi otomatis. Receipt yang sudah STAGED/POSTED tidak dikirim ulang. Penghitungan stok dan waktu pencatatan mutasi lokal tidak diubah oleh fitur konfirmasi ini.

Data belum valid masuk HELD; kegagalan jaringan memakai retry. STAGED hanya menandakan H/L sudah tersimpan, bukan bukti GR diposting di SAP. Pembacaan hasil material document dan writer pembatalan GR MSSQL belum diimplementasikan; reversal tetap tertahan sampai hasil GR tersedia.

**Kompatibilitas program penghubung:** contoh `VB_RECEIPT` masih menyeleksi PDS `D%` dan mengirim plant `600`/SLOC `WH00` secara hardcoded. Nomor ARES tetap memakai 7/8/9 dan referensi PO asli; program SAP yang dipakai server perlu mendukung format nomor ARES serta plant/SLOC item PO. ARES tidak mengganti nomor Order Sheet menjadi D atau menyamarkan PO sebagai SAP Delivery. Tabel Goods Movement tetap dipakai untuk membaca outbound material, bukan tujuan GR receiving supplier ini.

```text
Master dan PO MM/SAP → sinkronisasi → master dan PO lokal ARES
Receiving selesai di ARES → TT_SAP_OUTBOX ARES
                         → staging.dbo.TT_PURCHASE_RECEIPT_H/L (PO/item PO)
                         → program penghubung → fungsi SAP
Hasil SAP → kolom hasil staging (rekonsiliasi otomatis ke ARES belum tersedia)
```

## 2. Tabel yang dibaca ARES

### Outbound material sebagai sumber antrean (3 Desember 2026)

Mode `MES_GATEWAY=staging` (default) membaca `TT_GOODS_MOVEMENT_H/L` dari database pada `STAGING_DATABASE`.
Untuk trial ini database yang dipakai adalah `aisinbisa_sap_stagging`.
Filter outbound: `H.CHR_TYPE_TRANS='STRM'`, `H.CHR_MVMT_TYPE='311'`, SLOC asal `WH__`, tujuan `WP__`.
`L.CHR_MVMT_TYPE_L` harus kosong atau `311`. Status posting, upload, dan nomor dokumen SAP tidak menjadi syarat sesuai keputusan trial.

Qty `L.INT_TOTAL_QTY` dalam `L.CHR_UOM` langsung menambah kebutuhan material `L.CHR_PART_NO`; tidak diuraikan lagi lewat BOM.
Header dan item dijoin melalui `INT_NUMBER`. Tanggal berasal dari `H.CHR_DATE`, jam entry dari `H.CHR_TIME_ENTRY`, ditafsirkan WIB.
Supplier harus tepat satu pasangan aktif di `TM_VENDOR_PARTS`, `TM_VENDOR`, dan `TM_PARTS` staging; supplier ambigu ditahan untuk diperiksa.
Pabrik dan kalender cutoff tetap memakai pengaturan operasional supplier di ARES.

Set `STAGING_OUTBOUND_FROM=2026-12-03` untuk mulai dari transaksi trial hari ini.
Jika tidak diisi, tanggal pertama sync digunakan dan disimpan bersama cursor. Riwayat sebelum tanggal awal tidak dibaca.
Polling menggunakan interval `MES_SYNC_INTERVAL_SEC` (default 120 detik) dan aktif mengikuti `STAGING_PULL_ENABLED`.
Cursor dibedakan per host/database. Cursor selalu maju setelah satu halaman diproses. Baris yang gagal disimpan di `TT_MES_FAILURE` dan dicoba lagi tiap putaran, bergilir dari yang paling lama, sehingga satu part tanpa master tidak menahan konsumsi part lain.
Kunci asal host/database + `INT_NUMBER` + `INT_NUMBER_ITEM` mencegah satu transaksi dihitung dua kali.

Hasil lokal: satu event `TT_CONSUMPTION`, akumulasi `TT_ORDER_QUEUE` berstatus `OPEN`, serta pengurangan stok di SLOC asal pada `TT_STOCK_MUTATION`.
Master kanban yang belum lengkap tidak menghilangkan kebutuhan: qty tetap tercatat dalam satuan material, sementara penerbitan order ditahan sampai qty per kanban lengkap.
Input hasil produksi MES/fake tidak digunakan dalam mode staging, sehingga satu outbound tidak dihitung lagi lewat produksi.
Pembatalan lokal memakai koreksi konsumsi yang sudah tersedia dan mengembalikan stok ke SLOC asal; pembacaan otomatis reversal SAP belum diimplementasikan.
Tidak ada penulisan ke tabel Goods Movement staging dari jalur ini.

Menu **Create Kanban** membaca `TM_VENDOR`, `TM_PARTS`, `TM_VENDOR_PARTS`, `TM_PARTS_SLOC`, dan `TM_KANBAN` staging. Plant baru diturunkan dari PO supplier–part bila hanya ada satu kode plant. Lokasi tujuan baru diambil bila part hanya memiliki satu lokasi aktif. Nilai sumber yang belum tersedia ditampilkan kosong.

Admin mengirim qty, back number, identitas baris sumber, serta qty dan back number yang terakhir dibaca. Back number pada Create Kanban hanya memakai `TM_KANBAN.CHR_BACK_NO`. Bila master kanban belum ada atau back number-nya kosong, form mewajibkan isian maksimal 6 karakter, meskipun `TM_PARTS.CHR_BACK_NO` sudah terisi. Qty dan back number yang sudah disimpan tetap dapat diedit kembali. API membaca ulang sumber dalam transaksi SQL Server sebelum menyimpan dan menolak perubahan dari form lama bila nilai sumber sudah diubah pengguna lain; pengulangan permintaan dengan nilai yang sama tetap diperbolehkan. Master supplier memakai tipe `S` sesuai data staging yang diperiksa. Master baru mendapat `INT_KANBAN_NO` dari identity SQL Server. Perubahan pada master yang sudah ada mengisi `INT_QTY_PER_BOX` dan `CHR_BACK_NO`. Qty harus bilangan bulat positif.

Hak akses khusus `sap.kanban.write` diberikan ke Admin. Penyimpanan master ini merupakan tindakan langsung Admin dan terpisah dari saklar pengiriman GR `STAGING_PUSH_ENABLED`. Intent serta hasil perubahan dicatat di audit ARES. Bila commit staging berhasil dan penyelarasan cache ARES terputus, penyimpanan ulang dengan qty yang sama memakai identitas master yang sama.

Penyelarasan cache mengisi qty vendor part yang sudah memakai kanban. Part tanpa kanban mempertahankan konversi per satuan. Bila supplier dan part belum diimpor ke ARES, layar meminta Admin menjalankan **Tarik master**.

Baris master/PO berikut adalah usulan pemetaan berdasarkan DDL dan kebutuhan ARES. Arsip VB ini berisi pengirim GR, bukan program pengunduh master/PO dari SAP, sehingga asal dan jadwal pembaruan setiap tabel masih perlu dikonfirmasi.

| Tabel sumber MM | Data yang diambil | Tujuan/pemakaian ARES |
|---|---|---|
| `TM_VENDOR` | `CHR_SUPPLIER_ID`, `CHR_SUPPLIER_NAME`, alamat, flag hapus | `TM_VENDOR.SAP_VENDOR_NO`, nama/alamat dan status supplier. Email akun tetap dikelola Admin/PPIC; tabel ini tidak menyediakan email. |
| `TM_PARTS` | `CHR_PART_NO`, `CHR_PART_NAME`, `CHR_PART_UOM`, flag hapus | `TM_PARTS.SAP_MATERIAL_NO`, nomor tampilan, nama, UOM, status part. Nomor tampilan berdash harus dipetakan terpisah dari material SAP. |
| `TM_VENDOR_PARTS` | pasangan `CHR_SUPPLIER_ID` dan `CHR_PART_NO` | Relasi supplier–part di ARES, setelah kedua master tersedia. Tabel sumber ini tidak menyediakan jumlah per box. |
| `TT_PO_HEADER` | `CHR_PO_NO`, `CHR_SUPPLIER_ID`, `CHR_DOCUMENT_TYPE`, status/hapus/tutup | Cache PO ARES: `SAP_PO_NO` dan referensi supplier. Aturan PO aktif ditentukan setelah arti flag jelas. |
| `TT_PO_LINE` | `CHR_PO_NO`, `CHR_PO_LINENO`, `CHR_PART_NO`, `CHR_PLANT_NO`, `CHR_SLOC`, `CHR_QTY`, `CHR_UNIT` | Item PO dan kecocokan material/plant/UOM. **Belum boleh langsung mengisi `OPEN_QTY` dari `CHR_QTY`** sebelum dipastikan itu sisa PO, bukan jumlah awal. |
| `TM_KANBAN` | part, vendor/work center, back number, jumlah per box, box, rak, sloc | Kandidat pelengkap master vendor part. Bukan untuk menyalin kartu transaksi `TM_KANBAN` ARES. `CHR_WC_VENDOR` perlu dicocokkan ke nomor SAP supplier, tidak diasumsikan sama. |
| `TM_PARTS_SLOC` | pasangan part dan storage location | Referensi lokasi yang diperbolehkan, bila dibutuhkan integrasi. |
| `TM_BOM_SAP` | FG, komponen, level, qty, UOM, phantom, source | Opsional untuk sinkronisasi BOM; pastikan bentuk level dan qty cocok dengan perhitungan konsumsi ARES sebelum impor. |

**Implementasi 27 November 2026 (tombol "Master dari SAP" di layar SAP, job `sap-sync-master`):** seluruh supplier dan part valid dari staging disinkron berdasarkan `CHR_SUPPLIER_ID` / `CHR_PART_NO`. Nama, alamat, UOM, dan flag hapus ikut SAP; nomor tampilan part dari `CHR_PART_NO_DASH`. Pasangan vendor part mengikuti `TM_VENDOR_PARTS`, kemasan dari kanban supplier tipe `S` lalu master part. Pasangan yang tidak memiliki master part/supplier valid atau kemasan lengkap dilewati dan dilaporkan. Mode penerimaan tanpa kanban yang sudah dikonfigurasi tetap memakai konversi 1. Master terverifikasi ditandai `SOURCE=SAP`; data lokal/dummy/Excel serta data yang hilang dari sumber ditandai `LOCAL` dan dinonaktifkan, tanpa menghapus ID atau histori. Menu master dan pilihan tidak memuat sumber `LOCAL`. Seed hanya dapat melengkapi pengaturan pengiriman untuk supplier SAP yang sudah ada, tidak membuat identitas supplier/part/vendor part/PO demo. Supplier baru perlu pengaturan pabrik dan jadwal cutoff di ARES.

Catatan transformasi:

- Nomor PO dipilih **per order** pada form Order Manual atau halaman Siapkan Order Sheet, dikirim sebagai `sapPoNo`, dan disimpan pada snapshot `TT_PICKLIST_L.SAP_PO_NO`. Satu PO otomatis dipakai bila hanya satu yang tersedia; beberapa PO memerlukan pilihan eksplisit. Pilihan lama `PO_SELECTION:*` di `TM_SETTING` tidak lagi digunakan. PO Supplier hanya menampilkan daftar dan saldo. PO habis/nonaktif atau tidak mencakup part yang diminta tidak diganti diam-diam dengan nomor lain; order yang sudah terbit mempertahankan snapshot PO-nya.

- Buang spasi pengisi kolom `char`, tetapi pertahankan nol di depan nomor supplier/material/PO. Item numerik seperti `10` dipetakan konsisten dengan item SAP `00010` di ARES.
- `CHR_QTY` bertipe teks; validasi format angka dan satuannya. Jangan mengubah nilai tidak valid menjadi nol diam-diam.
- **Aturan cutoff PO dikonfirmasi 1 Desember 2026 (F-44):** Sumber tanggal diperbarui sesuai konfirmasi 2 Desember 2026: `TT_PO_HEADER.CHR_CREATE_DATE2`, bukan `CHR_CREATE_DATE`. Dibuat tanggal 1–23 berlaku pada bulan yang sama; mulai tanggal 24 berlaku pada bulan berikutnya. Periode bulan M dibaca langsung dari staging dengan rentang tanggal 24 bulan sebelumnya (inklusif) sampai tanggal 24 bulan M (eksklusif). Jadwal tarik otomatis tetap terpisah (default tanggal 24, dapat diubah Admin/PPIC). Order Sheet memakai PO bulan tanggal kirimnya. `CHR_QTY` disimpan sebagai qty PO (`OPEN_QTY` = `ORDERED_QTY`), dan sisa per item = qty PO − pesanan ARES yang tidak batal (termasuk yang sudah diterima; kekurangan kirim dihitung di recovery). GR di luar ARES (MIGO manual) tidak ikut terhitung.
- Data trial (3 November 2026): 23 baris `TT_PO_LINE` berisi `CHR_QTY` bulat (10, 500, 1.000, 10.000) dan tidak satu pun direferensikan oleh `TT_PURCHASE_RECEIPT_L` (28 nomor PO receipt tidak ada di `TT_PO_LINE`), jadi belum bisa dibuktikan apakah `CHR_QTY` sudah dikurangi GR. Bentuknya mengarah ke qty awal PO. Bila benar, sisa PO = qty PO − GR bersih (101 dikurangi pembatalan 102) dari **semua** jalur GR di SAP, bukan hanya receipt ARES; GR manual (MIGO) tidak tercatat di ARES. Tanyakan ke tim SAP apakah staging bisa menyediakan qty sudah GR / sisa per item (mis. dari riwayat PO SAP).
- PPIC menetapkan PO bulanan (2026-11-02): berlaku awal sampai akhir bulan; partial/recovery lintas bulan memakai PO bulan pengiriman lanjutan, dengan base nomor Order Sheet tetap. ARES memeriksa `VALID_FROM`/`VALID_TO` sebagai periode bulanan dan menolak periode kosong/lintas bulan. DDL PO ini tidak menyediakan kolom periode yang setara; periode diturunkan dari `CHR_CREATE_DATE2` dengan cutoff tanggal 24 sesuai konfirmasi di atas.
- Master sumber memiliki beberapa kandidat jumlah per box (`TM_PARTS`, `TM_KANBAN`). Tetapkan sumber utama agar sinkronisasi tidak menimpa pengaturan supplier/kemasan secara keliru.
- Sinkron supplier tidak boleh membatasi PPIC memesan berdasarkan plant supplier. Plant order tetap mengikuti plant Aisin yang membuat order.

## 3. Referensi VB untuk purchase receipt

Bagian 3–7 mendokumentasikan analisis awal jalur MM. Gunakan bagian 1 untuk mapping writer ARES yang sudah diterapkan dan batas integrasinya.

### Header: `TT_PURCHASE_RECEIPT_H`

Kunci DDL: `(CHR_PDS_NO, INT_PDS_PROCSEQ)`.

| Kolom MM | Usulan sumber/aturan ARES | Bukti atau batasan |
|---|---|---|
| `CHR_PDS_NO` | Nomor Order Sheet tampilan lengkap 12 digit `PYYMMDDNNNRR` | VB mengirimnya sebagai `ZPDS` dan `ZREF_DOC_NO`. Harus mempertahankan aturan 7/8/9 dan RR milik ARES. |
| `INT_PDS_PROCSEQ` | Nomor proses/recovery menurut kontrak integrasi | VB mengirim sebagai `ZRECOVERY`; **belum terbukti identik dengan RR ARES**. Default header DDL 1, default detail 0; harus diisi eksplisit dan konsisten. |
| `CHR_REQ_DATE` | Tanggal posting GR ARES, format `yyyyMMdd`, setelah disepakati | VB memakai kolom ini sebagai `ZPSTNG_DATE`; jangan otomatis menyalin tanggal delivery dari nomor Order Sheet. |
| `CHR_CREATE_DATE` | Tanggal dokumen yang disepakati, format `yyyyMMdd` | VB receipt biasa mengambil ini untuk `ZDOC_DATE`. |
| `CHR_PONO_R3` | Nomor PO SAP terkait | Header dan detail sama-sama punya kolom ini. Lihat catatan multi-PO di bawah. |
| `CHR_SUPPLIER_ID`, `CHR_SUPPLIER_NAME` | Nomor SAP supplier dan nama supplier | Ada di DDL, bukan kolom yang langsung dikirim oleh jalur receipt biasa dalam VB ini. |
| `CHR_UPLOAD` | `'0'` saat GR lengkap dan siap diambil | Seleksi pertama receipt biasa hanya mengambil nilai `'0'`. Ini adalah syarat terbukti, bukan definisi semua status flag. |
| `CHR_FLG_DEL` | `'0'` untuk GR baru; `'1'` sebagai permintaan pembatalan jika alur cancel dipakai | Jalur cancel memeriksa nilai `'1'` bersama nomor/tahun dokumen SAP asli. |
| `CHR_REMARKS` | Referensi receipt/catatan yang disepakati, maksimal 30 karakter | VB mengirim sebagai `ZREMARKS`. Tidak membuktikan kolom ini dipakai SAP untuk pencegahan duplikat. |
| Tanggal/jam dan user lain | Metadata ARES sesuai kontrak | Tidak semua kolom ini dibaca langsung oleh VB. |

### Detail: `TT_PURCHASE_RECEIPT_L`

Kunci DDL: `(CHR_PDS_NO, INT_PDS_PROCSEQ, INT_PDS_LINENO, CHR_PART_NO)`.

| Kolom MM | Usulan sumber/aturan ARES | Bukti atau batasan |
|---|---|---|
| `CHR_PDS_NO`, `INT_PDS_PROCSEQ` | Sama persis dengan header | Digunakan untuk join oleh receipt biasa. |
| `INT_PDS_LINENO` | Nomor baris unik dalam dokumen | Bagian dari primary key; berbeda dari nomor item PO. |
| `CHR_PART_NO` | Material SAP dari part ARES | Dikirim sebagai `ZMATERIAL`. |
| `INT_RECQTY` | Jumlah aktual diterima dalam satuan yang sesuai PO | Dikirim sebagai `ZENTRY_QNT`. Untuk part PC, gunakan pcs aktual, bukan jumlah kanban/box. |
| `INT_SUM_RECQTY` | Jumlah akumulasi sesuai definisi SAP | Dikirim sebagai `ZSUMENTRY_QNT`, tetapi rumus pembentukannya tidak ada di VB. Jangan diasumsikan selalu sama dengan `INT_RECQTY`. |
| `CHR_PONO_R3` | PO SAP pada baris order ARES | Dikirim sebagai `ZPO_NUMBER`; nomor order ARES bukan nomor PO SAP. |
| `CHR_PONO_LINE_R3` | Item PO SAP pada baris order ARES | Dikirim sebagai `ZPO_ITEM`. |
| `CHR_SER_NO`, `CHR_BATCH_NO`, `CHR_INV_NO`, `CHR_BACK_NO` | Serial, batch, invoice, back number sesuai kebutuhan material | Semua dibaca VB. Kebutuhan wajib/kosong dan sumbernya belum dipastikan; jangan membuat nilai fiktif. |
| `CHR_RECEIPT_BOX`, `CHR_RECEIPT_PART` | Informasi box/pcs tambahan jika diwajibkan sistem lama | Ada di DDL tetapi tidak dipakai langsung untuk `ZENTRY_QNT` di VB receipt biasa. |

Jumlah pada DDL bertipe `float`, tetapi variabel VB receipt bertipe `Integer`. UOM dan material yang memakai angka desimal perlu diuji/ditangani khusus. ARES saat ini juga memvalidasi qty GR sebagai bilangan bulat positif.

## 4. Hasil SAP pada jalur purchase receipt

Pada header tersedia:

- `CHR_RPTNO_R3` dan `CHR_RPTNO_R3_Y`: nomor dan tahun material document asli, benar-benar dibaca jalur cancel.
- `CHR_RPTNO_R3_DEL` dan `CHR_RPTNO_R3_DEL_Y`: kandidat hasil dokumen pembatalan; kekosongannya menjadi syarat pemilihan cancel.
- `CHR_ERROR_FLAG_R3`, `CHR_ERROR_MSG_R3`, `CHR_UPLOAD`, `CHR_FLG_INS_R3`: kolom status/error yang ada di DDL.

**VB yang diberikan tidak memperlihatkan kode yang memperbarui hasil sukses/error ini.** VB memanggil fungsi SAP kustom, sehingga kode ABAP atau proses penulis balik hasil masih diperlukan untuk memastikan siapa yang mengisi kolom, nilai flag sukses/gagal, dan kapan hasil dinyatakan final.

Setelah insert staging berhasil, status ARES baru **STAGED**, belum **POSTED/Berhasil di SAP**. Perlu pembaca hasil dan penyimpanan nomor **serta tahun** dokumen SAP. Antarmuka gateway ARES saat ini baru menyediakan `sapDocNumber`, belum kolom tahun tersendiri.

## 5. Pembatalan pada jalur purchase receipt

`VB_RDS_CANCEL/rds cancel/Form1.vb` baris 42–78 memanggil `ZZBAPI_GOODSMVT_CANCEL` apabila:

1. `CHR_FLG_DEL = '1'`.
2. Nomor dan tahun material document asli sudah berisi nilai bukan spasi.
3. Kedua kolom dokumen pembatalan masih spasi atau keduanya NULL.

Yang dikirim: PDS, recovery/procseq, PO, nomor material document, tahun material document, dan tanggal posting pembatalan.

Tidak ada literal movement type `102` pada pemanggilan cancel ini. ARES memiliki outbox `GR_REVERSAL` dengan movement `102`; adaptornya perlu menerjemahkan permintaan tersebut ke kontrak cancel yang disepakati, bukan langsung membuat receipt 101 baru.

Join cancel hanya memakai PDS dan PO, tidak memasukkan `INT_PDS_PROCSEQ`, lalu memanggil SAP per hasil join detail. Pada beberapa baris/recovery ada risiko pemanggilan berulang atau baris tercampur; ini perlu diperbaiki/ditangani oleh penghubung sebelum dipakai ARES. Jangan menganggap fungsi SAP sudah idempoten tanpa melihat implementasinya.

Sampai kontrak cancel disepakati, ARES mengunci pembatalan receipt yang GR-nya sudah masuk staging (`receiptCancelMode` di `packages/domain`). Tanpa kunci itu GR lama tetap tertinggal dan barang yang diterima ulang menjadi GR kedua.

## 6. Tabel lain dalam analisis VB MM

| Tabel | Hasil pemeriksaan |
|---|---|
| `TT_PURCHASE_ORDER_H/L` | Berdasarkan kolomnya menyimpan PDS/order sistem lama. Tidak dibaca empat `Form1.vb` ini. Belum ada bukti wajib diisi untuk GR; fungsi SAP kustom masih mungkin bergantung padanya dan perlu diperiksa. Jangan disamakan dengan `TT_PO_HEADER/LINE`. |
| `TT_GOODS_MOVEMENT_H/L` | Dipakai program ELISA untuk jenis `SUBC`, `RTRN`, `STLT`, `VCLM`, `CKIP`, dengan header `CHR_VALIDATE='X'` dan detail `CHR_UPLOAD='0'`. Jalur berbeda dari receipt PO. DDL pasangan ini tidak disertakan dalam folder MM. |
| `TT_ORDER_COIL_UPLOAD` | Dipakai receipt slitting untuk PO bertipe `ZPOS`, menghitung berat dan batch. DDL tidak tersedia; di luar GR supplier part biasa sampai scope slitting disepakati. |
| `TT_ERR_LOG_INTERFACE` | Ditulis program ELISA/slitting saat error lokal. Bukan tabel untuk membuat GR ARES. DDL tidak disertakan. |
| `TM_VENDOR_STOCK`, `TT_PARTS_SLOC` | Kandidat data stok pembanding. Jangan menimpa buku mutasi stok ARES langsung dari snapshot ini. |
| `TM_PART_SUBCONT` | Referensi subcont, di luar kebutuhan GR supplier biasa. |
| `TM_MATDOC_IP_H/L` | Berdasarkan DDL terkait material document CKD/IP. Tidak dibaca program receipt/cancel ini; belum terbukti sumber hasil GR ARES. |
| `PRD.TT_ELINA_H/L` | Tabel persiapan/kirim kebutuhan produksi; bukan tabel tujuan GR dalam VB ini. |

## 7. Catatan historis pemetaan purchase receipt

1. **Database — terjawab 3 November 2026:** `A_DB_STG` adalah tabel penghubung milik tim SAP. ARES hanya membaca/menulis `A_DB_STG`; program VB yang memindahkan data antara staging dan SAP asli (`DB_AIS` di kode VB lama akan diarahkan ke staging). ARES tidak pernah memanggil SAP langsung.
2. **Nomor Order Sheet:** receipt biasa hanya memilih `D%` (baris 64–70), slitting hanya `S%` (106–109). Nomor ARES `7/8/9` tidak akan diproses apa adanya. Sesuaikan pemilih dokumen penghubung tanpa mengubah aturan nomor ARES.
3. **Plant dan lokasi:** receipt biasa/slitting mengirim literal `600` dan `WH00`. Kode 7/8/9 pada nomor ARES bukan otomatis kode plant SAP. Perlu pemetaan BODY/UNIT/ELECTRIC yang disepakati.
4. **Recovery dan identitas:** tetapkan hubungan RR, procseq dan delivery sequence. Pada slitting, detail bahkan disaring dengan `INT_PDS_DELNO = RECOVERY` sekaligus `INT_PDS_PROCSEQ = RECOVERY`. Jangan menyalin default DDL tanpa aturan.
5. **Multi-PO:** ARES menyimpan PO per item, sementara header lama hanya punya satu PO. Receipt biasa memakai `SELECT *` join dengan nama kolom berulang, lalu `reader("CHR_PONO_R3")`; jangan mengandalkannya untuk memilih PO detail. Tentukan pemisahan per PO atau perbaiki pemilihan kolom dan kontrak fungsi SAP.
6. **Jumlah:** pastikan arti `CHR_QTY`, rumus `INT_SUM_RECQTY`, satuan dan konversi. Sisa PO tidak tersedia secara tegas dari nama kolom saja.
7. **Hasil SAP dan anti-duplikat:** minta kode/kontrak `ZZBAPI_GOODSMVT_CREATE` dan `ZZBAPI_GOODSMVT_CANCEL`, penulis balik hasil, dan kunci dokumen unik. Jadwal eksekusi VB tidak tampak di sumber ini; `Sleep(500)` bukan interval scheduler.
8. **ARES belum memiliki adaptor nyata:** `MssqlStagingGateway.send()` masih melempar error belum diimplementasikan. Worker SAP yang ada menangani collect/flush outbox; nama job sinkron PO/master ada, tetapi handler sinkron dan pembaca hasil staging belum ditemukan pada jalur SAP saat pemeriksaan.

Langkah implementasi setelah kontrak jelas: sinkron master/PO → validasi pemetaan → insert header/detail GR idempoten → baca hasil SAP → dukung pembatalan → uji satu receipt dan retry tanpa duplikat. Uji juga multi-item, multi-PO, recovery, jumlah kurang, serta pembatalan.

### Konfigurasi koneksi ARES (2 November 2026)

ARES sekarang menyediakan driver MSSQL dan koneksi lazy dengan nama environment `STAGING_*`, mengikuti pola Avicenna MES. Kredensial disimpan hanya di `.env` lokal yang diabaikan Git. Template tanpa kredensial ada di `.env.example`.

- Pilih `SAP_GATEWAY=mssql` untuk memakai mode staging dan menghentikan penyelesaian simulasi dengan nomor `FAKE-*`.
- `STAGING_PUSH_ENABLED=false` menjaga pengiriman outbox nonaktif. Variabel lama `SAP_MSSQL_ENABLED` tidak lagi dipakai.
- `STAGING_PULL_ENABLED=false` disiapkan sebagai saklar tarik terpisah. Handler sinkron PO/master belum diimplementasikan; mengubahnya ke true belum membuat sinkronisasi berjalan.
- Perintah `pnpm --filter @ares/api staging:check` hanya menjalankan SELECT untuk memeriksa database aktif dan keberadaan delapan tabel utama. Boleh dijalankan saat push/pull false karena tidak mengimpor data atau mengirim GR.
- Koneksi tidak dibuka otomatis saat API start. Perubahan `.env` perlu restart API yang sudah berjalan.
- Koneksi berhasil tidak berarti kontrak kolom/flag telah cocok. Penulisan GR dan pembacaan hasil tetap menunggu implementasi berdasarkan kontrak tersebut.

Hasil uji lokal 2 November 2026: koneksi ke `172.18.3.19:1433`, database `aisinbisa_sap_stagging`, berhasil memakai SQL Server Authentication setelah password diperbaiki. Delapan tabel ditemukan pada schema `dbo`: `TM_VENDOR`, `TM_PARTS`, `TM_VENDOR_PARTS`, `TM_KANBAN`, `TT_PO_HEADER`, `TT_PO_LINE`, `TT_PURCHASE_RECEIPT_H`, dan `TT_PURCHASE_RECEIPT_L`. Pemeriksaan hanya membaca identitas database dan metadata tabel; isi data serta kontrak kolom belum divalidasi melalui tes ini. Push/pull tetap false dan API direstart untuk memuat konfigurasi baru.

Pemeriksaan 3 November 2026 (hanya SELECT metadata): server yang sama memuat **dua** database staging. `aisinbisa_sap_stagging` (dibuat 8 September) berisi data, antara lain 19 `TT_PO_HEADER`, 55 `TT_PURCHASE_RECEIPT_H`, 120 `TT_EKANBAN_ORDER` dengan perubahan terakhir 19 Oktober, serta tiga tabel tambahan (`TM_PES_PART`, `TT_EKANBAN_ORDER`, `PRD.TT_COGI`). `A_DB_STG` (dibuat 18 September) memiliki skema yang sama, tetapi kosong kecuali 13 baris `TT_PRODUCTION_RESULT`. `DB_AIS` tidak ada di server ini. Keputusan pemilik proyek 3 November 2026: **database tujuan ARES adalah `A_DB_STG`**; `aisinbisa_sap_stagging` adalah database trial tim SAP dan tidak dipakai ARES. `.env` lokal sudah dipindah dan `staging:check` terhadap `A_DB_STG` lolos (delapan tabel utama ada). Pada hari yang sama data trial disalin ke `A_DB_STG` atas permintaan pemilik proyek: tiga tabel yang belum ada dibuat (`TM_PES_PART`, `TT_EKANBAN_ORDER`, `PRD.TT_COGI`), tujuh kolom ditambahkan ke `TT_GOODS_MOVEMENT_H/L` (`CHR_PLANT_TO`, `CHR_PGI_DOC/YEAR/STATUS`, `CHR_GR_DOC/YEAR/STATUS`), dan 37 dari 38 tabel kini identik isinya. Pengecualian: `TT_PRODUCTION_RESULT` ID 3–15 tetap berisi data uji Avicenna MES 26 Oktober; 13 baris trial dengan ID yang sama tidak disalin. Data ini adalah data trial, bukan data SAP sungguhan.

`TT_EKANBAN_ORDER` dan `TT_EKANBAN_CUST` tidak disentuh keempat program VB (source, konfigurasi, dan exe/dll diperiksa 3 November 2026), tidak ada di DDL folder MM, dan tidak ada di workbook sampel. Isi trial `TT_EKANBAN_ORDER` (120 baris) ditulis `CHR_CREATE_PC = 'sap'` pada 19 Oktober: satu customer `0010`, satu PDS, part customer `69201-0K040`, dock `43`. Bentuknya order e-kanban **customer** (sisi penjualan), bukan order ke supplier, sehingga bukan sumber data ARES. Penulisnya kemungkinan interface SAP sendiri; perlu dikonfirmasi ke tim SAP.

Driver memakai `mssql` 11.0.1 agar kompatibel dengan Node 20 lokal. Versi 12.7.2 yang dicoba seperti Avicenna menarik Tedious 20 yang membutuhkan Node 22 dan gagal sebelum autentikasi; versi tersebut tidak dipakai pada hasil akhir ARES.

Autentikasi ARES ditetapkan eksplisit ke `authentication.type = 'default'` (SQL Server Authentication pada Tedious), dengan username/password, tanpa domain NTLM. Penolakan login sebelumnya sudah teratasi setelah pemilik proyek mengoreksi password di konfigurasi Avicenna MES dan password lokal ARES disamakan. Kredensial tidak dicatat dalam dokumentasi.

## 8. Jejak sumber

Nomor baris berikut merujuk isi arsip asli; salinan tinjauan lokal mempertahankan nomor baris dan menyembunyikan connection string.

- `VB_RECEIPT/WindowsApplication9/Form1.vb`: 61–103 (fungsi SAP, tabel, filter, join), 115–157 (kolom dan parameter).
- `VB_RDS_CANCEL/rds cancel/Form1.vb`: 42–78 (fungsi cancel, flag, nomor/tahun dokumen).
- `VB_RECEIPT_SLITTING/WindowsApplication9/Form1.vb`: 106–143 (pemilihan header, tipe PO, detail), 157–208 (coil/batch/berat), 222–246 (GR biasa dalam slitting).
- `VB_GOODS_MOVEMENT_ELISA/WindowsApplication9/Form1.vb`: 72–103 (tabel dan tipe transaksi), 112–150 (parameter pengiriman), 243–246 (log error). Cabang FGDL/DLFG/NOFG/NODL ada di bawahnya, tetapi tidak lolos filter query aktif di file tersebut.
- DDL MM: `create_receive_header.sql`, `create_receive_line.sql`, `create_po_sap_header.sql`, `create_po_sap_line.sql`, dan berkas master yang namanya tercantum pada tabel di atas.
- ARES: `apps/api/src/sap/sap.gateway.ts`, `sap-outbox.service.ts`, `sap-writer.service.ts`, `sap.worker.ts`; `apps/api/src/receiving/receiving.service.ts`; `packages/db/src/schema/master.ts`; `packages/domain/src/sap.ts`.

Tidak menjalankan VB/RFC SAP, tidak menguji database aktif, dan belum membaca kode fungsi SAP kustom. Karena itu nama tabel dan pembacaan yang terlihat di VB dapat dipastikan, tetapi keberhasilan posting, seluruh ketergantungan ABAP, serta kontrak status akhir belum dapat dipastikan.


## 9. Pengiriman Order Sheet ARES — 3 Desember 2026

Penerbitan manual, otomatis dari antrean, dan recovery menyimpan snapshot `ORDER` pada `TT_SAP_OUTBOX` dalam transaksi MySQL yang sama. Worker mengirimnya segera setelah commit, dengan pengiriman berkala tiap menit sebagai cadangan ketika Redis tidak tersedia. Tidak ada penyalinan seluruh order lama secara otomatis. Order lama dapat diantrekan dengan `POST /picklists/:publicId/stage` (izin `picklist.issue`, scope supplier dan plant tetap diperiksa); endpoint yang sama dapat mencoba ulang status FAILED/HELD setelah penyebabnya diperbaiki.

| Tujuan staging | Nilai ARES/sumber |
|---|---|
| H.`CHR_PDS_NO`, L.`CHR_PDS_NO` | Nomor Order Sheet yang ditampilkan, termasuk RR recovery; maksimum 15 karakter |
| H.`CHR_SUPPLIER_ID` | Nomor supplier SAP, maksimum 8 karakter sesuai DDL tujuan |
| H.`CHR_PONO_R3` | Satu PO yang dipilih untuk order ini |
| H.`CHR_PUR_ORG` | `TT_PO_HEADER.CHR_PURCH_ORG` milik PO dan supplier tersebut; bukan kode plant ARES |
| H.`CHR_KUB_KANSI` | `STAGING_ORDER_KUB_KANSI`, default `1` sesuai konfirmasi pengguna pada 3 Desember 2026 |
| H.`INT_CYCLE_DAY/BIN/AFTER` | Cycle master Supplier (format `1-1-0`); bila kosong, `1/1/0` sesuai izin trial |
| H.`INT_NUB_BIN` | Cycle/kedatangan pada header Order Sheet ARES |
| H.`CHR_DELIVERY_DATE/TIME` | Tanggal kirim dan jam datang snapshot order, format YYYYMMDD/HHMMSS |
| H.`CHR_NUB_PC` | `ARES`, identitas proses pengirim |
| L.`CHR_PDSSEQ` | `0`; recovery sudah dibedakan oleh RR pada nomor Order Sheet |
| L.`INT_PDS_LINENO` | Urutan detail 1, 2, dst. |
| L.`CHR_PART_NO`, `CHR_PART_NO2`, `CHR_SUR_UNIT`, `CHR_BACK_NO` | Material SAP, part berdash, satuan, back number pada snapshot saat terbit |
| L.`CHR_SLOC` | SLOC item PO staging; `SAP_SLOC` hanya sebagai fallback jika sumber kosong |
| L.`INT_SUR_QTY`, `INT_OUTSTAND_QTY` | Qty satuan yang dipesan; outstanding diinisialisasi ke qty order |
| L.`INT_QTYBOX`, `INT_QTYPERBOX` | Jumlah kanban dan qty per kanban snapshot; part tanpa kanban memakai 0 box |
| L.`CHR_PONO_R3`, `CHR_PONO_LINE_R3` | PO dan item PO pada baris order; divalidasi ke supplier/material staging |

Header dan detail ditulis dalam satu transaksi SQL Server SERIALIZABLE dengan application lock per nomor Order Sheet. Retry mencocokkan snapshot dan tidak menambah baris kedua, menimpa hasil SAP, atau memotong data yang melebihi lebar kolom. Perbedaan snapshot, back number >5 karakter, supplier >8 karakter, atau mapping PO yang tidak cocok menjadi HELD. Retry identik tetap mempertahankan received qty, outstanding terbaru, serta flag hasil SAP.

Pembatalan membuat `ORDER_CANCEL`; bila pengiriman awal sedang PROCESSING, pembatalan ditolak sementara. Order awal yang belum selesai dikirim menjadi SKIPPED, dan worker menandai header ARES yang sudah ada dengan `CHR_FLG_DELETE='1'`. Retry pembatalan tidak mereset flag hasil SAP. Claim tidak dikirim.

Konfigurasi: `SAP_GATEWAY=mssql`, `STAGING_PUSH_ENABLED=true`, dan `STAGING_ORDER_KUB_KANSI=1` sesuai konfirmasi SAP. Status STAGED berarti H/L sudah tersimpan di staging, bukan bukti posting di SAP. Gateway MSSQL saat ini mendukung ORDER/ORDER_CANCEL; GR/GR_REVERSAL tetap di outbox dan tidak dikirim oleh implementasi order ini.

Uji integrasi opsional: `STAGING_INTEGRATION_TEST=true pnpm --filter @ares/api exec vitest run src/sap/sap-order.gateway.integration.test.ts`. Tes memakai tabel sementara privat pada koneksi SQL Server dan rollback; tidak membuat transaksi pada tabel staging permanen.
