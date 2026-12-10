import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import packageJson from './package.json'

/** 5 MiB — raised to allow caching the AVIF WASM encoder in the Service Worker */
const WORKBOX_MAX_FILE_SIZE = 5 * 1024 * 1024

/**
 * Meta-tag CSP fallback injected ONLY into production builds so static hosts that ignore
 * netlify.toml (e.g. GitHub Pages) still enforce CSP, without blocking Vite HMR in dev mode.
 * Note: frame-ancestors is omitted from <meta> per W3C CSP spec (enforced via HTTP headers).
 */
const META_CSP_CONTENT = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' blob: data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join('; ')

function productionCspMetaPlugin(): Plugin {
  return {
    name: 'production-csp-meta',
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        if (ctx.server) return html
        return {
          html,
          tags: [
            {
              tag: 'meta',
              attrs: {
                'http-equiv': 'Content-Security-Policy',
                content: META_CSP_CONTENT,
              },
              injectTo: 'head-prepend',
            },
          ],
        }
      },
    },
  }
}

const CROSS_ORIGIN_ISOLATION_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
}

// https://vite.dev/config/
export default defineConfig({
  base: '/',
  define: {
    __APP_VERSION__: JSON.stringify(packageJson.version),
  },
  plugins: [
    react(),
    productionCspMetaPlugin(),
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['favicon.svg', 'pwa-192x192.png', 'pwa-512x512.png', 'theme-init.js'],
      workbox: {
        maximumFileSizeToCacheInBytes: WORKBOX_MAX_FILE_SIZE,
        // Precache core app shell & fonts (~320 KB); cache heavy HEIC/AVIF codecs lazily on first use
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
        globIgnores: ['**/heic2any-*.js', '**/avif_enc*.js'],
        runtimeCaching: [
          {
            urlPattern: /(\.wasm|\/(heic2any|avif_enc)[^/]*\.js)$/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'heavy-codecs-cache',
              expiration: {
                maxEntries: 16,
                maxAgeSeconds: 60 * 60 * 24 * 365,
              },
              cacheableResponse: {
                statuses: [200],
              },
            },
          },
        ],
      },
      manifest: {
        name: 'Image Compressor Pro',
        short_name: 'ImgCompressor',
        description: 'Privacy-First Bulk Image Compression Tool',
        theme_color: '#16181d',
        background_color: '#16181d',
        display: 'standalone',
        icons: [
          {
            src: 'favicon.svg',
            sizes: 'any',
            type: 'image/svg+xml',
          },
          {
            src: 'pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png'
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png'
          }
        ]
      }
    })
  ],
  optimizeDeps: {
    exclude: ['@jsquash/jpeg', '@jsquash/webp', '@jsquash/avif']
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('react') || id.includes('react-dom') || id.includes('scheduler')) {
              return 'vendor-react';
            }
            if (id.includes('lucide-react')) {
              return 'vendor-icons';
            }
            if (id.includes('fflate')) {
              return 'vendor-zip';
            }
          }
        }
      }
    }
  },
  server: {
    headers: CROSS_ORIGIN_ISOLATION_HEADERS,
  },
  preview: {
    headers: CROSS_ORIGIN_ISOLATION_HEADERS,
  },
  worker: {
    format: 'es'
  }
})
