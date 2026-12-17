import { History, RotateCcw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { Button, Card, EmptyState, ErrorState, PageHeader, Select, StatusBadge, TableSkeleton, td, th } from '../components/ui';
import { api, ApiError, type HistoryEntry } from '../lib/api';
import { relativeTime } from '../lib/format';
import { useApi } from '../lib/hooks';

export function HistoryPage() {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const navigate = useNavigate();
  const q = useApi<{ data: HistoryEntry[]; total: number; pageSize: number }>(`/history?page=${page}&pageSize=20${status ? `&status=${status}` : ''}`);
  const pages = q.data ? Math.max(1, Math.ceil(q.data.total / q.data.pageSize)) : 1;

  const remove = async (id: string) => {
    try {
      await api(`/history/${id}`, { method: 'DELETE' });
      await q.reload();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not delete');
    }
  };

  return (
    <div>
      <PageHeader
        title="Query history"
        description="Every question and query you ran, including the ones the guard blocked."
        action={
          <Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} aria-label="Filter by status">
            <option value="">All statuses</option>
            <option value="ok">Answered</option>
            <option value="rejected">Rejected by guard</option>
            <option value="error">Errors</option>
          </Select>
        }
      />
      <Card>
        {q.loading ? (
          <TableSkeleton rows={8} cols={5} />
        ) : q.error ? (
          <ErrorState message={q.error.message} onRetry={() => void q.reload()} />
        ) : !q.data?.data.length ? (
          <EmptyState icon={<History className="size-5" />} title="No history yet" description="Ask a question by voice or text and it will be recorded here." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="border-b border-border">
                <tr>
                  <th className={th}>Question / SQL</th>
                  <th className={th}>Status</th>
                  <th className={`${th} hidden md:table-cell`}>Rows</th>
                  <th className={`${th} hidden md:table-cell`}>Time</th>
                  <th className={th}>When</th>
                  <th className={th} />
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {q.data.data.map((h) => (
                  <tr key={h.id} className="align-top">
                    <td className={`${td} max-w-xl`}>
                      <p className="font-medium">{h.question ?? <span className="font-mono text-xs">{h.sql}</span>}</p>
                      {h.error && <p className="mt-0.5 text-xs text-err">{h.error}</p>}
                      <p className="mt-0.5 text-xs text-muted">{h.source === 'nl' ? `natural language${h.provider ? ` · ${h.provider}` : ''}` : 'SQL'}{h.chartType ? ` · ${h.chartType} chart` : ''}</p>
                    </td>
                    <td className={td}><StatusBadge status={h.status} /></td>
                    <td className={`${td} hidden tabular-nums md:table-cell`}>{h.rowCount ?? '—'}</td>
                    <td className={`${td} hidden tabular-nums md:table-cell`}>{h.durationMs !== null ? `${h.durationMs} ms` : '—'}</td>
                    <td className={`${td} whitespace-nowrap text-muted`}>{relativeTime(h.createdAt)}</td>
                    <td className={`${td} whitespace-nowrap text-right`}>
                      {h.question && (
                        <Button size="sm" variant="ghost" onClick={() => navigate(`/?q=${encodeURIComponent(h.question!)}`)} aria-label="Ask again">
                          <RotateCcw className="size-3.5" />
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" onClick={() => void remove(h.id)} aria-label="Delete entry">
                        <Trash2 className="size-3.5" />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {pages > 1 && (
        <div className="mt-4 flex items-center justify-end gap-2 text-sm">
          <Button size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
          <span className="text-muted">Page {page} of {pages}</span>
          <Button size="sm" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>Next</Button>
        </div>
      )}
    </div>
  );
}
