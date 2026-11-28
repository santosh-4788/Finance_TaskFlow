import { z } from 'zod';
import { badRequest } from './errors';
import { isValidDate } from './time';

/** Parse + validate untrusted input; throws a 400 carrying every field problem. */
export function parse<S extends z.ZodTypeAny>(schema: S, data: unknown): z.infer<S> {
  const r = schema.safeParse(data);
  if (r.success) return r.data;
  const errors = r.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`);
  throw badRequest(errors[0], { errors });
}

export const id = z.coerce.number().int().positive();
export const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').refine(isValidDate, 'Not a real calendar date');
export const timeStr = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:mm');
export const optId = z.number().int().positive().nullable().optional();
export const password = z.string().min(8, 'Password must be at least 8 characters').max(200).refine((p) => /[A-Za-z]/.test(p) && /\d/.test(p), 'Password must contain a letter and a number');
