import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/**'],
      exclude: ['src/__tests__/**', 'src/index.ts'],
      reporter: ['text', 'lcov'],
    },
    projects: [
      {
        test: {
          name: 'unit',
          include: ['src/__tests__/**/*.test.ts'],
          exclude: ['src/__tests__/engine.test.ts'],
          environment: 'node',
          isolate: false,
          globals: true,
        },
      },
      {
        test: {
          name: 'dom',
          include: ['src/__tests__/**/*.test.tsx', 'src/__tests__/engine.test.ts'],
          exclude: ['src/__tests__/message-view.test.tsx'],
          environment: 'jsdom',
          environmentOptions: { jsdom: { url: 'https://copilot.test/' } },
          isolate: false,
          globals: true,
          setupFiles: './src/__tests__/setup.ts',
        },
      },
      {
        test: {
          name: 'dom-isolated',
          include: ['src/__tests__/message-view.test.tsx'],
          environment: 'jsdom',
          environmentOptions: { jsdom: { url: 'https://copilot.test/' } },
          globals: true,
          setupFiles: './src/__tests__/setup.ts',
        },
      },
    ],
  },
})
