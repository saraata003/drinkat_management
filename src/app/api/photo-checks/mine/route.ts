import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireOwnPhotoSubmissionsViewer } from '@/lib/session';
import { withApiErrors } from '@/lib/api-route-error';
import { submissionUploadPaths } from '@/lib/photo-multi';
import { signStoredUploadPath } from '@/lib/upload-signed-url';

const PAGE_SIZE = 20;

function parseCursor(raw: string | null): { submittedAt: Date; id: string } | null {
  const text = String(raw ?? '').trim();
  const cut = text.lastIndexOf('|');
  if (cut <= 0) return null;
  const submittedAt = new Date(text.slice(0, cut));
  const id = text.slice(cut + 1).trim();
  if (!id || Number.isNaN(submittedAt.getTime())) return null;
  return { submittedAt, id };
}

export const GET = withApiErrors(async function GET(req: NextRequest) {
  const session = await requireOwnPhotoSubmissionsViewer();
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { employee: { select: { id: true } } },
  });
  if (!user?.employee) return Response.json({ items: [], nextCursor: null });

  const cursor = parseCursor(new URL(req.url).searchParams.get('cursor'));
  const rows = await prisma.photoCheckSubmission.findMany({
    where: {
      employeeId: user.employee.id,
      ...(cursor
        ? {
            OR: [
              { submittedAt: { lt: cursor.submittedAt } },
              { submittedAt: cursor.submittedAt, id: { lt: cursor.id } },
            ],
          }
        : {}),
    },
    include: {
      type: { select: { titleEn: true, titleAr: true, code: true } },
      task: { select: { slotKey: true, periodKey: true } },
      images: { orderBy: { sortOrder: 'asc' }, select: { uploadPath: true, sortOrder: true } },
    },
    orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
    take: PAGE_SIZE + 1,
  });

  const page = rows.slice(0, PAGE_SIZE);
  const last = page[page.length - 1];
  return Response.json({
    items: page.map((item) => ({
      id: item.id,
      status: item.status,
      submittedAt: item.submittedAt.toISOString(),
      qcReviewedAt: item.qcReviewedAt ? item.qcReviewedAt.toISOString() : null,
      qcNote: item.qcNote,
      type: item.type,
      task: item.task,
      uploadPaths: submissionUploadPaths(item).map(signStoredUploadPath),
    })),
    nextCursor: rows.length > PAGE_SIZE && last ? `${last.submittedAt.toISOString()}|${last.id}` : null,
  });
});
