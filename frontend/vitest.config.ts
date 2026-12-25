import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: './src/setupTests.ts',
    include: ['src/**/*.{test,spec}.{ts,tsx}', 'src/**/*.a11y.test.tsx'],
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['src/**/*.{test,spec}.{ts,tsx}'],
          exclude: ['src/**/*.a11y.test.tsx']
        }
      },
      {
        extends: true,
        test: {
          name: 'a11y',
          environment: 'jsdom',
          include: ['src/**/*.a11y.test.tsx']
        }
      }
    ]
  }
});