import { useEffect, useRef, useState } from 'react'
import {
  AudioLines, Blend, Download, FolderOpen, Image as ImageIcon, Loader2, Music, Plus, Sparkles, Trash2, Type, Upload,
  Wand2, Clapperboard, FileVideo,
} from 'lucide-react'
import { getMedia, LeftTab, useStore } from '../store'
import { api, mediaUrl, thumbUrl } from '../api'
import {
  FILTER_PRESETS, MOTIONS, TEXT_PRESETS, TRANSITIONS, fmtTime, makeAudio, makeClip, makeText,
} from '../timeline'
import type { MediaItem } from '../types'
import { AIVideoPanel, AssistPanel } from './AIPanels'
import { addMediaToTimeline } from '../actions'

const RAIL: { id: LeftTab; label: string; icon: React.ReactNode }[] = [
  { id: 'media', label: 'Media', icon: <FolderOpen size={19} /> },
  { id: 'ai', label: 'AI Video', icon: <Sparkles size={19} /> },
  { id: 'text', label: 'Text', icon: <Type size={19} /> },
  { id: 'audio', label: 'Audio', icon: <Music size={19} /> },
  { id: 'effects', label: 'Effects', icon: <Wand2 size={19} /> },
  { id: 'transitions', label: 'Transitions', icon: <Blend size={19} /> },
  { id: 'assist', label: 'AI Assist', icon: <Clapperboard size={19} /> },
  { id: 'exports', label: 'Exports', icon: <FileVideo size={19} /> },
]

function useUploader() {
  const [uploads, setUploads] = useState<{ name: string; p: number }[]>([])
  const { refreshMedia, toast } = useStore.getState()
  const upload = async (files: FileList | File[]) => {
    const list = Array.from(files)
    for (const f of list) {
      setUploads((u) => [...u, { name: f.name, p: 0 }])
      try {
        await api.upload(f, (p) => setUploads((u) => u.map((x) => (x.name === f.name ? { ...x, p } : x))))
        await refreshMedia()
      } catch (e: any) {
        toast(`${f.name}: ${e.message}`, 'error')
      } finally {
        setUploads((u) => u.filter((x) => x.name !== f.name))
      }
    }
  }
  return { uploads, upload }
}

function MediaCard({ m }: { m: MediaItem }) {
  const { refreshMedia, toast, project } = useStore.getState()
  const used = project.clips.some((c) => c.mediaId === m.id) || project.audios.some((a) => a.mediaId === m.id)
  const [hover, setHover] = useState(false)
  const remove = async (e: React.MouseEvent) => {
    e.stopPropagation()
    if (used) return toast('This media is used on the timeline. Remove it from the timeline first.')
    if (!confirm(`Delete “${m.name}” from the library?`)) return
    await api.deleteMedia(m.id)
    refreshMedia()
  }
  return (
    <div
      className={'media-card' + (m.status === 'processing' ? ' busy' : '')}
      draggable={m.status !== 'processing'}
      onDragStart={(e) => {
        e.dataTransfer.setData('application/velorn-media', m.id)
        e.dataTransfer.effectAllowed = 'copy'
      }}
      onDoubleClick={() => addMediaToTimeline(m)}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      title={m.prompt ? `AI prompt: ${m.prompt}` : m.name}
    >
      <div className="media-thumb">
        {m.kind === 'audio' ? (
          <div className="audio-thumb"><AudioLines size={28} /></div>
        ) : hover && m.kind === 'video' && m.status === 'ready' ? (
          <video src={mediaUrl(m)} autoPlay muted loop playsInline />
        ) : m.thumb ? (
          <img src={thumbUrl(m)} alt="" loading="lazy" />
        ) : (
          <div className="audio-thumb"><ImageIcon size={24} /></div>
        )}
        {m.kind !== 'image' && <span className="media-dur">{fmtTime(m.duration)}</span>}
        {m.source === 'ai' && <span className="media-ai">AI</span>}
        {m.status === 'processing' && <span className="media-busy"><Loader2 size={16} className="spin" /> preparing</span>}
        <button className="media-add" title="Add to timeline" onClick={(e) => { e.stopPropagation(); addMediaToTimeline(m) }}><Plus size={16} /></button>
        <button className="media-del" title="Delete" onClick={remove}><Trash2 size={13} /></button>
      </div>
      <div className="media-name">{m.name}</div>
    </div>
  )
}

function MediaPanel() {
  const media = useStore((s) => s.media)
  const [filter, setFilter] = useState<'all' | 'video' | 'image' | 'audio' | 'ai'>('all')
  const [over, setOver] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const { uploads, upload } = useUploader()
  const items = media
    .filter((m) => (filter === 'all' ? true : filter === 'ai' ? m.source === 'ai' : m.kind === filter))
    .sort((a, b) => b.created - a.created)
  return (
    <div
      className={'panel-body' + (over ? ' drop-over' : '')}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true) } }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); setOver(false); upload(e.dataTransfer.files) } }}
    >
      <button className="import-btn" onClick={() => input.current?.click()}>
        <Upload size={18} /> Import media
        <span>Video, photos or music — or drop files here</span>
      </button>
      <input ref={input} type="file" multiple hidden accept="video/*,image/*,audio/*,.mov,.mkv,.heic" onChange={(e) => e.target.files && upload(e.target.files)} />
      {uploads.map((u) => (
        <div key={u.name} className="upload-row">
          <Loader2 size={14} className="spin" /> <span>{u.name}</span>
          <div className="bar"><div style={{ width: `${Math.round(u.p * 100)}%` }} /></div>
        </div>
      ))}
      <div className="pill-row">
        {(['all', 'video', 'image', 'audio', 'ai'] as const).map((f) => (
          <button key={f} className={'pill' + (filter === f ? ' on' : '')} onClick={() => setFilter(f)}>
            {f === 'all' ? 'All' : f === 'ai' ? 'AI clips' : f[0].toUpperCase() + f.slice(1) + (f === 'image' ? 's' : '')}
          </button>
        ))}
      </div>
      {!items.length ? (
        <div className="empty-note">No media yet. Import files or create a clip in <b>AI Video</b>.</div>
      ) : (
        <div className="media-grid">{items.map((m) => <MediaCard key={m.id} m={m} />)}</div>
      )}
      <div className="muted small center">Double-click or drag a card onto the timeline</div>
    </div>
  )
}

function TextPanel() {
  const { commit, select, playhead } = useStore.getState()
  const add = (preset: (typeof TEXT_PRESETS)[number]['t']) => {
    const t = makeText(playhead, preset)
    commit((p) => { p.texts.push(t) })
    select({ kind: 'text', id: t.id })
  }
  return (
    <div className="panel-body">
      <button className="import-btn" onClick={() => add({ text: 'Add text', animation: 'fade' })}>
        <Type size={18} /> Add text
        <span>Placed at the playhead for 3 seconds</span>
      </button>
      <div className="panel-sub">Templates</div>
      <div className="text-grid">
        {TEXT_PRESETS.map((p) => (
          <button key={p.name} className="text-card" onClick={() => add(p.t)}>
            <span
              className="text-sample"
              style={{
                fontFamily: p.t.font === 'impact' ? 'Impact, sans-serif' : p.t.font === 'serif' ? 'Georgia, serif' : p.t.font === 'mono' ? 'Courier New, monospace' : 'Arial, sans-serif',
                color: p.t.color,
                WebkitTextStroke: p.t.style === 'outline' ? '3px #000' : undefined,
                paintOrder: 'stroke fill',
                background: p.t.style === 'box' ? 'rgba(0,0,0,.6)' : undefined,
                textShadow: p.t.style === 'shadow' ? `0 0 10px ${p.t.color}` : undefined,
                padding: p.t.style === 'box' ? '2px 6px' : undefined,
                fontWeight: p.t.font === 'sans' ? 700 : 400,
              } as React.CSSProperties}
            >
              {p.name}
            </span>
            <small>{p.desc}</small>
          </button>
        ))}
      </div>
    </div>
  )
}

function AudioPanel() {
  const media = useStore((s) => s.media)
  const input = useRef<HTMLInputElement>(null)
  const { uploads, upload } = useUploader()
  const audios = media.filter((m) => m.kind === 'audio')
  const videosWithSound = media.filter((m) => m.kind === 'video' && m.hasAudio)
  const { commit, select, playhead, toast } = useStore.getState()
  const [playingId, setPlayingId] = useState<string | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  useEffect(() => () => audioRef.current?.pause(), [])
  const preview = (m: MediaItem) => {
    if (playingId === m.id) {
      audioRef.current?.pause()
      setPlayingId(null)
      return
    }
    audioRef.current?.pause()
    audioRef.current = new Audio(mediaUrl(m))
    audioRef.current.play()
    audioRef.current.onended = () => setPlayingId(null)
    setPlayingId(m.id)
  }
  return (
    <div className="panel-body">
      <button className="import-btn" onClick={() => input.current?.click()}>
        <Music size={18} /> Import music or voice-over
        <span>MP3, WAV, M4A…</span>
      </button>
      <input ref={input} type="file" multiple hidden accept="audio/*" onChange={(e) => e.target.files && upload(e.target.files)} />
      {uploads.map((u) => (
        <div key={u.name} className="upload-row"><Loader2 size={14} className="spin" /> <span>{u.name}</span></div>
      ))}
      {!audios.length && <div className="empty-note">No audio yet.</div>}
      {audios.map((m) => (
        <div key={m.id} className="audio-row" draggable onDragStart={(e) => e.dataTransfer.setData('application/velorn-media', m.id)}>
          <button className="icon-btn" onClick={() => preview(m)} title="Preview">{playingId === m.id ? '■' : '▶'}</button>
          <div className="audio-info"><b>{m.name}</b><span>{fmtTime(m.duration)}</span></div>
          <button className="icon-btn" title="Add at playhead" onClick={() => addMediaToTimeline(m)}><Plus size={16} /></button>
        </div>
      ))}
      {videosWithSound.length > 0 && (
        <>
          <div className="panel-sub">Use a video's sound as music</div>
          {videosWithSound.slice(0, 8).map((m) => (
            <div key={m.id} className="audio-row">
              <div className="audio-info"><b>{m.name}</b><span>{fmtTime(m.duration)}</span></div>
              <button className="icon-btn" title="Add its audio to the audio track" onClick={() => {
                const a = makeAudio(m, playhead)
                commit((p) => { p.audios.push(a) })
                select({ kind: 'audio', id: a.id })
                toast('Audio added — mute the video clip if you only want the music', 'success')
              }}><Plus size={16} /></button>
            </div>
          ))}
        </>
      )}
    </div>
  )
}

function useSelectedClip() {
  const selection = useStore((s) => s.selection)
  const project = useStore((s) => s.project)
  return selection?.kind === 'clip' ? project.clips.find((c) => c.id === selection.id) : undefined
}

function EffectsPanel() {
  const clip = useSelectedClip()
  const { commit, toast } = useStore.getState()
  const m = clip ? getMedia(clip.mediaId) : undefined
  const apply = (fn: (c: any) => void, all = false) => {
    if (!clip && !all) return toast('Select a clip on the timeline first')
    commit((p) => p.clips.forEach((c) => (all || c.id === clip!.id) && fn(c)))
  }
  const [lastFilter, setLastFilter] = useState('vivid')
  return (
    <div className="panel-body">
      <div className="panel-sub">Filters {clip ? '' : <span className="muted">— select a clip</span>}</div>
      <div className="filter-grid">
        {FILTER_PRESETS.map((f) => (
          <button key={f.id} className={'filter-card' + (clip?.filters.preset === f.id ? ' on' : '')} onClick={() => { setLastFilter(f.id); apply((c) => (c.filters.preset = f.id)) }}>
            <div className="filter-thumb" style={{ backgroundImage: m?.thumb ? `url("${thumbUrl(m)}")` : undefined, filter: f.css }} />
            <span>{f.name}</span>
          </button>
        ))}
      </div>
      <button className="btn ghost wide" onClick={() => apply((c) => (c.filters.preset = clip?.filters.preset || lastFilter), true)}>Apply this filter to all clips</button>
      <div className="panel-sub">Camera motion</div>
      <div className="motion-grid">
        {MOTIONS.map((mo) => (
          <button key={mo.id} className={'motion-card' + (clip?.motion === mo.id ? ' on' : '')} onClick={() => apply((c) => (c.motion = mo.id))}>
            <div className={'motion-demo m-' + mo.id}><div /></div>
            <span>{mo.name}</span>
          </button>
        ))}
      </div>
      <div className="panel-sub">Quick effects</div>
      <div className="grid2">
        <button className="btn" onClick={() => apply((c) => { c.fadeIn = 0.5; c.fadeOut = 0.5 })}>Fade in & out</button>
        <button className="btn" onClick={() => apply((c) => (c.speed = 0.5))}>Slow motion</button>
        <button className="btn" onClick={() => apply((c) => (c.speed = 2))}>Fast forward 2x</button>
        <button className="btn" onClick={() => apply((c) => (c.fit = 'blur'))}>Blur background</button>
      </div>
    </div>
  )
}

function TransitionsPanel() {
  const project = useStore((s) => s.project)
  const clip = useSelectedClip()
  const { commit, toast } = useStore.getState()
  const idx = clip ? project.clips.findIndex((c) => c.id === clip.id) : -1
  const [dur, setDur] = useState(0.6)
  const set = (type: string, all = false) => {
    if (all) return commit((p) => p.clips.forEach((c, i) => i > 0 && (c.transition = { type, duration: dur })))
    if (!clip) return toast('Select the clip that the transition should lead into')
    if (idx === 0) return toast('The first clip has nothing before it — select the 2nd clip or later')
    commit((p) => {
      const c = p.clips.find((x) => x.id === clip.id)
      if (c) c.transition = { type, duration: dur }
    })
  }
  return (
    <div className="panel-body">
      <div className="muted small">
        {clip ? (idx > 0 ? `Transition from clip ${idx} into clip ${idx + 1}` : 'First clip selected — pick a later clip') : 'Select a clip (or click a ◆ between clips)'}
      </div>
      <label className="slider">
        <div className="slider-top"><span>Duration</span><span className="slider-val">{dur.toFixed(1)}s</span></div>
        <input type="range" min={0.2} max={1.5} step={0.1} value={dur} onChange={(e) => setDur(+e.target.value)} />
      </label>
      <div className="trans-grid">
        {TRANSITIONS.map((t) => (
          <button key={t.id} className={'trans-card' + (clip?.transition.type === t.id ? ' on' : '')} onClick={() => set(t.id)}>
            <div className={'trans-demo t-' + t.id}><div className="a" /><div className="b" /></div>
            <span>{t.name}</span>
          </button>
        ))}
      </div>
      <button className="btn ghost wide" onClick={() => set(clip?.transition.type && clip.transition.type !== 'none' ? clip.transition.type : 'fade', true)}>
        Apply to all clips
      </button>
    </div>
  )
}

function ExportsPanel() {
  const [list, setList] = useState<Awaited<ReturnType<typeof api.exports>>>([])
  const jobs = useStore((s) => s.jobs)
  useEffect(() => {
    api.exports().then(setList).catch(() => {})
  }, [jobs.filter((j) => j.kind === 'export' && j.status === 'done').length])
  return (
    <div className="panel-body">
      <button className="import-btn" onClick={() => useStore.setState({ showExport: true })}>
        <Download size={18} /> Export video
        <span>Render the timeline to MP4</span>
      </button>
      {!list.length && <div className="empty-note">Nothing exported yet.</div>}
      {list.map((x) => (
        <div key={x.file} className="export-row">
          <video src={x.url} preload="metadata" muted />
          <div className="audio-info">
            <b>{x.file}</b>
            <span>{(x.size / 1e6).toFixed(1)} MB</span>
            <div className="row gap">
              <a className="chip" href={x.url + '?download=1'} download>Download</a>
              <button className="chip" onClick={() => api.reveal(x.path)}>Show in Finder</button>
            </div>
          </div>
        </div>
      ))}
    </div>
  )
}

export default function LeftPanel() {
  const tab = useStore((s) => s.leftTab)
  const setTab = useStore((s) => s.setLeftTab)
  const label = RAIL.find((r) => r.id === tab)?.label
  return (
    <div className="left">
      <nav className="rail">
        {RAIL.map((r) => (
          <button key={r.id} className={'rail-btn' + (tab === r.id ? ' on' : '')} onClick={() => setTab(r.id)}>
            {r.icon}
            <span>{r.label}</span>
          </button>
        ))}
      </nav>
      <section className="panel">
        <div className="panel-title">{label}</div>
        {tab === 'media' && <MediaPanel />}
        {tab === 'ai' && <AIVideoPanel />}
        {tab === 'text' && <TextPanel />}
        {tab === 'audio' && <AudioPanel />}
        {tab === 'effects' && <EffectsPanel />}
        {tab === 'transitions' && <TransitionsPanel />}
        {tab === 'assist' && <AssistPanel />}
        {tab === 'exports' && <ExportsPanel />}
      </section>
    </div>
  )
}

