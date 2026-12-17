/**
 * "Magic prompt": one prompt box that either EDITS the timeline with the local Ollama model
 * or GENERATES new footage with LTX-Video when there is nothing to edit (or the user asks for it).
 */
import { create } from 'zustand'
import { api } from './api'
import { useStore, watchJob } from './store'
import { applyOps, timelineContext } from './aiOps'
import { Quality, Shape, StartFrom, startGeneration } from './actions'
import { makeClip } from './timeline'
import type { Job, MediaItem } from './types'

export type PromptMode = 'auto' | 'generate' | 'edit'

export interface MagicMsg {
  id: number
  role: 'user' | 'ai'
  text: string
  undo?: boolean
  jobIds?: string[]
  prompts?: string[]
  error?: boolean
}

interface MagicState {
  busy: boolean
  status: string
  progress: number | null
  log: MagicMsg[]
  mode: PromptMode
  quality: Quality
  exact: boolean
}

export const useMagic = create<MagicState>(() => ({
  busy: false,
  status: '',
  progress: null,
  log: [],
  mode: 'auto',
  quality: 'fast',
  exact: false,
}))

let msgId = 1
const push = (m: Omit<MagicMsg, 'id'>): MagicMsg => {
  const msg = { ...m, id: msgId++ }
  useMagic.setState({ log: [...useMagic.getState().log, msg].slice(-60) })
  return msg
}
const patch = (msg: MagicMsg, p: Partial<MagicMsg>) => {
  Object.assign(msg, p)
  useMagic.setState({ log: [...useMagic.getState().log] })
}
const status = (s: string, progress: number | null = null) => useMagic.setState({ status: s, progress })

/** detects "make me a video of …" in English, Bangla and Banglish (used when Ollama is offline) */
export const GEN_RE = /\b(generate|create|render|produce)\b.{0,40}\b(video|clip|footage|scene|shot|animation)\b|\bmake\b.{0,12}\b(a|an|new|another)\b.{0,30}\b(video|clip|footage|animation)\b|\b(video|clip)\s+(of|showing|about)\b|(video|clip|bhidio)\s*(ta|ti)?\s*(banao|banau|banaw|bana|toiri|tairi|generate|create|kor)|ভিডিও|বানাও|বানান|তৈরি/i

function waitForJob(job: Job, label: string): Promise<Job> {
  return new Promise((resolve) => {
    const iv = setInterval(() => {
      const j = useStore.getState().jobs.find((x) => x.id === job.id)
      if (j && (j.status === 'running' || j.status === 'queued')) status(`${label} · ${j.message || 'working…'}`, j.progress)
    }, 700)
    watchJob(job, (j) => {
      clearInterval(iv)
      resolve(j)
    })
  })
}

async function addGeneratedClip(media: MediaItem, afterClipId: string | null): Promise<string> {
  const st = useStore.getState()
  await st.refreshMedia()
  const clip = makeClip(media)
  clip.motion = 'none'
  st.commit((p) => {
    const i = afterClipId ? p.clips.findIndex((c) => c.id === afterClipId) : -1
    if (i >= 0) p.clips.splice(i + 1, 0, clip)
    else p.clips.push(clip)
  })
  st.select({ kind: 'clip', id: clip.id })
  return clip.id
}

/** Run one prompt. Resolves when everything (including any generation) has finished. */
export async function runPrompt(text: string, modeArg?: PromptMode): Promise<void> {
  const q = text.trim()
  if (!q || useMagic.getState().busy) return
  const mode = modeArg || useMagic.getState().mode
  const quality = useMagic.getState().quality
  const st = useStore.getState()
  const empty = st.project.clips.length === 0
  push({ role: 'user', text: q })
  useMagic.setState({ busy: true })
  const reply = push({ role: 'ai', text: '' })

  try {
    // 1) plan with the local model
    let ops: any[] = []
    let answer = ''
    const ollama = !!st.status?.ollama.online
    if (ollama) {
      status(empty && mode !== 'edit' ? 'Planning your video…' : 'Understanding your request…')
      try {
        const r = await api.command(q, timelineContext(st.project, st.selection, st.playhead), mode)
        ops = r.ops
        answer = r.reply
      } catch (e: any) {
        answer = ''
        ops = []
        if (mode === 'edit') throw e
      }
    }
    let gens = ops.filter((o) => o.op === 'generate_video')
    const edits = ops.filter((o) => o.op !== 'generate_video')
    if (!gens.length && mode !== 'edit' && !edits.length && (mode === 'generate' || empty || GEN_RE.test(q))) {
      gens = [{ op: 'generate_video', prompt: q, seconds: 3, shape: 'auto' }]
    }
    if (!ollama && !gens.length) {
      throw new Error('Open the Ollama app so Velorn can understand edit requests.')
    }

    // 2) only edits → apply now
    if (!gens.length) {
      let n = 0
      if (edits.length) st.commit((p) => { n = applyOps(p, edits, st.selection) })
      patch(reply, {
        text: n ? `${answer || 'Done.'} (${n} change${n > 1 ? 's' : ''})` : answer || "I couldn't turn that into an edit — try saying it differently.",
        undo: n > 0,
      })
      return
    }

    // 3) generation needed — check the engine first
    await useStore.getState().refreshStatus()
    const stNow = useStore.getState().status
    const video = stNow?.video
    const comfy = stNow?.comfy
    if (video?.engine === 'ltx') {
      if (comfy?.gpuProblem) {
        throw new Error('Your Mac’s GPU is not available to the AI engine right now (this happens after the Mac runs out of memory). Restart your Mac, open only Velorn, and try again.')
      }
      if (!comfy?.ready && !(comfy && !comfy.online && comfy.installed)) {
        throw new Error('The AI video engine is not installed yet. Run “Setup AI Models.command” once, then close and reopen Velorn.')
      }
    } else if (video && !video.ready) {
      throw new Error('The Wan 2.2 video engine is not installed yet. Double-click “Setup AI Models.command” in the Velorn folder, then reopen Velorn.')
    }

    // a vertical/square request on an empty project sets the canvas
    const firstShape = gens.find((g) => ['portrait', 'square'].includes(g.shape))?.shape
    if (empty && firstShape) st.commit((p) => { p.aspect = firstShape === 'portrait' ? '9:16' : '1:1' })

    const shots = gens.slice(0, 3)
    patch(reply, { text: shots.length > 1 ? `Making ${shots.length} shots for your video…` : 'Making your video…', jobIds: [], prompts: [] })
    let lastClipId: string | null = st.selection?.kind === 'clip' && !empty ? st.selection.id : null
    const newClipIds: string[] = []
    let made = 0

    for (let i = 0; i < shots.length; i++) {
      const g = shots[i]
      const tag = shots.length > 1 ? `Shot ${i + 1}/${shots.length}` : 'Your clip'
      status(useMagic.getState().exact ? `${tag} · using your exact words…` : `${tag} · writing an accurate prompt…`)
      let prompt = String(g.prompt || q)
      let negative = ''
      let title = ''
      if (ollama && !useMagic.getState().exact) {
        try {
          const r = await api.enhance(prompt, g.style || '', g.camera || '')
          prompt = r.prompt
          negative = r.negative
          title = r.title
        } catch {
          /* keep the planner's prompt */
        }
      }
      patch(reply, { prompts: [...(reply.prompts || []), prompt] })

      let start: StartFrom = { mode: 'none' }
      if (i > 0 && g.continue_previous && lastClipId) start = { mode: 'continue', clipId: lastClipId }
      else if (i === 0 && g.start === 'continue' && !empty) start = { mode: 'continue' }
      else if (i === 0 && g.start === 'playhead' && !empty) start = { mode: 'playhead' }
      const shape: Shape | undefined = ['landscape', 'portrait', 'square'].includes(g.shape) ? g.shape : undefined

      status(`${tag} · sending to LTX-Video…`, 0)
      const job = await startGeneration({
        prompt, negative, title: title || q.slice(0, 30), shape, quality,
        seconds: Math.max(2, Math.min(5, Number(g.seconds) || 3)), start, enhance: true, autoAdd: false,
      })
      patch(reply, { jobIds: [...(reply.jobIds || []), job.id] })
      const done = await waitForJob(job, tag)
      if (done.status !== 'done' || !done.result?.media) {
        throw new Error(done.error || 'Generation failed')
      }
      lastClipId = await addGeneratedClip(done.result.media, lastClipId)
      newClipIds.push(lastClipId)
      made++
    }

    // 4) smooth joins between generated shots + any extra edits the user asked for
    const s2 = useStore.getState()
    s2.commit((p) => {
      if (newClipIds.length > 1 && !edits.some((o) => o.op === 'transition')) {
        p.clips.forEach((c) => {
          if (newClipIds.includes(c.id) && c.id !== newClipIds[0]) c.transition = { type: 'fade', duration: 0.4 }
        })
      }
      if (edits.length) applyOps(p, edits, s2.selection)
    })
    patch(reply, {
      text: `${answer ? answer + ' ' : ''}✅ ${made} new clip${made > 1 ? 's' : ''} added to the timeline${edits.length ? ' and your edits applied' : ''}.`,
      undo: true,
    })
    useStore.getState().toast('Your AI video is on the timeline', 'success')
  } catch (e: any) {
    patch(reply, { text: '⚠️ ' + (e?.message || 'Something went wrong'), error: true })
  } finally {
    useMagic.setState({ busy: false, status: '', progress: null })
  }
}
