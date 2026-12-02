import 'server-only';
import { unstable_rethrow } from 'next/navigation';
import { orderQuantityLimit, sapPoMonth } from '@ares/domain';
import { getOrderOptions, getPoOverview, type OrderOption } from './queries';

export type PreparationStep = { key: string; label: string; status: 'READY' | 'MISSING' | 'SKIPPED' | 'UNKNOWN'; detail: string; href: string; action: string };

export async function getSupplierReadiness(month: string, now = new Date()) {
  const targetNow = month > sapPoMonth(now) ? new Date(`${month}-01T00:00:00+07:00`) : now;
  const [vendors, po] = await Promise.all([
    getOrderOptions(targetNow),
    getPoOverview(month).then(live => ({ live, error: false })).catch(error => { unstable_rethrow(error); return { live: null, error: true }; }),
  ]);
  return vendors.map(vendor => {
    const supplier = po.live?.suppliers.find(row => row.id === vendor.sapVendorNo);
    const items = po.live?.items.filter(row => row.vendorId === vendor.sapVendorNo && row.sapPoNo === supplier?.selectedPoNo && row.isActive) ?? [];
    const coveredParts = vendor.parts.filter(part => items.some(item => item.material === part.material && orderQuantityLimit(item.remainingPcs, part.qtyPerBox, part.usesKanban) > 0));
    const poReady = Boolean(supplier?.selectedPoNo && (vendor.parts.length ? coveredParts.length : items.some(item => item.remainingPcs > 0)));
    const outsideMonth = Boolean(vendor.suggestedDelivery && !vendor.suggestedDelivery.deliveryDate.startsWith(month));
    const code = encodeURIComponent(vendor.sapVendorNo);
    const p = vendor.preparation;
    const steps: PreparationStep[] = [
      { key: 'supplier', label: 'Pengaturan supplier', status: p.supplierReady ? 'READY' : 'MISSING', detail: p.supplierReady ? 'Profil supplier tersedia di ARES.' : 'Lengkapi dan simpan pengaturan operasional supplier.', href: `/master/vendors?q=${code}`, action: 'Atur supplier' },
      { key: 'cutoff', label: 'Jadwal cutoff', status: p.cutoffReady ? 'READY' : 'MISSING', detail: vendor.suggestedDelivery ? `Saran kirim ${vendor.suggestedDelivery.deliveryDate} · ${vendor.suggestedDelivery.arrivalTime.slice(0, 5)} WIB.` : 'Tambahkan atau perbaiki jadwal cutoff dan hari pengiriman.', href: `/settings/cutoff?q=${code}`, action: 'Atur cutoff' },
      { key: 'parts', label: 'Part Supplier', status: p.linkedPartCount ? 'READY' : 'MISSING', detail: `${p.linkedPartCount} dari ${p.sourcePartCount} pasangan part siap dipakai.${p.sourcePartCount ? ' Mode kanban ditentukan di Part Supplier.' : ' Lengkapi pasangan part aktif di SAP.'}`, href: `/master/vendorParts?q=${code}`, action: 'Atur Part Supplier' },
      { key: 'kanban', label: 'Master kanban', status: !p.kanbanPartCount && p.sourcePartCount ? 'SKIPPED' : p.sourcePartCount && !p.missingKanbanCount ? 'READY' : 'MISSING', detail: !p.kanbanPartCount && p.sourcePartCount ? 'Dilewati: part menerima qty tanpa kanban.' : p.missingKanbanCount ? `${p.missingKanbanCount} part perlu qty per kanban atau back number.` : p.sourcePartCount ? 'Qty dan back number tersedia.' : 'Lengkapi Part Supplier terlebih dahulu.', href: `/master/kanban?q=${code}`, action: 'Lengkapi kanban' },
      { key: 'po', label: `PO bulan ${month}`, status: po.error ? 'UNKNOWN' : poReady ? 'READY' : 'MISSING', detail: po.error ? 'PO staging belum dapat diperiksa. Coba periksa ulang.' : !supplier?.selectedPoNo ? supplier?.poNos.length ? 'Pilih satu nomor PO untuk bulan ini.' : 'Belum ada PO aktif untuk bulan ini.' : poReady ? `PO ${supplier.selectedPoNo} tersedia${vendor.parts.length ? ` untuk ${coveredParts.length} part siap order` : ''}.` : `PO ${supplier.selectedPoNo} tidak memiliki sisa yang cukup untuk part siap order.`, href: `/po/${code}?month=${month}`, action: 'Periksa PO' },
    ];
    if (outsideMonth) Object.assign(steps[4]!, { status: 'MISSING', detail: `Jadwal kirim terdekat ${vendor.suggestedDelivery!.deliveryDate} berada di bulan lain. Periksa PO untuk bulan pengiriman tersebut.`, href: `/suppliers/readiness/${code}?month=${vendor.suggestedDelivery!.deliveryDate.slice(0, 7)}`, action: 'Periksa bulan pengiriman' });
    const next = ['supplier', 'cutoff', 'kanban', 'parts', 'po'].map(key => steps.find(step => step.key === key)!).find(step => step.status === 'MISSING' || step.status === 'UNKNOWN');
    const ready = !next && vendor.setupIssues.length === 0 && vendor.suggestedDelivery?.deliveryDate.startsWith(month);
    return { vendor, steps, next, ready: Boolean(ready), selectedPoNo: supplier?.selectedPoNo ?? null };
  }).sort((a, b) => Number(b.ready) - Number(a.ready) || a.vendor.name.localeCompare(b.vendor.name, 'id-ID'));
}

export type SupplierReadiness = Awaited<ReturnType<typeof getSupplierReadiness>>[number];

export function readinessOrderHref(vendor: OrderOption) {
  const query = new URLSearchParams({ supplier: vendor.sapVendorNo });
  if (vendor.suggestedDelivery) query.set('date', vendor.suggestedDelivery.deliveryDate);
  return `/picklist/baru?${query}`;
}
