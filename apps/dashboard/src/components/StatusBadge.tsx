import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

const styles: Record<string, string> = {
  succeeded: 'bg-emerald-100 text-emerald-800',
  active: 'bg-emerald-100 text-emerald-800',
  failed: 'bg-red-100 text-red-800',
  disabled: 'bg-zinc-200 text-zinc-700',
  pending: 'bg-amber-100 text-amber-800',
  queued: 'bg-sky-100 text-sky-800',
};

export function StatusBadge({ status }: { status: string }) {
  return <Badge className={cn('font-medium', styles[status])}>{status}</Badge>;
}
