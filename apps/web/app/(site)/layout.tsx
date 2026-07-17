import type { Metadata } from 'next';
import './experience.css';

/**
 * Layout for the public, unauthenticated marketing experience. It shares the
 * root <html>/<body> but layers on the cinematic dark theme (via experience.css)
 * and its own metadata. Kept separate from the authenticated console shell.
 */
export const metadata: Metadata = {
  title: 'RelayGrid AI — Freight that moves itself',
  description:
    'An immersive, interactive look at RelayGrid AI: two always-on AI agents connecting brokers and carriers across one living freight network.',
};

export default function SiteLayout({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <>{children}</>;
}
