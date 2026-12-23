import { readFile } from 'fs/promises';
import path from 'path';
import { getCloudflareContext } from '@opennextjs/cloudflare';
import { getServerSession } from 'next-auth';
import { contentTypeForKey } from '@/lib/upload-storage';
import { getR2UploadsBucket } from '@/lib/r2-env';
import { prisma } from '@/lib/prisma';
import { authOptions } from '@/lib/auth';
import { withApiErrors } from '@/lib/api-route-error';
import { actorCanReadUpload } from '@/lib/upload-access';
import { normalizeUserRole } from '@/lib/permissions';
import { verifyUploadSignatureFromSearch } from '@/lib/upload-signed-url';
import { userHasQcReviewerScope } from '@/lib/qc-reviewer';

const PRIVATE_CACHE = 'private, max-age=86400, immutable';
const NO_STORE = 'private, no-store';

function denyUpload(status: number, message: string): Response {
  return Response.json(
    { error: message },
    { status, headers: { 'Cache-Control': NO_STORE } }
  );
}

function requestedWidth(search: URLSearchParams): number | null {
  const raw = search.get('w');
  if (!raw) return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  const width = Math.round(n);
  if (width < 80 || width > 1600) return null;
  return width;
}

async function resizedResponse(body: ReadableStream, width: number): Promise<Response | null> {
  try {
    const { env } = getCloudflareContext({ async: false });
    const images = (env as CloudflareEnv).IMAGES;
    if (!images) return null;
    const out = await images
      .input(body)
      .transform({ width, fit: 'scale-down' })
      .output({ format: 'image/jpeg', quality: 72 });
    return new Response(out.response().body, {
      headers: {
        'Content-Type': out.contentType() || 'image/jpeg',
        'Cache-Control': PRIVATE_CACHE,
      },
    });
  } catch {
    return null;
  }
}

async function serveObject(key: string, width?: number | null): Promise<Response> {
  try {
    const { env } = getCloudflareContext({ async: false });
    const bucket = getR2UploadsBucket(env as CloudflareEnv);
    if (bucket) {
      const obj = await bucket.get(key);
      if (!obj) return new Response('Not found', { status: 404 });
      if (width && obj.body) {
        const resized = await resizedResponse(obj.body, width);
        if (resized) return resized;
        const again = await bucket.get(key);
        if (!again) return new Response('Not found', { status: 404 });
        const ct =
          again.httpMetadata?.contentType ?? contentTypeForKey(key, 'application/octet-stream');
        return new Response(again.body, {
          headers: {
            'Content-Type': ct,
            'Cache-Control': PRIVATE_CACHE,
          },
        });
      }
      const ct =
        obj.httpMetadata?.contentType ?? contentTypeForKey(key, 'application/octet-stream');
      return new Response(obj.body, {
        headers: {
          'Content-Type': ct,
          'Cache-Control': PRIVATE_CACHE,
        },
      });
    }
  } catch {
    // fall through to local file
  }

  const filePath = path.join(process.cwd(), 'public', 'uploads', key);
  try {
    const buf = await readFile(filePath);
    return new Response(buf, {
      headers: {
        'Content-Type': contentTypeForKey(key, 'application/octet-stream'),
        'Cache-Control': PRIVATE_CACHE,
      },
    });
  } catch {
    return new Response('Not found', { status: 404 });
  }
}

export const GET = withApiErrors(async function GET(
  req: Request,
  context: { params: Promise<{ segments?: string[] }> }
) {
  const { segments } = await context.params;
  const key = segments?.join('/') ?? '';
  if (!key || key.includes('..')) {
    return new Response('Not found', { status: 404 });
  }

  const url = new URL(req.url);
  const width = requestedWidth(url.searchParams);
  if (verifyUploadSignatureFromSearch(key, url.searchParams)) {
    return serveObject(key, width);
  }

  const session = await getServerSession(authOptions);
  if (!session) return denyUpload(401, 'Unauthorized');

  const role = normalizeUserRole(session.user.role);
  if (role === 'owner' || role === 'qc' || (await userHasQcReviewerScope(prisma, session))) {
    return serveObject(key, width);
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    include: { employee: true },
  });
  const allowed = await actorCanReadUpload(prisma, {
    objectKey: key,
    userId: session.user.id,
    role,
    employee: user?.employee ? { id: user.employee.id, branchId: user.employee.branchId } : null,
  });
  if (!allowed) return denyUpload(403, 'Forbidden');

  return serveObject(key, width);
});
