import { expect, test } from 'bun:test'
import { knobPosition, SLIDER_KNOB_SIZE } from '../src/app/shared'
import { contrastRatio, hexToHsl, hslToHex, parseHex, rgba } from '../src/color'

test('parseHex accepts only seven character hex and uppercases it', () => {
  expect(parseHex('#cba6f7')).toBe('#CBA6F7')
  expect(parseHex('#CBA6F7')).toBe('#CBA6F7')
  for (const invalid of ['CBA6F7', '#CBA6F', '#GGGGGG', '']) expect(parseHex(invalid)).toBeNull()
})

test('hex and HSL round trip, including achromatic colors', () => {
  for (const hex of ['#FF0000', '#00FF00', '#0000FF', '#000000', '#FFFFFF', '#808080'])
    expect(hslToHex(hexToHsl(hex))).toBe(hex)
  expect(hexToHsl('#808080')).toEqual({ h: 0, s: 0, l: expect.closeTo(128 / 255) })
})

test('hslToHex wraps hue and clamps saturation and lightness', () => {
  expect(hslToHex({ h: 370, s: 1, l: 0.5 })).toBe(hslToHex({ h: 10, s: 1, l: 0.5 }))
  expect(hslToHex({ h: 0, s: 2, l: 0.5 })).toBe('#FF0000')
  expect(hslToHex({ h: 120, s: 0.5, l: -1 })).toBe('#000000')
  expect(hslToHex({ h: 120, s: 0.5, l: 2 })).toBe('#FFFFFF')
})

test('contrast is symmetric and 21 for black on white', () => {
  expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 9)
  expect(contrastRatio('#CBA6F7', '#11111B')).toBeCloseTo(contrastRatio('#11111B', '#CBA6F7'), 12)
  expect(contrastRatio('#CBA6F7', '#CBA6F7')).toBe(1)
})

test('rgba carries the channels and the alpha through', () => {
  expect(rgba('#CBA6F7', 0.5)).toBe('rgba(203, 166, 247, 0.5)')
})

test('knobPosition picks 0, half, and 1 along the center travel and clamps outside', () => {
  const half = SLIDER_KNOB_SIZE / 2
  expect(knobPosition(0, 200)).toBe(0)
  expect(knobPosition(half, 200)).toBe(0)
  expect(knobPosition(100, 200)).toBe(0.5)
  expect(knobPosition(200 - half, 200)).toBe(1)
  expect(knobPosition(999, 200)).toBe(1)
})
