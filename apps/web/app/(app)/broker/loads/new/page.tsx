import { PageHeader } from '@/components/ui';
import { pageSession, canDo } from '@/lib/guard';
import { Forbidden } from '@/components/Forbidden';
import { NewLoadForm } from '@/components/NewLoadForm';

export default async function NewLoadPage() {
  const session = await pageSession();
  if (!canDo(session, 'loads:create')) return <Forbidden permission="loads:create" />;
  return (
    <div className="stack">
      <PageHeader title="New load" subtitle="Post a load into the tenant, then cover it from its detail page." />
      <NewLoadForm />
    </div>
  );
}
