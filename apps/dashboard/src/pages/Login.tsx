import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Logo } from '@/components/Logo';
import { api, setToken } from '@/lib/api';

export function Login() {
  const navigate = useNavigate();
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const signup = mode === 'signup';

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.currentTarget));
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ token: string; apiKey?: string }>(`/auth/${mode}`, {
        method: 'POST',
        body,
        key: null,
      });
      setToken(res.token);
      // A new app's API key is shown once, on the API key page.
      void navigate(signup ? '/api-key' : '/', { state: res.apiKey && { apiKey: res.apiKey } });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-page p-6">
      <Card className="w-full max-w-sm rounded-[1.75rem] py-8 shadow-2xl shadow-black/15">
        <CardHeader className="px-8">
          <Logo />
          <CardTitle className="mt-4 font-heading text-2xl font-bold">
            {signup ? 'Create your Hookly app' : 'Sign in to Hookly'}
          </CardTitle>
          <CardDescription>
            {signup ? 'You get an API key right after sign-up.' : 'Use your email and password.'}
          </CardDescription>
        </CardHeader>
        <CardContent className="px-8">
          {/* key remounts the form so fields reset when switching modes */}
          <form key={mode} onSubmit={submit} className="space-y-4">
            {signup && (
              <div className="space-y-2">
                <Label htmlFor="name">App name</Label>
                <Input id="name" name="name" required maxLength={100} />
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input id="email" name="email" type="email" autoComplete="email" required />
            </div>
            <div className="space-y-2">
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                name="password"
                type="password"
                autoComplete={signup ? 'new-password' : 'current-password'}
                minLength={signup ? 8 : undefined}
                required
                aria-invalid={error !== null}
                aria-describedby={error ? 'auth-error' : undefined}
              />
              {error && (
                <p id="auth-error" role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
            </div>
            <Button type="submit" className="h-10 w-full rounded-full" disabled={busy}>
              {busy ? 'Please wait…' : signup ? 'Sign up' : 'Sign in'}
            </Button>
          </form>
          <Button
            variant="link"
            className="mt-2 w-full"
            onClick={() => {
              setError(null);
              setMode(signup ? 'login' : 'signup');
            }}
          >
            {signup ? 'Have an account? Sign in' : 'New here? Create an app'}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
