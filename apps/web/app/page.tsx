import { redirect } from 'next/navigation';
import { getSession } from '@/lib/session';
import { firstAccessibleHref } from '@/lib/nav';

/** Root: send the visitor to their first accessible surface, or to login. */
export default async function Home() {
  const session = await getSession();
  if (!session) redirect('/login');
  redirect(firstAccessibleHref(session.roles));
}
