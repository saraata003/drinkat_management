import { getServerSession } from 'next-auth';
import { redirect } from 'next/navigation';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { userCanViewOwnPhotoSubmissions } from '@/lib/photo-my-submissions';
import { PhotoMySubmissionsPanel } from '@/components/photo-check/PhotoMySubmissionsPanel';

export const dynamic = 'force-dynamic';

export default async function MySubmissionsPage() {
  const session = await getServerSession(authOptions);
  if (!session || !(await userCanViewOwnPhotoSubmissions(prisma, session))) redirect('/dashboard');
  return (
    <div className="app-page">
      <PhotoMySubmissionsPanel />
    </div>
  );
}
