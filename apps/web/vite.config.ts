import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const apiTarget = process.env.P2F_API_TARGET || 'http://127.0.0.1:8765';
const webPort = Number(process.env.P2F_WEB_PORT || 5173);

const LEGACY_MEDIA_PREFIXES = [
  '/unique-images',
  '/skill-icons',
  '/base-images',
  '/crafting-images',
  '/emotion-images',
  '/liquid-emotions',
  '/ascendancy-images',
  '/passive-assets',
];

const proxy: Record<string, { target: string; changeOrigin: boolean }> = {
  '/api/v1': {
    target: apiTarget,
    changeOrigin: true,
  },
  '/pack-assets': {
    target: apiTarget,
    changeOrigin: true,
  },
};

for (const prefix of LEGACY_MEDIA_PREFIXES) {
  proxy[prefix] = {
    target: apiTarget,
    changeOrigin: true,
  };
}

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: webPort,
    strictPort: true,
    proxy,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
