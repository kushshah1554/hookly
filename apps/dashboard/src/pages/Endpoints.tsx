import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { StatusBadge } from '@/components/StatusBadge';
import { api, type Endpoint } from '@/lib/api';

type FormValues = { url: string; eventTypes: string[] };

/** Create/edit form in a dialog. `endpoint` set = editing. */
function EndpointDialog({
  open,
  onOpenChange,
  endpoint,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  endpoint?: Endpoint;
  onSubmit: (values: FormValues) => Promise<unknown>;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const eventTypes = String(form.get('eventTypes'))
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    setBusy(true);
    setError(null);
    try {
      await onSubmit({ url: String(form.get('url')).trim(), eventTypes });
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => (setError(null), onOpenChange(o))}>
      <DialogContent>
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{endpoint ? 'Edit endpoint' : 'Add endpoint'}</DialogTitle>
            <DialogDescription>
              Hookly POSTs signed events of these types to the URL.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="url">URL</Label>
            <Input
              id="url"
              name="url"
              type="url"
              required
              defaultValue={endpoint?.url}
              placeholder="https://example.com/webhooks"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="eventTypes">Event types</Label>
            <Input
              id="eventTypes"
              name="eventTypes"
              required
              defaultValue={endpoint?.eventTypes.join(', ')}
              placeholder="order.created, order.paid"
              aria-describedby="eventTypes-hint"
            />
            <p id="eventTypes-hint" className="text-xs text-muted-foreground">
              Comma-separated.
            </p>
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="submit" disabled={busy}>
              {busy ? 'Saving…' : 'Save'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RotateSecretDialog({
  endpoint,
  onClose,
  onRotated,
}: {
  endpoint: Endpoint | undefined;
  onClose: () => void;
  onRotated: (secret: string) => void;
}) {
  const rotate = useMutation({
    mutationFn: (id: string) =>
      api<{ secret: string }>(`/endpoints/${id}/rotate-secret`, { method: 'POST' }),
    onSuccess: ({ secret }) => {
      onClose();
      onRotated(secret);
    },
    onError: (err) => toast.error(err.message),
  });
  return (
    <Dialog open={endpoint !== undefined} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Rotate signing secret?</DialogTitle>
          <DialogDescription>
            The current secret stops working immediately for <code>{endpoint?.url}</code>. Until
            your receiver uses the new one it will reject deliveries; Hookly retries them, so none
            are lost.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={rotate.isPending}
            onClick={() => endpoint && rotate.mutate(endpoint.id)}
          >
            {rotate.isPending ? 'Rotating…' : 'Rotate'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SecretDialog({ secret, onClose }: { secret: string | null; onClose: () => void }) {
  return (
    <Dialog open={secret !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Signing secret</DialogTitle>
          <DialogDescription>
            Copy it now: the dashboard won't show it again. Your receiver uses it to verify the
            Hookly-Signature header.
          </DialogDescription>
        </DialogHeader>
        <code className="block break-all rounded-md bg-muted p-3 text-sm">{secret}</code>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() =>
              void navigator.clipboard.writeText(secret ?? '').then(() => toast.success('Copied'))
            }
          >
            Copy
          </Button>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function Endpoints() {
  const queryClient = useQueryClient();
  const { data, error } = useQuery({
    queryKey: ['endpoints'],
    queryFn: () => api<{ data: Endpoint[] }>('/endpoints'),
  });
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Endpoint | undefined>();
  const [secret, setSecret] = useState<string | null>(null);
  const [rotating, setRotating] = useState<Endpoint | undefined>();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['endpoints'] });

  const update = useMutation({
    mutationFn: ({
      id,
      ...body
    }: { id: string } & Partial<FormValues & { status: Endpoint['status'] }>) =>
      api<Endpoint>(`/endpoints/${id}`, { method: 'PATCH', body }),
    onSuccess: refresh,
    onError: (err) => toast.error(err.message),
  });
  const sendTest = useMutation({
    mutationFn: (id: string) => api<{ id: string }>(`/endpoints/${id}/test`, { method: 'POST' }),
    onSuccess: ({ id }) =>
      toast.success('Test event sent', {
        description: <Link to={`/events/${id}`}>View delivery</Link>,
      }),
    onError: (err) => toast.error(err.message),
  });

  const replayFailed = useMutation({
    mutationFn: (id: string) =>
      api<{ replayed: number }>(`/endpoints/${id}/replay-failed`, { method: 'POST' }),
    onSuccess: ({ replayed }) => {
      toast.success(`Replayed ${replayed} failed ${replayed === 1 ? 'delivery' : 'deliveries'}`);
      return queryClient.invalidateQueries({ queryKey: ['events'] });
    },
    onError: (err) => toast.error(err.message),
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="font-heading text-3xl font-bold tracking-tight">Endpoints</h1>
        <Button onClick={() => setCreating(true)}>Add endpoint</Button>
      </div>
      {error && <p className="text-destructive">Could not load endpoints: {error.message}</p>}
      <div className="overflow-hidden rounded-2xl border bg-card px-3 shadow-soft">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>URL</TableHead>
              <TableHead>Event types</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data?.data.map((ep) => (
              <TableRow key={ep.id}>
                <TableCell className="max-w-xs truncate font-mono text-xs">{ep.url}</TableCell>
                <TableCell className="font-mono text-xs">{ep.eventTypes.join(', ')}</TableCell>
                <TableCell>
                  <StatusBadge status={ep.status} />
                </TableCell>
                <TableCell>
                  <div className="flex flex-wrap justify-end gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={ep.status === 'disabled' || sendTest.isPending}
                      onClick={() => sendTest.mutate(ep.id)}
                    >
                      Send test event
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={ep.status === 'disabled' || replayFailed.isPending}
                      title="Re-send every failed delivery to this endpoint"
                      onClick={() => replayFailed.mutate(ep.id)}
                    >
                      Replay failed
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setEditing(ep)}>
                      Edit
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setRotating(ep)}>
                      Rotate secret
                    </Button>
                    <Button
                      size="sm"
                      variant={ep.status === 'active' ? 'destructive' : 'outline'}
                      disabled={update.isPending}
                      onClick={() =>
                        update.mutate({
                          id: ep.id,
                          status: ep.status === 'active' ? 'disabled' : 'active',
                        })
                      }
                    >
                      {ep.status === 'active' ? 'Disable' : 'Enable'}
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
            {data?.data.length === 0 && (
              <TableRow>
                <TableCell colSpan={4} className="py-8 text-center text-muted-foreground">
                  No endpoints yet.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      <EndpointDialog
        open={creating}
        onOpenChange={setCreating}
        onSubmit={async (values) => {
          const created = await api<Endpoint & { secret: string }>('/endpoints', {
            method: 'POST',
            body: values,
          });
          await refresh();
          setSecret(created.secret);
        }}
      />
      {editing && (
        <EndpointDialog
          key={editing.id}
          open
          onOpenChange={(o) => !o && setEditing(undefined)}
          endpoint={editing}
          onSubmit={(values) => update.mutateAsync({ id: editing.id, ...values })}
        />
      )}
      <RotateSecretDialog
        endpoint={rotating}
        onClose={() => setRotating(undefined)}
        onRotated={setSecret}
      />
      <SecretDialog secret={secret} onClose={() => setSecret(null)} />
    </div>
  );
}
