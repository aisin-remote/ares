ALTER TABLE `TT_RECEIPT_H` ADD `RECOVERY_PICKLIST_ID` bigint unsigned;--> statement-breakpoint
ALTER TABLE `TT_RECEIPT_H` ADD `RECOVERY_PENDING` json;--> statement-breakpoint
ALTER TABLE `TT_RECEIPT_H` ADD CONSTRAINT `TT_RECEIPT_H_RECOVERY_PICKLIST_ID_TT_PICKLIST_H_ID_fk` FOREIGN KEY (`RECOVERY_PICKLIST_ID`) REFERENCES `TT_PICKLIST_H`(`ID`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Recovery yang terbit saat penerimaan lama ditutup hanya tercatat di audit CLOSE.
-- ponytail: recovery yang dulu gagal terbit tidak ikut diisi karena isinya tidak pernah
-- disimpan; alasannya tetap ada di riwayat order. Tambahkan bila PPIC menemukan kasusnya.
UPDATE `TT_RECEIPT_H` r
JOIN `TT_AUDIT_LOG` a ON a.`ENTITY` = 'TT_RECEIPT_H' AND a.`ENTITY_ID` = CAST(r.`ID` AS CHAR) AND a.`ACTION` = 'CLOSE'
JOIN `TT_PICKLIST_H` p ON p.`ID` = CAST(JSON_UNQUOTE(JSON_EXTRACT(a.`AFTER`, '$.recovery.id')) AS UNSIGNED)
SET r.`RECOVERY_PICKLIST_ID` = p.`ID`
WHERE JSON_TYPE(JSON_EXTRACT(a.`AFTER`, '$.recovery')) = 'OBJECT';
