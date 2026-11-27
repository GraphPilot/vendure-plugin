import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // Vendure requires graphql's CommonJS build; without this alias tests would load the ESM build
    // as a second instance, and schemas built by Vendure fail `isObjectType` checks ("another
    // module or realm"). The published package is CommonJS, so only tests need this.
    alias: [{ find: /^graphql$/, replacement: 'graphql/index.js' }],
  },
  test: {
    include: ['test/**/*.spec.ts', 'e2e/**/*.e2e-spec.ts'],
    environment: 'node',
    // e2e suites boot Vendure on a fixed port
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
  plugins: [
    // SWC is required for decorator metadata, which esbuild does not emit.
    swc.vite({
      jsc: {
        transform: { legacyDecorator: true, decoratorMetadata: true },
        target: 'es2022',
      },
    }),
  ],
});
