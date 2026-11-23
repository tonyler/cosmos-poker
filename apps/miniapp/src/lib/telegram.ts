// The Telegram shell: full height, no swipe-to-close, safe areas as CSS
// variables, our colours in Telegram's header, and its native back button.
// Every call is a no-op outside Telegram (web, sandbox browser, tests).
import { useEffect, useRef } from 'react'
import { T } from './tokens.js'

type Sdk = typeof import('@telegram-apps/sdk-react')

let sdk: Sdk | null = null

/** True once the app runs inside Telegram with the shell set up. */
export const inTelegram = () => sdk !== null

/** Sets up the shell. Call once, after confirming the app runs in Telegram. */
export async function startTelegram(): Promise<void> {
  const s = await import('@telegram-apps/sdk-react')
  try {
    s.init()
  } catch {
    return // not inside Telegram after all
  }
  sdk = s
  const { miniApp, viewport, swipeBehavior, backButton } = s
  if (miniApp.mountSync.isAvailable()) miniApp.mountSync()
  if (miniApp.setHeaderColor.isAvailable()) miniApp.setHeaderColor(T.base)
  if (miniApp.setBackgroundColor.isAvailable()) miniApp.setBackgroundColor(T.base)
  if (miniApp.setBottomBarColor.isAvailable()) miniApp.setBottomBarColor(T.base)
  // A downward swipe must never close the app mid-hand.
  if (swipeBehavior.mount.isAvailable()) swipeBehavior.mount()
  if (swipeBehavior.disableVertical.isAvailable()) swipeBehavior.disableVertical()
  if (backButton.mount.isAvailable()) backButton.mount()
  if (viewport.mount.isAvailable()) {
    await viewport.mount().catch(() => {})
    if (viewport.expand.isAvailable()) viewport.expand()
    // --tg-viewport-safe-area-inset-* feed --safe-* in index.html.
    if (viewport.bindCssVars.isAvailable() && !viewport.isCssVarsBound()) viewport.bindCssVars()
  }
  if (miniApp.ready.isAvailable()) miniApp.ready()
}

/** Telegram's back button runs `onBack` while mounted. Returns true when it
 * is shown, so the screen can leave out its own. */
export function useBackButton(onBack: (() => void) | undefined): boolean {
  const native = inTelegram() && Boolean(sdk?.backButton.show.isAvailable())
  const latest = useRef(onBack)
  latest.current = onBack
  const wanted = native && Boolean(onBack)
  useEffect(() => {
    if (!wanted || !sdk) return
    const { backButton } = sdk
    backButton.show()
    const off = backButton.onClick(() => latest.current?.())
    return () => { off(); backButton.hide() }
  }, [wanted])
  return wanted
}
