import clsx from 'clsx';
import { ArrowLeft, LayoutDashboard, Maximize2, Minimize2, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { ChartView } from '../components/chart-view';
import { Button, Card, Dialog, EmptyState, ErrorState, Field, Input, PageHeader, Select, Skeleton } from '../components/ui';
import { api, ApiError, type Answer, type Dashboard, type DashboardItem, type SavedQuestion } from '../lib/api';
import { useAuth } from '../lib/auth';
import { relativeTime } from '../lib/format';
import { useApi } from '../lib/hooks';

export function DashboardsPage() {
  const q = useApi<{ data: Dashboard[] }>('/dashboards');
  const { can } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);

  const create = async () => {
    setSaving(true);
    try {
      const { dashboard } = await api<{ dashboard: Dashboard }>('/dashboards', { method: 'POST', json: { name, description } });
      toast.success('Dashboard created');
      navigate(`/dashboards/${dashboard.id}`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not create');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Dashboards"
        description="Collections of saved questions, re-run live every time you open them."
        action={can('ANALYST') && <Button variant="primary" onClick={() => setOpen(true)}><Plus className="size-4" /> New dashboard</Button>}
      />
      {q.loading ? (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-28" />)}</div>
      ) : q.error ? (
        <ErrorState message={q.error.message} onRetry={() => void q.reload()} />
      ) : !q.data?.data.length ? (
        <Card><EmptyState icon={<LayoutDashboard className="size-5" />} title="No dashboards yet" description="Create a dashboard, then add saved questions to it." /></Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {q.data.data.map((d) => (
            <Link key={d.id} to={`/dashboards/${d.id}`} className="rounded-xl border border-border bg-surface p-5 transition-colors hover:border-accent/50">
              <h2 className="font-medium">{d.name}</h2>
              {d.description && <p className="mt-1 line-clamp-2 text-sm text-muted">{d.description}</p>}
              <p className="mt-3 text-xs text-muted">{d.itemCount} {d.itemCount === 1 ? 'chart' : 'charts'} · {d.ownerName} · {relativeTime(d.updatedAt)}</p>
            </Link>
          ))}
        </div>
      )}
      <Dialog open={open} onClose={() => setOpen(false)} title="New dashboard" footer={<><Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button><Button variant="primary" loading={saving} disabled={!name.trim()} onClick={() => void create()}>Create</Button></>}>
        <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoFocus /></Field>
        <Field label="Description"><Input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} /></Field>
      </Dialog>
    </div>
  );
}

function Tile({ item, editable, onChanged }: { item: DashboardItem; editable: boolean; onChanged: () => void }) {
  const { id } = useParams();
  const [answer, setAnswer] = useState<Answer>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const r = await api<{ answer: Answer }>(`/saved/${item.saved.id}/run`, { method: 'POST' });
      setAnswer(r.answer);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to run');
    } finally {
      setLoading(false);
    }
  }, [item.saved.id]);
  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load, item.saved.chart]);
  const patch = async (json: object) => {
    await api(`/dashboards/${id}/items/${item.id}`, { method: 'PATCH', json });
    onChanged();
  };
  const remove = async () => {
    await api(`/dashboards/${id}/items/${item.id}`, { method: 'DELETE' });
    toast.success('Removed from dashboard');
    onChanged();
  };
  return (
    <Card className={clsx('flex min-w-0 flex-col', item.width === 'full' && 'lg:col-span-2')}>
      <div className="flex items-start justify-between gap-2 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-semibold">{item.saved.title}</h3>
          {answer && <p className="mt-0.5 line-clamp-2 text-xs text-muted">{answer.summary}</p>}
        </div>
        <div className="flex shrink-0">
          <Button size="sm" variant="ghost" onClick={() => void load()} aria-label="Refresh"><RefreshCw className={clsx('size-3.5', loading && 'animate-spin')} /></Button>
          {editable && (
            <>
              <Button size="sm" variant="ghost" onClick={() => void patch({ width: item.width === 'full' ? 'half' : 'full' })} aria-label={item.width === 'full' ? 'Make narrow' : 'Make wide'}>
                {item.width === 'full' ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => void remove()} aria-label="Remove from dashboard"><X className="size-3.5" /></Button>
            </>
          )}
        </div>
      </div>
      <div className="p-4">
        {loading && !answer ? <Skeleton className="h-64 w-full" /> : error ? <ErrorState message={error} onRetry={() => void load()} /> : answer ? <ChartView answer={answer} config={item.saved.chart} height={260} /> : null}
      </div>
    </Card>
  );
}

export function DashboardPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const q = useApi<{ dashboard: Dashboard; items: DashboardItem[] }>(`/dashboards/${id}`);
  const saved = useApi<{ data: SavedQuestion[] }>('/saved');
  const [adding, setAdding] = useState('');
  const editable = !!q.data && (user?.role === 'ADMIN' || (user?.id === q.data.dashboard.ownerId && user.role !== 'VIEWER'));
  const available = saved.data?.data.filter((s) => !q.data?.items.some((i) => i.saved.id === s.id)) ?? [];

  const add = async () => {
    if (!adding) return;
    try {
      await api(`/dashboards/${id}/items`, { method: 'POST', json: { savedQuestionId: adding } });
      setAdding('');
      await q.reload();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not add');
    }
  };
  const remove = async () => {
    if (!q.data || !window.confirm(`Delete dashboard "${q.data.dashboard.name}"? Saved questions are kept.`)) return;
    await api(`/dashboards/${id}`, { method: 'DELETE' });
    toast.success('Dashboard deleted');
    navigate('/dashboards');
  };

  if (q.loading) return <div className="grid gap-4 lg:grid-cols-2">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-80" />)}</div>;
  if (q.error || !q.data) return <ErrorState message={q.error?.message ?? 'Not found'} onRetry={() => void q.reload()} />;

  return (
    <div>
      <Link to="/dashboards" className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-fg"><ArrowLeft className="size-3.5" /> Dashboards</Link>
      <PageHeader
        title={q.data.dashboard.name}
        description={q.data.dashboard.description || undefined}
        action={
          editable && (
            <div className="flex flex-wrap items-center gap-2">
              <Select value={adding} onChange={(e) => setAdding(e.target.value)} aria-label="Saved question to add">
                <option value="">Add a saved question…</option>
                {available.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
              </Select>
              <Button variant="primary" disabled={!adding} onClick={() => void add()}><Plus className="size-4" /> Add</Button>
              <Button variant="danger" onClick={() => void remove()} aria-label="Delete dashboard"><Trash2 className="size-4" /></Button>
            </div>
          )
        }
      />
      {!q.data.items.length ? (
        <Card><EmptyState icon={<LayoutDashboard className="size-5" />} title="This dashboard is empty" description="Add saved questions to see their charts here." /></Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {q.data.items.map((item) => <Tile key={item.id} item={item} editable={editable} onChanged={() => void q.reload()} />)}
        </div>
      )}
    </div>
  );
}
