import { describe, expect, it } from 'vitest';
import {
  changedFields, describeActivity, describeError, describeJobResult, logAdvice, logGroup, logProcess, redactLog,
} from './system-log';

describe('describeError', () => {
  it('memakai error terdalam, bukan pesan Drizzle yang memuat SQL dan nilainya', () => {
    const cause = Object.assign(new Error("Table 'ares.X' doesn't exist"), { code: 'ER_NO_SUCH_TABLE' });
    const error = new Error('Failed query: insert into TM_USER values (?)\nparams: rahasia123', { cause });
    const result = describeError(error);
    expect(result.message).toBe("Table 'ares.X' doesn't exist (ER_NO_SUCH_TABLE)");
    expect(JSON.stringify(result)).not.toContain('rahasia123');
    expect(result.detail).toMatch(/^\s+at /);
  });

  it('tidak membocorkan SQL walaupun penyebabnya hilang', () => {
    const result = describeError(new Error('Failed query: select 1\nparams: rahasia123'));
    expect(result.message).toBe('Perintah ke database gagal');
    expect(JSON.stringify(result)).not.toContain('rahasia123');
  });

  it('membaca AggregateError tanpa pesan dan nilai yang bukan Error', () => {
    const refused = Object.assign(new AggregateError([new Error('connect ECONNREFUSED 127.0.0.1:6379')]), { code: 'ECONNREFUSED' });
    expect(describeError(refused).message).toBe('connect ECONNREFUSED 127.0.0.1:6379');
    expect(describeError('putus')).toEqual({ message: 'putus', detail: null });
  });
});

describe('redactLog', () => {
  it('menutup kredensial, token, dan nama email', () => {
    const text = redactLog('mysql://ares:s3cret@db/ares password="abc def" token=xyz authorization: Bearer q1w2 550 budi@aiia.co.id');
    for (const secret of ['s3cret', 'abc def', 'xyz', 'q1w2', 'budi']) expect(text).not.toContain(secret);
    expect(text).toContain('***@aiia.co.id');
  });
});

describe('nama proses dan saran', () => {
  it('memberi nama menu dari job, alamat, dan service', () => {
    expect(logProcess('sap-sync-po')).toEqual({ label: 'Tarik PO dari SAP', href: '/po' });
    expect(logProcess('api', 'POST /receipts/:id/close').label).toBe('Receiving');
    expect(logProcess('web', '/po/12').label).toBe('Halaman PO Supplier');
    expect(logProcess('web', '/portal').label).toBe('Halaman Portal supplier');
    expect(logProcess('PicklistService').label).toBe('Order Sheet');
    expect(logProcess('Entah').label).toBe('Sistem ARES');
  });

  it('memilih saran dari pesan', () => {
    expect(logAdvice('api', 'connect ECONNREFUSED 127.0.0.1:6379')).toContain('Valkey');
    expect(logAdvice('sap-sync-po', 'Koneksi ke SAP gagal. Periksa jaringan dan konfigurasi.')).toContain('SAP');
    expect(logAdvice('send-notification', 'connect ETIMEDOUT 10.0.0.1:25')).toContain('jaringan');
    expect(logAdvice('mes-sync', '3 data konsumsi belum bisa dipakai')).toContain('menu terkait');
    expect(logAdvice('api', 'x is not a function')).toContain('IT');
  });

  it('menggabungkan pesan yang hanya beda angka', () => {
    expect(logGroup('3 dokumen belum masuk SAP')).toBe(logGroup('12 dokumen belum masuk SAP'));
  });
});

describe('describeJobResult', () => {
  it('melaporkan data gagal walaupun job-nya selesai', () => {
    const po = describeJobResult('sap-sync-po', { month: '2027-01', imported: 8, failed: 2,
      issues: [{ poNo: '6100000015', reason: 'Satuan berbeda' }] });
    expect(po).toMatchObject({ problem: '2 item PO bulan 2027-01 gagal ditarik', note: '8 item PO bulan 2027-01 masuk ke ARES',
      detail: 'PO 6100000015: Satuan berbeda', recovered: false });
    expect(describeJobResult('mes-sync', { created: 0, failures: [{ id: '1/2', error: 'Part tidak ada' }] }))
      .toMatchObject({ problem: '1 data konsumsi belum bisa dipakai', recovered: false });
  });

  it('jadwal PO yang dilewati dan pratinjau tidak dianggap pulih', () => {
    expect(describeJobResult('sap-sync-po', { skipped: 'Bukan tanggal tarik PO' })).toEqual({ recovered: false });
    expect(describeJobResult('sap-sync-po', { preview: true, imported: 5, failed: 0 })).toEqual({ recovered: false });
  });

  it('dokumen yang belum masuk SAP menahan status pulih', () => {
    expect(describeJobResult('flush-sap-outbox', { terkirim: 0, gagal: 1, dilewati: 0, gr: { posted: 0 },
      belumMasuk: { total: 1, contoh: [{ dokumen: 'D26122800101', alasan: 'Koneksi ke SAP gagal' }] } }))
      .toMatchObject({ problem: '1 dokumen belum masuk SAP', note: undefined, detail: 'D26122800101: Koneksi ke SAP gagal', recovered: false });
    expect(describeJobResult('flush-sap-outbox', { terkirim: 2, gr: { posted: 1 }, belumMasuk: { total: 0, contoh: [] } }))
      .toMatchObject({ problem: undefined, note: '2 dokumen dikirim ke SAP. 1 penerimaan berhasil di SAP', recovered: true });
  });

  it('proses rutin tanpa hasil tidak dicatat', () => {
    for (const job of ['mes-sync', 'collect-sap-outbox', 'flush-sap-outbox', 'send-reminder', 'snapshot-stock'])
      expect(describeJobResult(job, {})).toMatchObject({ recovered: true });
    expect(describeJobResult('mes-sync', { created: 40, failures: [] }).note).toBeUndefined();
  });

  it('kiriman VB yang gagal tidak pulih oleh kiriman berikutnya', () => {
    expect(describeJobResult('sap-run-vb', [{ pds: 'A', sapDocNumber: '5001', error: null }, { pds: 'B', sapDocNumber: null, error: 'Ditolak' }]))
      .toEqual({ problem: '1 penerimaan gagal dikirim ke SAP', note: '1 penerimaan berhasil di SAP',
        detail: 'A: nomor SAP 5001\nB: Ditolak', recovered: false });
  });
});

describe('aktivitas', () => {
  it('memakai ringkasan order, lalu label umum', () => {
    expect(describeActivity('TT_PICKLIST_H', 'ISSUE', null, null).title).toBe('Order Sheet diterbitkan');
    expect(describeActivity('stock', 'ADJUST', null, { reason: 'Stock opname' })).toEqual({ title: 'Stok WH disesuaikan', detail: 'Stock opname' });
    expect(describeActivity('X', 'Y', null, null).title).toBe('Data lain diproses');
  });

  it('hanya menampilkan kolom yang berubah dan menutup data rahasia', () => {
    expect(changedFields({ id: 1, qtyPerBox: 10, rack: null, name: 'A', passwordHash: 'x', updatedAt: 'a' },
      { id: 1, qtyPerBox: 20, rack: 'R1', name: 'A', passwordHash: 'y', updatedAt: 'b' })).toEqual([
      { field: 'qtyPerBox', before: '10', after: '20' }, { field: 'rack', before: 'kosong', after: 'R1' }]);
    expect(changedFields(null, { name: 'A' })).toEqual([]);
  });
});
