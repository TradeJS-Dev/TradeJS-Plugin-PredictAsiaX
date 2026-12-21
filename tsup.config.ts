import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts', 'src/widget.ts'],
  splitting: false,
  format: ['esm', 'cjs'],
  dts: true,
  clean: true,
  outDir: 'dist',
  target: 'es2022',
  external: ['@tradejs/types'],
});
