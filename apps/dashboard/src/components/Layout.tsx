import { NavLink, Outlet, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LogOut } from 'lucide-react';
import { Logo } from '@/components/Logo';
import { api, clearToken, type Me, type Stats } from '@/lib/api';
import { cn } from '@/lib/utils';

const links = [
  { to: '/', label: 'Dashboard' },
  { to: '/events', label: 'Events' },
  { to: '/endpoints', label: 'Endpoints' },
  { to: '/failed', label: 'Failed deliveries' },
  { to: '/api-key', label: 'API key' },
];

const initials = (name: string) =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join('');

export function Layout() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: me } = useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/me') });
  // Same query key as the dashboard page, so the badge shares its cache and refresh.
  const { data: stats } = useQuery({
    queryKey: ['stats'],
    queryFn: () => api<Stats>('/stats'),
    refetchInterval: 10_000,
  });

  return (
    <div className="min-h-screen bg-page p-3 sm:p-6">
      <div className="mx-auto flex min-h-[calc(100vh-3rem)] max-w-[1400px] flex-col overflow-hidden rounded-[2rem] bg-background shadow-2xl shadow-black/15 md:flex-row">
        <aside className="flex shrink-0 flex-col items-center gap-8 bg-sidebar px-6 py-8 md:w-60">
          <Logo />
          <div className="text-center">
            <div className="mx-auto flex size-20 items-center justify-center rounded-full bg-coral/90 font-heading text-2xl font-bold text-white shadow-soft">
              {me ? initials(me.name) : ''}
            </div>
            <p className="mt-4 font-heading text-lg font-bold">{me?.name ?? ' '}</p>
            <p className="max-w-48 truncate text-sm text-muted-foreground">{me?.email}</p>
          </div>
          <nav className="flex flex-wrap justify-center gap-1 md:mt-6 md:flex-col md:items-stretch md:gap-2">
            {links.map((l) => (
              <NavLink
                key={l.to}
                to={l.to}
                end={l.to === '/'}
                className={({ isActive }) =>
                  cn(
                    'flex items-center justify-center gap-2 rounded-full px-4 py-2 text-sm text-foreground/70 transition-colors hover:text-foreground',
                    isActive && 'bg-background font-semibold text-foreground shadow-soft',
                  )
                }
              >
                {l.label}
                {l.to === '/failed' && !!stats?.failed && (
                  <span
                    className="flex size-5 items-center justify-center rounded-full bg-coral text-[10px] font-bold text-white"
                    aria-label={`${stats.failed} failed in the last 24 hours`}
                  >
                    {stats.failed > 99 ? '99+' : stats.failed}
                  </span>
                )}
              </NavLink>
            ))}
          </nav>
          <button
            type="button"
            className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground md:mt-auto"
            onClick={() => {
              void api('/me/logout', { method: 'POST' }).catch(() => {}); // best effort
              clearToken();
              queryClient.clear();
              void navigate('/login');
            }}
          >
            <span className="flex size-7 items-center justify-center rounded-full bg-foreground text-background">
              <LogOut className="size-3.5" />
            </span>
            Log out
          </button>
        </aside>
        <main className="min-w-0 flex-1 px-5 py-8 sm:px-10 lg:px-14 lg:py-12">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
