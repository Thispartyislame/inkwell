import { describe, expect, it } from 'vitest'
import { appAccent, DARK_MODE_FALLBACK_ACCENT } from './theme'

describe('app accent (review: black default from migration 009)', () => {
  it('keeps the shop accent in light mode, with readable text', () => {
    expect(appAccent('#000000', false)).toEqual({ accent: '#000000', fg: '#ffffff' })
    expect(appAccent('#2563eb', false)).toEqual({ accent: '#2563eb', fg: '#ffffff' })
    expect(appAccent('#facc15', false)).toEqual({ accent: '#facc15', fg: '#0f172a' })
  })
  it('swaps a near-black accent for a light one in dark mode so buttons and focus rings show', () => {
    expect(appAccent('#000000', true)).toEqual({ accent: DARK_MODE_FALLBACK_ACCENT, fg: '#0f172a' })
    expect(appAccent('#0a0a0a', true).accent).toBe(DARK_MODE_FALLBACK_ACCENT)
  })
  it('leaves other accents alone in dark mode', () => {
    expect(appAccent('#2563eb', true)).toEqual({ accent: '#2563eb', fg: '#ffffff' })
  })
})
