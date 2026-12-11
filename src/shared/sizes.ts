/** Garment sizes and the cost/price groups they fall into. */

export const SIZE_GROUPS = ['base', '2xl', '3xl', '4xl_plus'] as const
export type SizeGroup = (typeof SIZE_GROUPS)[number]

export const SIZE_GROUP_LABELS: Record<SizeGroup, string> = {
  base: 'S–XL',
  '2xl': '2XL',
  '3xl': '3XL',
  '4xl_plus': '4XL+'
}

/** Adult sizes in display order. */
export const STANDARD_SIZES = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL'] as const
export const YOUTH_SIZES = ['YXS', 'YS', 'YM', 'YL', 'YXL'] as const
export const TODDLER_SIZES = ['2T', '3T', '4T', '5T'] as const
export const INFANT_SIZES = ['NB', '6M', '12M', '18M', '24M'] as const
export const TALL_SIZES = ['LT', 'XLT', '2XLT', '3XLT', '4XLT', '5XLT'] as const
export const BIG_SIZES = ['6XL', '7XL', '8XL', '9XL', '10XL'] as const
/** One size fits all: the canonical label for "One size", "OS", "OSFM"… */
export const ONE_SIZE = 'OSFA'
/** Hat sizes: one size, stretch-fit ranges, then fitted sizes. */
export const HAT_SIZES = [ONE_SIZE, 'XS/S', 'S/M', 'M/L', 'L/XL', 'XL/2XL', '6 3/4', '6 7/8', '7', '7 1/8', '7 1/4', '7 3/8', '7 1/2', '7 5/8', '7 3/4', '7 7/8', '8'] as const

/** Every known size in display order (unknown sizes sort after these). */
const ORDER: string[] = [...INFANT_SIZES, ...TODDLER_SIZES, ...YOUTH_SIZES, ...HAT_SIZES, ...STANDARD_SIZES, ...BIG_SIZES, ...TALL_SIZES]

const ALIASES: Record<string, string> = {
  XXL: '2XL',
  XXXL: '3XL',
  XXXXL: '4XL',
  XXXXXL: '5XL',
  '2X': '2XL',
  '3X': '3XL',
  '4X': '4XL',
  '5X': '5XL',
  '6X': '6XL',
  XXLT: '2XLT',
  XXXLT: '3XLT',
  SM: 'S',
  SMALL: 'S',
  MD: 'M',
  MED: 'M',
  MEDIUM: 'M',
  LG: 'L',
  LARGE: 'L',
  XLARGE: 'XL',
  'X-LARGE': 'XL',
  'X-SMALL': 'XS',
  XSMALL: 'XS',
  // one size
  OS: ONE_SIZE,
  OSFA: ONE_SIZE,
  OSFM: ONE_SIZE,
  ONESIZE: ONE_SIZE,
  ONESIZEFITSALL: ONE_SIZE,
  ONESIZEFITSMOST: ONE_SIZE,
  'ONE-SIZE': ONE_SIZE,
  ADJ: ONE_SIZE,
  ADJUSTABLE: ONE_SIZE,
  // youth spelled out
  YOUTHXS: 'YXS',
  YOUTHS: 'YS',
  YOUTHSM: 'YS',
  YOUTHSMALL: 'YS',
  YOUTHM: 'YM',
  YOUTHMD: 'YM',
  YOUTHMEDIUM: 'YM',
  YOUTHL: 'YL',
  YOUTHLG: 'YL',
  YOUTHLARGE: 'YL',
  YOUTHXL: 'YXL',
  'Y-XS': 'YXS',
  'Y-S': 'YS',
  'Y-M': 'YM',
  'Y-L': 'YL',
  'Y-XL': 'YXL',
  // stretch-fit hats
  SM_MD: 'S/M',
  'S-M': 'S/M',
  'M-L': 'M/L',
  'L-XL': 'L/XL',
  'XS-S': 'XS/S',
  'XL-2XL': 'XL/2XL'
}

/** Sizes written without spaces that are canonical: 2XL, 10XL, 3XLT, 4T, 18M, YXL, S/M… */
const COMPACT = /^(\d{0,2}X{0,5}[SML]T?|\d{1,2}XLT?|XLT|LT|\d{1,2}T|\d{1,2}M|NB|Y\d?X{0,2}[SML]|[A-Z0-9]{1,4}\/[A-Z0-9]{1,4})$/

/**
 * Normalize a size label from a CSV or user input: "xxl" → "2XL", " m " → "M", "One size" →
 * "OSFA", "7-1/4" → "7 1/4", "Youth M" → "YM". Other labels are upper-cased with single spaces.
 */
export function normalizeSize(raw: string): string {
  const spaced = raw.trim().toUpperCase().replace(/\s+/g, ' ')
  const compact = spaced.replace(/ /g, '')
  if (ALIASES[compact]) return ALIASES[compact]
  // any run of X's: "XXXXXXL" → "6XL", "XXXXLT" → "4XLT"
  const xs = /^(X{2,})L(T?)$/.exec(compact)
  if (xs) return `${xs[1].length}XL${xs[2]}`
  // tall spelled out: "2XL Tall", "Large Tall", "4XL-Tall" → 2XLT, LT, 4XLT
  const tall = /^(.+?)[ -]?TALL$/.exec(spaced)
  if (tall) {
    const base = normalizeSize(tall[1])
    if (/^(L|XL|\d{1,2}XL)$/.test(base)) return `${base}T`
  }
  // fitted hat sizes: "7 1/4", "7-1/4", "71/4"
  const fitted = /^([678])[ -]?([1357])\/8$|^([678])[ -]?(1)\/([24])$|^([678])[ -]?(3)\/(4)$/.exec(spaced)
  if (fitted) {
    const [whole, num, den] = fitted[1] ? [fitted[1], fitted[2], '8'] : fitted[3] ? [fitted[3], fitted[4], fitted[5]] : [fitted[6], fitted[7], fitted[8]]
    return `${whole} ${num}/${den}`
  }
  if (COMPACT.test(compact)) return compact
  return spaced
}

/** Which price/cost group a size belongs to. Unknown, youth, toddler, LT/XLT, one-size and hat sizes count as base. */
export function sizeGroup(size: string): SizeGroup {
  const s = normalizeSize(size)
  // Hat ranges ("L/XL", "XL/2XL") and fitted sizes ("7 1/4") are one product at one price.
  if (s.includes('/')) return 'base'
  if (s === '2XL' || s === '2XLT' || s === 'XLT2') return '2xl'
  if (s === '3XL' || s === '3XLT') return '3xl'
  const m = /^(\d+)XLT?$/.exec(s)
  if (m && Number(m[1]) >= 4) return '4xl_plus'
  return 'base'
}

/** Sort sizes in natural garment order; unknown sizes go last in their original order. */
export function sortSizes(sizes: string[]): string[] {
  const rank = (s: string) => {
    const n = normalizeSize(s)
    const i = ORDER.indexOf(n)
    if (i !== -1) return i
    // 11XL and up: after the known big sizes
    const big = /^(\d+)XL$/.exec(n)
    if (big) return ORDER.indexOf('10XL') + Number(big[1]) / 1000
    return ORDER.length
  }
  return sizes.map((s, i) => ({ s, i })).sort((a, b) => rank(a.s) - rank(b.s) || a.i - b.i).map((x) => x.s)
}

/** Sizes to suggest in the size editor: hats get hat sizes first. */
export function sizeSuggestions(hat: boolean): string[] {
  const shirts = [...STANDARD_SIZES, ...BIG_SIZES.slice(0, 1), ...TALL_SIZES, ...YOUTH_SIZES, ...TODDLER_SIZES, ...INFANT_SIZES]
  return hat ? [...HAT_SIZES, ...shirts] : [...shirts, ...HAT_SIZES]
}
