import { api } from './api'
import { useStore, watchJob } from './store'
import { clipStarts, makeAudio, makeClip } from './timeline'
import type { Job, MediaItem } from './types'

export function addMediaToTimeline(m: MediaItem) {
  const { commit, select, playhead, toast } = useStore.getState()
  if (m.kind === 'audio') {
    const a = makeAudio(m, playhead)
    commit((p) => { p.audios.push(a) })
    select({ kind: 'audio', id: a.id })
  } else {
    const c = makeClip(m)
    commit((p) => { p.clips.push(c) })
    select({ kind: 'clip', id: c.id })
  }
  toast(`Added “${m.name}”`, 'success')
}

// ------------------------------------------------------------------ AI video generation (shared by AI Video + AI Assist)

export type Shape = 'landscape' | 'portrait' | 'square'
export type Quality = 'fast' | 'balanced' | 'high'
export const PRESETS: Record<Quality, { label: string; note: string; long: number; short: number; sq: number }> = {
  fast: { label: 'Fast', note: 'Best for 16 GB Macs', long: 512, short: 320, sq: 384 },
  balanced: { label: 'Balanced', note: 'Sharper, slower', long: 704, short: 416, sq: 512 },
  high: { label: 'High', note: 'Needs lots of memory', long: 768, short: 512, sq: 640 },
}

export function shapeForProject(): Shape {
  const a = useStore.getState().project.aspect
  if (a === '9:16' || a === '4:5') return 'portrait'
  if (a === '1:1') return 'square'
  return 'landscape'
}

export type StartFrom = { mode: 'none' } | { mode: 'continue'; clipId?: string } | { mode: 'playhead' } | { mode: 'image'; mediaId: string }

export function referenceFor(start: StartFrom): { mediaId: string; time: number } | null {
  const st = useStore.getState()
  if (start.mode === 'image') return { mediaId: start.mediaId, time: 0 }
  if (start.mode === 'continue') {
    const id = start.clipId || (st.selection?.kind === 'clip' ? st.selection.id : st.project.clips[st.project.clips.length - 1]?.id)
    const c = st.project.clips.find((x) => x.id === id)
    return c ? { mediaId: c.mediaId, time: Math.max(0, c.out - 0.05) } : null
  }
  if (start.mode === 'playhead') {
    const clips = st.project.clips
    const starts = clipStarts(clips)
    for (let i = clips.length - 1; i >= 0; i--) {
      if (st.playhead >= starts[i]) {
        const c = clips[i]
        return { mediaId: c.mediaId, time: Math.min(c.out - 0.05, c.in + (st.playhead - starts[i]) * c.speed) }
      }
    }
  }
  return null
}

export interface GenerateOptions {
  prompt: string
  negative?: string
  title?: string
  shape?: Shape
  quality?: Quality
  seconds?: number
  start?: StartFrom
  enhance?: boolean
  autoAdd?: boolean
  steps?: number
  cfg?: number
  seed?: number
  imageStrength?: number
  onDone?: (j: Job) => void
}

/** Starts an LTX-Video generation job. Resolves with the job as soon as ComfyUI accepted it. */
export async function startGeneration(o: GenerateOptions): Promise<Job> {
  const { toast } = useStore.getState()
  const P = PRESETS[o.quality || 'fast']
  const shape = o.shape || shapeForProject()
  const [w, h] = shape === 'square' ? [P.sq, P.sq] : shape === 'portrait' ? [P.short, P.long] : [P.long, P.short]
  const maxSec = o.quality === 'high' ? 4 : 6
  const seconds = Math.max(1, Math.min(maxSec, o.seconds || 3))
  const frames = Math.round((seconds * 24) / 8) * 8 + 1
  const start = o.start || { mode: 'none' }
  const ref = referenceFor(start)
  if (start.mode !== 'none' && !ref) throw new Error('Pick a start image (or select a clip) first')
  const job = await api.generate({
    prompt: o.prompt,
    negative: o.negative || '',
    title: o.title || o.prompt.slice(0, 30),
    width: w,
    height: h,
    frames,
    fps: 24,
    steps: o.steps || undefined,
    cfg: o.cfg || undefined,
    seed: o.seed,
    reference: ref,
    imageStrength: o.imageStrength ?? 1,
    enhance: o.enhance ?? true,
    quality: o.quality || 'fast',
    shape,
    seconds,
  })
  watchJob(job, (j) => {
    if (j.status === 'done') {
      toast('AI clip ready!', 'success')
      useStore.getState().refreshMedia().then(() => {
        if ((o.autoAdd ?? true) && j.result?.media) addMediaToTimeline(j.result.media)
      })
    } else toast(j.error || 'Generation failed', 'error')
    o.onDone?.(j)
  })
  return job
}
