export type Role = 'ADMIN' | 'ANALYST' | 'VIEWER';
export type ChartType = 'kpi' | 'line' | 'area' | 'bar' | 'scatter' | 'pie' | 'table';
export type FieldKind = 'number' | 'date' | 'text' | 'boolean' | 'other';
export type MaskStrategy = 'email' | 'partial' | 'full' | 'hash';

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  createdAt: string;
}

export interface ChartConfig {
  type: ChartType;
  x?: string;
  y: string[];
  series?: string;
  title?: string;
}

export interface AnswerField {
  name: string;
  kind: FieldKind;
  masked?: MaskStrategy;
}

export interface InterpretationItem {
  kind: 'measure' | 'dimension' | 'filter' | 'time' | 'sort' | 'limit' | 'entity' | 'note';
  text: string;
}

export interface Answer {
  question: string | null;
  sql: string;
  executedSql: string;
  provider: string | null;
  interpretation: InterpretationItem[];
  explanation: string[];
  sqlExplanation: string[];
  confidence: number | null;
  unmatched: string[];
  tables: string[];
  fields: AnswerField[];
  rows: unknown[][];
  rowCount: number;
  truncated: boolean;
  durationMs: number;
  chart: ChartConfig;
  summary: string;
  historyId: string | null;
}

export interface HistoryEntry {
  id: string;
  source: 'nl' | 'sql';
  question: string | null;
  sql: string | null;
  provider: string | null;
  status: 'ok' | 'rejected' | 'error';
  error: string | null;
  rowCount: number | null;
  durationMs: number | null;
  chartType: ChartType | null;
  createdAt: string;
}

export interface SavedQuestion {
  id: string;
  ownerId: string;
  ownerName?: string;
  title: string;
  question: string | null;
  sql: string;
  chart: ChartConfig;
  createdAt: string;
  updatedAt: string;
}

export interface Dashboard {
  id: string;
  ownerId: string;
  ownerName?: string;
  name: string;
  description: string;
  itemCount?: number;
  updatedAt: string;
}

export interface DashboardItem {
  id: string;
  position: number;
  width: 'half' | 'full';
  saved: { id: string; title: string; question: string | null; sql: string; chart: ChartConfig };
}

export interface MaskingPolicy {
  id: string;
  tableName: string;
  columnName: string;
  strategy: MaskStrategy;
  exemptRoles: Role[];
}

export interface Synonym {
  id: string;
  term: string;
  kind: 'table' | 'column' | 'value' | 'measure';
  target: string;
}

export interface SchemaInfo {
  schema: string;
  loadedAt: string;
  foreignKeys: { table: string; column: string; refTable: string; refColumn: string }[];
  tables: {
    name: string;
    rowCount: number;
    synonyms: string[];
    columns: {
      name: string;
      dataType: string;
      kind: FieldKind;
      isPrimaryKey: boolean;
      references: { table: string; column: string } | null;
      sampleValues: string[];
      sampleCount: number;
      policy: { strategy: MaskStrategy; maskedForYou: boolean } | null;
      synonyms: string[];
    }[];
  }[];
  measures: { key: string; alias: string; agg: string; synonyms: string[]; grains: string[] }[];
}

export interface Suggestions {
  suggestions: string[];
  providers: string[];
  defaultProvider: string;
  maxRows: number;
  statementTimeoutMs: number;
}

/** Dispatched on window when a call reports a missing or expired session. */
export const UNAUTHORIZED_EVENT = 'vox:unauthorized';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

/** Fetch wrapper for the API. The session rides in an httpOnly cookie on the same origin. */
export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  const res = await fetch(`/api${path}`, {
    ...rest,
    credentials: 'same-origin',
    headers: { ...(json !== undefined ? { 'content-type': 'application/json' } : {}), ...rest.headers },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => ({}))) as { error?: { code: string; message: string; details?: unknown } };
  if (!res.ok) {
    const err = data.error ?? { code: 'HTTP_ERROR', message: `Request failed (${res.status})` };
    const first = Array.isArray(err.details) ? (err.details[0] as { path?: string; message?: string } | undefined) : undefined;
    const message = err.code === 'VALIDATION_ERROR' && first?.message ? `${first.path ? `${first.path}: ` : ''}${first.message}` : err.message;
    if (res.status === 401 && typeof window !== 'undefined' && !path.startsWith('/auth/')) {
      window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    }
    throw new ApiError(res.status, err.code, message, err.details);
  }
  return data as T;
}
