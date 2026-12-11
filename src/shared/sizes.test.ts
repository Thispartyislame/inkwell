import { describe, expect, it } from 'vitest'
import { normalizeSize, ONE_SIZE, sizeGroup, sizeSuggestions, sortSizes } from './sizes'

describe('one size and hat sizes', () => {
  it.each(['OSFA', 'osfa', 'One size', 'one-size', 'OS', 'OSFM', 'One Size Fits Most', 'Adjustable'])('%s → OSFA', (raw) => {
    expect(normalizeSize(raw)).toBe(ONE_SIZE)
  })
  it.each([
    ['7 1/4', '7 1/4'],
    ['7-1/4', '7 1/4'],
    ['71/4', '7 1/4'],
    ['6 7/8', '6 7/8'],
    ['7  3/8', '7 3/8'],
    ['s/m', 'S/M'],
    ['L/XL', 'L/XL'],
    ['S-M', 'S/M']
  ])('%s → %s', (raw, out) => expect(normalizeSize(raw)).toBe(out))
  it('hat sizes price in the base group', () => {
    for (const s of ['OSFA', 'S/M', 'L/XL', 'XL/2XL', '7 1/4', '7 5/8']) expect(sizeGroup(s)).toBe('base')
  })
  it('hats suggest hat sizes first', () => {
    expect(sizeSuggestions(true)[0]).toBe('OSFA')
    expect(sizeSuggestions(false)[0]).toBe('XS')
  })
})

describe('any garment size', () => {
  it('youth, toddler and infant sizes are kept and price as base', () => {
    for (const s of ['YXS', 'YS', 'YM', 'YL', 'YXL', '2T', '3T', '4T', '5T', '6M', '12M', 'NB']) {
      expect(normalizeSize(s.toLowerCase())).toBe(s)
      expect(sizeGroup(s)).toBe('base')
    }
    expect(normalizeSize('Youth M')).toBe('YM')
    expect(normalizeSize('youth large')).toBe('YL')
  })
  it('tall sizes land in their group', () => {
    expect(['LT', 'XLT', '2XLT', '3XLT', '4XLT', '5XLT'].map(sizeGroup)).toEqual(['base', 'base', '2xl', '3xl', '4xl_plus', '4xl_plus'])
    expect(normalizeSize('xxlt')).toBe('2XLT')
    expect(normalizeSize('2xlt')).toBe('2XLT')
  })
  it('6XL and up are 4XL+', () => {
    for (const s of ['4XL', '5XL', '6XL', '7XL', '10XL', '6x']) expect(sizeGroup(s)).toBe('4xl_plus')
    expect(normalizeSize('2 xl')).toBe('2XL')
  })
  it('custom labels are kept (upper-cased, single spaces) and price as base', () => {
    expect(normalizeSize('  ladies  m ')).toBe('LADIES M')
    expect(normalizeSize('Custom A')).toBe('CUSTOM A')
    expect(sizeGroup('LADIES M')).toBe('base')
  })
  it('sorts every kind of size in a sensible order, custom labels last', () => {
    const mixed = ['CUSTOM', '2XLT', '6XL', 'XL', 'YS', '3T', 'S', '12XL', 'OSFA', 'LT', 'M', '2T', 'YXL', '5XL', '7 1/4', 'S/M']
    expect(sortSizes(mixed)).toEqual(['2T', '3T', 'YS', 'YXL', 'OSFA', 'S/M', '7 1/4', 'S', 'M', 'XL', '5XL', '6XL', '12XL', 'LT', '2XLT', 'CUSTOM'])
  })
})

describe('review: spelled-out and long-X sizes keep their upsize group', () => {
  it('"TALL" written out is the tall size', () => {
    expect(normalizeSize('2XL Tall')).toBe('2XLT')
    expect(normalizeSize('XL tall')).toBe('XLT')
    expect(normalizeSize('Large Tall')).toBe('LT')
    expect(normalizeSize('4XL-Tall')).toBe('4XLT')
  })
  it('prices them like their XL count (they used to, before spaces were kept)', () => {
    expect(sizeGroup('4XL Tall')).toBe('4xl_plus')
    expect(sizeGroup('5XL TALL')).toBe('4xl_plus')
    expect(sizeGroup('2XL Tall')).toBe('2xl')
    expect(sizeGroup('3XL tall')).toBe('3xl')
  })
  it('any run of X’s counts', () => {
    expect(normalizeSize('XXXXXXL')).toBe('6XL')
    expect(sizeGroup('XXXXXXL')).toBe('4xl_plus')
    expect(normalizeSize('xxxxlt')).toBe('4XLT')
    expect(sizeGroup('XXXXLT')).toBe('4xl_plus')
    expect(normalizeSize('XXL')).toBe('2XL')
  })
})
