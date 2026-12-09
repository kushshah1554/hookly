import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { api, type Me } from '@/lib/api';

export function ApiKey() {
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // The full key exists only here, right after sign-up or rotation; the server keeps just its hash.
  const [revealed, setRevealed] = useState<string | null>(
    (location.state as { apiKey?: string } | null)?.apiKey ?? null,
  );
  const [confirming, setConfirming] = useState(false);
  const { data: me } = useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/me') });

  // Drop the key from history state so Back/reload cannot show it again.
  useEffect(() => {
    if (location.state) void navigate('.', { replace: true, state: null });
  }, [location.state, navigate]);

  const rotate = useMutation({
    mutationFn: () => api<{ apiKey: string }>('/me/api-key/rotate', { method: 'POST' }),
    onSuccess: ({ apiKey }) => {
      setConfirming(false);
      setRevealed(apiKey);
      toast.success('API key rotated. The old key no longer works.');
      return queryClient.invalidateQueries({ queryKey: ['me'] });
    },
    onError: (err) => toast.error(err.message),
  });

  return (
    <div className="space-y-4">
      <h1 className="font-heading text-3xl font-bold tracking-tight">API key</h1>
      <p className="text-sm text-muted-foreground">
        Send it as <code>Authorization: Bearer &lt;key&gt;</code> when publishing events.
      </p>

      {revealed && (
        <Card className="border-amber-500/50">
          <CardHeader>
            <CardTitle>Save your API key now</CardTitle>
            <CardDescription>
              This is the only time it is shown. If you lose it, rotate to get a new one.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <code className="block break-all rounded-md bg-muted p-3 text-sm">{revealed}</code>
            <div className="flex gap-2">
              <Button
                variant="outline"
                onClick={() =>
                  void navigator.clipboard.writeText(revealed).then(() => toast.success('Copied'))
                }
              >
                Copy
              </Button>
              <Button variant="ghost" onClick={() => setRevealed(null)}>
                I've saved it
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>{me?.name ?? 'Your app'}</CardTitle>
          <CardDescription>{me?.email}</CardDescription>
        </CardHeader>
        <CardContent className="flex items-center justify-between gap-4">
          <code className="text-sm">{me ? `${me.apiKeyPrefix}…` : '…'}</code>
          <Button variant="destructive" onClick={() => setConfirming(true)}>
            Rotate API key
          </Button>
        </CardContent>
      </Card>

      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rotate API key?</DialogTitle>
            <DialogDescription>
              The current key stops working immediately. Anything still using it will get 401s until
              you switch it to the new key.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={rotate.isPending}
              onClick={() => rotate.mutate()}
            >
              {rotate.isPending ? 'Rotating…' : 'Rotate'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
