import { defineConfig } from 'rolldown';

export default defineConfig({
  platform: 'node',
  input: 'src/main.ts',
  external: ['pg', 'bcryptjs', 'jsonwebtoken'],
  output: {
    file: 'dist/main.js',
    format: 'esm',
    sourcemap: true,
  },
  tsconfig: true,
});
