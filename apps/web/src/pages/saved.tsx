import { BookMarked, Play, Trash2 } from 'lucide-react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { Badge, Button, Card, EmptyState, ErrorState, PageHeader, Skeleton } from '../components/ui';
import { api, ApiError, type SavedQuestion } from '../lib/api';
import { useAuth } from '../lib/auth';
import { relativeTime } from '../lib/format';
import { useApi } from '../lib/hooks';

export function SavedPage() {
  const q = useApi<{ data: SavedQuestion[] }>('/saved');
  const { user, can } = useAuth();
  const navigate = useNavigate();

  const remove = async (s: SavedQuestion) => {
    if (!window.confirm(`Delete "${s.title}"? It will also be removed from dashboards.`)) return;
    try {
      await api(`/saved/${s.id}`, { method: 'DELETE' });
      toast.success('Deleted');
      await q.reload();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not delete');
    }
  };

  return (
    <div>
      <PageHeader title="Saved questions" description="Questions saved by your team with their SQL and chart. Running one re-executes it live, with masking for your role." />
      {q.loading ? (
        <div className="grid gap-4 md:grid-cols-2">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-36" />)}</div>
      ) : q.error ? (
        <ErrorState message={q.error.message} onRetry={() => void q.reload()} />
      ) : !q.data?.data.length ? (
        <Card>
          <EmptyState icon={<BookMarked className="size-5" />} title="Nothing saved yet" description={can('ANALYST') ? 'Ask a question and press Save to keep it here.' : 'Analysts can save questions for the team.'} />
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {q.data.data.map((s) => (
            <Card key={s.id} className="flex flex-col p-5">
              <div className="flex items-start justify-between gap-3">
                <h2 className="font-medium">{s.title}</h2>
                <Badge tone="accent">{s.chart.type}</Badge>
              </div>
              {s.question && <p className="mt-1 text-sm text-muted">“{s.question}”</p>}
              <pre className="mt-3 line-clamp-3 overflow-hidden whitespace-pre-wrap rounded-md bg-surface-2 p-2 font-mono text-[11px] text-muted">{s.sql}</pre>
              <div className="mt-auto flex items-center justify-between gap-2 pt-4">
                <p className="text-xs text-muted">{s.ownerName} · updated {relativeTime(s.updatedAt)}</p>
                <div className="flex gap-1">
                  {(user?.role === 'ADMIN' || user?.id === s.ownerId) && (
                    <Button size="sm" variant="ghost" onClick={() => void remove(s)} aria-label={`Delete ${s.title}`}>
                      <Trash2 className="size-3.5" />
                    </Button>
                  )}
                  <Button size="sm" variant="primary" onClick={() => navigate(`/?saved=${s.id}`)}>
                    <Play className="size-3.5" /> Run
                  </Button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
