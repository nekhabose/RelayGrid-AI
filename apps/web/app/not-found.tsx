import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="login-wrap">
      <div className="card login-card" style={{ textAlign: 'center' }}>
        <h1>Not found</h1>
        <p className="muted">The resource you requested does not exist or is outside your tenant.</p>
        <Link className="btn primary" href="/">
          Back to your home
        </Link>
      </div>
    </div>
  );
}
