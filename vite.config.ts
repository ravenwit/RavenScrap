import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig(({ mode }) => {
  const base =
    mode === 'development' ? '/' : process.env.VITE_BASE_PATH || '/RavenScrap/';

  return {
    base,
    plugins: [
      react(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: [
          'icon.svg',
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
        ],
        manifest: {
          id: base,
          name: 'RavenScrap — Tactile Collage & Video Motion Studio',
          short_name: 'RavenScrap',
          description:
            'Local-first, offline-ready torn-paper photo collage and Premiere-style multi-track video motion studio.',
          theme_color: '#1e1e23',
          background_color: '#141417',
          display: 'standalone',
          display_override: ['fullscreen', 'standalone'],
          orientation: 'any',
          start_url: base,
          scope: base,
          icons: [
            {
              src: 'pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any maskable',
            },
            {
              src: 'pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,svg,png,ico,woff2}'],
          cleanupOutdatedCaches: true,
          clientsClaim: true,
          skipWaiting: true,
          navigateFallback: 'index.html',
          runtimeCaching: [
            {
              urlPattern: /\.wasm(?:\?.*)?$/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'ravenscrap-raw-wasm',
                expiration: {
                  maxEntries: 6,
                  maxAgeSeconds: 60 * 60 * 24 * 90,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
      }),
    ],
    optimizeDeps: {
      exclude: ['flashraw'],
    },
    worker: {
      format: 'es',
    },
    resolve: {
      alias: {
        '@core': path.resolve(rootDir, 'src/core'),
        '@plugins': path.resolve(rootDir, 'src/plugins'),
        '@engine': path.resolve(rootDir, 'src/engine'),
        '@ui': path.resolve(rootDir, 'src/ui'),
      },
    },
    server: {
      host: true,
      port: 5173,
    },
    preview: {
      host: true,
      port: 4173,
    },
    test: {
      environment: 'node',
      include: ['src/**/*.test.ts'],
    },
  };
});
