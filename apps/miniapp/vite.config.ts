import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

const KIT_SCRIPT_RE = /<script\s+type="module"\s+src="assets\/[^"]+"><\/script>\s*/g

/** Keeps plain-file kit <script type="module" src="assets/..."> tags out of Rollup bundling
 *  so they load directly from public/assets -> dist/assets untouched. */
function kitScriptsPlugins(): Plugin[] {
  let saved: string[] = []
  return [
    {
      name: 'strip-kit-scripts',
      transformIndexHtml: {
        order: 'pre',
        handler(html) {
          saved = []
          return html.replace(KIT_SCRIPT_RE, (m) => {
            saved.push(m.trim())
            return ''
          })
        },
      },
    },
    {
      name: 'restore-kit-scripts',
      transformIndexHtml: {
        order: 'post',
        handler(html) {
          if (!saved.length) return html
          return html.replace('</body>', `${saved.join('\n')}\n</body>`)
        },
      },
    },
  ]
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), ...kitScriptsPlugins()],
  base: './',
  server: {
    port: 5173,
  },
  define: mode === 'production' ? {
    'import.meta.env.VITE_WS_URL': JSON.stringify('wss://tonyler.is-not-a.dev/poker/ws'),
    'import.meta.env.VITE_API_BASE': JSON.stringify('/poker'),
  } : {},
  build: {
    assetsDir: 'app',
    modulePreload: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('preload-helper')) return 'preload'
          if (id.includes('node_modules/three') || id.includes('node_modules/@react-three')) return 'vendor-three'
          if (id.includes('node_modules/framer-motion')) return 'vendor-motion'
          if (id.includes('node_modules/react-dom') || id.includes('node_modules/react/') || id.includes('node_modules/scheduler')) return 'vendor-react'
        },
      },
    },
  },
}))
