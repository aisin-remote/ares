/**
 * PDF dirender worker sesudah konfirmasi, jadi beberapa detik
 * pertama API menjawab 404 "belum selesai dibuat". Coba tiap detik sampai
 * siap lalu unduh. Fungsi lepas, bukan state komponen: tetap jalan walau
 * form hilang setelah halaman di-refresh.
 * ponytail: maksimal 20 detik; lewat dari itu supplier memakai tombol unduh.
 */
export async function unduhSetelahSiap(url: string, percobaan = 20): Promise<boolean> {
  for (let i = 0; i < percobaan; i++) {
    const res = await fetch(url, { cache: 'no-store' }).catch(() => null);
    if (res?.ok && res.headers.get('content-type')?.includes('application/pdf')) {
      const nama = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'dokumen.pdf';
      const href = URL.createObjectURL(await res.blob());
      const a = Object.assign(document.createElement('a'), { href, download: nama });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(href), 10_000);
      return true;
    }
    if (res && (res.status !== 404 || !(await res.text()).includes('belum selesai dibuat'))) return false;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}
