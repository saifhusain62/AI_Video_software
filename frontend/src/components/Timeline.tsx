import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Copy, Diamond, Film, Magnet, Music, Redo2, Scissors, Trash2, Type, Undo2, ZoomIn, ZoomOut, Maximize,
} from 'lucide-react'
import { getMedia, useStore } from '../store'
import { thumbUrl } from '../api'
import { clipLen, clipStarts, fmtTime, makeAudio, makeClip, projectLength, splitAt, transitionLen, uid } from '../timeline'

const PAD = 14

function drag(e: React.PointerEvent, onMove: (dx: number, dy: number, ev: PointerEvent) => void, onEnd?: (moved: boolean) => void) {
  e.preventDefault()
  e.stopPropagation()
  const sx = e.clientX
  const sy = e.clientY
  let moved = false
  const mv = (ev: PointerEvent) => {
    const dx = ev.clientX - sx
    const dy = ev.clientY - sy
    if (!moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return
    moved = true
    onMove(dx, dy, ev)
  }
  const up = () => {
    window.removeEventListener('pointermove', mv)
    window.removeEventListener('pointerup', up)
    onEnd?.(moved)
  }
  window.addEventListener('pointermove', mv)
  window.addEventListener('pointerup', up)
}

export function deleteSelection() {
  const { selection, commit, select } = useStore.getState()
  if (!selection) return
  commit((p) => {
    if (selection.kind === 'clip') {
      p.clips = p.clips.filter((c) => c.id !== selection.id)
      if (p.clips[0]) p.clips[0].transition = { type: 'none', duration: 0.5 }
    }
    if (selection.kind === 'text') p.texts = p.texts.filter((c) => c.id !== selection.id)
    if (selection.kind === 'audio') p.audios = p.audios.filter((c) => c.id !== selection.id)
  })
  select(null)
}

export function splitSelection() {
  const { playhead, commit, toast, select } = useStore.getState()
  let newId: string | null = null
  commit((p) => {
    newId = splitAt(p, playhead)
  })
  if (newId) select({ kind: 'clip', id: newId })
  else toast('Move the playhead over a clip to split it')
}

export function duplicateSelection() {
  const { selection, commit, select, project } = useStore.getState()
  if (!selection) return
  const nid = uid()
  commit((p) => {
    if (selection.kind === 'clip') {
      const i = p.clips.findIndex((c) => c.id === selection.id)
      if (i >= 0) p.clips.splice(i + 1, 0, { ...JSON.parse(JSON.stringify(p.clips[i])), id: nid })
    } else if (selection.kind === 'text') {
      const t = p.texts.find((c) => c.id === selection.id)
      if (t) p.texts.push({ ...t, id: nid, start: t.start + t.duration })
    } else {
      const a = p.audios.find((c) => c.id === selection.id)
      if (a) p.audios.push({ ...a, id: nid, start: a.start + (a.out - a.in) })
    }
  })
  if (project) select({ kind: selection.kind, id: nid })
}

export default function Timeline() {
  const project = useStore((s) => s.project)
  const playhead = useStore((s) => s.playhead)
  const playing = useStore((s) => s.playing)
  const zoom = useStore((s) => s.zoom)
  const selection = useStore((s) => s.selection)
  const { commit, checkpoint, select, setPlayhead, setZoom, undo, redo, setLeftTab } = useStore.getState()
  const past = useStore((s) => s.past.length)
  const future = useStore((s) => s.future.length)
  const media = useStore((s) => s.media)
  const scrollRef = useRef<HTMLDivElement>(null)
  const [snap, setSnap] = useState(true)
  const [dragClip, setDragClip] = useState<{ id: string; dx: number } | null>(null)
  const [dropHint, setDropHint] = useState<{ track: string; x: number } | null>(null)

  const starts = useMemo(() => clipStarts(project.clips), [project.clips])
  // stack overlapping texts into lanes
  const textLanes = useMemo(() => {
    const lanes: number[] = []
    const out: Record<string, number> = {}
    ;[...project.texts].sort((a, b) => a.start - b.start).forEach((t) => {
      let l = lanes.findIndex((end) => end <= t.start + 1e-3)
      if (l < 0) { l = lanes.length; lanes.push(0) }
      lanes[l] = t.start + t.duration
      out[t.id] = l
    })
    return { map: out, count: Math.max(1, lanes.length) }
  }, [project.texts])
  const total = projectLength(project)
  const [viewW, setViewW] = useState(800)
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setViewW(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const contentW = Math.max(viewW, (total + 15) * zoom + PAD * 2)

  // keep playhead in view while playing
  useEffect(() => {
    const el = scrollRef.current
    if (!el || !playing) return
    const x = PAD + playhead * zoom
    if (x > el.scrollLeft + el.clientWidth - 60) el.scrollLeft = x - 120
    if (x < el.scrollLeft) el.scrollLeft = Math.max(0, x - 60)
  }, [playhead, playing, zoom])

  const timeAt = (clientX: number) => {
    const el = scrollRef.current!
    const r = el.getBoundingClientRect()
    return Math.max(0, (clientX - r.left + el.scrollLeft - PAD) / zoom)
  }

  const snapPoints = () => {
    const pts = [0, playhead]
    starts.forEach((s, i) => pts.push(s, s + clipLen(project.clips[i])))
    project.texts.forEach((t) => pts.push(t.start, t.start + t.duration))
    project.audios.forEach((a) => pts.push(a.start, a.start + a.out - a.in))
    return pts
  }
  const snapT = (t: number, len = 0, ignore: number[] = []) => {
    if (!snap) return t
    const thr = 8 / zoom
    let best = t
    let bestD = thr
    for (const p of snapPoints()) {
      if (ignore.some((x) => Math.abs(x - p) < 1e-6)) continue
      if (Math.abs(p - t) < bestD) { bestD = Math.abs(p - t); best = p }
      if (len && Math.abs(p - (t + len)) < bestD) { bestD = Math.abs(p - (t + len)); best = p - len }
    }
    return best
  }

  // ---------------------------------------------------------------- seek / scrub
  const onRulerDown = (e: React.PointerEvent) => {
    setPlayhead(timeAt(e.clientX))
    drag(e, (_dx, _dy, ev) => setPlayhead(timeAt(ev.clientX)))
  }

  // ---------------------------------------------------------------- main clips
  const onClipDown = (e: React.PointerEvent, id: string) => {
    select({ kind: 'clip', id })
    // clicking a clip also moves the playhead there (like CapCut)
    const tClick = timeAt(e.clientX)
    let lastDx = 0
    drag(
      e,
      (dx) => {
        lastDx = dx
        setDragClip({ id, dx })
      },
      (moved) => {
        setDragClip(null)
        if (!moved) {
          setPlayhead(tClick)
          return
        }
        const p = useStore.getState().project
        const i = p.clips.findIndex((c) => c.id === id)
        if (i < 0) return
        const st = clipStarts(p.clips)
        const center = st[i] + clipLen(p.clips[i]) / 2 + lastDx / zoom
        const ost = st.filter((_, k) => k !== i)
        let idx = 0
        p.clips.filter((c) => c.id !== id).forEach((c, k) => { if (ost[k] + clipLen(c) / 2 < center) idx = k + 1 })
        if (idx !== i) {
          commit((q) => {
            const [c] = q.clips.splice(i, 1)
            q.clips.splice(idx, 0, c)
            if (q.clips[0]) q.clips[0].transition = { type: 'none', duration: 0.5 }
          })
        }
      },
    )
  }

  const onTrim = (e: React.PointerEvent, id: string, side: 'l' | 'r') => {
    select({ kind: 'clip', id })
    const p0 = useStore.getState().project
    const c0 = p0.clips.find((c) => c.id === id)!
    const m = getMedia(c0.mediaId)
    const isImg = m?.kind === 'image'
    const maxOut = isImg ? 600 : m?.duration ?? c0.out
    checkpoint()
    drag(e, (dx) => {
      const dt = (dx / zoom) * c0.speed
      commit((p) => {
        const c = p.clips.find((x) => x.id === id)
        if (!c) return
        if (side === 'r') c.out = Math.min(maxOut, Math.max(c0.in + 0.1, c0.out + dt))
        else if (isImg) c.out = Math.min(maxOut, Math.max(c0.in + 0.1, c0.out - dt))
        else c.in = Math.max(0, Math.min(c0.out - 0.1, c0.in + dt))
      }, false)
    })
  }

  // ---------------------------------------------------------------- text & audio items
  const onItemDown = (e: React.PointerEvent, kind: 'text' | 'audio', id: string) => {
    select({ kind, id })
    const p0 = useStore.getState().project
    const item0: any = kind === 'text' ? p0.texts.find((x) => x.id === id) : p0.audios.find((x) => x.id === id)
    const len = kind === 'text' ? item0.duration : item0.out - item0.in
    let first = true
    drag(e, (dx) => {
      if (first) { checkpoint(); first = false }
      const ns = snapT(Math.max(0, item0.start + dx / zoom), len, [item0.start, item0.start + len])
      commit((p) => {
        const it: any = kind === 'text' ? p.texts.find((x) => x.id === id) : p.audios.find((x) => x.id === id)
        if (it) it.start = Math.max(0, ns)
      }, false)
    })
  }

  const onItemTrim = (e: React.PointerEvent, kind: 'text' | 'audio', id: string, side: 'l' | 'r') => {
    select({ kind, id })
    const p0 = useStore.getState().project
    checkpoint()
    if (kind === 'text') {
      const t0 = p0.texts.find((x) => x.id === id)!
      drag(e, (dx) => {
        const d = dx / zoom
        commit((p) => {
          const t = p.texts.find((x) => x.id === id)
          if (!t) return
          if (side === 'r') t.duration = Math.max(0.2, snapT(t0.start + t0.duration + d) - t0.start)
          else {
            const ns = Math.max(0, Math.min(t0.start + t0.duration - 0.2, snapT(t0.start + d)))
            t.duration = t0.duration - (ns - t0.start)
            t.start = ns
          }
        }, false)
      })
    } else {
      const a0 = p0.audios.find((x) => x.id === id)!
      const mdur = getMedia(a0.mediaId)?.duration ?? a0.out
      drag(e, (dx) => {
        const d = dx / zoom
        commit((p) => {
          const a = p.audios.find((x) => x.id === id)
          if (!a) return
          if (side === 'r') a.out = Math.min(mdur, Math.max(a0.in + 0.2, a0.out + d))
          else {
            const nin = Math.max(0, Math.min(a0.out - 0.2, a0.in + d))
            a.start = Math.max(0, a0.start + (nin - a0.in))
            a.in = nin
          }
        }, false)
      })
    }
  }

  // ---------------------------------------------------------------- drop from media library
  const onDragOver = (e: React.DragEvent, track: string) => {
    if (!e.dataTransfer.types.includes('application/velorn-media')) return
    e.preventDefault()
    setDropHint({ track, x: timeAt(e.clientX) * zoom + PAD })
  }
  const onDrop = (e: React.DragEvent, track: string) => {
    setDropHint(null)
    const id = e.dataTransfer.getData('application/velorn-media')
    const m = getMedia(id)
    if (!m) return
    e.preventDefault()
    const t = timeAt(e.clientX)
    if (m.kind === 'audio' || track === 'audio') {
      if (m.kind === 'image') return
      const a = makeAudio(m, snapT(t))
      commit((p) => { p.audios.push(a) })
      select({ kind: 'audio', id: a.id })
      return
    }
    const c = makeClip(m)
    commit((p) => {
      const st = clipStarts(p.clips)
      let idx = 0
      p.clips.forEach((x, k) => { if (st[k] + clipLen(x) / 2 < t) idx = k + 1 })
      p.clips.splice(idx, 0, c)
    })
    select({ kind: 'clip', id: c.id })
  }

  // ---------------------------------------------------------------- ruler
  const steps = [0.5, 1, 2, 5, 10, 15, 30, 60, 120]
  const step = steps.find((s) => s * zoom >= 70) || 120
  const ticks: number[] = []
  for (let t = 0; t * zoom < contentW; t += step) ticks.push(t)

  const fitZoom = () => {
    const el = scrollRef.current
    if (!el || total <= 0) return
    setZoom((el.clientWidth - PAD * 2 - 40) / total)
    el.scrollLeft = 0
  }

  const sel = selection
  const selClip = sel?.kind === 'clip'

  return (
    <div className="timeline">
      <div className="tl-toolbar">
        <div className="tl-group">
          <button className="icon-btn" title="Undo (⌘Z)" disabled={!past} onClick={undo}><Undo2 size={16} /></button>
          <button className="icon-btn" title="Redo (⇧⌘Z)" disabled={!future} onClick={redo}><Redo2 size={16} /></button>
          <span className="tl-sep" />
          <button className="icon-btn" title="Split at playhead (S)" onClick={splitSelection}><Scissors size={16} /></button>
          <button className="icon-btn" title="Duplicate (⌘D)" disabled={!sel} onClick={duplicateSelection}><Copy size={16} /></button>
          <button className="icon-btn" title="Delete (⌫)" disabled={!sel} onClick={deleteSelection}><Trash2 size={16} /></button>
          {selClip && (
            <button className="chip" onClick={() => setLeftTab('transitions')} title="Transition into this clip">
              <Diamond size={13} /> Transition
            </button>
          )}
        </div>
        <div className="tl-group">
          <button className={'icon-btn' + (snap ? ' on' : '')} title="Snapping" onClick={() => setSnap(!snap)}><Magnet size={15} /></button>
          <button className="icon-btn" title="Zoom out" onClick={() => setZoom(zoom / 1.4)}><ZoomOut size={16} /></button>
          <input className="zoom-range" type="range" min={8} max={400} value={zoom} onChange={(e) => setZoom(+e.target.value)} />
          <button className="icon-btn" title="Zoom in" onClick={() => setZoom(zoom * 1.4)}><ZoomIn size={16} /></button>
          <button className="icon-btn" title="Fit timeline" onClick={fitZoom}><Maximize size={15} /></button>
        </div>
      </div>

      <div className="tl-body">
        <div className="tl-heads">
          <div className="tl-head ruler-head" />
          <div className="tl-head text-h" title="Text" style={{ height: textLanes.count * 30 + 8 }}><Type size={14} /></div>
          <div className="tl-head main-h" title="Main track"><Film size={15} /></div>
          <div className="tl-head audio-h" title="Audio"><Music size={14} /></div>
        </div>
        <div
          className="tl-scroll"
          ref={scrollRef}
          onWheel={(e) => {
            if (e.ctrlKey || e.metaKey) {
              e.preventDefault()
              setZoom(zoom * (e.deltaY < 0 ? 1.15 : 0.87))
            }
          }}
        >
          <div className="tl-inner" style={{ width: contentW }}>
            <div className="ruler" onPointerDown={onRulerDown}>
              {ticks.map((t) => (
                <div key={t} className="tick" style={{ left: PAD + t * zoom }}>
                  <span>{fmtTime(t)}</span>
                </div>
              ))}
            </div>

            {/* text track */}
            <div className="track text-track" style={{ height: textLanes.count * 30 + 8 }} onPointerDown={(e) => { if (e.target === e.currentTarget) { select(null); setPlayhead(timeAt(e.clientX)) } }}>
              {project.texts.map((t) => (
                <div
                  key={t.id}
                  className={'item text-item' + (sel?.id === t.id ? ' sel' : '')}
                  style={{ left: PAD + t.start * zoom, width: Math.max(6, t.duration * zoom), top: 6 + (textLanes.map[t.id] || 0) * 30 }}
                  onPointerDown={(e) => onItemDown(e, 'text', t.id)}
                >
                  <div className="trim l" onPointerDown={(e) => onItemTrim(e, 'text', t.id, 'l')} />
                  <span className="item-label"><Type size={11} /> {t.text.split('\n')[0]}</span>
                  <div className="trim r" onPointerDown={(e) => onItemTrim(e, 'text', t.id, 'r')} />
                </div>
              ))}
            </div>

            {/* main track */}
            <div
              className="track main-track"
              onDragOver={(e) => onDragOver(e, 'main')}
              onDragLeave={() => setDropHint(null)}
              onDrop={(e) => onDrop(e, 'main')}
              onPointerDown={(e) => { if (e.target === e.currentTarget) { select(null); setPlayhead(timeAt(e.clientX)) } }}
            >
              {!project.clips.length && <div className="track-empty">Drag clips here from the library</div>}
              {project.clips.map((c, i) => {
                const m = media.find((x) => x.id === c.mediaId)
                const len = clipLen(c)
                const left = PAD + starts[i] * zoom
                const tl = transitionLen(project.clips, i)
                const isDrag = dragClip?.id === c.id
                const thumb = m ? thumbUrl(m) : ''
                return (
                  <div
                    key={c.id}
                    className={'clip' + (sel?.id === c.id ? ' sel' : '') + (isDrag ? ' dragging' : '') + (m?.kind === 'image' ? ' img' : '')}
                    style={{
                      left,
                      width: Math.max(4, len * zoom - 1),
                      transform: isDrag ? `translateX(${dragClip!.dx}px)` : undefined,
                      backgroundImage: thumb ? `url("${thumb}")` : undefined,
                    }}
                    onPointerDown={(e) => onClipDown(e, c.id)}
                  >
                    <div className="clip-shade" />
                    <div className="clip-top">
                      <span className="clip-name">{m?.name || 'Missing media'}</span>
                      <span className="clip-dur">{len.toFixed(1)}s</span>
                    </div>
                    <div className="clip-badges">
                      {c.speed !== 1 && <span className="badge">{c.speed}x</span>}
                      {c.filters.preset !== 'none' && <span className="badge">{c.filters.preset}</span>}
                      {c.motion !== 'none' && <span className="badge">{c.motion}</span>}
                      {c.muted && <span className="badge">muted</span>}
                    </div>
                    {i > 0 && (
                      <button
                        className={'trans-mark' + (tl > 0 ? ' on' : '')}
                        title={tl > 0 ? `Transition: ${c.transition.type}` : 'Add transition'}
                        style={{ width: Math.max(14, tl * zoom) }}
                        onPointerDown={(e) => {
                          e.stopPropagation()
                          select({ kind: 'clip', id: c.id })
                          setLeftTab('transitions')
                        }}
                      >
                        <Diamond size={10} />
                      </button>
                    )}
                    <div className="trim l" onPointerDown={(e) => onTrim(e, c.id, 'l')} />
                    <div className="trim r" onPointerDown={(e) => onTrim(e, c.id, 'r')} />
                  </div>
                )
              })}
              {dropHint?.track === 'main' && <div className="drop-hint" style={{ left: dropHint.x }} />}
            </div>

            {/* audio track */}
            <div
              className="track audio-track"
              onDragOver={(e) => onDragOver(e, 'audio')}
              onDragLeave={() => setDropHint(null)}
              onDrop={(e) => onDrop(e, 'audio')}
              onPointerDown={(e) => { if (e.target === e.currentTarget) { select(null); setPlayhead(timeAt(e.clientX)) } }}
            >
              {project.audios.map((a) => {
                const m = media.find((x) => x.id === a.mediaId)
                return (
                  <div
                    key={a.id}
                    className={'item audio-item' + (sel?.id === a.id ? ' sel' : '')}
                    style={{ left: PAD + a.start * zoom, width: Math.max(6, (a.out - a.in) * zoom) }}
                    onPointerDown={(e) => onItemDown(e, 'audio', a.id)}
                  >
                    <div className="trim l" onPointerDown={(e) => onItemTrim(e, 'audio', a.id, 'l')} />
                    <span className="item-label"><Music size={11} /> {m?.name || 'Audio'}</span>
                    <div className="wave" />
                    <div className="trim r" onPointerDown={(e) => onItemTrim(e, 'audio', a.id, 'r')} />
                  </div>
                )
              })}
              {dropHint?.track === 'audio' && <div className="drop-hint" style={{ left: dropHint.x }} />}
            </div>

            <div className="playhead" style={{ left: PAD + playhead * zoom }}>
              <div className="playhead-knob" onPointerDown={(e) => drag(e, (_dx, _dy, ev) => setPlayhead(timeAt(ev.clientX)))} />
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
