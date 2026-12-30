'use client';

import { useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Check } from 'lucide-react';
import { resolveErrorsAction } from '@/app/(app)/log/actions';
import { Button } from '@/components/ui/button';
import { useFeedback } from '@/components/ui/feedback-provider';

/** Menandai error sudah ditangani; bila terjadi lagi, ARES mencatatnya sebagai error baru. */
export function ResolveErrors({ ids, label = 'Tandai selesai' }: { ids: number[]; label?: string }) {
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const feedback = useFeedback();

  return (
    <Button size="sm" variant="outline" icon={Check} disabled={pending} className="whitespace-nowrap"
      onClick={() => startTransition(async () => {
        const result = await resolveErrorsAction(ids);
        if ('error' in result) { feedback.error('Belum bisa ditandai', result.error); return; }
        feedback.success('Error ditandai selesai', 'Bila terjadi lagi, akan muncul sebagai error baru.');
        router.refresh();
      })}>
      {pending ? 'Memproses…' : label}
    </Button>
  );
}
