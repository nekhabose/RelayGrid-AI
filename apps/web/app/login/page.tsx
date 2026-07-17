import { redirect } from 'next/navigation';
import { LoginForm } from '@/components/LoginForm';
import { loadWebConfig } from '@/lib/config';
import { PERSONAS } from '@/lib/personas';
import { getSession } from '@/lib/session';

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const session = await getSession();
  const { next } = await searchParams;
  if (session) redirect(next || '/');
  const config = loadWebConfig();
  return (
    <div className="login-wrap">
      <div className="card login-card">
        <div className="brand" style={{ padding: '0 0 12px' }}>
          <span className="brand-mark" aria-hidden="true">
            RG
          </span>
          <span>RelayGrid Console</span>
        </div>
        <h1>Sign in</h1>
        <p className="muted">One console for AI-native freight — pick a persona to explore.</p>
        <LoginForm personas={PERSONAS} devEnabled={config.devLoginEnabled} next={next} />
      </div>
    </div>
  );
}
