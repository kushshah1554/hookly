import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

const styles: Record<string, string> = {
  succeeded: 'bg-teal/15 text-[#2f7f75]',
  active: 'bg-teal/15 text-[#2f7f75]',
  failed: 'bg-coral/12 text-[#c23a20]',
  disabled: 'bg-stone-200 text-stone-600',
  pending: 'bg-mustard/20 text-[#946200]',
  queued: 'bg-cobalt/12 text-[#2f5fb8]',
};

export function StatusBadge({ status }: { status: string }) {
  return <Badge className={cn('font-medium', styles[status])}>{status}</Badge>;
}
