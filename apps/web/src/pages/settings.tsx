import { Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { Badge, Button, Card, CardHeader, ErrorState, Input, PageHeader, Select, TableSkeleton, td, th } from '../components/ui';
import { api, ApiError, type MaskingPolicy, type MaskStrategy, type Role, type SchemaInfo, type Synonym, type User } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useApi } from '../lib/hooks';

const ROLES: Role[] = ['ADMIN', 'ANALYST', 'VIEWER'];
const STRATEGIES: MaskStrategy[] = ['email', 'partial', 'hash', 'full'];

async function attempt(fn: () => Promise<unknown>, ok: string) {
  try {
    await fn();
    toast.success(ok);
    return true;
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : 'Request failed');
    return false;
  }
}

function Users() {
  const q = useApi<{ data: User[] }>('/users');
  const { user: me } = useAuth();
  return (
    <Card>
      <CardHeader title="Team" description="ADMIN manages everything and sees unmasked PII. ANALYST runs and saves SQL. VIEWER asks questions." />
      {q.loading ? <TableSkeleton rows={3} cols={3} /> : q.error ? <ErrorState message={q.error.message} /> : (
        <table className="w-full">
          <thead className="border-b border-border"><tr><th className={th}>Name</th><th className={th}>Email</th><th className={th}>Role</th></tr></thead>
          <tbody className="divide-y divide-border">
            {q.data?.data.map((u) => (
              <tr key={u.id}>
                <td className={td}>{u.name}{u.id === me?.id && <span className="ml-1 text-xs text-muted">(you)</span>}</td>
                <td className={`${td} text-muted`}>{u.email}</td>
                <td className={td}>
                  <Select value={u.role} aria-label={`Role for ${u.email}`} onChange={async (e) => { if (await attempt(() => api(`/users/${u.id}/role`, { method: 'PATCH', json: { role: e.target.value } }), 'Role updated')) await q.reload(); }}>
                    {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                  </Select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}

function Policies() {
  const q = useApi<{ data: MaskingPolicy[] }>('/policies');
  const schema = useApi<SchemaInfo>('/schema');
  const [column, setColumn] = useState('');
  const [strategy, setStrategy] = useState<MaskStrategy>('full');
  const columns = schema.data?.tables.flatMap((t) => t.columns.map((c) => `${t.name}.${c.name}`)) ?? [];
  const add = async (e: FormEvent) => {
    e.preventDefault();
    const [tableName, columnName] = column.split('.');
    if (await attempt(() => api('/policies', { method: 'POST', json: { tableName, columnName, strategy, exemptRoles: ['ADMIN'] } }), 'Policy added')) {
      setColumn('');
      await q.reload();
    }
  };
  return (
    <Card>
      <CardHeader title="PII masking policies" description="Masked columns are blurred in results for non-exempt roles and can only be selected directly — never filtered, joined or transformed." />
      {q.loading ? <TableSkeleton rows={2} cols={4} /> : (
        <table className="w-full">
          <thead className="border-b border-border"><tr><th className={th}>Column</th><th className={th}>Strategy</th><th className={th}>Exempt roles</th><th className={th} /></tr></thead>
          <tbody className="divide-y divide-border">
            {q.data?.data.map((p) => (
              <tr key={p.id}>
                <td className={`${td} font-mono text-xs`}>{p.tableName}.{p.columnName}</td>
                <td className={td}>
                  <Select value={p.strategy} aria-label="Strategy" onChange={async (e) => { if (await attempt(() => api(`/policies/${p.id}`, { method: 'PATCH', json: { strategy: e.target.value } }), 'Policy updated')) await q.reload(); }}>
                    {STRATEGIES.map((s) => <option key={s}>{s}</option>)}
                  </Select>
                </td>
                <td className={td}>{p.exemptRoles.length ? p.exemptRoles.map((r) => <Badge key={r}>{r}</Badge>) : <span className="text-xs text-muted">none</span>}</td>
                <td className={`${td} text-right`}>
                  <Button size="sm" variant="ghost" aria-label="Delete policy" onClick={async () => { if (await attempt(() => api(`/policies/${p.id}`, { method: 'DELETE' }), 'Policy removed')) await q.reload(); }}><Trash2 className="size-3.5" /></Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <form onSubmit={add} className="flex flex-wrap items-center gap-2 border-t border-border px-5 py-3">
        <Select value={column} onChange={(e) => setColumn(e.target.value)} aria-label="Column to mask" required>
          <option value="">Choose a column…</option>
          {columns.map((c) => <option key={c}>{c}</option>)}
        </Select>
        <Select value={strategy} onChange={(e) => setStrategy(e.target.value as MaskStrategy)} aria-label="Masking strategy">
          {STRATEGIES.map((s) => <option key={s}>{s}</option>)}
        </Select>
        <Button type="submit" variant="primary" disabled={!column}>Add policy</Button>
      </form>
    </Card>
  );
}

function Synonyms() {
  const q = useApi<{ data: Synonym[] }>('/synonyms');
  const [term, setTerm] = useState('');
  const [kind, setKind] = useState<Synonym['kind']>('value');
  const [target, setTarget] = useState('');
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (await attempt(() => api('/synonyms', { method: 'POST', json: { term, kind, target } }), 'Synonym added')) {
      setTerm('');
      setTarget('');
      await q.reload();
    }
  };
  const placeholder = { table: 'customers', column: 'orders.total_amount', value: 'categories.name=Electronics', measure: 'revenue' }[kind];
  return (
    <Card>
      <CardHeader title="Vocabulary" description="Teach the semantic parser your team's words. Applies immediately to new questions." />
      <div className="flex flex-wrap gap-2 px-5 py-4">
        {q.data?.data.map((s) => (
          <span key={s.id} className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs">
            <b>{s.term}</b> <span className="text-muted">→ {s.kind}: {s.target}</span>
            <button aria-label={`Delete ${s.term}`} className="ml-1 text-muted hover:text-err" onClick={async () => { if (await attempt(() => api(`/synonyms/${s.id}`, { method: 'DELETE' }), 'Synonym removed')) await q.reload(); }}>
              <Trash2 className="size-3" />
            </button>
          </span>
        ))}
        {q.data && !q.data.data.length && <p className="text-sm text-muted">No synonyms yet.</p>}
      </div>
      <form onSubmit={add} className="flex flex-wrap items-center gap-2 border-t border-border px-5 py-3">
        <div className="w-44"><Input value={term} onChange={(e) => setTerm(e.target.value)} placeholder="term, e.g. gadgets" required aria-label="Term" /></div>
        <Select value={kind} onChange={(e) => setKind(e.target.value as Synonym['kind'])} aria-label="Kind">
          {(['value', 'column', 'table', 'measure'] as const).map((k) => <option key={k}>{k}</option>)}
        </Select>
        <div className="w-full sm:w-72"><Input value={target} onChange={(e) => setTarget(e.target.value)} placeholder={placeholder} required aria-label="Target" /></div>
        <Button type="submit" variant="primary">Add synonym</Button>
      </form>
    </Card>
  );
}

export function SettingsPage() {
  const { can } = useAuth();
  if (!can('ADMIN')) return <ErrorState message="Settings are available to admins only." />;
  return (
    <div className="space-y-6">
      <PageHeader title="Settings" description="Team access, data protection and vocabulary." />
      <Users />
      <Policies />
      <Synonyms />
    </div>
  );
}
