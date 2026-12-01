import { useQuery } from '@tanstack/react-query';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { api, type Stats } from '@/lib/api';
import { formatPercent } from '@/lib/format';

function Metric({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card>
      <CardHeader>
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-3xl tabular-nums">{value}</CardTitle>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </CardHeader>
    </Card>
  );
}

export function Overview() {
  const { data: stats, error } = useQuery({
    queryKey: ['stats'],
    queryFn: () => api<Stats>('/stats'),
    refetchInterval: 10_000,
  });
  if (error) return <p className="text-destructive">Could not load stats: {error.message}</p>;
  if (!stats) return <p className="text-muted-foreground">Loading…</p>;

  const finished = stats.succeeded + stats.failed;
  const chart = stats.hourly.map((h) => ({
    hour: new Date(h.hour).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    Succeeded: h.succeeded,
    Failed: h.failed,
    'In progress': h.total - h.succeeded - h.failed,
  }));

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Overview</h1>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Metric
          label="Success rate (24h)"
          value={formatPercent(stats.successRate)}
          hint={`${stats.deliveries} deliveries`}
        />
        <Metric
          label="Failure rate (24h)"
          value={formatPercent(finished ? stats.failed / finished : null)}
          hint={`${stats.failed} failed`}
        />
        <Metric label="Avg attempts per delivery" value={stats.avgAttempts?.toFixed(2) ?? '–'} />
        <Metric
          label="p95 delivery latency"
          value={stats.p95LatencyMs === null ? '–' : `${(stats.p95LatencyMs / 1000).toFixed(1)}s`}
          hint="created → delivered, including retries"
        />
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Deliveries over time</CardTitle>
          <CardDescription>Per hour, last 24 hours, by current status</CardDescription>
        </CardHeader>
        <CardContent className="h-72">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chart}>
              <CartesianGrid vertical={false} strokeDasharray="3 3" />
              <XAxis dataKey="hour" fontSize={12} tickLine={false} />
              <YAxis allowDecimals={false} fontSize={12} tickLine={false} width={32} />
              <Tooltip />
              <Legend />
              <Bar dataKey="Succeeded" stackId="a" fill="#10b981" />
              <Bar dataKey="Failed" stackId="a" fill="#ef4444" />
              <Bar dataKey="In progress" stackId="a" fill="#94a3b8" />
            </BarChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>
    </div>
  );
}
