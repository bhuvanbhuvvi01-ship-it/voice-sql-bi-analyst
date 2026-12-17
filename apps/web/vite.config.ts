import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: Number(process.env.WEB_PORT ?? 3700),
    proxy: {
      // Same origin in dev too, so the httpOnly session cookie just works.
      '/api': { target: process.env.API_URL ?? 'http://localhost:4700', changeOrigin: false },
      '/health': { target: process.env.API_URL ?? 'http://localhost:4700', changeOrigin: false },
    },
  },
  build: {
    // recharts + d3 are one cohesive ~140 kB gzipped chunk, cached separately from app code.
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (id.includes('node_modules/recharts') || id.includes('node_modules/d3-') || id.includes('node_modules/victory')) return 'charts';
          if (id.includes('node_modules/react') || id.includes('node_modules/scheduler')) return 'react';
          return undefined;
        },
      },
    },
  },
});
