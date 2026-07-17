import { Sidebar } from '@/components/Sidebar';
import { Topbar } from '@/components/Topbar';
import { visibleNav } from '@/lib/nav';
import { pageSession } from '@/lib/guard';
import { RouteTransition } from '@/components/world/RouteTransition';

/**
 * Authenticated app shell (Workstream G3.1). Wraps every console surface with a
 * role-aware sidebar (only the sections the signed-in roles can access) and a
 * topbar showing the actor + tenant. Unauthenticated visitors are redirected to
 * /login by `pageSession` (and by middleware before this even renders).
 */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await pageSession();
  const sections = visibleNav(session.roles);
  return (
    <div className="shell">
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <Sidebar sections={sections} />
      <div className="main">
        <Topbar userId={session.userId} tenantId={session.tenantId} roles={session.roles} />
        <main id="main" className="content">
          <RouteTransition>{children}</RouteTransition>
        </main>
      </div>
    </div>
  );
}
