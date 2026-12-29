'use client';

import { useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { AlertCircle, Send } from 'lucide-react';
import { issueRecoveryAction } from '@/app/(app)/picklist/actions';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardDivider, CardHeader } from '@/components/ui/card';
import { useFeedback } from '@/components/ui/feedback-provider';

/** F-25: kekurangan penerimaan yang recovery-nya gagal terbit, biasanya karena PO belum ada. */
export function IssueRecovery({ orderNo, supplier, receiptId, reference, reason, canIssue }: {
  orderNo: string;
  supplier: string;
  receiptId: string;
  reference: string;
  reason: string;
  canIssue: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const router = useRouter();
  const feedback = useFeedback();

  function issue() {
    if (pending || !dialog.current?.open) return;
    dialog.current.close();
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
          <>
            <Button size="sm" icon={Send} disabled={pending} onClick={() => dialog.current?.showModal()}>
              {pending ? 'Memproses…' : 'Terbitkan recovery'}
            </Button>
            <dialog ref={dialog} aria-labelledby="recovery-title" aria-describedby="recovery-description"
              className="fixed inset-0 m-auto max-h-[90dvh] w-[calc(100vw-2rem)] max-w-lg overflow-y-auto rounded-card border border-line bg-card p-0 text-ink shadow-shell backdrop:bg-black/50 backdrop:backdrop-blur-[2px]">
              <div className="space-y-3 p-5 sm:p-6">
                <h2 id="recovery-title" className="text-xl font-bold">Terbitkan Order Sheet recovery?</h2>
                <p id="recovery-description" className="text-sm text-ink-soft">
                  ARES akan meminta <strong>{supplier}</strong> mengirim kekurangan barang dari Order Sheet <strong>{orderNo}</strong>.
                </p>
              </div>
              <div className="flex flex-wrap justify-end gap-2 border-t border-line p-4">
                <Button variant="outline" onClick={() => dialog.current?.close()}>Batal</Button>
                <Button disabled={pending} onClick={issue}>Ya, terbitkan recovery</Button>
              </div>
            </dialog>
          </>
        ) : (
          <p className="text-[12px] text-ink-muted">Minta PPIC menerbitkannya.</p>
        )}
        {error ? <p role="alert" className="text-[13px] text-ng">{error}</p> : null}
      </CardBody>
    </Card>
  );
}
