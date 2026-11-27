function getSavedSession(): string | null {
  try {
    return localStorage.getItem('atom-poker:session')
  } catch {
    return null
  }
}

const IS_DEV = import.meta.env.DEV
const HAS_LANDING = Boolean(document.querySelector('[data-landing]'))
const WANT_APP = Boolean(getSavedSession()) || !HAS_LANDING || (IS_DEV && new URLSearchParams(window.location.search).has('app'))

async function openApp() {
  const { mountPokerApp } = await import('./app-entry.js')
  mountPokerApp()
}

if (WANT_APP) {
  void openApp()
} else {
  let connecting = false
  const buttons = document.querySelectorAll<HTMLElement>('[data-connect-keplr]')
  const setLabel = (label: string | null) => {
    for (const btn of buttons) {
      const textNode = btn.querySelector<HTMLElement>('[data-cta-label]')
      if (!textNode) continue
      if (!textNode.dataset.defaultLabel) textNode.dataset.defaultLabel = textNode.textContent ?? 'Join a table'
      textNode.textContent = label ?? textNode.dataset.defaultLabel
    }
  }

  for (const btn of buttons) {
    btn.addEventListener('click', (event) => {
      const w = window as unknown as { keplr?: unknown }
      if (!w.keplr) {
        event.preventDefault()
        window.open('https://www.keplr.app/get', '_blank', 'noopener')
        return
      }
      event.preventDefault()
      if (connecting) return
      connecting = true
      setLabel('Connecting Keplr…')
      void (async () => {
        try {
          const [{ api }, { signInWithKeplr }] = await Promise.all([
            import('./lib/api.js'),
            import('./lib/keplr.js'),
          ])
          await signInWithKeplr(await api.config())
          await openApp()
        } catch {
          setLabel(null)
        } finally {
          connecting = false
        }
      })()
    })
  }
}
