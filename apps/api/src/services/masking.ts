import { createHash } from 'node:crypto';
import type { MaskStrategy, Role } from '../db/schema.js';

export interface PolicyLike {
  tableName: string;
  columnName: string;
  strategy: MaskStrategy;
  exemptRoles: Role[];
}

/** Columns (`table.column`) masked for a role, with their strategy. */
export function maskedColumnsFor(policies: PolicyLike[], role: Role): Map<string, MaskStrategy> {
  const out = new Map<string, MaskStrategy>();
  for (const p of policies) if (!p.exemptRoles.includes(role)) out.set(`${p.tableName}.${p.columnName}`, p.strategy);
  return out;
}

export function maskValue(value: unknown, strategy: MaskStrategy): unknown {
  if (value === null || value === undefined) return value;
  const s = String(value);
  switch (strategy) {
    case 'email': {
      const at = s.lastIndexOf('@');
      if (at <= 0) return '•••••';
      return `${s[0]}•••@${s.slice(at + 1)}`;
    }
    case 'partial':
      return s.length <= 4 ? '••••' : `${'•'.repeat(Math.min(8, s.length - 4))}${s.slice(-4)}`;
    case 'hash':
      return `h_${createHash('sha256').update(s).digest('hex').slice(0, 12)}`;
    case 'full':
    default:
      return '••••••';
  }
}
