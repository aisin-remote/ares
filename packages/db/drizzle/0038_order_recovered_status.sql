ALTER TABLE `TT_PICKLIST_H` MODIFY COLUMN `STATUS` enum('ISSUED','DOWNLOADED','SHIPPED','PARTIAL','COMPLETE','RECOVERED','CANCELLED') NOT NULL DEFAULT 'ISSUED';--> statement-breakpoint
-- Order lama yang recovery-nya sudah diterima lengkap masih tertahan PARTIAL. Aturannya sama dengan
-- settleRecoveredOrders di packages/domain. DISTINCT memaksa hasilnya dihitung dulu sebelum tabelnya diubah.
UPDATE `TT_PICKLIST_H` h
JOIN (
  SELECT DISTINCT o.`ID` FROM `TT_PICKLIST_H` o
  WHERE o.`STATUS` = 'PARTIAL'
    AND EXISTS (
      SELECT 1 FROM `TT_PICKLIST_H` n WHERE n.`PICKLIST_NO` = o.`PICKLIST_NO` AND n.`REVISION` > o.`REVISION`
    )
    AND NOT EXISTS (
      SELECT 1 FROM `TT_PICKLIST_H` n WHERE n.`PICKLIST_NO` = o.`PICKLIST_NO` AND n.`REVISION` > o.`REVISION`
        AND n.`STATUS` NOT IN ('PARTIAL', 'COMPLETE')
    )
    AND NOT EXISTS (
      SELECT 1 FROM `TT_PICKLIST_L` l
      WHERE l.`PICKLIST_ID` = o.`ID` AND l.`PCS` > (
        SELECT COALESCE(SUM(rl.`PCS_RECEIVED`), 0)
        FROM `TT_PICKLIST_H` n
        JOIN `TT_PICKLIST_L` nl ON nl.`PICKLIST_ID` = n.`ID` AND nl.`VENDOR_PART_ID` = l.`VENDOR_PART_ID`
        JOIN `TT_RECEIPT_L` rl ON rl.`PICKLIST_LINE_ID` = nl.`ID`
        JOIN `TT_RECEIPT_H` r ON r.`ID` = rl.`RECEIPT_ID` AND r.`STATUS` = 'CLOSED'
        WHERE n.`PICKLIST_NO` = o.`PICKLIST_NO` AND n.`REVISION` >= o.`REVISION`
      )
    )
) d ON d.`ID` = h.`ID`
SET h.`STATUS` = 'RECOVERED';
