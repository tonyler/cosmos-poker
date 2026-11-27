import { StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import './menu.css'
import { App } from './App.js'

let root: Root | null = null

export function mountPokerApp() {
  const el = document.getElementById('root')
  if (!el) throw new Error('Root element not found')
  document.documentElement.dataset.appActive = '1'
  el.hidden = false
  if (!root) root = createRoot(el)
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}
