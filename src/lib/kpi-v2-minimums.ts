import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';

/** How much evidence a score needs, by role. `area` is the company, a branch, a shift or a station. */
export const MINIMUM_GROUPS = ['barista', 'kitchen', 'leader', 'area'] as const;
export type MinimumGroup = (typeof MINIMUM_GROUPS)[number];

const count = z.number().int().min(1).max(500);
export const minimumsSchema = z.object({
  /** Published work days in a month that need the full minimum. Fewer days need proportionally less. */
  fullDays: z.number().int().min(1).max(31),
  /** Never less than this many tasks or reviews, however few the days. */
  floor: z.number().int().min(1).max(100),
  groups: z.object({
    barista: z.object({ tasks: count, reviews: count, violations: count }),
    kitchen: z.object({ tasks: count, reviews: count, violations: count }),
    leader: z.object({ tasks: count, reviews: count, violations: count }),
    area: z.object({ tasks: count, reviews: count, violations: count }),
  }),
});
export type KpiV2Minimums = z.infer<typeof minimumsSchema>;

const standard = { tasks: 10, reviews: 10, violations: 3 };
export const DEFAULT_MINIMUMS: KpiV2Minimums = {
  fullDays: 22,
  floor: 5,
  groups: { barista: standard, kitchen: standard, leader: standard, area: standard },
};

export type EvidenceMinimum = { tasks: number; reviews: number; violations: number };

/** `share`: part of a full month worked, 0-1. The violations minimum does not depend on it. */
export function minimumFor(m: KpiV2Minimums, group: MinimumGroup, share = 1): EvidenceMinimum {
  const g = m.groups[group];
  const scaled = (n: number) => Math.max(Math.min(m.floor, n), Math.ceil(n * Math.min(1, share)));
  return { tasks: scaled(g.tasks), reviews: scaled(g.reviews), violations: g.violations };
}

/** QcAppConfig row. `history` keeps who changed what. */
export const MINIMUMS_KEY = 'kpi_v2_minimums:v1';
const HISTORY = 50;
type Saved = { value: KpiV2Minimums; history: { at: string; by: string; value: KpiV2Minimums }[] };

async function readSaved(prisma: PrismaClient): Promise<Saved | null> {
  const row = await prisma.qcAppConfig.findUnique({ where: { key: MINIMUMS_KEY } });
  if (!row) return null;
  try {
    const saved = JSON.parse(row.value) as Saved;
    return { value: minimumsSchema.parse(saved.value), history: saved.history ?? [] };
  } catch {
    console.error(`[kpi-v2] ${MINIMUMS_KEY} is not valid, using the defaults`);
    return null;
  }
}

export const loadMinimums = async (prisma: PrismaClient): Promise<KpiV2Minimums> =>
  (await readSaved(prisma))?.value ?? DEFAULT_MINIMUMS;

export async function saveMinimums(prisma: PrismaClient, next: KpiV2Minimums, by: string) {
  const before = await readSaved(prisma);
  const history = [...(before?.history ?? []), { at: new Date().toISOString(), by, value: next }].slice(-HISTORY);
  const value = JSON.stringify({ value: next, history } satisfies Saved);
  await prisma.qcAppConfig.upsert({ where: { key: MINIMUMS_KEY }, create: { key: MINIMUMS_KEY, value }, update: { value } });
}
