import { useState } from 'react'
import { Camera, FlipHorizontal, FlipVertical, ScanEye, Sparkles, Trash2, Copy, Scissors, Volume2, VolumeX } from 'lucide-react'
import { getMedia, useStore, watchJob } from '../store'
import { api, thumbUrl } from '../api'
import {
  ASPECTS, FILTER_PRESETS, MOTIONS, TRANSITIONS, clipLen, clipStarts, filterCss,
} from '../timeline'
import type { AudioClip, TextClip, VideoClip } from '../types'
import { deleteSelection, duplicateSelection, splitSelection } from './Timeline'

function Slider(props: { label: string; value: number; min: number; max: number; step?: number; fmt?: (v: number) => string; onChange: (v: number) => void; onStart?: () => void; reset?: number }) {
  const { label, value, min, max, step = 0.01, fmt, onChange, onStart, reset } = props
  return (
    <label className="slider">
      <div className="slider-top">
        <span>{label}</span>
        <span className="slider-val" onDoubleClick={() => reset !== undefined && onChange(reset)} title="Double-click to reset">
          {fmt ? fmt(value) : value.toFixed(2)}
        </span>
      </div>
      <input type="range" min={min} max={max} step={step} value={value} onPointerDown={onStart} onChange={(e) => onChange(+e.target.value)} />
    </label>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="insp-section">
      <div className="insp-title">{title}</div>
      {children}
    </div>
  )
}

const SPEEDS = [0.25, 0.5, 1, 1.5, 2, 3, 4]

function ClipInspector({ clip, index }: { clip: VideoClip; index: number }) {
  const { commit, checkpoint, setLeftTab, toast, refreshMedia } = useStore.getState()
  const analyses = useStore((s) => s.analyses)
  const m = getMedia(clip.mediaId)
  const [tab, setTab] = useState<'basic' | 'adjust' | 'motion'>('basic')
  const upd = (fn: (c: VideoClip) => void, history = true) =>
    commit((p) => {
      const c = p.clips.find((x) => x.id === clip.id)
      if (c) fn(c)
    }, history)
  const live = (fn: (c: VideoClip) => void) => upd(fn, false)

  const snapshot = async () => {
    const st = useStore.getState()
    const start = clipStarts(st.project.clips)[index]
    const local = clip.in + Math.max(0, st.playhead - start) * clip.speed
    try {
      await api.frame(clip.mediaId, Math.min(local, clip.out - 0.05))
      await refreshMedia()
      toast('Frame saved to Media', 'success')
    } catch (e: any) {
      toast(e.message, 'error')
    }
  }
  const analyze = async () => {
    if (m?.kind !== 'video') return toast('AI analysis works on video clips')
    try {
      const job = await api.analyze(clip.mediaId, 8)
      setLeftTab('assist')
      toast('Analyzing with the vision model… see AI Assist')
      watchJob(job, (j) => {
        if (j.status === 'done') {
          useStore.setState({ analyses: { ...useStore.getState().analyses, [clip.mediaId]: j.result } })
          toast('Analysis ready', 'success')
        } else toast(j.error || 'Analysis failed', 'error')
      })
    } catch (e: any) {
      toast(e.message, 'error')
    }
  }

  return (
    <>
      <div className="insp-head">
        {m?.thumb && <img src={thumbUrl(m)} alt="" style={{ filter: filterCss(clip.filters) }} />}
        <div>
          <div className="insp-name">{m?.name || 'Clip'}</div>
          <div className="muted small">
            Clip {index + 1} · {clipLen(clip).toFixed(2)}s{m?.width ? ` · ${m.width}×${m.height}` : ''}
            {analyses[clip.mediaId] ? ' · analyzed' : ''}
          </div>
        </div>
      </div>
      <div className="seg">
        {(['basic', 'adjust', 'motion'] as const).map((t) => (
          <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
            {t === 'basic' ? 'Basic' : t === 'adjust' ? 'Adjust' : 'Animation'}
          </button>
        ))}
      </div>

      {tab === 'basic' && (
        <>
          <Section title="Speed">
            <div className="pill-row wrap">
              {SPEEDS.map((s) => (
                <button key={s} className={'pill' + (clip.speed === s ? ' on' : '')} onClick={() => upd((c) => (c.speed = s))}>{s}x</button>
              ))}
            </div>
            <Slider label="Custom speed" value={clip.speed} min={0.1} max={8} step={0.05} fmt={(v) => v.toFixed(2) + 'x'} reset={1}
              onStart={checkpoint} onChange={(v) => live((c) => (c.speed = v))} />
          </Section>
          {m?.kind === 'video' && (
            <Section title="Audio">
              <div className="row">
                <button className="icon-btn" onClick={() => upd((c) => (c.muted = !c.muted))} title="Mute">
                  {clip.muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
                </button>
                <div style={{ flex: 1 }}>
                  <Slider label="Volume" value={clip.volume} min={0} max={2} fmt={(v) => Math.round(v * 100) + '%'} reset={1}
                    onStart={checkpoint} onChange={(v) => live((c) => { c.volume = v; c.muted = false })} />
                </div>
              </div>
              {!m.hasAudio && <div className="muted small">This clip has no sound.</div>}
            </Section>
          )}
          <Section title="Canvas fit">
            <div className="seg small">
              {(['contain', 'cover', 'blur'] as const).map((f) => (
                <button key={f} className={clip.fit === f ? 'on' : ''} onClick={() => upd((c) => (c.fit = f))}>
                  {f === 'contain' ? 'Fit' : f === 'cover' ? 'Fill' : 'Blur fill'}
                </button>
              ))}
            </div>
            <div className="row gap">
              <button className={'chip' + (clip.flipH ? ' on' : '')} onClick={() => upd((c) => (c.flipH = !c.flipH))}><FlipHorizontal size={14} /> Flip H</button>
              <button className={'chip' + (clip.flipV ? ' on' : '')} onClick={() => upd((c) => (c.flipV = !c.flipV))}><FlipVertical size={14} /> Flip V</button>
            </div>
          </Section>
          <Section title="Actions">
            <div className="grid2">
              <button className="btn" onClick={splitSelection}><Scissors size={14} /> Split</button>
              <button className="btn" onClick={duplicateSelection}><Copy size={14} /> Duplicate</button>
              <button className="btn" onClick={snapshot}><Camera size={14} /> Snapshot</button>
              <button className="btn" onClick={analyze}><ScanEye size={14} /> AI analyze</button>
              <button className="btn" onClick={() => { useStore.setState({ leftTab: 'ai' }); window.dispatchEvent(new CustomEvent('velorn:continue', { detail: clip.id })) }}>
                <Sparkles size={14} /> AI continue
              </button>
              <button className="btn danger" onClick={deleteSelection}><Trash2 size={14} /> Delete</button>
            </div>
          </Section>
        </>
      )}

      {tab === 'adjust' && (
        <>
          <Section title="Filter">
            <div className="filter-grid small-grid">
              {FILTER_PRESETS.map((f) => (
                <button key={f.id} className={'filter-card' + (clip.filters.preset === f.id ? ' on' : '')} onClick={() => upd((c) => (c.filters.preset = f.id))}>
                  <div className="filter-thumb" style={{ backgroundImage: m?.thumb ? `url("${thumbUrl(m)}")` : undefined, filter: f.css }} />
                  <span>{f.name}</span>
                </button>
              ))}
            </div>
          </Section>
          <Section title="Adjust">
            <Slider label="Brightness" value={clip.filters.brightness} min={-0.5} max={0.5} reset={0} onStart={checkpoint} onChange={(v) => live((c) => (c.filters.brightness = v))} />
            <Slider label="Contrast" value={clip.filters.contrast} min={0.5} max={2} reset={1} onStart={checkpoint} onChange={(v) => live((c) => (c.filters.contrast = v))} />
            <Slider label="Saturation" value={clip.filters.saturation} min={0} max={2} reset={1} onStart={checkpoint} onChange={(v) => live((c) => (c.filters.saturation = v))} />
            <button className="btn ghost" onClick={() => upd((c) => (c.filters = { ...c.filters, brightness: 0, contrast: 1, saturation: 1 }))}>Reset adjustments</button>
          </Section>
        </>
      )}

      {tab === 'motion' && (
        <>
          <Section title="Camera motion (Ken Burns)">
            <div className="pill-row wrap">
              {MOTIONS.map((mo) => (
                <button key={mo.id} className={'pill' + (clip.motion === mo.id ? ' on' : '')} onClick={() => upd((c) => (c.motion = mo.id))}>{mo.name}</button>
              ))}
            </div>
          </Section>
          <Section title="Fade">
            <Slider label="Fade in" value={clip.fadeIn} min={0} max={3} step={0.05} fmt={(v) => v.toFixed(2) + 's'} reset={0} onStart={checkpoint} onChange={(v) => live((c) => (c.fadeIn = v))} />
            <Slider label="Fade out" value={clip.fadeOut} min={0} max={3} step={0.05} fmt={(v) => v.toFixed(2) + 's'} reset={0} onStart={checkpoint} onChange={(v) => live((c) => (c.fadeOut = v))} />
          </Section>
          {index > 0 && (
            <Section title="Transition in">
              <select className="input" value={clip.transition.type} onChange={(e) => upd((c) => (c.transition = { ...c.transition, type: e.target.value }))}>
                {TRANSITIONS.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
              {clip.transition.type !== 'none' && (
                <Slider label="Duration" value={clip.transition.duration} min={0.1} max={2} step={0.05} fmt={(v) => v.toFixed(2) + 's'}
                  onStart={checkpoint} onChange={(v) => live((c) => (c.transition = { ...c.transition, duration: v }))} />
              )}
            </Section>
          )}
        </>
      )}
    </>
  )
}

function TextInspector({ t }: { t: TextClip }) {
  const { commit, checkpoint } = useStore.getState()
  const upd = (fn: (x: TextClip) => void, history = true) =>
    commit((p) => {
      const x = p.texts.find((q) => q.id === t.id)
      if (x) fn(x)
    }, history)
  const live = (fn: (x: TextClip) => void) => upd(fn, false)
  return (
    <>
      <div className="insp-name pad">Text</div>
      <Section title="Content">
        <textarea className="input" rows={3} value={t.text} onFocus={checkpoint} onChange={(e) => live((x) => (x.text = e.target.value))} />
      </Section>
      <Section title="Font">
        <div className="seg small">
          {(['sans', 'impact', 'serif', 'mono'] as const).map((f) => (
            <button key={f} className={t.font === f ? 'on' : ''} onClick={() => upd((x) => (x.font = f))}>
              {f === 'sans' ? 'Sans' : f === 'impact' ? 'Impact' : f === 'serif' ? 'Serif' : 'Mono'}
            </button>
          ))}
        </div>
        <Slider label="Size" value={t.size} min={0.02} max={0.25} step={0.005} fmt={(v) => Math.round(v * 1000) / 10 + '%'} onStart={checkpoint} onChange={(v) => live((x) => (x.size = v))} />
        <div className="row gap">
          <label className="color-field">Color <input type="color" value={t.color} onChange={(e) => live((x) => (x.color = e.target.value))} onFocus={checkpoint} /></label>
          {t.style === 'outline' && (
            <label className="color-field">Stroke <input type="color" value={t.strokeColor || '#000000'} onChange={(e) => live((x) => (x.strokeColor = e.target.value))} onFocus={checkpoint} /></label>
          )}
        </div>
      </Section>
      <Section title="Style">
        <div className="seg small">
          {(['outline', 'box', 'shadow', 'plain'] as const).map((s) => (
            <button key={s} className={t.style === s ? 'on' : ''} onClick={() => upd((x) => (x.style = s))}>{s[0].toUpperCase() + s.slice(1)}</button>
          ))}
        </div>
      </Section>
      <Section title="Animation">
        <div className="seg small">
          {(['none', 'fade', 'slide-up'] as const).map((s) => (
            <button key={s} className={t.animation === s ? 'on' : ''} onClick={() => upd((x) => (x.animation = s))}>
              {s === 'none' ? 'None' : s === 'fade' ? 'Fade' : 'Slide up'}
            </button>
          ))}
        </div>
      </Section>
      <Section title="Position (drag text on the preview)">
        <div className="seg small">
          {[['Top', 0.15], ['Center', 0.5], ['Bottom', 0.82]].map(([n, y]) => (
            <button key={n as string} className={Math.abs(t.y - (y as number)) < 0.01 && Math.abs(t.x - 0.5) < 0.01 ? 'on' : ''} onClick={() => upd((x) => { x.y = y as number; x.x = 0.5 })}>{n}</button>
          ))}
        </div>
        <Slider label="Horizontal" value={t.x} min={0} max={1} onStart={checkpoint} onChange={(v) => live((x) => (x.x = v))} reset={0.5} />
        <Slider label="Vertical" value={t.y} min={0} max={1} onStart={checkpoint} onChange={(v) => live((x) => (x.y = v))} reset={0.5} />
      </Section>
      <Section title="Timing">
        <div className="row gap">
          <label className="num-field">Start <input className="input" type="number" step={0.1} min={0} value={+t.start.toFixed(2)} onChange={(e) => upd((x) => (x.start = Math.max(0, +e.target.value)))} /></label>
          <label className="num-field">Duration <input className="input" type="number" step={0.1} min={0.2} value={+t.duration.toFixed(2)} onChange={(e) => upd((x) => (x.duration = Math.max(0.2, +e.target.value)))} /></label>
        </div>
      </Section>
      <Section title="Actions">
        <div className="grid2">
          <button className="btn" onClick={duplicateSelection}><Copy size={14} /> Duplicate</button>
          <button className="btn danger" onClick={deleteSelection}><Trash2 size={14} /> Delete</button>
        </div>
      </Section>
    </>
  )
}

function AudioInspector({ a }: { a: AudioClip }) {
  const { commit, checkpoint } = useStore.getState()
  const m = getMedia(a.mediaId)
  const live = (fn: (x: AudioClip) => void, history = false) =>
    commit((p) => {
      const x = p.audios.find((q) => q.id === a.id)
      if (x) fn(x)
    }, history)
  return (
    <>
      <div className="insp-name pad">{m?.name || 'Audio'}</div>
      <div className="muted small pad">{(a.out - a.in).toFixed(1)}s · starts at {a.start.toFixed(1)}s</div>
      <Section title="Volume">
        <div className="row">
          <button className="icon-btn" onClick={() => live((x) => (x.muted = !x.muted), true)}>{a.muted ? <VolumeX size={16} /> : <Volume2 size={16} />}</button>
          <div style={{ flex: 1 }}>
            <Slider label="Volume" value={a.volume} min={0} max={2} fmt={(v) => Math.round(v * 100) + '%'} reset={1} onStart={checkpoint} onChange={(v) => live((x) => (x.volume = v))} />
          </div>
        </div>
      </Section>
      <Section title="Fade">
        <Slider label="Fade in" value={a.fadeIn} min={0} max={5} step={0.1} fmt={(v) => v.toFixed(1) + 's'} reset={0} onStart={checkpoint} onChange={(v) => live((x) => (x.fadeIn = v))} />
        <Slider label="Fade out" value={a.fadeOut} min={0} max={5} step={0.1} fmt={(v) => v.toFixed(1) + 's'} reset={0} onStart={checkpoint} onChange={(v) => live((x) => (x.fadeOut = v))} />
      </Section>
      <Section title="Actions">
        <div className="grid2">
          <button className="btn" onClick={duplicateSelection}><Copy size={14} /> Duplicate</button>
          <button className="btn danger" onClick={deleteSelection}><Trash2 size={14} /> Delete</button>
        </div>
      </Section>
    </>
  )
}

function ProjectInspector() {
  const project = useStore((s) => s.project)
  const { commit } = useStore.getState()
  return (
    <>
      <div className="insp-name pad">Project</div>
      <Section title="Name">
        <input className="input" value={project.name} onChange={(e) => commit((p) => { p.name = e.target.value }, false)} />
      </Section>
      <Section title="Canvas ratio">
        <div className="ratio-grid">
          {ASPECTS.map((a) => {
            const [w, h] = a.split(':').map(Number)
            const s = 26 / Math.max(w, h)
            return (
              <button key={a} className={'ratio-card' + (project.aspect === a ? ' on' : '')} onClick={() => commit((p) => { p.aspect = a })}>
                <div className="ratio-shape" style={{ width: w * s, height: h * s }} />
                <span>{a}</span>
              </button>
            )
          })}
        </div>
      </Section>
      <Section title="Frame rate">
        <div className="seg small">
          {[24, 25, 30, 60].map((f) => (
            <button key={f} className={project.fps === f ? 'on' : ''} onClick={() => commit((p) => { p.fps = f })}>{f} fps</button>
          ))}
        </div>
      </Section>
      <div className="insp-tip">
        Tip: select a clip, text or audio on the timeline to edit it here.
        <br /><b>Space</b> play · <b>S</b> split · <b>⌫</b> delete · <b>⌘Z</b> undo · <b>⌘D</b> duplicate
      </div>
    </>
  )
}

export default function Inspector() {
  const selection = useStore((s) => s.selection)
  const project = useStore((s) => s.project)
  let body: React.ReactNode = <ProjectInspector />
  if (selection?.kind === 'clip') {
    const i = project.clips.findIndex((c) => c.id === selection.id)
    if (i >= 0) body = <ClipInspector key={selection.id} clip={project.clips[i]} index={i} />
  } else if (selection?.kind === 'text') {
    const t = project.texts.find((c) => c.id === selection.id)
    if (t) body = <TextInspector key={t.id} t={t} />
  } else if (selection?.kind === 'audio') {
    const a = project.audios.find((c) => c.id === selection.id)
    if (a) body = <AudioInspector key={a.id} a={a} />
  }
  return <aside className="inspector">{body}</aside>
}
