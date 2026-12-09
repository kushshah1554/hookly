import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { StatusBadge } from '@/components/StatusBadge';
import { api, type Attempt, type EventDetail } from '@/lib/api';
import { formatTime } from '@/lib/format';

const isFinished = (status: string) => status === 'succeeded' || status === 'failed';

function AttemptTimeline({ attempts }: { attempts: Attempt[] }) {
  if (attempts.length === 0)
    return <p className="text-sm text-muted-foreground">No attempts yet.</p>;
  return (
    <ol className="relative space-y-3 border-l pl-5">
      {attempts.map((a) => {
        const ok = a.statusCode !== null && a.statusCode >= 200 && a.statusCode < 300;
        return (
          <li key={a.id} className="relative">
            <span
              aria-hidden
              className={`absolute -left-[26px] top-1.5 size-2.5 rounded-full ${ok ? 'bg-emerald-500' : 'bg-red-500'}`}
            />
            <div className="flex flex-wrap items-baseline gap-x-3 text-sm">
              <span className="font-medium">Attempt {a.attemptNo}</span>
              <span className={ok ? 'text-emerald-700' : 'text-red-700'}>
                {a.statusCode ?? 'no response'}
                <span className="sr-only">{ok ? ' (succeeded)' : ' (failed)'}</span>
              </span>
              <span className="text-muted-foreground">{a.durationMs} ms</span>
              <span className="text-muted-foreground">{formatTime(a.createdAt)}</span>
            </div>
            {a.error && <p className="font-mono text-xs text-muted-foreground">{a.error}</p>}
          </li>
        );
      })}
    </ol>
  );
}

export function EventDetailPage() {
  const { id = '' } = useParams();
  const { data: event, error } = useQuery({
    queryKey: ['event', id],
    queryFn: () => api<EventDetail>(`/events/${id}`),
    // Keep refreshing while any delivery is still in flight.
    refetchInterval: (q) =>
      q.state.data?.deliveries.every((d) => isFinished(d.status)) ? false : 3_000,
  });
  if (error) return <p className="text-destructive">Could not load event: {error.message}</p>;
  if (!event) return <p className="text-muted-foreground">Loading…</p>;

  return (
    <div className="space-y-6">
      <div>
        <Link to="/events" className="text-sm text-muted-foreground hover:underline">
          ← Events
        </Link>
        <h1 className="mt-1 font-heading text-3xl font-bold tracking-tight">
          <span className="font-mono">{event.type}</span>
        </h1>
        <p className="font-mono text-xs text-muted-foreground">
          {event.id} · received {formatTime(event.createdAt)} · idempotency key{' '}
          {event.idempotencyKey}
        </p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Payload</CardTitle>
        </CardHeader>
        <CardContent>
          <pre className="overflow-x-auto rounded-md bg-muted p-4 text-xs">
            {JSON.stringify(event.payload, null, 2)}
          </pre>
        </CardContent>
      </Card>
      <h2 className="text-lg font-semibold">Deliveries</h2>
      {event.deliveries.length === 0 && (
        <p className="text-sm text-muted-foreground">
          No endpoint was subscribed to this event type.
        </p>
      )}
      {event.deliveries.map((d) => (
        <Card key={d.id}>
          <CardHeader>
            <div className="flex items-center gap-3">
              <StatusBadge status={d.status} />
              <CardTitle className="truncate font-mono text-sm">{d.endpoint.url}</CardTitle>
            </div>
            <CardDescription>
              {d.attemptCount} attempt{d.attemptCount === 1 ? '' : 's'}
              {d.deliveredAt && ` · delivered ${formatTime(d.deliveredAt)}`}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <AttemptTimeline attempts={d.attempts} />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
