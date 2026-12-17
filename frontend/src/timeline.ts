import type { AudioClip, ClipFilters, MediaItem, Project, TextClip, VideoClip } from './types'

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4)

export const clipLen = (c: VideoClip) => Math.max(0.05, (c.out - c.in) / Math.max(0.1, c.speed || 1))

export function transitionLen(clips: VideoClip[], i: number): number {
  if (i === 0) return 0
  const t = clips[i].transition
  if (!t || !t.type || t.type === 'none') return 0
  return Math.max(0, Math.min(t.duration || 0.5, clipLen(clips[i - 1]) * 0.45, clipLen(clips[i]) * 0.45))
}

/** start time of every main-track clip (transitions overlap the previous clip) */
export function clipStarts(clips: VideoClip[]): number[] {
  const starts: number[] = []
  let t = 0
  clips.forEach((c, i) => {
    t -= transitionLen(clips, i)
    starts.push(Math.max(0, t))
    t += clipLen(c)
  })
  return starts
}

export function mainLength(clips: VideoClip[]): number {
  if (!clips.length) return 0
  const s = clipStarts(clips)
  return s[s.length - 1] + clipLen(clips[clips.length - 1])
}

export function projectLength(p: Project): number {
  const m = mainLength(p.clips)
  const t = p.texts.reduce((a, x) => Math.max(a, x.start + x.duration), 0)
  const au = p.audios.reduce((a, x) => Math.max(a, x.start + (x.out - x.in)), 0)
  return Math.max(m, t, au)
}

export function clipIndexAt(clips: VideoClip[], t: number): number {
  const starts = clipStarts(clips)
  for (let i = clips.length - 1; i >= 0; i--) {
    if (t >= starts[i] - 1e-6) return t < starts[i] + clipLen(clips[i]) ? i : -1
  }
  return -1
}

export const DEFAULT_FILTERS: ClipFilters = { preset: 'none', brightness: 0, contrast: 1, saturation: 1 }

export function makeClip(m: MediaItem): VideoClip {
  return {
    id: uid(),
    mediaId: m.id,
    in: 0,
    out: m.kind === 'image' ? 3 : Math.max(0.1, m.duration),
    speed: 1,
    volume: 1,
    fit: 'contain',
    motion: m.kind === 'image' ? 'zoom-in' : 'none',
    filters: { ...DEFAULT_FILTERS },
    transition: { type: 'none', duration: 0.5 },
    fadeIn: 0,
    fadeOut: 0,
  }
}

export function makeAudio(m: MediaItem, start: number): AudioClip {
  return { id: uid(), mediaId: m.id, start, in: 0, out: Math.max(0.1, m.duration), volume: 1, fadeIn: 0, fadeOut: 0 }
}

export const TEXT_PRESETS: { name: string; desc: string; t: Partial<TextClip> }[] = [
  { name: 'Title', desc: 'Big & bold', t: { text: 'Your Title', font: 'impact', size: 0.11, y: 0.45, style: 'outline', animation: 'slide-up', color: '#ffffff' } },
  { name: 'Subtitle', desc: 'Boxed lower third', t: { text: 'Subtitle text', font: 'sans', size: 0.05, y: 0.82, style: 'box', animation: 'fade', color: '#ffffff' } },
  { name: 'Caption', desc: 'Social caption', t: { text: 'Caption goes here', font: 'sans', size: 0.06, y: 0.75, style: 'outline', animation: 'none', color: '#ffe14d' } },
  { name: 'Neon', desc: 'Glow look', t: { text: 'NEON', font: 'impact', size: 0.1, y: 0.5, style: 'shadow', animation: 'fade', color: '#22e3d3' } },
  { name: 'Minimal', desc: 'Clean serif', t: { text: 'Minimal', font: 'serif', size: 0.07, y: 0.5, style: 'plain', animation: 'fade', color: '#ffffff' } },
  { name: 'Code', desc: 'Mono label', t: { text: '> hello world', font: 'mono', size: 0.05, y: 0.15, style: 'box', animation: 'slide-up', color: '#a3ff7a' } },
]

export function makeText(start: number, preset: Partial<TextClip> = {}): TextClip {
  return {
    id: uid(),
    text: 'Text',
    start,
    duration: 3,
    x: 0.5,
    y: 0.5,
    size: 0.07,
    color: '#ffffff',
    font: 'sans',
    style: 'outline',
    animation: 'fade',
    ...preset,
  }
}

export const FILTER_PRESETS: { id: string; name: string; css: string }[] = [
  { id: 'none', name: 'Original', css: '' },
  { id: 'vivid', name: 'Vivid', css: 'saturate(1.35) contrast(1.08)' },
  { id: 'cinematic', name: 'Cinematic', css: 'contrast(1.1) saturate(0.9) hue-rotate(-6deg)' },
  { id: 'teal', name: 'Teal & Orange', css: 'saturate(1.15) hue-rotate(-10deg) contrast(1.05)' },
  { id: 'warm', name: 'Warm', css: 'sepia(0.22) saturate(1.2)' },
  { id: 'cool', name: 'Cool', css: 'hue-rotate(12deg) saturate(1.05) brightness(1.02)' },
  { id: 'vintage', name: 'Vintage', css: 'sepia(0.45) contrast(0.9) saturate(0.85)' },
  { id: 'fade', name: 'Faded', css: 'contrast(0.85) brightness(1.04) saturate(0.8)' },
  { id: 'bw', name: 'B & W', css: 'grayscale(1)' },
  { id: 'noir', name: 'Noir', css: 'grayscale(1) contrast(1.35) brightness(0.97)' },
]

export function filterCss(f: ClipFilters | undefined): string {
  if (!f) return ''
  const p = FILTER_PRESETS.find((x) => x.id === f.preset)?.css || ''
  const parts = [p]
  if (Math.abs(f.brightness) > 0.001) parts.push(`brightness(${1 + f.brightness * 1.6})`)
  if (Math.abs(f.contrast - 1) > 0.001) parts.push(`contrast(${f.contrast})`)
  if (Math.abs(f.saturation - 1) > 0.001) parts.push(`saturate(${f.saturation})`)
  return parts.filter(Boolean).join(' ')
}

export const MOTIONS: { id: string; name: string }[] = [
  { id: 'none', name: 'None' },
  { id: 'zoom-in', name: 'Zoom in' },
  { id: 'zoom-out', name: 'Zoom out' },
  { id: 'pan-left', name: 'Pan left' },
  { id: 'pan-right', name: 'Pan right' },
  { id: 'pan-up', name: 'Pan up' },
  { id: 'pan-down', name: 'Pan down' },
]

/** CSS transform matching the FFmpeg zoompan used at export. p = progress 0..1 inside the clip */
export function motionTransform(motion: string, p: number, flipH?: boolean, flipV?: boolean): string {
  p = Math.max(0, Math.min(1, p))
  let z = 1
  let tx = 0
  let ty = 0
  switch (motion) {
    case 'zoom-in': z = 1 + 0.18 * p; break
    case 'zoom-out': z = 1.18 - 0.18 * p; break
    case 'pan-right': z = 1.15; tx = ((z - 1) / 2) * 100 * (1 - 2 * p); break
    case 'pan-left': z = 1.15; tx = -((z - 1) / 2) * 100 * (1 - 2 * p); break
    case 'pan-down': z = 1.15; ty = ((z - 1) / 2) * 100 * (1 - 2 * p); break
    case 'pan-up': z = 1.15; ty = -((z - 1) / 2) * 100 * (1 - 2 * p); break
  }
  return `translate(${tx}%, ${ty}%) scale(${z * (flipH ? -1 : 1)}, ${z * (flipV ? -1 : 1)})`
}

export const TRANSITIONS: { id: string; name: string }[] = [
  { id: 'none', name: 'None' },
  { id: 'fade', name: 'Cross fade' },
  { id: 'dissolve', name: 'Dissolve' },
  { id: 'fadeblack', name: 'Dip to black' },
  { id: 'fadewhite', name: 'Flash white' },
  { id: 'slideleft', name: 'Slide left' },
  { id: 'slideright', name: 'Slide right' },
  { id: 'slideup', name: 'Slide up' },
  { id: 'wipeleft', name: 'Wipe' },
  { id: 'circleopen', name: 'Circle open' },
  { id: 'smoothleft', name: 'Smooth' },
  { id: 'zoomin', name: 'Zoom' },
  { id: 'radial', name: 'Radial' },
  { id: 'pixelize', name: 'Pixelize' },
  { id: 'hblur', name: 'Blur' },
]

export const ASPECTS = ['16:9', '9:16', '1:1', '4:5', '4:3', '21:9']

export function aspectRatio(a: string): number {
  const [w, h] = a.split(':').map(Number)
  return w && h ? w / h : 16 / 9
}

export function fmtTime(t: number, frames = false): string {
  if (!isFinite(t) || t < 0) t = 0
  const m = Math.floor(t / 60)
  const s = Math.floor(t % 60)
  const base = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  if (!frames) return base
  const f = Math.floor((t % 1) * 30)
  return `${base}:${String(f).padStart(2, '0')}`
}

export function newProject(name = 'Untitled project'): Project {
  return { id: uid(), name, aspect: '16:9', fps: 30, clips: [], texts: [], audios: [] }
}

/** split the main-track clip under time t; returns the new right-hand clip id */
export function splitAt(p: Project, t: number): string | null {
  const i = clipIndexAt(p.clips, t)
  if (i < 0) return null
  const c = p.clips[i]
  const start = clipStarts(p.clips)[i]
  const local = c.in + (t - start) * c.speed
  if (local - c.in < 0.05 || c.out - local < 0.05) return null
  const right: VideoClip = { ...c, id: uid(), in: local, filters: { ...c.filters }, transition: { type: 'none', duration: 0.5 }, fadeIn: 0 }
  const left: VideoClip = { ...c, out: local, fadeOut: 0 }
  p.clips.splice(i, 1, left, right)
  return right.id
}
