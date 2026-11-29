import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { execSync } from 'node:child_process';

let commitSha = 'HEAD';
try {
  commitSha = process.env.RENDER_GIT_COMMIT || execSync('git rev-parse --short HEAD').toString().trim();
} catch {
  commitSha = 'local';
}

const buildTime = new Date().toISOString();

export default defineConfig({
  base: './',
  plugins: [react()],
  define: {
    __RUNALIVE_COMMIT_SHA__: JSON.stringify(commitSha),
    __RUNALIVE_BUILD_TIME__: JSON.stringify(buildTime),
  },
  server: {
    port: 5173,
    host: true,
  },
  build: {
    target: 'es2020',
    cssCodeSplit: true,
    sourcemap: false,
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        manualChunks: (id) => {
          if (id.includes('node_modules')) {
            if (id.includes('leaflet')) {
              return 'vendor-leaflet';
            }
            if (id.includes('react') || id.includes('react-dom')) {
              return 'vendor-react';
            }
            if (id.includes('lucide-react')) {
              return 'vendor-icons';
            }
            if (id.includes('socket.io-client')) {
              return 'vendor-socket';
            }
            if (id.includes('zustand')) {
              return 'vendor-state';
            }
            return 'vendor-other';
          }
        },
      },
    },
  },
});
