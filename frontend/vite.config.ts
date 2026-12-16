import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  build: {
    // Modern evergreen browsers support modulepreload natively; skip the
    // polyfill bytes on every page load.
    modulePreload: { polyfill: false },
  },
  server: {
    proxy: {
      // Dev proxy for all API traffic. The SaaS API's dev default port is 3457
      // (engine/packages/saas-api/src/index.ts). VITE_API_URL is the API base
      // INCLUDING /api; the proxy target is its origin, so strip the suffix.
      '/api': {
        target: (process.env.VITE_API_URL || 'http://localhost:3457').replace(/\/api\/?$/, ''),
        changeOrigin: true,
        secure: false,
      },
    },
  },
})
