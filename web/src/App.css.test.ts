import { describe, expect, it } from 'vitest'
import css from './App.css?raw'

// The header chips (theme, display, bands, protocol, source) share selector
// groups for their hover / selected / focus states. #87: when the groups were
// merged, one member lost its qualifier, so every band chip matched the
// "selected" rule and all of them looked pressed. Guard against a chip in a
// state group that doesn't carry that group's state.

const STATE_QUALIFIERS = [":hover", "[aria-pressed='true']", ':focus-visible'] as const

function selectorGroups(source: string): string[][] {
  const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...withoutComments.matchAll(/([^{}]+)\{/g)]
    .map((match) => match[1].trim())
    .filter((selector) => !selector.startsWith('@'))
    .map((selector) => selector.split(',').map((part) => part.trim()))
}

describe('App.css chip state selectors', () => {
  const chipGroups = selectorGroups(css).filter((group) =>
    group.some((selector) => /__chip\b/.test(selector)),
  )

  it.each(STATE_QUALIFIERS)('every chip in a %s group carries the qualifier', (qualifier) => {
    const groups = chipGroups.filter((group) => group.some((s) => s.endsWith(qualifier)))
    expect(groups.length).toBeGreaterThan(0)
    for (const group of groups) {
      const unqualified = group.filter((s) => /__chip\b/.test(s) && !s.endsWith(qualifier))
      expect(unqualified, `group: ${group.join(', ')}`).toEqual([])
    }
  })

  it('covers the band arrangement chip in each state group', () => {
    for (const qualifier of STATE_QUALIFIERS) {
      expect(css).toContain(`.band-arrangement-toggle__chip${qualifier}`)
    }
  })
})

// WCAG 1.4.3: 4.5:1 for text. --text-disabled is left out: disabled controls
// are exempt, so it must not be used for anything else.
describe('App.css text contrast', () => {
  const tokens = (selector: string) => {
    const block = css.split(`\n${selector} {`)[1].split('\n}')[0]
    return Object.fromEntries([...block.matchAll(/--([\w-]+): (#[0-9a-f]{6});/g)].map((m) => [m[1], m[2]]))
  }
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const contrast = (a: string, b: string) => {
    const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y)
    return (high + 0.05) / (low + 0.05)
  }
  const GROUNDS: Record<string, string[]> = {
    text: ['bg', 'surface', 'surface-hover', 'surface-selected', 'surface-deep'],
    'text-muted': ['bg', 'surface', 'surface-hover', 'surface-selected', 'surface-deep'],
    'text-placeholder': ['surface', 'surface-deep'],
    accent: ['bg', 'surface', 'surface-hover', 'surface-selected'],
    'badge-text': ['surface-selected'],
    danger: ['bg', 'surface'],
    'edge-error-warning': ['bg', 'surface', 'surface-selected'],
    'edge-error-critical': ['bg', 'surface', 'surface-selected'],
  }

  it.each([
    ['dark', ':root'],
    ['light', ".app[data-theme='light']"],
  ])('reaches 4.5:1 in the %s theme', (_, selector) => {
    const theme = tokens(selector)
    const failing = Object.entries(GROUNDS).flatMap(([text, grounds]) =>
      grounds
        .filter((ground) => !(contrast(theme[text], theme[ground]) >= 4.5))
        .map((ground) => `${text} on ${ground}`),
    )
    expect(failing).toEqual([])
  })
})
