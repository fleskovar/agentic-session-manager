import { z } from 'zod'

const MILLISECONDS = { s: 1000, m: 60_000, h: 3_600_000 }

/** Milliseconds, from a text such as "30s", "30m" or "1h". */
export const duration = z.string().regex(/^[1-9]\d*[smh]$/, 'use a number and a unit, for example 30s, 30m or 1h')
  .transform((text) => Number(text.slice(0, -1)) * MILLISECONDS[text.at(-1) as keyof typeof MILLISECONDS])
