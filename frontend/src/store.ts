import { create } from 'zustand'
import { api } from './api'
import type { AnalysisResult, Job, MediaItem, Project, Selection, Status } from './types'
import { newProject, projectLength } from './timeline'

export type LeftTab = 'media' | 'ai' | 'text' | 'audio' | 'effects' | 'transitions' | 'assist' | 'exports'

interface Toast {
  id: number
  text: string
  kind: 'info' | 'error' | 'success'
}

interface State {
  project: Project
  past: Project[]
  future: Project[]
  media: MediaItem[]
  selection: Selection
  playhead: number
  playing: boolean
  zoom: number
  leftTab: LeftTab
  jobs: Job[]
  status: Status | null
  toasts: Toast[]
  analyses: Record<string, AnalysisResult>
  showExport: boolean
  showSettings: boolean
  loaded: boolean

  commit: (fn: (p: Project) => void, history?: boolean) => void
  checkpoint: () => void
  undo: () => void
  redo: () => void
  loadProject: (p: Project) => void
  setPlayhead: (t: number) => void
  setPlaying: (b: boolean) => void
  select: (s: Selection) => void
  setZoom: (z: number) => void
  setLeftTab: (t: LeftTab) => void
  refreshMedia: () => Promise<void>
  refreshStatus: () => Promise<void>
  trackJob: (job: Job) => void
  toast: (text: string, kind?: Toast['kind']) => void
  set: (partial: Partial<State>) => void
}

const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x))
let toastId = 1

export const useStore = create<State>((set, get) => ({
  project: newProject(),
  past: [],
  future: [],
  media: [],
  selection: null,
  playhead: 0,
  playing: false,
  zoom: 60,
  leftTab: 'media',
  jobs: [],
  status: null,
  toasts: [],
  analyses: {},
  showExport: false,
  showSettings: false,
  loaded: false,

  commit: (fn, history = true) => {
    const cur = get().project
    const next = clone(cur)
    fn(next)
    if (history) {
      set({ project: next, past: [...get().past.slice(-99), cur], future: [] })
    } else {
      set({ project: next })
    }
  },
  checkpoint: () => set({ past: [...get().past.slice(-99), get().project], future: [] }),
  undo: () => {
    const { past, project, future } = get()
    if (!past.length) return
    set({ project: past[past.length - 1], past: past.slice(0, -1), future: [project, ...future].slice(0, 100) })
  },
  redo: () => {
    const { past, project, future } = get()
    if (!future.length) return
    set({ project: future[0], future: future.slice(1), past: [...past, project] })
  },
  loadProject: (p) =>
    set({ project: { ...newProject(), ...p }, past: [], future: [], selection: null, playhead: 0, playing: false }),
  setPlayhead: (t) => set({ playhead: Math.max(0, Math.min(t, Math.max(projectLength(get().project), 0))) }),
  setPlaying: (b) => set({ playing: b }),
  select: (s) => set({ selection: s }),
  setZoom: (z) => set({ zoom: Math.max(8, Math.min(400, z)) }),
  setLeftTab: (t) => set({ leftTab: t }),
  refreshMedia: async () => {
    try {
      set({ media: await api.media() })
    } catch {
      /* server offline */
    }
  },
  refreshStatus: async () => {
    try {
      set({ status: await api.status() })
    } catch {
      set({ status: null })
    }
  },
  trackJob: (job) => {
    set({ jobs: [job, ...get().jobs.filter((j) => j.id !== job.id)] })
  },
  toast: (text, kind = 'info') => {
    const t = { id: toastId++, text, kind }
    set({ toasts: [...get().toasts, t] })
    setTimeout(() => set({ toasts: get().toasts.filter((x) => x.id !== t.id) }), kind === 'error' ? 7000 : 3500)
  },
  set: (partial) => set(partial),
}))

/** poll running jobs every second; resolves callbacks when they finish */
const watchers = new Map<string, (j: Job) => void>()
export function watchJob(job: Job, onDone?: (j: Job) => void) {
  useStore.getState().trackJob(job)
  if (onDone) watchers.set(job.id, onDone)
}

setInterval(async () => {
  const st = useStore.getState()
  const active = st.jobs.filter((j) => j.status === 'queued' || j.status === 'running')
  if (!active.length) return
  for (const j of active) {
    try {
      const nj = await api.job(j.id)
      useStore.getState().trackJob(nj)
      if (nj.status === 'done' || nj.status === 'error') {
        const cb = watchers.get(nj.id)
        watchers.delete(nj.id)
        cb?.(nj)
        if (nj.kind === 'proxy' || nj.kind === 'generate') useStore.getState().refreshMedia()
      }
    } catch {
      /* ignore */
    }
  }
}, 1000)

export const getMedia = (id: string) => useStore.getState().media.find((m) => m.id === id)
