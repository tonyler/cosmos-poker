import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/syne/latin-700.css'
import '@fontsource/syne/latin-800.css'
import '@fontsource/dm-mono/latin-400.css'
import '@fontsource/dm-mono/latin-500.css'
import '@fontsource/plus-jakarta-sans/latin-500.css'
import '@fontsource/plus-jakarta-sans/latin-600.css'
import '@fontsource/plus-jakarta-sans/latin-700.css'
import './menu.css'
import { App } from './App.js'

const el = document.getElementById('root')
if (!el) throw new Error('Root element not found')

createRoot(el).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
