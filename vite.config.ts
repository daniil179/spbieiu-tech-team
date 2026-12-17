import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const frontendFiles = ['src', 'public', 'node_modules', 'index.html']
  .map((path) => fileURLToPath(new URL(path, import.meta.url)));

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    fs: {
      allow: frontendFiles,
      deny: ['.env', '.env.*', '*.{crt,pem,key,p12,pfx,cer,der}', '.npmrc', '.yarnrc.yml', '**/.git/**',
        '**/.[dD][aA][tT][aA]/**', '**/demo-accounts.txt', '**/admin-account.txt', '**/*.sqlite*', '**/*.spbieiu-backup']
    },
    proxy: { '/api': 'http://127.0.0.1:3000' }
  }
});
