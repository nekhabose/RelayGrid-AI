import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'relaygrid:public';

/**
 * Marks a route (or controller) as unauthenticated, opting out of the global
 * AuthGuard (Workstream G0.2). Used only for health/liveness. Because the guards
 * are global-by-default, a new controller is guarded unless it explicitly
 * declares `@Public()` — a new endpoint cannot accidentally ship unauthenticated.
 */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
