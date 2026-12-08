import { z } from 'zod';

export const IdParams = z.object({ id: z.string().uuid('Invalid id') });

export const pagination = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const question = z
  .string()
  .trim()
  .min(2, 'Ask a question of at least 2 characters')
  .max(500, 'Questions are limited to 500 characters');

export const sqlText = z.string().trim().min(1, 'SQL is required').max(10_000, 'SQL is limited to 10,000 characters');
