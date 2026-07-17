import type { Metadata, Viewport } from 'next';
import './globals.css';
import { GlobalAppShell } from '@/components/world/GlobalAppShell';

export const metadata: Metadata = {
  title: 'RelayGrid Console',
  description: 'AI-native freight operations — broker, carrier, ops, compliance & admin surfaces.',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#05070d',
  colorScheme: 'dark',
};

/**
 * Root layout. `GlobalAppShell` mounts the single persistent WebGL world behind
 * every route and provides the cursor + motion/device context; it stays mounted
 * across all navigation. Individual routes render as an accessible HTML layer
 * above it.
 */
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <GlobalAppShell>{children}</GlobalAppShell>
      </body>
    </html>
  );
}
