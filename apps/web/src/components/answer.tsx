import clsx from 'clsx';
import { BarChart3, BookmarkPlus, Code2, Pencil, Play, ShieldCheck, Table2, Volume2, VolumeX } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { api, ApiError, type Answer, type ChartConfig, type ChartType, type Dashboard, type InterpretationItem, type SavedQuestion } from '../lib/api';
import { useAuth } from '../lib/auth';
import { adaptConfig, compatibleTypes } from '../lib/chart-data';
import { humanize } from '../lib/format';
import { useApi } from '../lib/hooks';
import { ChartView } from './chart-view';
import { ResultTable } from './result-table';
import { Badge, Button, Card, CopyButton, Dialog, Field, Input, Select } from './ui';

const SQL_KEYWORDS =
  /\b(SELECT|FROM|WHERE|JOIN|LEFT|RIGHT|INNER|OUTER|ON|AS|AND|OR|NOT|IN|IS|NULL|GROUP|BY|ORDER|HAVING|LIMIT|OFFSET|DISTINCT|COUNT|SUM|AVG|MIN|MAX|ROUND|CASE|WHEN|THEN|ELSE|END|WITH|UNION|ALL|BETWEEN|LIKE|ILIKE|DESC|ASC|DATE_TRUNC|DATE|INTERVAL|CURRENT_DATE|NULLIF|EXISTS)\b/gi;

/** Minimal SQL syntax highlighting (keywords, strings, numbers). */
export function SqlCode({ sql }: { sql: string }) {
  const parts: ReactNode[] = [];
  const re = new RegExp(`('(?:[^']|'')*')|(\\b\\d+(?:\\.\\d+)?\\b)|${SQL_KEYWORDS.source}`, 'gi');
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sql))) {
    if (m.index > last) parts.push(sql.slice(last, m.index));
    const cls = m[1] ? 'text-ok' : m[2] ? 'text-warn' : 'font-semibold text-accent';
    parts.push(
      <span key={m.index} className={cls}>
        {m[0]}
      </span>,
    );
    last = m.index + m[0].length;
  }
  parts.push(sql.slice(last));
  return <pre className="overflow-auto rounded-lg bg-surface-2 p-4 font-mono text-xs leading-relaxed">{parts}</pre>;
}

const CHIP_TONE: Record<InterpretationItem['kind'], 'accent' | 'ok' | 'warn' | 'neutral'> = {
  measure: 'accent',
  dimension: 'ok',
  filter: 'warn',
  time: 'warn',
  sort: 'neutral',
  limit: 'neutral',
  entity: 'accent',
  note: 'neutral',
};

const TYPE_LABEL: Record<ChartType, string> = { kpi: 'Number', line: 'Line', area: 'Area', bar: 'Bar', scatter: 'Scatter', pie: 'Donut', table: 'Table' };

export function ChartEditor({ answer, config, onChange }: { answer: Pick<Answer, 'fields' | 'rows'>; config: ChartConfig; onChange: (c: ChartConfig) => void }) {
  const types = compatibleTypes(answer);
  const numeric = answer.fields.filter((f) => f.kind === 'number').map((f) => f.name);
  const dims = answer.fields.filter((f) => f.kind !== 'number').map((f) => f.name);
  return (
    <div className="flex flex-wrap items-end gap-3 rounded-lg border border-border bg-surface-2/50 p-3" aria-label="Chart settings">
      <label className="space-y-1 text-xs">
        <span className="font-medium text-muted">Chart</span>
        <Select value={config.type} onChange={(e) => onChange(adaptConfig(config, e.target.value as ChartType, answer))} aria-label="Chart type" className="block h-8 text-xs">
          {[...new Set([...types, config.type])].map((t) => (
            <option key={t} value={t}>
              {TYPE_LABEL[t]}
            </option>
          ))}
        </Select>
      </label>
      {config.type !== 'kpi' && config.type !== 'table' && (
        <label className="space-y-1 text-xs">
          <span className="font-medium text-muted">X axis</span>
          <Select value={config.x ?? ''} onChange={(e) => onChange({ ...config, x: e.target.value })} aria-label="X axis" className="block h-8 text-xs">
            {answer.fields.map((f) => (
              <option key={f.name} value={f.name}>
                {humanize(f.name)}
              </option>
            ))}
          </Select>
        </label>
      )}
      {config.type !== 'table' && (
        <fieldset className="space-y-1 text-xs">
          <legend className="font-medium text-muted">Values</legend>
          <div className="flex flex-wrap gap-1.5 pt-1">
            {numeric.map((n) => {
              const on = config.y.includes(n);
              return (
                <button
                  key={n}
                  type="button"
                  aria-pressed={on}
                  onClick={() => {
                    const y = on ? config.y.filter((v) => v !== n) : [...config.y, n];
                    if (y.length) onChange({ ...config, y: config.type === 'pie' || config.type === 'scatter' ? [n] : y });
                  }}
                  className={clsx('rounded-md border px-2 py-1 transition-colors', on ? 'border-accent bg-accent/10 text-accent' : 'border-border text-muted hover:text-fg')}
                >
                  {humanize(n)}
                </button>
              );
            })}
          </div>
        </fieldset>
      )}
      {(config.type === 'line' || config.type === 'area' || config.type === 'bar') && dims.length > 1 && (
        <label className="space-y-1 text-xs">
          <span className="font-medium text-muted">Series</span>
          <Select value={config.series ?? ''} onChange={(e) => onChange({ ...config, series: e.target.value || undefined, y: config.y.slice(0, 1) })} aria-label="Series" className="block h-8 text-xs">
            <option value="">None</option>
            {dims.filter((d) => d !== config.x).map((d) => (
              <option key={d} value={d}>
                {humanize(d)}
              </option>
            ))}
          </Select>
        </label>
      )}
    </div>
  );
}

function SaveDialog({ answer, chart, open, onClose }: { answer: Answer; chart: ChartConfig; open: boolean; onClose: () => void }) {
  const [title, setTitle] = useState(answer.question ?? 'Untitled question');
  const [dashboardId, setDashboardId] = useState('');
  const [saving, setSaving] = useState(false);
  const dashboards = useApi<{ data: Dashboard[] }>(open ? '/dashboards' : null);
  const save = async () => {
    setSaving(true);
    try {
      const { saved } = await api<{ saved: SavedQuestion }>('/saved', {
        method: 'POST',
        json: { title, sql: answer.sql, chart: { ...chart, title }, ...(answer.question ? { question: answer.question } : {}) },
      });
      if (dashboardId) await api(`/dashboards/${dashboardId}/items`, { method: 'POST', json: { savedQuestionId: saved.id } });
      toast.success(dashboardId ? 'Saved and added to dashboard' : 'Question saved');
      onClose();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not save');
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Save question"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={saving} disabled={!title.trim()} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <Field label="Title">
        <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} autoFocus />
      </Field>
      <Field label="Add to dashboard" hint="Optional. Dashboards re-run saved questions live.">
        <Select value={dashboardId} onChange={(e) => setDashboardId(e.target.value)} className="w-full">
          <option value="">Don’t add</option>
          {dashboards.data?.data.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </Select>
      </Field>
    </Dialog>
  );
}

function SqlPanel({ answer, onRun }: { answer: Answer; onRun?: (sql: string) => Promise<void> }) {
  const { can } = useAuth();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(answer.sql);
  const [running, setRunning] = useState(false);
  const [problem, setProblem] = useState<string>();
  const run = async () => {
    if (!onRun) return;
    setRunning(true);
    setProblem(undefined);
    try {
      await onRun(draft);
      setEditing(false);
    } catch (err) {
      setProblem(err instanceof ApiError ? err.message : 'The query failed');
    } finally {
      setRunning(false);
    }
  };
  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
      <div className="min-w-0 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-medium uppercase tracking-wide text-muted">Generated SQL</p>
          <div className="flex items-center gap-1">
            <CopyButton value={answer.sql} label="Copy SQL" />
            {can('ANALYST') && onRun && !editing && (
              <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
                <Pencil className="size-3.5" /> Edit
              </Button>
            )}
          </div>
        </div>
        {editing ? (
          <div className="space-y-2">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              spellCheck={false}
              aria-label="SQL editor"
              className="h-56 w-full rounded-lg border border-border bg-surface-2 p-3 font-mono text-xs focus:border-accent focus:outline-none"
            />
            {problem && <p className="rounded-md bg-err/10 px-3 py-2 text-xs text-err">{problem}</p>}
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                Cancel
              </Button>
              <Button size="sm" variant="primary" loading={running} onClick={() => void run()}>
                <Play className="size-3.5" /> Run read-only
              </Button>
            </div>
          </div>
        ) : (
          <SqlCode sql={answer.sql} />
        )}
        <details className="text-xs text-muted">
          <summary className="cursor-pointer select-none">Executed form (after the guard)</summary>
          <pre className="mt-2 overflow-auto whitespace-pre-wrap rounded-lg bg-surface-2 p-3 font-mono">{answer.executedSql}</pre>
        </details>
      </div>
      <div className="space-y-4 text-sm">
        {answer.explanation.length > 0 && (
          <div>
            <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">How it was understood</p>
            <ol className="list-decimal space-y-1.5 pl-4 marker:text-muted">
              {answer.explanation.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ol>
          </div>
        )}
        <div>
          <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">What the SQL does</p>
          <ol className="list-decimal space-y-1.5 pl-4 marker:text-muted">
            {answer.sqlExplanation.map((s, i) => (
              <li key={i} className="break-words">
                {s}
              </li>
            ))}
          </ol>
        </div>
        <p className="flex items-start gap-1.5 rounded-lg bg-ok/10 px-3 py-2 text-xs text-ok">
          <ShieldCheck className="mt-0.5 size-3.5 shrink-0" />
          Validated as a single read-only SELECT on {answer.tables.join(', ') || 'allow-listed tables'}, run in a READ ONLY transaction with a timeout.
        </p>
      </div>
    </div>
  );
}

type Tab = 'chart' | 'table' | 'sql';

export function AnswerCard({
  answer,
  speech,
  onRun,
}: {
  answer: Answer;
  speech?: { supported: boolean; speaking: boolean; speak: (t: string) => void; cancel: () => void };
  onRun?: (sql: string) => Promise<void>;
}) {
  const { can } = useAuth();
  const [tab, setTab] = useState<Tab>(answer.chart.type === 'table' ? 'table' : 'chart');
  const [chart, setChart] = useState<ChartConfig>(answer.chart);
  const [editingChart, setEditingChart] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const masked = answer.fields.filter((f) => f.masked);

  const tabs: { id: Tab; label: string; icon: typeof BarChart3 }[] = [
    { id: 'chart', label: 'Chart', icon: BarChart3 },
    { id: 'table', label: `Table · ${answer.rowCount}${answer.truncated ? '+' : ''}`, icon: Table2 },
    { id: 'sql', label: 'SQL & explanation', icon: Code2 },
  ];

  return (
    <Card className="overflow-hidden">
      <div className="space-y-3 border-b border-border px-5 py-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            {answer.question && <p className="text-xs font-medium uppercase tracking-wide text-muted">{answer.question}</p>}
            <p className="mt-1 text-base font-medium leading-snug" data-testid="answer-summary">
              {answer.summary}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {speech?.supported && (
              <Button size="sm" variant="ghost" onClick={() => (speech.speaking ? speech.cancel() : speech.speak(answer.summary))} aria-label={speech.speaking ? 'Stop speaking' : 'Read answer aloud'}>
                {speech.speaking ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}
              </Button>
            )}
            {can('ANALYST') && (
              <Button size="sm" onClick={() => setSaveOpen(true)}>
                <BookmarkPlus className="size-3.5" /> Save
              </Button>
            )}
          </div>
        </div>
        {answer.interpretation.length > 0 && (
          <div className="flex flex-wrap gap-1.5" aria-label="Interpretation">
            {answer.interpretation.map((i, k) => (
              <Badge key={k} tone={CHIP_TONE[i.kind]}>
                <span className="opacity-70">{i.kind}</span> {i.text}
              </Badge>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
          <span>{answer.rowCount.toLocaleString()} {answer.rowCount === 1 ? 'row' : 'rows'}</span>
          <span>{answer.durationMs} ms</span>
          {answer.provider && <span>via {answer.provider === 'semantic' ? 'offline semantic parser' : answer.provider}</span>}
          {answer.confidence !== null && <span>confidence {Math.round(answer.confidence * 100)}%</span>}
          {answer.unmatched.length > 0 && <span className="text-warn">ignored: {answer.unmatched.join(', ')}</span>}
          {masked.length > 0 && <span className="text-warn">masked: {masked.map((m) => m.name).join(', ')}</span>}
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 border-b border-border px-3">
        <div className="flex" role="tablist">
          {tabs.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={clsx('flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-sm transition-colors', tab === id ? 'border-accent font-medium text-fg' : 'border-transparent text-muted hover:text-fg')}
            >
              <Icon className="size-3.5" />
              <span className="hidden sm:inline">{label}</span>
            </button>
          ))}
        </div>
        {tab === 'chart' && (
          <Button size="sm" variant={editingChart ? 'secondary' : 'ghost'} onClick={() => setEditingChart((v) => !v)} aria-expanded={editingChart}>
            Customize
          </Button>
        )}
      </div>

      <div className="p-5">
        {tab === 'chart' && (
          <div className="space-y-4">
            {editingChart && <ChartEditor answer={answer} config={chart} onChange={setChart} />}
            <ChartView answer={answer} config={chart} />
          </div>
        )}
        {tab === 'table' && <ResultTable answer={answer} />}
        {tab === 'sql' && <SqlPanel answer={answer} onRun={onRun} />}
      </div>
      {saveOpen && <SaveDialog answer={answer} chart={chart} open={saveOpen} onClose={() => setSaveOpen(false)} />}
    </Card>
  );
}
