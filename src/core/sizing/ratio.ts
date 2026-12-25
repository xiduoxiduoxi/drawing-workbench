export const SIZE_PRESETS = [
  { key: '9:16', label: '9:16', rw: 9, rh: 16, base: 80 },
  { key: '16:9', label: '16:9', rw: 16, rh: 9, base: 80 },
  { key: '1:1', label: '1:1', rw: 1, rh: 1, base: 1024 }
]

export const COMMON_RATIOS = [
  [1, 1],
  [9, 16], [16, 9],
  [3, 4], [4, 3],
  [2, 3], [3, 2],
  [4, 5], [5, 4],
  [5, 7], [7, 5],
  [3, 7], [7, 3]
]

export function gcdInt(a: number, b: number) {
  a = Math.abs(Math.round(a)) || 1
  b = Math.abs(Math.round(b)) || 1
  while (b) { const t = a % b; a = b; b = t }
  return a || 1
}

export function sizeToRatio(w: number, h: number) {
  w = Math.max(1, Math.round(+w || 720))
  h = Math.max(1, Math.round(+h || 1280))
  const hit = SIZE_PRESETS.find(p => p.rw * p.base === w && p.rh * p.base === h)
  if (hit) return { rw: hit.rw, rh: hit.rh, rbase: hit.base, w, h }
  const g = gcdInt(w, h)
  return { rw: w / g, rh: h / g, rbase: g, w, h }
}

export function sizeSnapRatio(w0: number, h0: number) {
  w0 = Math.max(1, +w0 || 720)
  h0 = Math.max(1, +h0 || 1280)
  const ratio = w0 / h0
  let rw = 1, rh = 1, bestErr = Infinity
  COMMON_RATIOS.forEach(([a, b]) => {
    const err = Math.abs(Math.log(ratio / (a / b)))
    if (err < bestErr) { bestErr = err; rw = a; rh = b }
  })
  if (bestErr > 0.045) {
    /* 极偏门比例：在 1~21 内找最接近的小整数比，避免出现 56:71 这类难调数字 */
    let fErr = Infinity, fSum = Infinity
    for (let a = 1; a <= 21; a++) {
      for (let b = 1; b <= 21; b++) {
        if (gcdInt(a, b) !== 1) continue
        const err = Math.abs(Math.log(ratio / (a / b)))
        if (err < fErr - 0.005 || (Math.abs(err - fErr) <= 0.005 && (a + b) < fSum)) {
          fErr = err; fSum = a + b; rw = a; rh = b
        }
      }
    }
  }
  const step = 16
  const ideal = Math.sqrt(1048576 / (rw * rh))
  let rbase = Math.max(step, Math.round(ideal / step) * step)
  const maxBase = Math.max(step, Math.floor(2048 / Math.max(rw, rh) / step) * step)
  if (rbase > maxBase) rbase = maxBase
  return { rw, rh, rbase, w: rw * rbase, h: rh * rbase }
}

export function parseAiSize(v: unknown) {
  const m = String(v || '').match(/(\d{2,5})\s*[x×*]\s*(\d{2,5})/i)
  if (!m) return null
  const w = Math.round(+m[1] / 16) * 16, h = Math.round(+m[2] / 16) * 16   /* 16 的倍数，MOSS 的 latent 要求 */
  if (w < 256 || h < 256 || w > 4096 || h > 4096) return null
  return { w, h }
}
