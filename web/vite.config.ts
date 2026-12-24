import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// In development the web app (5173) proxies /api to the API (4000), so the session cookie is same-origin.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { port: 5173, host: true, proxy: { '/api': { target: process.env.API_URL || 'http://localhost:4000', changeOrigin: false, ws: true } } },
  // Served by IIS at https://www.oneinsure.com/onetask/ (sub-application of site v2.oneinsure.com).
  base: '/onetask/',
  build: { sourcemap: false, chunkSizeWarningLimit: 900 },
});
