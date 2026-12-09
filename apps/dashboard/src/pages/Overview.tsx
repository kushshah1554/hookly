import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Activity, ChevronRight, Gauge, Repeat, Timer, Webhook } from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type TooltipContentProps,
} from 'recharts';
import { StatusBadge } from '@/components/StatusBadge';
import { api, type Endpoint, type EventPage, type EventSummary, type Stats } from '@/lib/api';
import { formatPercent, shortId } from '@/lib/format';
import { cn } from '@/lib/utils';

const SERIES = [
  { key: 'Succeeded', color: 'var(--teal)' },
  { key: 'Failed', color: 'var(--coral)' },
  { key: 'In progress', color: 'var(--mustard)' },
] as const;
type SeriesKey = (typeof SERIES)[number]['key'];
type Filter = 'All' | SeriesKey;
const FILTERS: Filter[] = ['All', ...SERIES.map((s) => s.key)];

function Stat({
  label,
  value,
  icon,
  tone,
}: {
  label: string;
  value: string;
  icon: ReactNode;
  tone: string;
}) {
  return (
    <div>
      <div className="flex items-center justify-between border-b pb-2 text-sm text-muted-foreground">
        {label}
        <span
          className={cn('flex size-5 items-center justify-center rounded-full text-white', tone)}
        >
          {icon}
        </span>
      </div>
      <p className="mt-3 font-heading text-3xl font-medium tabular-nums">{value}</p>
    </div>
  );
}

/** Concentric half-circle arcs, one per status, each as long as its share of deliveries. */
function StatusGauge({ shares }: { shares: { color: string; share: number }[] }) {
  return (
    <svg viewBox="0 0 200 110" className="w-full max-w-56" aria-hidden>
      {shares.map(({ color, share }, i) => {
        const r = 90 - i * 18;
        const d = `M ${100 - r} 100 A ${r} ${r} 0 0 1 ${100 + r} 100`;
        return (
          <g key={i} fill="none" strokeWidth="11" strokeLinecap="round">
            <path d={d} stroke="var(--border)" />
            {share > 0 && (
              <path d={d} stroke={color} pathLength={100} strokeDasharray={`${share * 100} 100`} />
            )}
          </g>
        );
      })}
    </svg>
  );
}

function ChartTooltip({ active, payload, label }: Partial<TooltipContentProps<number, string>>) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-xl bg-card px-4 py-3 text-xs shadow-soft ring-1 ring-black/5">
      <p className="mb-1 text-muted-foreground">{label}</p>
      {payload.map((p) => (
        <p key={String(p.dataKey)} className="flex items-center gap-2">
          <span className="size-2 rounded-full" style={{ background: p.color }} />
          <span className="font-heading text-sm font-bold tabular-nums">{p.value}</span>
          <span className="text-muted-foreground">{p.name}</span>
        </p>
      ))}
    </div>
  );
}

function eventTone(e: EventSummary) {
  if (e.deliveries.some((d) => d.status === 'failed')) return 'bg-coral';
  if (e.deliveries.length && e.deliveries.every((d) => d.status === 'succeeded')) return 'bg-teal';
  return 'bg-mustard';
}

const formatDuration = (ms: number | null) =>
  ms === null
    ? '–'
    : ms < 60_000
      ? `${(ms / 1000).toFixed(1)}s`
      : ms < 3_600_000
        ? `${(ms / 60_000).toFixed(1)}m`
        : `${(ms / 3_600_000).toFixed(1)}h`;

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};
const CARD_TONES = ['bg-coral', 'bg-cobalt', 'bg-mustard', 'bg-teal'];

export function Overview() {
  const [filter, setFilter] = useState<Filter>('All');
  const { data: stats, error } = useQuery({
    queryKey: ['stats'],
    queryFn: () => api<Stats>('/stats'),
    refetchInterval: 10_000,
  });
  const { data: recent } = useQuery({
    queryKey: ['events', 'recent'],
    queryFn: () => api<EventPage>('/events?limit=4'),
    refetchInterval: 10_000,
  });
  const { data: endpoints } = useQuery({
    queryKey: ['endpoints'],
    queryFn: () => api<{ data: Endpoint[] }>('/endpoints'),
  });

  if (error) return <p className="text-destructive">Could not load stats: {error.message}</p>;
  if (!stats) return <p className="text-muted-foreground">Loading…</p>;

  const inProgress = stats.deliveries - stats.succeeded - stats.failed;
  const share = (n: number) => (stats.deliveries ? n / stats.deliveries : 0);
  const chart = stats.hourly.map((h) => ({
    hour: new Date(h.hour).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    Succeeded: h.succeeded,
    Failed: h.failed,
    'In progress': h.total - h.succeeded - h.failed,
  }));
  const shown = SERIES.filter((s) => filter === 'All' || filter === s.key);

  return (
    <div className="space-y-12">
      <div className="grid gap-10 xl:grid-cols-[1.5fr_1fr]">
        {/* Heading + key numbers */}
        <section>
          <h1 className="font-heading text-4xl font-bold tracking-tight sm:text-5xl">Dashboard</h1>
          <div className="mt-10 grid grid-cols-2 gap-x-8 gap-y-8 sm:grid-cols-4">
            <Stat
              label="Deliveries"
              value={stats.deliveries.toLocaleString()}
              icon={<Activity className="size-3" />}
              tone="bg-cobalt"
            />
            <Stat
              label="Success rate"
              value={formatPercent(stats.successRate)}
              icon={<Gauge className="size-3" />}
              tone="bg-teal"
            />
            <Stat
              label="Avg attempts"
              value={stats.avgAttempts?.toFixed(2) ?? '–'}
              icon={<Repeat className="size-3" />}
              tone="bg-mustard"
            />
            <Stat
              label="p95 latency"
              value={formatDuration(stats.p95LatencyMs)}
              icon={<Timer className="size-3" />}
              tone="bg-coral"
            />
          </div>
          <p className="mt-4 text-xs text-muted-foreground">Last 24 hours</p>
        </section>

        {/* Status card */}
        <section className="relative flex items-center gap-4 overflow-hidden rounded-[1.75rem] bg-secondary p-7">
          <div className="min-w-0 flex-1">
            <h2 className="font-heading text-2xl font-bold leading-tight">
              {stats.failed ? (
                <>
                  <span className="text-coral">{stats.failed} failed</span> deliveries
                </>
              ) : (
                <>
                  <span className="text-teal">All</span> deliveries healthy
                </>
              )}
            </h2>
            <p className="mt-2 text-sm text-muted-foreground">
              {stats.succeeded} succeeded · {inProgress} in progress · {stats.failed} failed
            </p>
          </div>
          <div className="relative flex w-1/2 max-w-56 justify-center">
            <StatusGauge
              shares={[
                { color: 'var(--teal)', share: share(stats.succeeded) },
                { color: 'var(--coral)', share: share(stats.failed) },
                { color: 'var(--mustard)', share: share(inProgress) },
              ]}
            />
            <Link
              to={stats.failed ? '/failed' : '/events'}
              className="absolute bottom-0 flex size-14 translate-y-1/4 items-center justify-center rounded-full bg-coral text-xs font-bold tracking-wide text-white shadow-lg shadow-coral/40 transition-transform hover:scale-105"
            >
              {stats.failed ? 'FIX' : 'VIEW'}
            </Link>
          </div>
        </section>
      </div>

      <div className="grid gap-10 xl:grid-cols-[1.5fr_1fr]">
        {/* Activity chart */}
        <section>
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="font-heading text-2xl font-bold">Activity</h2>
              <p className="text-xs text-muted-foreground">
                Deliveries per hour, by current status · updates every 10 s
              </p>
            </div>
            <div
              className="flex rounded-full border bg-background p-1"
              role="group"
              aria-label="Filter by status"
            >
              {FILTERS.map((f) => (
                <button
                  key={f}
                  type="button"
                  aria-pressed={filter === f}
                  onClick={() => setFilter(f)}
                  className={cn(
                    'rounded-full px-3 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground',
                    filter === f && 'bg-foreground text-background hover:text-background',
                  )}
                >
                  {f}
                </button>
              ))}
            </div>
          </div>
          <div className="mt-6 h-64">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chart} margin={{ left: -12, right: 8, top: 8 }}>
                <defs>
                  {SERIES.map((s) => (
                    <linearGradient key={s.key} id={`fill-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={s.color} stopOpacity={0.25} />
                      <stop offset="100%" stopColor={s.color} stopOpacity={0} />
                    </linearGradient>
                  ))}
                </defs>
                <CartesianGrid vertical={false} stroke="var(--border)" />
                <XAxis
                  dataKey="hour"
                  fontSize={11}
                  tickLine={false}
                  axisLine={false}
                  stroke="var(--muted-foreground)"
                  interval="preserveStartEnd"
                  minTickGap={24}
                />
                <YAxis
                  allowDecimals={false}
                  fontSize={11}
                  tickLine={false}
                  axisLine={false}
                  stroke="var(--muted-foreground)"
                  width={40}
                />
                <Tooltip content={<ChartTooltip />} cursor={{ stroke: 'var(--border)' }} />
                {shown.map((s) => (
                  <Area
                    key={s.key}
                    type="monotone"
                    dataKey={s.key}
                    stroke={s.color}
                    strokeWidth={3}
                    fill={`url(#fill-${s.key})`}
                    activeDot={{ r: 6, strokeWidth: 3, stroke: 'white' }}
                  />
                ))}
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </section>

        {/* Recent events */}
        <section>
          <h2 className="font-heading text-2xl font-bold">Recent events</h2>
          <ul className="mt-6 space-y-4">
            {recent?.data.map((e) => {
              const delivered = e.deliveries.filter((d) => d.status === 'succeeded').length;
              return (
                <li key={e.id}>
                  <Link to={`/events/${e.id}`} className="group flex items-center gap-4">
                    <span
                      className={cn(
                        'flex size-10 shrink-0 items-center justify-center rounded-full font-heading font-bold text-white uppercase',
                        eventTone(e),
                      )}
                    >
                      {e.type[0]}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold group-hover:underline">
                        {e.type}
                      </span>
                      <span className="font-mono text-xs text-muted-foreground">
                        {shortId(e.id)}
                      </span>
                    </span>
                    <span className="text-sm font-bold tabular-nums">
                      {e.deliveries.length ? `${delivered}/${e.deliveries.length}` : '–'}
                    </span>
                  </Link>
                </li>
              );
            })}
            {recent?.data.length === 0 && (
              <li className="text-sm text-muted-foreground">No events yet.</li>
            )}
          </ul>
          <Link
            to="/events"
            className="mt-6 inline-flex items-center gap-1 text-sm font-medium hover:underline"
          >
            View more <ChevronRight className="size-4" />
          </Link>
        </section>
      </div>

      {/* Endpoints panel */}
      <section className="grid gap-8 rounded-[1.75rem] bg-mint p-8 lg:grid-cols-[180px_1fr]">
        <div>
          <h2 className="font-heading text-2xl font-bold">Endpoints</h2>
          <p className="mt-3 text-sm text-foreground/70">
            Where your events go. <b>{endpoints?.data.length ?? 0}</b> configured.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-x-4 gap-y-10 pt-4 sm:grid-cols-3 xl:grid-cols-5">
          {endpoints?.data.slice(0, 4).map((ep, i) => (
            <Link
              key={ep.id}
              to="/endpoints"
              className="relative rounded-2xl bg-card px-4 pt-8 pb-5 text-center shadow-soft transition-transform hover:-translate-y-1"
            >
              <span
                className={cn(
                  'absolute -top-5 left-1/2 flex size-10 -translate-x-1/2 items-center justify-center rounded-full text-white ring-4 ring-mint',
                  CARD_TONES[i % CARD_TONES.length],
                )}
              >
                <Webhook className="size-4" />
              </span>
              <p className="truncate text-sm font-semibold" title={ep.url}>
                {hostOf(ep.url)}
              </p>
              <p className="mt-1 truncate text-xs text-muted-foreground">
                {ep.eventTypes.join(', ')}
              </p>
              <div className="mt-4">
                <StatusBadge status={ep.status} />
              </div>
            </Link>
          ))}
          <Link
            to="/endpoints"
            className="relative flex min-h-36 flex-col justify-between overflow-hidden rounded-2xl bg-teal p-5 text-white shadow-soft transition-transform hover:-translate-y-1"
          >
            <span
              aria-hidden
              className="absolute inset-0 opacity-20 [background-image:radial-gradient(white_1.5px,transparent_1.5px)] [background-size:14px_14px] [mask-image:linear-gradient(to_left,black,transparent)]"
            />
            <span className="relative font-heading text-xl leading-tight font-bold">
              All
              <br />
              endpoints
            </span>
            <span className="relative flex size-7 items-center justify-center rounded-full bg-white text-teal">
              <ChevronRight className="size-4" />
            </span>
          </Link>
        </div>
      </section>
    </div>
  );
}
