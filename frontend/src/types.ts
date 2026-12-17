export type MediaKind = 'video' | 'image' | 'audio'

export interface MediaItem {
  id: string
  name: string
  kind: MediaKind
  file: string
  duration: number
  width: number
  height: number
  fps: number
  hasAudio: boolean
  thumb: string | null
  proxy: string | null
  status: 'ready' | 'processing'
  source: string
  created: number
  prompt?: string
  seed?: number
}

export interface ClipFilters {
  preset: string
  brightness: number
  contrast: number
  saturation: number
}

export interface Transition {
  type: string
  duration: number
}

export type Fit = 'contain' | 'cover' | 'blur'

export interface VideoClip {
  id: string
  mediaId: string
  in: number
  out: number
  speed: number
  volume: number
  muted?: boolean
  fit: Fit
  flipH?: boolean
  flipV?: boolean
  motion: string
  filters: ClipFilters
  transition: Transition
  fadeIn: number
  fadeOut: number
}

export interface TextClip {
  id: string
  text: string
  start: number
  duration: number
  x: number
  y: number
  size: number
  color: string
  font: 'sans' | 'impact' | 'serif' | 'mono'
  style: 'outline' | 'box' | 'shadow' | 'plain'
  animation: 'none' | 'fade' | 'slide-up'
  strokeColor?: string
  boxColor?: string
}

export interface AudioClip {
  id: string
  mediaId: string
  start: number
  in: number
  out: number
  volume: number
  muted?: boolean
  fadeIn: number
  fadeOut: number
}

export interface Project {
  id: string
  name: string
  aspect: string
  fps: number
  clips: VideoClip[]
  texts: TextClip[]
  audios: AudioClip[]
  updated?: number
}

export type Selection = { kind: 'clip' | 'text' | 'audio'; id: string } | null

export interface Job {
  id: string
  kind: string
  title: string
  status: 'queued' | 'running' | 'done' | 'error'
  progress: number
  message: string
  result: any
  error: string
  created: number
}

export interface Status {
  ffmpeg: boolean
  drawtext: boolean
  ollama: { online: boolean; models: string[]; error?: string }
  comfy: {
    online: boolean
    checkpoints: string[]
    textEncoders: string[]
    ltxNodes: boolean
    checkpoint?: string
    textEncoder?: string
    ready?: boolean
    installed?: boolean
    starting?: boolean
    gpuProblem?: boolean
    error?: string
  }
  video?: { engine: 'wan' | 'ltx'; name: string; ready: boolean; installed: boolean; busy: boolean }
  settings: Settings
  workspace: string
  platform: string
  memFree?: number | null
}

export interface Settings {
  ollama_url: string
  comfyui_url: string
  prompt_model: string
  vision_model: string
  ltx_checkpoint: string
  text_encoder: string
  video_engine?: string
}

export interface AnalysisResult {
  mediaId: string
  model: string
  summary: string
  mood: string
  title: string
  suggestions: string[]
  frames: { time: number; start: number; end: number; description: string; score: number }[]
}
