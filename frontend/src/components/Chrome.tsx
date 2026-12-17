import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Download, FolderOpen, Loader2, Plus, Settings2, Trash2, X, CheckCircle2, AlertCircle, Info } from 'lucide-react'
import { useStore, watchJob } from '../store'
import { api } from '../api'
import { mainLength, newProject } from '../timeline'
import type { Job, Settings } from '../types'

function Dot({ ok, label, title }: { ok: boolean | undefined; label: string; title?: string }) {
  return (
    <span className={'status-dot' + (ok ? ' ok' : '')} title={title}>
      <i /> {label}
    </span>
  )
}

export function TopBar() {
  const project = useStore((s) => s.project)
  const status = useStore((s) => s.status)
  const { commit, loadProject, set, toast } = useStore.getState()
  const [menu, setMenu] = useState(false)
  const [projects, setProjects] = useState<Awaited<ReturnType<typeof api.projects>>>([])
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!menu) return
    api.projects().then(setProjects).catch(() => {})
    const close = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenu(false) }
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
  }, [menu])

  const open = async (id: string) => {
    try {
      loadProject(await api.project(id))
      setMenu(false)
    } catch (e: any) {
      toast(e.message, 'error')
    }
  }
  const create = async () => {
    const p = newProject(`Project ${new Date().toLocaleDateString()}`)
    await api.saveProject(p)
    loadProject(p)
    setMenu(false)
  }
  const remove = async (id: string) => {
    if (!confirm('Delete this project? (media files stay in the library)')) return
    await api.deleteProject(id)
    setProjects(await api.projects())
    if (id === project.id) create()
  }

  return (
    <header className="topbar">
      <div className="brand">
        <div className="logo">V</div>
        <span>Velorn</span>
      </div>
      <div className="proj" ref={menuRef}>
        <input className="proj-name" value={project.name} onChange={(e) => commit((p) => { p.name = e.target.value }, false)} />
        <button className="icon-btn" onClick={() => setMenu(!menu)} title="Projects"><ChevronDown size={16} /></button>
        {menu && (
          <div className="menu">
            <button className="menu-item accent" onClick={create}><Plus size={14} /> New project</button>
            <div className="menu-sep" />
            {projects.map((p) => (
              <div key={p.id} className={'menu-item' + (p.id === project.id ? ' on' : '')}>
                <button onClick={() => open(p.id)}>
                  <FolderOpen size={14} /> <span>{p.name}</span> <small>{p.clips} clips · {p.aspect}</small>
                </button>
                <button className="icon-btn" onClick={() => remove(p.id)} title="Delete project"><Trash2 size={13} /></button>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="top-right">
        <Dot ok={status?.ffmpeg} label="FFmpeg" title={status?.ffmpeg ? 'FFmpeg ready' : 'Install FFmpeg: brew install ffmpeg'} />
        <Dot ok={status?.ollama.online} label="Ollama" title={status?.ollama.online ? status.ollama.models.join(', ') : 'Open the Ollama app'} />
        <Dot ok={status?.video?.ready} label={status?.video?.busy ? 'Video AI busy' : 'Video AI'} title={status?.video?.ready ? `${status.video.name} ready` : 'Run Setup AI Models.command'} />
        <button className="icon-btn" title="Settings" onClick={() => set({ showSettings: true })}><Settings2 size={17} /></button>
        <button className="btn primary" onClick={() => set({ showExport: true })}><Download size={15} /> Export</button>
      </div>
    </header>
  )
}

export function ExportDialog() {
  const project = useStore((s) => s.project)
  const status = useStore((s) => s.status)
  const { set, toast } = useStore.getState()
  const [res, setRes] = useState(1080)
  const [quality, setQuality] = useState('high')
  const [fps, setFps] = useState(project.fps || 30)
  const [job, setJob] = useState<Job | null>(null)
  const jobs = useStore((s) => s.jobs)
  const live = job ? jobs.find((j) => j.id === job.id) || job : null
  const len = mainLength(project.clips)

  const start = async () => {
    if (!project.clips.length) return toast('Add clips to the timeline first')
    try {
      const j = await api.export(project, { resolution: res, quality, fps })
      setJob(j)
      watchJob(j, (d) => d.status === 'error' && toast(d.error, 'error'))
    } catch (e: any) {
      toast(e.message, 'error')
    }
  }
  const close = () => set({ showExport: false })
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal">
        <div className="modal-head"><b>Export video</b><button className="icon-btn" onClick={close}><X size={16} /></button></div>
        {!live || live.status === 'error' ? (
          <>
            <div className="field-label">Resolution</div>
            <div className="seg">
              {[720, 1080, 1440, 2160].map((r) => (
                <button key={r} className={res === r ? 'on' : ''} onClick={() => setRes(r)}>{r === 2160 ? '4K' : r === 1440 ? '2K' : r + 'p'}</button>
              ))}
            </div>
            <div className="field-label">Quality</div>
            <div className="seg">
              {[['high', 'High'], ['standard', 'Standard'], ['small', 'Small file']].map(([k, l]) => (
                <button key={k} className={quality === k ? 'on' : ''} onClick={() => setQuality(k)}>{l}</button>
              ))}
            </div>
            <div className="field-label">Frame rate</div>
            <div className="seg">
              {[24, 25, 30, 60].map((f) => (
                <button key={f} className={fps === f ? 'on' : ''} onClick={() => setFps(f)}>{f}</button>
              ))}
            </div>
            <div className="muted small export-sum">
              MP4 (H.264 + AAC) · {project.aspect} · {len.toFixed(1)}s · {project.clips.length} clips, {project.texts.length} texts, {project.audios.length} audio
              {status && !status.drawtext && project.texts.length > 0 && <div className="err">Your FFmpeg has no text support — texts will be skipped. Run: brew reinstall ffmpeg</div>}
            </div>
            {live?.status === 'error' && <div className="err small">{live.error}</div>}
            <button className="btn primary wide big" onClick={start} disabled={!status?.ffmpeg}>
              <Download size={16} /> {status?.ffmpeg ? 'Export' : 'FFmpeg missing — brew install ffmpeg'}
            </button>
          </>
        ) : live.status !== 'done' ? (
          <div className="export-progress">
            <Loader2 size={28} className="spin" />
            <div className="big-pct">{Math.round(live.progress * 100)}%</div>
            <div className="bar"><div style={{ width: `${Math.round(live.progress * 100)}%` }} /></div>
            <div className="muted small">{live.message}</div>
          </div>
        ) : (
          <div className="export-done">
            <video src={live.result.url} controls autoPlay />
            <div className="muted small">{live.result.file} · {live.result.width}×{live.result.height} · {live.result.duration}s</div>
            <div className="row gap">
              <a className="btn primary" href={live.result.url + '?download=1'} download><Download size={15} /> Download</a>
              <button className="btn" onClick={() => api.reveal(live.result.path)}><FolderOpen size={15} /> Show in Finder</button>
              <button className="btn ghost" onClick={() => setJob(null)}>Export again</button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

export function SettingsDialog() {
  const status = useStore((s) => s.status)
  const { set, toast, refreshStatus } = useStore.getState()
  const [s, setS] = useState<Settings | null>(status?.settings || null)
  useEffect(() => { if (!s && status) setS(status.settings) }, [status])
  if (!s) return null
  const models = status?.ollama.models || []
  const save = async () => {
    try {
      await api.saveSettings(s)
      await refreshStatus()
      toast('Settings saved', 'success')
      set({ showSettings: false })
    } catch (e: any) {
      toast(e.message, 'error')
    }
  }
  const field = (k: keyof Settings, label: string, opts?: string[]) => (
    <label className="num-field wide">
      {label}
      {opts ? (
        <select className="input" value={s[k]} onChange={(e) => setS({ ...s, [k]: e.target.value })}>
          {(k === 'ltx_checkpoint' || k === 'text_encoder') && <option value="">Auto-detect</option>}
          {!opts.includes(s[k] || '') && s[k] && <option value={s[k]}>{s[k]} (not found)</option>}
          {opts.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      ) : (
        <input className="input" value={s[k]} onChange={(e) => setS({ ...s, [k]: e.target.value })} />
      )}
    </label>
  )
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && set({ showSettings: false })}>
      <div className="modal">
        <div className="modal-head"><b>Settings</b><button className="icon-btn" onClick={() => set({ showSettings: false })}><X size={16} /></button></div>
        <div className="panel-sub">Ollama {status?.ollama.online ? '· online' : '· offline'}</div>
        {field('ollama_url', 'Ollama address')}
        {field('prompt_model', 'Prompt & edit model', models.length ? models : undefined)}
        {field('vision_model', 'Vision (scene analysis) model', models.length ? models : undefined)}
        <div className="panel-sub">Video model</div>
        <label className="num-field wide">Engine
          <select className="input" value={s.video_engine || 'auto'} onChange={(e) => setS({ ...s, video_engine: e.target.value })}>
            <option value="auto">Auto (Wan 2.2 if installed)</option>
            <option value="wan">Wan 2.2 · FastMetal-5B (accurate)</option>
            <option value="ltx">LTX-Video 2B via ComfyUI (legacy)</option>
          </select>
        </label>
        <div className="panel-sub">Legacy LTX engine (ComfyUI) {status?.comfy.online ? '· online' : '· offline'}</div>
        {field('comfyui_url', 'ComfyUI address')}
        {field('ltx_checkpoint', 'LTX-Video checkpoint', status?.comfy.checkpoints || [])}
        {field('text_encoder', 'Text encoder', status?.comfy.textEncoders || [])}
        <div className="muted small">Projects, media and exports are stored in: {status?.workspace}</div>
        <div className="row gap end">
          <button className="btn ghost" onClick={() => refreshStatus()}>Re-check</button>
          <button className="btn primary" onClick={save}>Save</button>
        </div>
      </div>
    </div>
  )
}

export function Toasts() {
  const toasts = useStore((s) => s.toasts)
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={'toast ' + t.kind}>
          {t.kind === 'success' ? <CheckCircle2 size={15} /> : t.kind === 'error' ? <AlertCircle size={15} /> : <Info size={15} />}
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  )
}
