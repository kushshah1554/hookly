import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Outlet, Route, Routes } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from '@/components/ui/sonner';
import { Layout } from '@/components/Layout';
import { getToken } from '@/lib/api';
import { Login } from '@/pages/Login';
import { Overview } from '@/pages/Overview';
import { Events } from '@/pages/Events';
import { EventDetailPage } from '@/pages/EventDetail';
import { Endpoints } from '@/pages/Endpoints';
import { Failed } from '@/pages/Failed';
import { ApiKey } from '@/pages/ApiKey';
import './index.css';

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: true } },
});

function RequireSession() {
  return getToken() ? <Outlet /> : <Navigate to="/login" replace />;
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route element={<RequireSession />}>
            <Route element={<Layout />}>
              <Route index element={<Overview />} />
              <Route path="events" element={<Events />} />
              <Route path="events/:id" element={<EventDetailPage />} />
              <Route path="endpoints" element={<Endpoints />} />
              <Route path="failed" element={<Failed />} />
              <Route path="api-key" element={<ApiKey />} />
            </Route>
          </Route>
        </Routes>
        {/* Inside the router: toasts can contain <Link>s. */}
        <Toaster richColors />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
