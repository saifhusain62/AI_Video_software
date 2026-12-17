import type { Job, MediaItem, Project, Settings, Status } from './types'

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) {
    let msg = res.statusText
    try {
      const j = await res.json()
      msg = j.detail || j.error || msg
    } catch {
      /* ignore */
    }
    throw new Error(typeof msg === 'string' ? msg : JSON.stringify(msg))
  }
  return res.json() as Promise<T>
}

export const api = {
  status: () => req<Status>('GET', '/api/status'),
  saveSettings: (s: Partial<Settings>) => req<Settings>('PUT', '/api/settings', s),
  media: () => req<MediaItem[]>('GET', '/api/media'),
  deleteMedia: (id: string) => req('DELETE', `/api/media/${id}`),
  upload: (file: File, onProgress?: (p: number) => void) =>
    new Promise<MediaItem>((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      const fd = new FormData()
      fd.append('file', file)
      xhr.open('POST', '/api/media/upload')
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total)
      xhr.onload = () => {
        try {
          const data = JSON.parse(xhr.responseText)
          if (xhr.status >= 200 && xhr.status < 300) resolve(data)
          else reject(new Error(data.detail || 'Upload failed'))
        } catch {
          reject(new Error('Upload failed'))
        }
      }
      xhr.onerror = () => reject(new Error('Upload failed'))
      xhr.send(fd)
    }),
  projects: () => req<{ id: string; name: string; updated: number; clips: number; aspect: string }[]>('GET', '/api/projects'),
  project: (id: string) => req<Project>('GET', `/api/projects/${id}`),
  saveProject: (p: Project) => req('PUT', `/api/projects/${p.id}`, p),
  deleteProject: (id: string) => req('DELETE', `/api/projects/${id}`),
  jobs: () => req<Job[]>('GET', '/api/jobs'),
  job: (id: string) => req<Job>('GET', `/api/jobs/${id}`),
  cancelJob: (id: string) => req<{ ok: boolean }>('POST', `/api/jobs/${id}/cancel`),
  export: (project: Project, options: Record<string, unknown>) => req<Job>('POST', '/api/export', { project, options }),
  exports: () => req<{ file: string; url: string; size: number; path: string; created: number }[]>('GET', '/api/exports'),
  reveal: (path?: string) => req('POST', '/api/reveal', { path }),
  enhance: (idea: string, style: string, camera: string) =>
    req<{ prompt: string; negative: string; title: string; model: string }>('POST', '/api/ai/enhance', { idea, style, camera }),
  generate: (params: Record<string, unknown>) => req<Job>('POST', '/api/ai/generate', params),
  analyze: (mediaId: string, frames = 6) => req<Job>('POST', '/api/ai/analyze', { mediaId, frames }),
  command: (text: string, context: unknown, mode = 'auto') =>
    req<{ ops: any[]; reply: string; model: string }>('POST', '/api/ai/command', { text, context, mode }),
  frame: (mediaId: string, time: number) => req<MediaItem>('POST', '/api/frame', { mediaId, time }),
}

export const mediaUrl = (m: MediaItem) => `/files/media/${encodeURIComponent(m.proxy || m.file)}`
export const thumbUrl = (m: MediaItem) => (m.thumb ? `/files/thumbs/${encodeURIComponent(m.thumb)}` : '')
