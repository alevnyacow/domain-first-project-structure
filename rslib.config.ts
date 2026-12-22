import { defineConfig } from '@rslib/core';

export default defineConfig({
  source: {
    entry: {
      index: './src/index.ts',
      refactor: './src/refactor.ts',
      lint: './src/lint.ts',
      integration: './src/integration.ts',
      init: './src/init.ts',
      react: './src/react.ts',
      svelte: './src/svelte.ts',
      upgrade: './src/upgrade.ts',
      graph: './src/graph.ts',
      'agent-principles': './src/agent-principles.ts',
    },
  },
  lib: [
    {
      format: 'esm',
      syntax: ['node 22'],
      dts: true,
    },
    {
      format: 'cjs',
      syntax: ['node 22'],
    },
  ],
});
