-- Job snapshot dulu membaca MAX(OCCURRED_AT) sebagai jam lokal, sehingga LAST_AT tersimpan mundur 7 jam
-- dan ikut tersalin tiap hari. Hitung ulang dari mutasi; saldo dan jumlah mutasi tidak disentuh.
UPDATE `TT_STOCK_SNAPSHOT` s
SET s.`LAST_AT` = (
  SELECT MAX(m.`OCCURRED_AT`) FROM `TT_STOCK_MUTATION` m
  WHERE m.`PLANT_ID` = s.`PLANT_ID` AND m.`PART_ID` = s.`PART_ID`
    AND m.`OCCURRED_AT` < CONVERT_TZ(s.`AS_OF`, '+07:00', @@session.time_zone)
)
WHERE s.`LAST_AT` IS NOT NULL;
