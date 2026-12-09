import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { StatusBadge } from '@/components/StatusBadge';
import { api, type EventPage } from '@/lib/api';
import { formatTime, shortId } from '@/lib/format';

const STATUSES = ['pending', 'queued', 'succeeded', 'failed'] as const;
const PAGE_SIZE = 10;

export function Events() {
  // Filters live in the URL so a filtered list can be shared or bookmarked.
  const [params, setParams] = useSearchParams();
  const type = params.get('type') ?? '';
  const status = params.get('status') ?? '';
  // Cursor of each page visited so far; the API pages forward only, so Previous pops this stack.
  const [cursors, setCursors] = useState<string[]>(['']);
  const page = cursors.length;
  const setFilter = (name: string, value: string) => {
    if (value === (params.get(name) ?? '')) return;
    setCursors(['']); // a new filter starts again at page 1
    setParams((p) => {
      if (value) p.set(name, value);
      else p.delete(name);
      return p;
    });
  };

  const cursor = cursors.at(-1) ?? '';
  const query = useQuery({
    queryKey: ['events', { type, status, cursor }],
    queryFn: () => {
      const qs = new URLSearchParams({ limit: String(PAGE_SIZE) });
      if (type) qs.set('type', type);
      if (status) qs.set('status', status);
      if (cursor) qs.set('cursor', cursor);
      return api<EventPage>(`/events?${qs}`);
    },
    placeholderData: keepPreviousData, // keep the old page on screen while the next one loads
    refetchInterval: 10_000,
  });
  const events = query.data?.data ?? [];
  const nextCursor = query.data?.nextCursor;

  return (
    <div className="space-y-4">
      <h1 className="font-heading text-3xl font-bold tracking-tight">Events</h1>
      <div className="flex flex-wrap gap-3">
        <Input
          aria-label="Filter by event type"
          placeholder="Event type, e.g. order.created"
          className="max-w-xs"
          defaultValue={type}
          onKeyDown={(e) => e.key === 'Enter' && setFilter('type', e.currentTarget.value.trim())}
          onBlur={(e) => setFilter('type', e.currentTarget.value.trim())}
        />
        <Select
          value={status || 'all'}
          onValueChange={(v) => setFilter('status', v === 'all' ? '' : v)}
        >
          <SelectTrigger className="w-48" aria-label="Filter by delivery status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Any delivery status</SelectItem>
            {STATUSES.map((s) => (
              <SelectItem key={s} value={s}>
                Has {s} delivery
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {query.error && (
        <p className="text-destructive">Could not load events: {query.error.message}</p>
      )}
      <div className="overflow-hidden rounded-2xl border bg-card px-3 shadow-soft">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Received</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Event</TableHead>
              <TableHead>Deliveries</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {events.map((e) => (
              <TableRow key={e.id}>
                <TableCell className="whitespace-nowrap">{formatTime(e.createdAt)}</TableCell>
                <TableCell className="font-mono text-xs">{e.type}</TableCell>
                <TableCell>
                  <Link
                    to={`/events/${e.id}`}
                    className="font-mono text-xs underline underline-offset-2"
                  >
                    {shortId(e.id)}
                  </Link>
                </TableCell>
                <TableCell className="space-x-1">
                  {e.deliveries.length === 0 && (
                    <span className="text-xs text-muted-foreground">no endpoints</span>
                  )}
                  {e.deliveries.map((d) => (
                    <StatusBadge key={d.id} status={d.status} />
                  ))}
                </TableCell>
              </TableRow>
            ))}
            {query.isSuccess && events.length === 0 && (
              <TableRow>
                <TableCell colSpan={4} className="py-8 text-center text-muted-foreground">
                  No events match.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
      <div className="flex items-center justify-end gap-3">
        <span className="text-sm text-muted-foreground">Page {page}</span>
        <Button
          variant="outline"
          size="sm"
          disabled={page === 1}
          onClick={() => setCursors((c) => c.slice(0, -1))}
        >
          Previous
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={!nextCursor || query.isPlaceholderData}
          onClick={() => nextCursor && setCursors((c) => [...c, nextCursor])}
        >
          Next
        </Button>
      </div>
    </div>
  );
}
