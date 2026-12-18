'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { AlertCircle, Send } from 'lucide-react';
import { issueRecoveryAction } from '@/app/(app)/picklist/actions';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardDivider, CardHeader } from '@/components/ui/card';
import { useFeedback } from '@/components/ui/feedback-provider';

/** F-25: kekurangan penerimaan yang recovery-nya gagal terbit, biasanya karena PO belum ada. */
export function IssueRecovery({ receiptId, reference, reason, canIssue }: {
  receiptId: string;
  reference: string;
  reason: string;
  canIssue: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const feedback = useFeedback();

  function issue() {
    startTransition(async () => {
      const result = await issueRecoveryAction(receiptId, reference);
      if ('error' in result) { setError(result.error); return; }
      setError(null);
      feedback.success('Recovery diterbitkan', 'Supplier diminta mengirim kekurangannya.');
      router.refresh();
    });
  }

  return (
    <Card className="mt-5">
      <CardHeader icon={AlertCircle} title="Recovery belum terbit" subtitle="Kekurangan barang belum diminta ke supplier" />
      <CardDivider />
      <CardBody className="space-y-3">
        <p className="text-[13px] text-ink-soft">{reason}</p>
        {canIssue ? (
          <Button size="sm" icon={Send} disabled={pending} onClick={issue}>
            {pending ? 'Memproses…' : 'Terbitkan recovery'}
          </Button>
        ) : (
          <p className="text-[12px] text-ink-muted">Minta PPIC menerbitkannya.</p>
        )}
        {error ? <p role="alert" className="text-[13px] text-ng">{error}</p> : null}
      </CardBody>
    </Card>
  );
}
