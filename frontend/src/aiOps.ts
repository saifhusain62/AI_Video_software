import type { AnalysisResult, Project, Selection, VideoClip } from './types'
import { clipLen, clipStarts, mainLength, makeText, splitAt, uid } from './timeline'

/** Small summary of the timeline that the local LLM can reason about */
export function timelineContext(p: Project, sel: Selection, playhead: number) {
  const starts = clipStarts(p.clips)
  return {
    aspect: p.aspect,
    totalSeconds: +mainLength(p.clips).toFixed(2),
    playhead: +playhead.toFixed(2),
    selectedClip: sel?.kind === 'clip' ? p.clips.findIndex((c) => c.id === sel.id) + 1 || null : null,
    clips: p.clips.map((c, i) => ({
      n: i + 1,
      start: +starts[i].toFixed(2),
      seconds: +clipLen(c).toFixed(2),
      speed: c.speed,
      filter: c.filters.preset,
      motion: c.motion,
      transition: c.transition.type,
    })),
    texts: p.texts.map((t) => ({ text: t.text, start: t.start, duration: t.duration })),
  }
}

function targets(p: Project, sel: Selection, spec: unknown): VideoClip[] {
  if (spec === 'all') return p.clips
  if (spec === undefined || spec === null || spec === 'selected') {
    const c = sel?.kind === 'clip' ? p.clips.find((x) => x.id === sel.id) : undefined
    return c ? [c] : p.clips // nothing selected → whole video
  }
  const n = Number(spec)
  if (Number.isFinite(n) && n >= 1 && n <= p.clips.length) return [p.clips[n - 1]]
  return []
}

const num = (v: unknown, d: number) => (Number.isFinite(Number(v)) ? Number(v) : d)
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v))

export function applyOps(p: Project, ops: any[], sel: Selection): number {
  let applied = 0
  for (const op of ops) {
    switch (op.op) {
      case 'split':
        if (splitAt(p, num(op.time, 0))) applied++
        break
      case 'delete': {
        const ts = targets(p, sel, op.clip)
        if (ts.length && ts.length < p.clips.length + 1) {
          p.clips = p.clips.filter((c) => !ts.includes(c))
          applied++
        }
        break
      }
      case 'speed':
        targets(p, sel, op.clip).forEach((c) => (c.speed = clamp(num(op.value, 1), 0.25, 4)))
        applied++
        break
      case 'volume':
        targets(p, sel, op.clip).forEach((c) => { c.volume = clamp(num(op.value, 1), 0, 2); c.muted = false })
        applied++
        break
      case 'mute':
        targets(p, sel, op.clip).forEach((c) => (c.muted = true))
        applied++
        break
      case 'filter':
        targets(p, sel, op.clip).forEach((c) => (c.filters.preset = String(op.preset || 'none')))
        applied++
        break
      case 'adjust':
        targets(p, sel, op.clip).forEach((c) => {
          if (op.brightness !== undefined) c.filters.brightness = clamp(num(op.brightness, 0), -0.5, 0.5)
          if (op.contrast !== undefined) c.filters.contrast = clamp(num(op.contrast, 1), 0.5, 2)
          if (op.saturation !== undefined) c.filters.saturation = clamp(num(op.saturation, 1), 0, 2)
        })
        applied++
        break
      case 'motion':
        targets(p, sel, op.clip).forEach((c) => (c.motion = String(op.type || 'none')))
        applied++
        break
      case 'transition': {
        const list = op.clip === 'all' || op.clip === undefined ? p.clips.slice(1) : targets(p, sel, op.clip)
        list.forEach((c) => (c.transition = { type: String(op.type || 'fade'), duration: clamp(num(op.duration, 0.5), 0.2, 1.5) }))
        applied++
        break
      }
      case 'fade':
        targets(p, sel, op.clip).forEach((c) => {
          if (op.in !== undefined) c.fadeIn = clamp(num(op.in, 0), 0, 3)
          if (op.out !== undefined) c.fadeOut = clamp(num(op.out, 0), 0, 3)
        })
        applied++
        break
      case 'fit':
        targets(p, sel, op.clip).forEach((c) => (c.fit = (['contain', 'cover', 'blur'].includes(op.mode) ? op.mode : 'contain')))
        applied++
        break
      case 'add_text': {
        const y = op.position === 'top' ? 0.15 : op.position === 'center' ? 0.5 : 0.82
        p.texts.push(
          makeText(Math.max(0, num(op.start, 0)), {
            text: String(op.text || 'Text'),
            duration: clamp(num(op.duration, 3), 0.3, 120),
            y,
            style: ['outline', 'box', 'shadow', 'plain'].includes(op.style) ? op.style : 'outline',
            animation: ['none', 'fade', 'slide-up'].includes(op.animation) ? op.animation : 'fade',
            color: /^#[0-9a-f]{6}$/i.test(op.color || '') ? op.color : '#ffffff',
            size: op.position === 'center' ? 0.1 : 0.06,
            font: op.position === 'center' ? 'impact' : 'sans',
          }),
        )
        applied++
        break
      }
      case 'aspect':
        if (['16:9', '9:16', '1:1', '4:5', '4:3', '21:9'].includes(op.value)) {
          p.aspect = op.value
          if (op.value === '9:16' || op.value === '4:5') p.clips.forEach((c) => c.fit === 'contain' && (c.fit = 'blur'))
          applied++
        }
        break
      case 'trim_total': {
        const target = num(op.seconds, 0)
        const total = mainLength(p.clips)
        if (target > 0.5 && total > target) {
          const r = target / total
          p.clips.forEach((c) => (c.out = c.in + Math.max(0.3, (c.out - c.in) * r)))
          applied++
        }
        break
      }
      case 'reverse_order':
        p.clips.reverse()
        p.clips.forEach((c, i) => i === 0 && (c.transition = { type: 'none', duration: 0.5 }))
        applied++
        break
    }
  }
  return applied
}

/** Replace a clip with only its best-scored ranges from an AI analysis */
export function keepBestParts(p: Project, clipId: string, a: AnalysisResult, minScore = 6): number {
  const idx = p.clips.findIndex((c) => c.id === clipId)
  if (idx < 0) return 0
  const c = p.clips[idx]
  const ranges: [number, number][] = []
  for (const f of a.frames) {
    if (f.score < minScore) continue
    const s = Math.max(c.in, f.start)
    const e = Math.min(c.out, f.end)
    if (e - s < 0.2) continue
    const last = ranges[ranges.length - 1]
    if (last && Math.abs(last[1] - s) < 0.05) last[1] = e
    else ranges.push([s, e])
  }
  if (!ranges.length) return 0
  const parts: VideoClip[] = ranges.map(([s, e], i) => ({
    ...c,
    id: i === 0 ? c.id : uid(),
    in: s,
    out: e,
    filters: { ...c.filters },
    transition: i === 0 ? c.transition : { type: 'fade', duration: 0.3 },
  }))
  p.clips.splice(idx, 1, ...parts)
  return parts.length
}
