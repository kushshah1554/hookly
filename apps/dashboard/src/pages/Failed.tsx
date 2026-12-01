import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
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
  const urlOf = new Map(endpoints?.data.map((e) => [e.id, e.url]));
  const failed = (query.data?.pages.flatMap((p) => p.data) ?? []).flatMap((event) =>
    event.deliveries.filter((d) => d.status === 'failed').map((d) => ({ ...d, event })),
  );

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Failed deliveries</h1>
      <p className="text-sm text-muted-foreground">
        Deliveries that ran out of attempts, hit a 410, or went to a disabled endpoint.
      </p>
      {query.error && <p className="text-destructive">Could not load: {query.error.message}</p>}
      <div className="rounded-lg border bg-background">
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
                  {/* Replay arrives with POST /deliveries/:id/replay on Day 18. */}
                  <Button size="sm" variant="outline" disabled title="Replay arrives on Day 18">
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
