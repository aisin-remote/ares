-- F-41: batas snapshot stok memakai jam dicatat (CREATED_AT), bukan jam kejadian,
-- supaya konsumsi yang tiba terlambat tidak hilang dari total. Snapshot lama
-- disusun dengan batas lama, jadi dihapus; job menyusunnya ulang dari mutasi.
CREATE INDEX `TT_STOCK_MUTATION_PLANT_CREATED_IDX` ON `TT_STOCK_MUTATION` (`PLANT_ID`,`CREATED_AT`,`PART_ID`,`DELTA_PCS`);--> statement-breakpoint
DELETE FROM `TT_STOCK_SNAPSHOT`;
