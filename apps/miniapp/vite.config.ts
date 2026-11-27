import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  base: '/poker/',
  server: {
    port: 5173,
  },
  define: mode === 'production' ? {
    'import.meta.env.VITE_WS_URL': JSON.stringify('wss://tonyler.is-not-a.dev/poker/ws'),
    'import.meta.env.VITE_API_BASE': JSON.stringify('/poker'),
  } : {},
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          // ponytail: separate vendor chunks → browser caches them independently and parses in parallel
          'vendor-react': ['react', 'react-dom'],
          'vendor-motion': ['framer-motion'],
        },
      },
    },
  },
}))
