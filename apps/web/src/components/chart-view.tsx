import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { Answer, ChartConfig } from '../lib/api';
import { CHART_COLORS, pivot, toRecords } from '../lib/chart-data';
import { formatAxis, formatCell, formatDate, humanize } from '../lib/format';
import { ResultTable } from './result-table';

const axisProps = { stroke: 'var(--muted)', fontSize: 12, tickLine: false, axisLine: false } as const;

export function ChartView({ answer, config, height = 320 }: { answer: Pick<Answer, 'fields' | 'rows'>; config: ChartConfig; height?: number }) {
  const records = toRecords(answer);
  const field = (name?: string) => answer.fields.find((f) => f.name === name);
  const xField = field(config.x);
  const fmtX = (v: unknown) => (xField?.kind === 'date' ? formatDate(String(v)) : String(v));
  const tooltipValue = (v: unknown, name: unknown) => {
    const key = String(name);
    const f = field(key) ?? field(config.y[0]);
    return [formatCell(f, v), humanize(key)] as [string, string];
  };

  if (config.type === 'table' || !answer.rows.length) return <ResultTable answer={answer} />;

  if (config.type === 'kpi') {
    const row = records[0] ?? {};
    return (
      <div className="grid gap-4 py-6 sm:grid-cols-[repeat(auto-fit,minmax(180px,1fr))]">
        {config.y.map((y) => (
          <div key={y} className="text-center">
            <p className="text-sm text-muted">{humanize(y)}</p>
            <p className="mt-1 text-4xl font-semibold tracking-tight tabular-nums sm:text-5xl" data-testid="kpi-value">
              {formatCell(field(y), row[y])}
            </p>
          </div>
        ))}
      </div>
    );
  }

  const x = config.x ?? answer.fields[0]!.name;
  const many = records.length > 8;

  if (config.type === 'pie') {
    const y = config.y[0]!;
    return (
      <ResponsiveContainer width="100%" height={height}>
        <PieChart>
          <Pie isAnimationActive={false} data={records} dataKey={y} nameKey={x} innerRadius="55%" outerRadius="85%" paddingAngle={2} stroke="var(--surface)">
            {records.map((_, i) => (
              <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
            ))}
          </Pie>
          <Tooltip formatter={(v, _n, item) => [formatCell(field(y), v), fmtX((item.payload as Record<string, unknown>)[x])]} />
          <Legend formatter={(v) => fmtX(v)} />
        </PieChart>
      </ResponsiveContainer>
    );
  }

  if (config.type === 'scatter') {
    const y = config.y[0]!;
    return (
      <ResponsiveContainer width="100%" height={height}>
        <ScatterChart margin={{ top: 8, right: 16, bottom: 8, left: 8 }}>
          <CartesianGrid stroke="var(--grid)" />
          <XAxis dataKey={x} name={humanize(x)} type="number" {...axisProps} tickFormatter={(v) => formatAxis(x, v)} />
          <YAxis dataKey={y} name={humanize(y)} type="number" {...axisProps} tickFormatter={(v) => formatAxis(y, v)} width={64} />
          <Tooltip cursor={{ strokeDasharray: '3 3' }} formatter={tooltipValue} />
          <Scatter isAnimationActive={false} data={records} fill={CHART_COLORS[0]} />
        </ScatterChart>
      </ResponsiveContainer>
    );
  }

  // line / area / bar, optionally one series per category value
  let data = records;
  let keys = config.y;
  if (config.series && config.y[0]) {
    const p = pivot(records, x, config.series, config.y[0]);
    data = p.data;
    keys = p.keys;
  }
  const yName = config.y[0] ?? '';
  const common = {
    data,
    margin: { top: 8, right: 16, bottom: 8, left: 8 },
  };
  const grid = <CartesianGrid stroke="var(--grid)" vertical={false} />;
  const tooltip = <Tooltip labelFormatter={fmtX} formatter={(v, n) => (config.series ? [formatCell(field(yName), v), String(n)] : tooltipValue(v, n))} />;
  const legend = keys.length > 1 ? <Legend formatter={(v) => (config.series ? v : humanize(String(v)))} /> : null;
  const yAxis = <YAxis {...axisProps} tickFormatter={(v) => formatAxis(yName, v)} width={64} />;

  if (config.type === 'bar') {
    const horizontal = many || records.some((r) => String(r[x]).length > 14);
    return (
      <ResponsiveContainer width="100%" height={horizontal ? Math.max(height, data.length * 28 + 40) : height}>
        <BarChart {...common} layout={horizontal ? 'vertical' : 'horizontal'}>
          <CartesianGrid stroke="var(--grid)" horizontal={!horizontal} vertical={horizontal} />
          {horizontal ? (
            <>
              <XAxis type="number" {...axisProps} tickFormatter={(v) => formatAxis(yName, v)} />
              <YAxis type="category" dataKey={x} {...axisProps} width={150} tickFormatter={fmtX} />
            </>
          ) : (
            <>
              <XAxis dataKey={x} {...axisProps} tickFormatter={fmtX} />
              {yAxis}
            </>
          )}
          {tooltip}
          {legend}
          {keys.map((k, i) => (
            <Bar isAnimationActive={false} key={k} dataKey={k} fill={CHART_COLORS[i % CHART_COLORS.length]} radius={horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0]} maxBarSize={48} />
          ))}
        </BarChart>
      </ResponsiveContainer>
    );
  }

  if (config.type === 'area') {
    return (
      <ResponsiveContainer width="100%" height={height}>
        <AreaChart {...common}>
          {grid}
          <XAxis dataKey={x} {...axisProps} tickFormatter={fmtX} minTickGap={24} />
          {yAxis}
          {tooltip}
          {legend}
          {keys.map((k, i) => (
            <Area isAnimationActive={false} key={k} type="monotone" dataKey={k} stroke={CHART_COLORS[i % CHART_COLORS.length]} fill={CHART_COLORS[i % CHART_COLORS.length]} fillOpacity={0.15} strokeWidth={2} />
          ))}
        </AreaChart>
      </ResponsiveContainer>
    );
  }

  return (
    <ResponsiveContainer width="100%" height={height}>
      <LineChart {...common}>
        {grid}
        <XAxis dataKey={x} {...axisProps} tickFormatter={fmtX} minTickGap={24} />
        {yAxis}
        {tooltip}
        {legend}
        {keys.map((k, i) => (
          <Line isAnimationActive={false} key={k} type="monotone" dataKey={k} stroke={CHART_COLORS[i % CHART_COLORS.length]} strokeWidth={2.25} dot={data.length <= 24 ? { r: 3 } : false} activeDot={{ r: 5 }} />
        ))}
      </LineChart>
    </ResponsiveContainer>
  );
}
