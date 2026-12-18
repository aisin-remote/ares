-- F-13: opsi Tahan dihapus (keputusan pemilik proyek 2026-12-18); part yang tidak
-- diorder cukup diisi qty 0. Antrean yang masih ditahan ikut cutoff seperti biasa.
ALTER TABLE `TT_ORDER_QUEUE` DROP COLUMN `HOLD`;