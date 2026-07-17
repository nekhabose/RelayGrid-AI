'use client';

import { createContext, useContext, type ReactNode } from 'react';
import type { Quality } from '../experience/lib/store';

/** Device + motion preferences, resolved once on the client and shared to every
 *  animated component so nothing re-probes the environment. */
export interface MotionPrefs {
  reduced: boolean;
  quality: Quality;
  touch: boolean;
  webgl: boolean;
  /** False until the client capability probe has run (SSR / first paint). */
  ready: boolean;
}

const DEFAULTS: MotionPrefs = { reduced: false, quality: 'high', touch: false, webgl: true, ready: false };

const MotionContext = createContext<MotionPrefs>(DEFAULTS);

export const useMotionPrefs = (): MotionPrefs => useContext(MotionContext);

export function MotionProvider({ value, children }: { value: MotionPrefs; children: ReactNode }): React.JSX.Element {
  return <MotionContext.Provider value={value}>{children}</MotionContext.Provider>;
}
