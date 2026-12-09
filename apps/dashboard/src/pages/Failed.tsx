import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { api, type Endpoint, type EventPage } from '@/lib/api';
import { formatTime, shortId } from '@/lib/format';

export function Failed() {
  const query = useInfiniteQuery({
    queryKey: ['events', { status: 'failed' }],
    queryFn: ({ pageParam }) =>
      api<EventPage>(`/events?status=failed&limit=50${pageParam ? `&cursor=${pageParam}` : ''}`),
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const { data: endpoints } = useQuery({
    queryKey: ['endpoints'],
    queryFn: () => api<{ data: Endpoint[] }>('/endpoints'),
  });
  const queryClient = useQueryClient();
  const replay = useMutation({
    mutationFn: (id: string) => api<{ id: string }>(`/deliveries/${id}/replay`, { method: 'POST' }),
    onSuccess: () => {
      toast.success('Delivery replayed');
      return queryClient.invalidateQueries({ queryKey: ['events'] });
    },
    onError: (err) => toast.error(err.message),
  });
  const urlOf = new Map(endpoints?.data.map((e) => [e.id, e.url]));
  const failed = (query.data?.pages.flatMap((p) => p.data) ?? []).flatMap((event) =>
    event.deliveries.filter((d) => d.status === 'failed').map((d) => ({ ...d, event })),
  );

  return (
    <div className="space-y-4">
      <h1 className="font-heading text-3xl font-bold tracking-tight">Failed deliveries</h1>
      <p className="text-sm text-muted-foreground">
        Deliveries that ran out of attempts, hit a 410, or went to a disabled endpoint.
      </p>
      {query.error && <p className="text-destructive">Could not load: {query.error.message}</p>}
      <div className="overflow-hidden rounded-2xl border bg-card px-3 shadow-soft">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Event received</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Endpoint</TableHead>
              <TableHead>Attempts</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {failed.map((d) => (
              <TableRow key={d.id}>
                <TableCell className="whitespace-nowrap">{formatTime(d.event.createdAt)}</TableCell>
                <TableCell>
                  <Link
                    to={`/events/${d.event.id}`}
                    className="font-mono text-xs underline underline-offset-2"
                  >
                    {d.event.type} · {shortId(d.event.id)}
                  </Link>
                </TableCell>
                <TableCell className="max-w-xs truncate font-mono text-xs">
                  {urlOf.get(d.endpointId) ?? d.endpointId}
                </TableCell>
                <TableCell className="tabular-nums">{d.attemptCount}</TableCell>
                <TableCell className="text-right">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={replay.isPending}
                    onClick={() => replay.mutate(d.id)}
                  >
                    Replay
                  </Button>
                </TableCell>
              </TableRow>
            ))}
            {query.isSuccess && failed.length === 0 && (
              <TableRow>
                <TableCell colSpan={5} className="py-8 text-center text-muted-foreground">
                  No failed deliveries.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
      {query.hasNextPage && (
        <Button
          variant="outline"
          onClick={() => void query.fetchNextPage()}
          disabled={query.isFetchingNextPage}
        >
          Load more
        </Button>
      )}
    </div>
  );
}
