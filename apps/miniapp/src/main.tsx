import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/syne/latin-800.css'
import '@fontsource/dm-mono/latin-400.css'
import '@fontsource/dm-mono/latin-500.css'
import { App } from './App.js'
import { ErrorBoundary } from './components/ui/ErrorBoundary.js'

const el = document.getElementById('root')
if (!el) throw new Error('Root element not found')

createRoot(el).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
