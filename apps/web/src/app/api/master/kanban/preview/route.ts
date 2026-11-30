import { saveSapKanbanSchema } from '@ares/contracts';
import { getToken } from '@/lib/session';

const BASE = process.env.API_URL ?? 'http://127.0.0.1:3001';

export async function POST(request: Request) {
  const token = await getToken();
  if (!token) return Response.json({ message: 'Sesi berakhir. Masuk kembali untuk membuka preview.' }, { status: 401 });
  const input = saveSapKanbanSchema.safeParse(await request.json().catch(() => null));
  if (!input.success) return Response.json({ message: input.error.issues[0]?.message ?? 'Data kanban tidak valid.' }, { status: 400 });
  try {
    const upstream = await fetch(`${BASE}/sap/kanban/preview`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(input.data), cache: 'no-store',
    });
    if (!upstream.ok || !upstream.body) {
      const error = await upstream.json().catch(() => null) as { message?: string } | null;
      return Response.json({ message: error?.message ?? 'Preview belum dapat ditampilkan.' }, { status: upstream.ok ? 502 : upstream.status });
    }
    return new Response(upstream.body, { headers: {
      'Content-Type': 'application/pdf', 'Content-Disposition': 'inline; filename="kanban-preview.pdf"',
      'Cache-Control': 'private, no-store',
    } });
  } catch {
    return Response.json({ message: 'Koneksi terputus. Coba buka preview kembali.' }, { status: 502 });
  }
}
