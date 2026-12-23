import type { Session } from 'next-auth';
import type { PrismaClient } from '@prisma/client';

/** Own photo history. Only people whose photo submissions are currently on. */
export async function userCanViewOwnPhotoSubmissions(
  prisma: PrismaClient,
  session: Session | null
): Promise<boolean> {
  if (!session?.user?.id) return false;
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: {
      employee: {
        select: {
          id: true,
          photoCheckSetting: { select: { required: true } },
        },
      },
    },
  });
  return Boolean(user?.employee?.id && user.employee.photoCheckSetting?.required === true);
}
