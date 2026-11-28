import { z } from "zod";

export const costRowSchema = z.object({
  externalEventId: z.string().trim().min(3).max(255),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  category: z.enum(["ai_tool", "media", "infrastructure", "payment", "creator"]),
  provider: z.string().trim().min(2).max(120),
  amount: z.number().nonnegative().max(1_000_000_000_000),
});

export type CostInputRow = z.infer<typeof costRowSchema>;
