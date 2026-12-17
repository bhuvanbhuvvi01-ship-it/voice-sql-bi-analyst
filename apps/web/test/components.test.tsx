import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ChartView } from '../src/components/chart-view';
import { MicButton } from '../src/components/mic-button';
import { ResultTable } from '../src/components/result-table';
import type { Answer } from '../src/lib/api';
import { adaptConfig, compatibleTypes, pivot, toRecords } from '../src/lib/chart-data';
import { formatAxis, formatCell } from '../src/lib/format';

const answer: Pick<Answer, 'fields' | 'rows'> = {
  fields: [
    { name: 'channel', kind: 'text' },
    { name: 'month', kind: 'date' },
    { name: 'revenue', kind: 'number' },
  ],
  rows: [
    ['online', '2025-01-01', 10],
    ['store', '2025-01-01', 5],
    ['online', '2025-02-01', 12],
  ],
};

describe('chart data helpers', () => {
  it('pivots long rows into one key per series', () => {
    const { data, keys } = pivot(toRecords(answer), 'month', 'channel', 'revenue');
    expect(keys).toEqual(['online', 'store']);
    expect(data).toEqual([
      { month: '2025-01-01', online: 10, store: 5 },
      { month: '2025-02-01', online: 12 },
    ]);
  });

  it('offers compatible chart types and adapts axes when switching', () => {
    expect(compatibleTypes(answer)).toEqual(expect.arrayContaining(['bar', 'line', 'pie', 'table']));
    expect(compatibleTypes({ fields: [{ name: 'n', kind: 'number' }], rows: [[1]] })[0]).toBe('kpi');
    expect(adaptConfig({ type: 'line', x: 'month', y: ['revenue'], series: 'channel' }, 'pie', answer)).toEqual({ type: 'pie', x: 'month', y: ['revenue'] });
    expect(adaptConfig({ type: 'bar', x: 'channel', y: ['revenue'] }, 'kpi', answer)).toMatchObject({ type: 'kpi', y: ['revenue'] });
  });

  it('formats currency, percentages, ids and dates', () => {
    expect(formatCell({ name: 'revenue', kind: 'number' }, 1234.5)).toBe('$1,234.50');
    expect(formatCell({ name: 'pct_cancelled', kind: 'number' }, 6.15)).toBe('6.15%');
    expect(formatCell({ name: 'order_id', kind: 'number' }, 12345)).toBe('12345');
    expect(formatCell({ name: 'month', kind: 'date' }, '2025-03-01')).toBe('Mar 2025');
    expect(formatAxis('revenue', 1_500_000)).toBe('$1.5M');
  });
});

describe('components', () => {
  it('renders a KPI and a table with masked-column markers', () => {
    render(<ChartView answer={{ fields: [{ name: 'revenue', kind: 'number' }], rows: [[1500]] }} config={{ type: 'kpi', y: ['revenue'] }} />);
    expect(screen.getByTestId('kpi-value').textContent).toBe('$1,500.00');
    render(<ResultTable answer={{ fields: [{ name: 'email', kind: 'text', masked: 'email' }], rows: [['j•••@example.com']] }} />);
    expect(screen.getByLabelText('masked')).toBeTruthy();
    expect(screen.getByText('j•••@example.com')).toBeTruthy();
  });

  it('mic button toggles between start and stop and explains when voice is unavailable', () => {
    const onStart = vi.fn();
    const onStop = vi.fn();
    const { rerender } = render(<MicButton listening={false} supported denied={false} onStart={onStart} onStop={onStop} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ask with your voice' }));
    expect(onStart).toHaveBeenCalled();
    rerender(<MicButton listening supported denied={false} onStart={onStart} onStop={onStop} />);
    const stop = screen.getByRole('button', { name: 'Stop listening' });
    expect(stop.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(stop);
    expect(onStop).toHaveBeenCalled();
    rerender(<MicButton listening={false} supported={false} denied={false} onStart={onStart} onStop={onStop} />);
    expect((screen.getByRole('button', { name: /not supported/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});
