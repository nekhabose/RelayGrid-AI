'use client';

import { motion } from 'framer-motion';
import { usePathname } from 'next/navigation';
import { useMotionPrefs } from './MotionProvider';

/**
 * Per-route entrance for console pages. Re-keying on the pathname replays a
 * short rise-and-deblur as each area loads — paired with the ambient camera
 * gliding to that area's vantage, navigation reads as moving through one world.
 * Kept brief (0.5s) so it never gates interaction, and skipped entirely under
 * reduced-motion. Deep links / back-forward just render the entrance once.
 *
 * (Enter-only by design: reliable exit animations in the App Router require
 * freezing the outgoing server tree, which risks Suspense/data correctness —
 * the camera transition carries the "exit" feel instead.)
 */
export function RouteTransition({ children }: { children: React.ReactNode }): React.JSX.Element {
  const pathname = usePathname();
  const { reduced } = useMotionPrefs();

  if (reduced) return <>{children}</>;

  return (
    <motion.div
      key={pathname}
      className="route-view"
      initial={{ opacity: 0, y: 14, filter: 'blur(6px)' }}
      animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
      transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
    >
      {children}
    </motion.div>
  );
}
