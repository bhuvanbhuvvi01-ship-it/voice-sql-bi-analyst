import clsx from 'clsx';
import { EyeOff } from 'lucide-react';
import type { Answer } from '../lib/api';
import { formatCell, humanize } from '../lib/format';

export function ResultTable({ answer, maxHeight = 420 }: { answer: Pick<Answer, 'fields' | 'rows'>; maxHeight?: number }) {
  if (!answer.rows.length) return <p className="px-5 py-10 text-center text-sm text-muted">The query returned no rows.</p>;
  return (
    <div className="overflow-auto rounded-lg border border-border" style={{ maxHeight }}>
      <table className="w-full text-sm">
        <thead className="sticky top-0 bg-surface-2">
          <tr>
            {answer.fields.map((f) => (
              <th key={f.name} className={clsx('whitespace-nowrap px-3 py-2 text-left text-xs font-medium text-muted', f.kind === 'number' && 'text-right')}>
                <span className="inline-flex items-center gap-1">
                  {humanize(f.name)}
                  {f.masked && (
                    <span title={`Masked by policy (${f.masked})`} className="text-warn">
                      <EyeOff className="size-3" aria-label="masked" />
                    </span>
                  )}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {answer.rows.map((r, i) => (
            <tr key={i} className="hover:bg-surface-2/60">
              {answer.fields.map((f, j) => (
                <td key={f.name} className={clsx('whitespace-nowrap px-3 py-1.5', f.kind === 'number' && 'text-right tabular-nums', f.masked && 'font-mono text-xs text-muted')}>
                  {formatCell(f, r[j])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
