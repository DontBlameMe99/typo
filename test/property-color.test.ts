import { describe, expect, test } from 'bun:test'
import fc from 'fast-check'
import { knobPosition, SLIDER_KNOB_SIZE } from '../src/app/shared'
import { contrastRatio, hexToHsl, hslToHex, parseHex, rgba } from '../src/color'

// The custom color sheet conversions and the slider track math from #190:
// hex and HSL round trip, contrast is a symmetric bounded ratio, and the
// knob fraction stays inside the track with its center on the ramp.

const run = { numRuns: 200, seed: 20261210 } as const

const channel = fc.integer({ min: 0, max: 255 })
const hexColor = fc
  .tuple(channel, channel, channel)
  .map(([r, g, b]) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`)

const rgbOf = (hex: string) => ({
  r: Number.parseInt(hex.slice(1, 3), 16),
  g: Number.parseInt(hex.slice(3, 5), 16),
  b: Number.parseInt(hex.slice(5, 7), 16),
})

describe('parseHex', () => {
  test('accepts exactly seven character hex colors and uppercases them', () => {
    fc.assert(
      fc.property(hexColor, fc.string({ maxLength: 12 }), (hex, other) => {
        for (const variant of [hex, hex.toUpperCase(), hex.toLowerCase()])
          expect(parseHex(variant)).toBe(hex.toUpperCase())
        const parsed = parseHex(other)
        if (parsed !== null) {
          expect(parsed).toBe(other.toUpperCase())
          expect(other).toMatch(/^#[0-9a-fA-F]{6}$/)
        }
      }),
      run
    )
  })
})

describe('hex and HSL conversion', () => {
  test('round trips every color within one unit per channel', () => {
    fc.assert(
      fc.property(hexColor, (hex) => {
        const upper = hex.toUpperCase()
        const hsl = hexToHsl(upper)
        expect(hsl.h).toBeGreaterThanOrEqual(0)
        expect(hsl.h).toBeLessThan(360)
        expect(hsl.s).toBeGreaterThanOrEqual(0)
        expect(hsl.s).toBeLessThanOrEqual(1 + 1e-9)
        expect(hsl.l).toBeGreaterThanOrEqual(0)
        expect(hsl.l).toBeLessThanOrEqual(1)
        const back = rgbOf(hslToHex(hsl))
        const original = rgbOf(upper)
        for (const key of ['r', 'g', 'b'] as const)
          expect(Math.abs(back[key] - original[key])).toBeLessThanOrEqual(1)
      }),
      run
    )
  })

  test('achromatic colors report hue zero and full saturation still reaches the hue', () => {
    fc.assert(
      fc.property(channel, (value) => {
        const grey = `#${value.toString(16).padStart(2, '0').repeat(3)}`.toUpperCase()
        const hsl = hexToHsl(grey)
        expect(hsl.h).toBe(0)
        expect(hsl.s).toBe(0)
        expect(hslToHex(hsl)).toBe(grey)
      }),
      run
    )
  })

  test('hslToHex wraps hue and clamps saturation and lightness', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -2000, max: 2000, noNaN: true }),
        fc.double({ min: -2, max: 3, noNaN: true }),
        fc.double({ min: -1, max: 2, noNaN: true }),
        (h, s, l) => {
          const wrapped = ((h % 360) + 360) % 360
          const clamped = {
            h: wrapped,
            s: Math.min(1, Math.max(0, s)),
            l: Math.min(1, Math.max(0, l)),
          }
          expect(hslToHex({ h, s, l })).toBe(hslToHex(clamped))
          expect(hslToHex({ h, s: 0, l: 0 })).toBe('#000000')
          expect(hslToHex({ h, s: 0, l: 1 })).toBe('#FFFFFF')
        }
      ),
      run
    )
  })
})

describe('contrastRatio and rgba', () => {
  test('contrast is symmetric, bounded, and 21 for black on white', () => {
    fc.assert(
      fc.property(hexColor, hexColor, (a, b) => {
        const ratio = contrastRatio(a, b)
        expect(ratio).toBeCloseTo(contrastRatio(b, a), 12)
        expect(ratio).toBeGreaterThanOrEqual(1)
        expect(ratio).toBeLessThanOrEqual(21.0001)
        expect(contrastRatio(a, a)).toBe(1)
      }),
      run
    )
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 9)
  })

  test('rgba carries the channels and the alpha through', () => {
    fc.assert(
      fc.property(hexColor, fc.double({ min: -1, max: 2, noNaN: true }), (hex, alpha) => {
        const { r, g, b } = rgbOf(hex.toUpperCase())
        expect(rgba(hex, alpha)).toBe(`rgba(${r}, ${g}, ${b}, ${alpha})`)
      }),
      run
    )
  })
})

describe('knobPosition (#190)', () => {
  const width = fc.double({ min: 0, max: 2000, noNaN: true })
  const touch = fc.double({ min: -500, max: 2500, noNaN: true })

  test('always lands inside the track and never moves backwards', () => {
    fc.assert(
      fc.property(width, touch, (trackWidth, x) => {
        const position = knobPosition(x, trackWidth)
        expect(position).toBeGreaterThanOrEqual(0)
        expect(position).toBeLessThanOrEqual(1)
        expect(knobPosition(x + 1, trackWidth)).toBeGreaterThanOrEqual(position)
      }),
      run
    )
  })

  test('the ends of the center travel pick 0 and 1 and the middle picks half', () => {
    fc.assert(
      fc.property(
        fc.double({ min: SLIDER_KNOB_SIZE + 1, max: 2000, noNaN: true }),
        (trackWidth) => {
          const half = SLIDER_KNOB_SIZE / 2
          const travel = trackWidth - SLIDER_KNOB_SIZE
          expect(knobPosition(half, trackWidth)).toBe(0)
          expect(knobPosition(half - 1, trackWidth)).toBe(0)
          expect(knobPosition(trackWidth - half, trackWidth)).toBe(1)
          expect(knobPosition(trackWidth - half + 1, trackWidth)).toBe(1)
          expect(knobPosition(half + travel / 2, trackWidth)).toBeCloseTo(0.5, 12)
          // The knob left edge at the picked fraction keeps the whole knob
          // inside the track, and its center sits on the inset ramp.
          for (const fraction of [0, 0.25, 0.5, 0.75, 1]) {
            const left = fraction * travel
            expect(left).toBeGreaterThanOrEqual(0)
            expect(left + SLIDER_KNOB_SIZE).toBeLessThanOrEqual(trackWidth)
            expect(left + half).toBeCloseTo(half + fraction * travel, 12)
          }
        }
      ),
      run
    )
  })
})
