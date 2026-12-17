import { Database, EyeOff, KeyRound, Link2, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Badge, Button, Card, CardHeader, ErrorState, PageHeader, Skeleton } from '../components/ui';
import { api, ApiError, type SchemaInfo, type Synonym } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useApi } from '../lib/hooks';

export function SchemaPage() {
  const q = useApi<SchemaInfo>('/schema');
  const syn = useApi<{ data: Synonym[] }>('/synonyms');
  const { can } = useAuth();
  const [refreshing, setRefreshing] = useState(false);

  const refresh = async () => {
    setRefreshing(true);
    try {
      await api('/schema/refresh', { method: 'POST' });
      await q.reload();
      toast.success('Schema re-introspected');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Refresh failed');
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Data & schema"
        description="What Vox knows about the connected database: tables, columns, relationships, sampled values used for matching, masking policies and vocabulary."
        action={can('ADMIN') && <Button onClick={() => void refresh()} loading={refreshing}><RefreshCw className="size-4" /> Re-introspect</Button>}
      />
      {q.loading ? (
        <div className="grid gap-4 lg:grid-cols-2">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-64" />)}</div>
      ) : q.error || !q.data ? (
        <ErrorState message={q.error?.message ?? 'Failed to load'} onRetry={() => void q.reload()} />
      ) : (
        <div className="space-y-6">
          <Card>
            <CardHeader title="Measures" description="Business metrics the semantic parser understands, with the grain tables it can compute them from (chosen to avoid double counting)." />
            <div className="grid gap-3 p-5 sm:grid-cols-2 lg:grid-cols-3">
              {q.data.measures.map((m) => (
                <div key={m.key} className="rounded-lg border border-border p-3">
                  <p className="text-sm font-medium">{m.alias.replace(/_/g, ' ')} <span className="text-xs font-normal text-muted">{m.agg.toUpperCase()}</span></p>
                  <p className="mt-1 text-xs text-muted">from {m.grains.join(' or ')}</p>
                  <p className="mt-2 line-clamp-2 text-xs">“{m.synonyms.slice(0, 6).join('”, “')}”</p>
                </div>
              ))}
            </div>
          </Card>
          <div className="grid gap-4 lg:grid-cols-2">
            {q.data.tables.map((t) => (
              <Card key={t.name}>
                <CardHeader
                  title={<span className="flex items-center gap-2"><Database className="size-4 text-muted" />{q.data!.schema}.{t.name}</span>}
                  description={`${t.rowCount.toLocaleString()} rows${t.synonyms.length ? ` · also called ${t.synonyms.slice(0, 4).join(', ')}` : ''}`}
                />
                <ul className="divide-y divide-border">
                  {t.columns.map((c) => (
                    <li key={c.name} className="px-5 py-2.5 text-sm">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-medium">{c.name}</span>
                        <span className="text-xs text-muted">{c.dataType}</span>
                        {c.isPrimaryKey && <Badge><KeyRound className="size-3" /> PK</Badge>}
                        {c.references && <Badge tone="ok"><Link2 className="size-3" /> {c.references.table}.{c.references.column}</Badge>}
                        {c.policy && <Badge tone="warn"><EyeOff className="size-3" /> {c.policy.strategy} mask{c.policy.maskedForYou ? '' : ' (you are exempt)'}</Badge>}
                      </div>
                      {c.sampleValues.length > 0 && (
                        <p className="mt-1 line-clamp-2 text-xs text-muted">
                          {c.sampleCount} values: {c.sampleValues.slice(0, 12).join(', ')}{c.sampleCount > 12 ? '…' : ''}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              </Card>
            ))}
          </div>
          <Card>
            <CardHeader title="Custom vocabulary" description="Synonyms defined by admins in Settings; they take priority over built-in names." />
            <div className="flex flex-wrap gap-2 p-5">
              {syn.data?.data.length ? syn.data.data.map((s) => <Badge key={s.id} tone="accent">“{s.term}” → {s.target}</Badge>) : <p className="text-sm text-muted">No custom synonyms yet.</p>}
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
