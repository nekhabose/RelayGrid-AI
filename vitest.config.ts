import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

const root = dirname(fileURLToPath(import.meta.url));
const pkg = (p: string) => resolve(root, p);

// Resolve workspace packages to their TypeScript source so tests run without a
// prior build step. Production runtime resolves to compiled `dist` instead.
export default defineConfig({
  resolve: {
    alias: {
      '@relaygrid/contracts': pkg('packages/contracts/src/index.ts'),
      '@relaygrid/observability': pkg('packages/observability/src/index.ts'),
      '@relaygrid/domain': pkg('packages/domain/src/index.ts'),
      '@relaygrid/events': pkg('packages/events/src/index.ts'),
      '@relaygrid/ai-gateway': pkg('packages/ai-gateway/src/index.ts'),
      '@relaygrid/providers': pkg('packages/providers/src/index.ts'),
      '@relaygrid/db': pkg('packages/db/src/index.ts'),
      '@relaygrid/app-core': pkg('packages/app-core/src/index.ts'),
      '@relaygrid/workflow-client': pkg('packages/workflow-client/src/index.ts'),
    },
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['packages/**/*.test.ts', 'apps/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
  },
});
