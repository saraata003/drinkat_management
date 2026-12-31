import { NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireHrKpiReviewer } from '@/lib/session';
import { withApiErrors } from '@/lib/api-route-error';
import { parseTemplateFields } from '@/lib/formTemplate';
import { STATIONS } from '@/lib/kpi-v2-duty';
import { isKpiV2Enabled } from '@/lib/kpi-v2-enabled';

const off = () => Response.json({ error: 'KPI v2 is not switched on' }, { status: 503 });

/** The station each inspection question is about. None: the whole branch. */
export const GET = withApiErrors(async function GET() {
  await requireHrKpiReviewer();
  if (!isKpiV2Enabled()) return off();
  const [forms, rows] = await Promise.all([
    prisma.managementFormTemplate.findMany({
      where: { active: true, category: { notIn: ['marketing', 'cash'] } },
      select: { id: true, title: true, fieldsJson: true },
      orderBy: { title: 'asc' },
    }),
    prisma.kpiV2QuestionStation.findMany({ select: { templateId: true, questionKey: true, stationId: true } }),
  ]);
  const station = new Map(rows.map((r) => [`${r.templateId}:${r.questionKey}`, r.stationId]));
  return Response.json({
    forms: forms
      .map((f) => ({
        id: f.id,
        title: f.title,
        questions: parseTemplateFields(f.fieldsJson).map((q) => ({
          key: q.key,
          label: q.label,
          stationId: station.get(`${f.id}:${q.key}`) ?? null,
        })),
      }))
      .filter((f) => f.questions.length),
  });
});

const schema = z.object({
  templateId: z.string().min(1),
  stations: z.record(z.string().min(1), z.enum(STATIONS).nullable()),
});

/** Replaces the stations of one form. Violations already raised keep the station they were raised with. */
export const PUT = withApiErrors(async function PUT(req: NextRequest) {
  const session = await requireHrKpiReviewer();
  if (!isKpiV2Enabled()) return off();
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: 'templateId and station ids are required' }, { status: 400 });
  const { templateId, stations } = parsed.data;
  const form = await prisma.managementFormTemplate.findUnique({ where: { id: templateId }, select: { fieldsJson: true } });
  if (!form) return Response.json({ error: 'Form not found' }, { status: 404 });
  const known = new Set(parseTemplateFields(form.fieldsJson).map((q) => q.key));
  if (Object.keys(stations).some((key) => !known.has(key))) return Response.json({ error: 'Unknown question' }, { status: 400 });
  const data = Object.entries(stations).flatMap(([questionKey, stationId]) =>
    stationId ? [{ templateId, questionKey, stationId, updatedById: session.user.id }] : []
  );
  await prisma.kpiV2QuestionStation.deleteMany({ where: { templateId } });
  // D1 takes at most 100 parameters a query.
  for (let i = 0; i < data.length; i += 18) await prisma.kpiV2QuestionStation.createMany({ data: data.slice(i, i + 18) });
  return Response.json({ ok: true });
});
