import { z } from 'zod';

export const platformSchema = z.enum(['airbnb', 'booking']);
export const statusSchema = z.enum(['confirmed', 'pending', 'cancelled']);
export const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const date = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}, 'Must be a real ISO calendar date.');
export const listingSchema = z.object({
  name: z.string().trim().min(1).max(160),
  area: z.string().trim().max(160).default(''),
  example: z.boolean().default(false)
}).strict();
export const listingCreateSchema = listingSchema.extend({
  id: z.string().trim().min(1).max(120).optional()
});
const bookingFieldsSchema = z.object({
  id: z.string().trim().min(1).max(120).optional(),
  listingId: z.string().min(1).max(120),
  platform: platformSchema,
  guest: z.string().trim().min(1).max(200),
  guests: z.coerce.number().int().min(1).max(100).default(1),
  checkIn: dateSchema,
  checkOut: dateSchema,
  total: z.coerce.number().finite().min(0).max(9999999999),
  currency: z.string().length(3).regex(/^[A-Za-z]{3}$/).default('INR'),
  status: statusSchema.default('confirmed'),
  ref: z.string().max(160).default(''),
  notes: z.string().max(5000).default(''),
  example: z.boolean().default(false)
}).strict();
export const bookingSchema = bookingFieldsSchema.refine(value => value.checkOut > value.checkIn, { message: 'checkOut must be after checkIn', path: ['checkOut'] });
export const bookingPatchSchema = bookingFieldsSchema.omit({ id: true }).partial().strict();
export const channelLinkSchema = z.object({
  listingId: z.string().min(1).max(120),
  platform: platformSchema,
  feedUrl: z.string().url().max(2048),
  enabled: z.boolean().default(true)
}).strict();
export const ledgerSchema = z.object({
  bookingId: z.string().min(1).max(120).optional().nullable(),
  type: z.enum(['income', 'expense', 'tax', 'adjustment']),
  description: z.string().trim().min(1).max(300),
  amount: z.coerce.number().finite().min(-9999999999).max(9999999999),
  currency: z.string().length(3).regex(/^[A-Za-z]{3}$/).default('INR'),
  occurredOn: dateSchema
}).strict();
export const settingsSchema = z.object({
  currency: z.string().length(3).regex(/^[A-Za-z]{3}$/).optional(),
  timezone: z.string().min(1).max(80).optional(),
  taxRate: z.coerce.number().min(0).max(100).optional()
}).strict().refine(value => Object.keys(value).length > 0);
export const registerSchema = z.object({ email: z.string().email().max(254), password: z.string().min(12).max(256) }).strict();
export const loginSchema = z.object({ email: z.string().email().max(254), password: z.string().min(1).max(256) }).strict();

export type ListingInput = z.infer<typeof listingSchema>;
export type BookingInput = z.infer<typeof bookingSchema>;
export type ChannelLinkInput = z.infer<typeof channelLinkSchema>;
export type LedgerInput = z.infer<typeof ledgerSchema>;
