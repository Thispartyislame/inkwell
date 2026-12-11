import { useEffect, useState } from 'react'
import { luminance } from '@shared/colors'
import type { Settings } from '@shared/schemas'

/** Light text/outline accent the app uses in dark mode when the shop's accent is near black. */
export const DARK_MODE_FALLBACK_ACCENT = '#e2e8f0'

/**
 * The accent the app UI uses (buttons, focus rings, checkboxes). New shops default to black for
 * their documents (migration 009); on a dark background black buttons and focus outlines would
 * vanish, so a near-black accent is swapped for a light one in dark mode. Documents always use
 * the shop's own accent.
 */
export function appAccent(accent: string, dark: boolean): { accent: string; fg: string } {
  const a = dark && luminance(accent) < 0.03 ? DARK_MODE_FALLBACK_ACCENT : accent
  return { accent: a, fg: luminance(a) > 0.45 ? '#0f172a' : '#ffffff' }
}

/** Apply light/dark/system theme and the accent color from settings. */
export function useTheme(settings: Pick<Settings, 'theme' | 'accent_color'> | undefined) {
  const theme = settings?.theme ?? 'system'
  const accent = settings?.accent_color ?? '#2563eb'
  const [dark, setDark] = useState(false)
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      const d = theme === 'dark' || (theme === 'system' && mq.matches)
      document.documentElement.classList.toggle('dark', d)
      setDark(d)
    }
    apply()
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [theme])
  useEffect(() => {
    const root = document.documentElement.style
    const a = appAccent(accent, dark)
    root.setProperty('--accent', a.accent)
    root.setProperty('--accent-fg', a.fg)
  }, [accent, dark])
}
