import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Maximize2, Pause, Play, SkipBack, SkipForward } from 'lucide-react'
import { getMedia, useStore } from '../store'
import { mediaUrl, thumbUrl } from '../api'
import {
  ASPECTS, aspectRatio, clipIndexAt, clipLen, clipStarts, filterCss, fmtTime, mainLength, motionTransform,
  projectLength, transitionLen,
} from '../timeline'
import type { TextClip, VideoClip } from '../types'
import PromptBar from './PromptBar'

const FONT_FAMILY: Record<string, string> = {
  sans: 'Arial, Helvetica, sans-serif',
  impact: 'Impact, "Arial Black", sans-serif',
  serif: 'Georgia, "Times New Roman", serif',
  mono: '"Courier New", Menlo, monospace',
}

export function textStyle(t: TextClip, stageH: number, now: number, stageW = stageH): React.CSSProperties {
  const fs = Math.max(6, Math.min(stageW, stageH) * t.size)
  const local = now - t.start
  const end = t.duration
  const a = Math.min(0.35, end / 3)
  let opacity = 1
  let dy = 0
  if (t.animation !== 'none') {
    if (local < a) opacity = Math.max(0, local / a)
    else if (local > end - a) opacity = Math.max(0, (end - local) / a)
  }
  if (t.animation === 'slide-up') dy = stageH * 0.05 * Math.max(0, 1 - local / a)
  const s: React.CSSProperties = {
    left: `${t.x * 100}%`,
    top: `${t.y * 100}%`,
    transform: `translate(-50%, calc(-50% + ${dy}px))`,
    fontSize: fs,
    lineHeight: 1.15,
    color: t.color,
    fontFamily: FONT_FAMILY[t.font] || FONT_FAMILY.sans,
    fontWeight: t.font === 'serif' || t.font === 'impact' ? 400 : 700,
    opacity,
  }
  if (t.style === 'outline') {
    s.WebkitTextStroke = `${Math.max(1.5, fs * 0.14)}px ${t.strokeColor || '#000'}`
    ;(s as any).paintOrder = 'stroke fill'
  } else if (t.style === 'box') {
    s.background = 'rgba(0,0,0,0.6)'
    s.padding = `${fs * 0.15}px ${fs * 0.3}px`
  } else if (t.style === 'shadow') {
    s.textShadow = `${fs / 18}px ${fs / 18}px 0 rgba(0,0,0,.7), 0 0 ${fs / 3}px ${t.color}`
  }
  return s
}

interface SlotRefs {
  wrap: HTMLDivElement | null
  video: HTMLVideoElement | null
  img: HTMLImageElement | null
  bg: HTMLDivElement | null
}

export default function Preview() {
  const project = useStore((s) => s.project)
  const playhead = useStore((s) => s.playhead)
  const playing = useStore((s) => s.playing)
  const selection = useStore((s) => s.selection)
  const areaRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 640, h: 360 })
  const slots = useRef<SlotRefs[]>([
    { wrap: null, video: null, img: null, bg: null },
    { wrap: null, video: null, img: null, bg: null },
  ])
  const audioEls = useRef<Map<string, HTMLAudioElement>>(new Map())
  const emptyRef = useRef<HTMLDivElement>(null)

  // fit the stage into the available area
  useLayoutEffect(() => {
    const el = areaRef.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      const r = aspectRatio(project.aspect)
      const aw = el.clientWidth - 24
      const ah = el.clientHeight - 24
      let w = aw
      let h = w / r
      if (h > ah) {
        h = ah
        w = h * r
      }
      setSize({ w: Math.max(80, Math.floor(w)), h: Math.max(45, Math.floor(h)) })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [project.aspect])

  // playback engine
  useEffect(() => {
    let raf = 0
    let last = performance.now()

    const syncSlot = (k: number, clips: VideoClip[], starts: number[], t: number, mode: 'show' | 'preload', opacity: number, isPlaying: boolean): boolean => {
      const slot = slots.current[k % 2]
      const c = clips[k]
      const m = c && getMedia(c.mediaId)
      if (!slot.wrap) return false
      if (!c || !m) {
        slot.wrap.style.opacity = '0'
        return false
      }
      const url = mediaUrl(m)
      const isVideo = m.kind === 'video'
      const len = clipLen(c)
      const local = Math.min(c.out - 0.02, Math.max(c.in, c.in + (t - starts[k]) * c.speed))
      const progress = (t - starts[k]) / len
      let stalled = false

      if (slot.video) slot.video.style.display = isVideo ? 'block' : 'none'
      if (slot.img) slot.img.style.display = isVideo ? 'none' : 'block'
      const target = isVideo ? slot.video : slot.img
      if (target) {
        target.style.objectFit = c.fit === 'cover' ? 'cover' : 'contain'
        target.style.filter = filterCss(c.filters)
        target.style.transform = motionTransform(c.motion, mode === 'show' ? progress : 0, c.flipH, c.flipV)
      }
      if (slot.bg) {
        const thumb = thumbUrl(m)
        slot.bg.style.display = c.fit === 'blur' ? 'block' : 'none'
        if (c.fit === 'blur' && slot.bg.dataset.src !== thumb) {
          slot.bg.dataset.src = thumb
          slot.bg.style.backgroundImage = `url("${thumb}")`
        }
      }
      // fade in/out from black
      let fade = 1
      if (mode === 'show') {
        const lt = t - starts[k]
        if (c.fadeIn > 0 && lt < c.fadeIn) fade = Math.min(fade, lt / c.fadeIn)
        if (c.fadeOut > 0 && len - lt < c.fadeOut) fade = Math.min(fade, (len - lt) / c.fadeOut)
      }
      slot.wrap.style.opacity = mode === 'show' ? String(opacity) : '0'
      slot.wrap.style.filter = fade < 1 ? `brightness(${Math.max(0, fade)})` : ''
      slot.wrap.style.zIndex = mode === 'show' ? (opacity < 1 ? '2' : '1') : '0'

      if (isVideo && slot.video) {
        const v = slot.video
        if (v.dataset.src !== url) {
          v.dataset.src = url
          v.src = url
          v.currentTime = mode === 'show' ? local : c.in
        }
        if (mode === 'show') {
          v.playbackRate = Math.min(16, Math.max(0.0625, c.speed))
          v.muted = !!c.muted || c.volume <= 0 || opacity < 0.5 && opacity > 0
          v.volume = Math.max(0, Math.min(1, c.volume))
          if (isPlaying) {
            if (Math.abs(v.currentTime - local) > 0.3 && !v.seeking) v.currentTime = local
            if (v.paused) v.play().catch(() => {})
            stalled = v.readyState < 3 && !v.ended
          } else {
            if (!v.paused) v.pause()
            if (Math.abs(v.currentTime - local) > 0.035 && !v.seeking) v.currentTime = local
          }
        } else {
          if (!v.paused) v.pause()
          if (Math.abs(v.currentTime - c.in) > 0.1 && !v.seeking) v.currentTime = c.in
        }
      } else if (slot.img) {
        if (slot.video && !slot.video.paused) slot.video.pause()
        if (slot.img.dataset.src !== url) {
          slot.img.dataset.src = url
          slot.img.src = url
        }
      }
      return stalled
    }

    const syncAudio = (t: number, isPlaying: boolean) => {
      const { project: p } = useStore.getState()
      const seen = new Set<string>()
      for (const a of p.audios) {
        const m = getMedia(a.mediaId)
        if (!m) continue
        seen.add(a.id)
        let el = audioEls.current.get(a.id)
        const url = mediaUrl(m)
        if (!el) {
          el = new Audio()
          el.preload = 'auto'
          audioEls.current.set(a.id, el)
        }
        if (el.dataset.src !== url) {
          el.dataset.src = url
          el.src = url
        }
        const len = a.out - a.in
        const lt = t - a.start
        const active = lt >= 0 && lt < len
        if (active && isPlaying) {
          const target = a.in + lt
          let vol = a.muted ? 0 : Math.min(1, a.volume)
          if (a.fadeIn > 0 && lt < a.fadeIn) vol *= lt / a.fadeIn
          if (a.fadeOut > 0 && len - lt < a.fadeOut) vol *= (len - lt) / a.fadeOut
          el.volume = Math.max(0, Math.min(1, vol))
          if (Math.abs(el.currentTime - target) > 0.3) el.currentTime = target
          if (el.paused) el.play().catch(() => {})
        } else if (!el.paused) {
          el.pause()
        }
      }
      for (const [id, el] of audioEls.current) {
        if (!seen.has(id)) {
          el.pause()
          audioEls.current.delete(id)
        }
      }
    }

    const tick = (now: number) => {
      const st = useStore.getState()
      const clips = st.project.clips
      const starts = clipStarts(clips)
      const endT = Math.max(mainLength(clips), projectLength(st.project))
      let t = st.playhead
      const dt = Math.min(0.1, (now - last) / 1000)
      last = now

      const cur = clipIndexAt(clips, t)
      let stalled = false
      if (cur >= 0) {
        const tl = transitionLen(clips, cur)
        const inTrans = cur > 0 && tl > 0 && t < starts[cur] + tl
        if (inTrans) {
          const p = (t - starts[cur]) / tl
          stalled = syncSlot(cur - 1, clips, starts, t, 'show', 1, st.playing) || stalled
          stalled = syncSlot(cur, clips, starts, t, 'show', Math.max(0.02, p), st.playing) || stalled
        } else {
          stalled = syncSlot(cur, clips, starts, t, 'show', 1, st.playing)
          if (cur + 1 < clips.length) syncSlot(cur + 1, clips, starts, t, 'preload', 0, false)
          else {
            const other = slots.current[(cur + 1) % 2]
            if (other.wrap) other.wrap.style.opacity = '0'
            if (other.video && !other.video.paused) other.video.pause()
          }
        }
        if (emptyRef.current) emptyRef.current.style.display = 'none'
      } else {
        for (const s of slots.current) {
          if (s.wrap) s.wrap.style.opacity = '0'
          if (s.video && !s.video.paused) s.video.pause()
        }
        if (emptyRef.current) emptyRef.current.style.display = clips.length ? 'none' : 'flex'
      }
      syncAudio(t, st.playing)

      if (st.playing) {
        if (!stalled) t += dt
        if (t >= endT - 0.001) {
          t = endT
          st.setPlaying(false)
        }
        st.setPlayhead(t)
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf)
      for (const el of audioEls.current.values()) el.pause()
    }
  }, [])

  const total = projectLength(project)
  const activeTexts = project.texts.filter((t) => playhead >= t.start && playhead < t.start + t.duration)
  const commit = useStore((s) => s.commit)
  const checkpoint = useStore((s) => s.checkpoint)
  const select = useStore((s) => s.select)

  const dragText = (e: React.PointerEvent, t: TextClip) => {
    e.stopPropagation()
    select({ kind: 'text', id: t.id })
    const stage = (e.currentTarget as HTMLElement).parentElement!.getBoundingClientRect()
    const sx = e.clientX
    const sy = e.clientY
    const ox = t.x
    const oy = t.y
    let moved = false
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - sx) / stage.width
      const dy = (ev.clientY - sy) / stage.height
      if (!moved && Math.abs(dx) + Math.abs(dy) < 0.004) return
      if (!moved) {
        moved = true
        checkpoint()
      }
      commit((p) => {
        const x = p.texts.find((q) => q.id === t.id)
        if (x) {
          x.x = Math.max(0, Math.min(1, ox + dx))
          x.y = Math.max(0, Math.min(1, oy + dy))
        }
      }, false)
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const setPlayhead = useStore((s) => s.setPlayhead)
  const setPlaying = useStore((s) => s.setPlaying)
  const stageRef = useRef<HTMLDivElement>(null)

  return (
    <div className="preview">
      <div className="preview-area" ref={areaRef} onClick={() => select(null)}>
        <div className="stage" ref={stageRef} style={{ width: size.w, height: size.h }}>
          {[0, 1].map((i) => (
            <div key={i} className="slot" ref={(el) => (slots.current[i].wrap = el)} style={{ opacity: 0 }}>
              <div className="slot-bg" ref={(el) => (slots.current[i].bg = el)} />
              <video ref={(el) => (slots.current[i].video = el)} playsInline preload="auto" />
              <img ref={(el) => (slots.current[i].img = el)} alt="" draggable={false} />
            </div>
          ))}
          <div className="stage-empty" ref={emptyRef}>
            <div className="stage-empty-logo">V</div>
            <p>Type a prompt below to generate a video, or import your own media</p>
          </div>
          {activeTexts.map((t) => (
            <div
              key={t.id}
              className={'stage-text' + (selection?.id === t.id ? ' sel' : '')}
              style={textStyle(t, size.h, playhead, size.w)}
              onPointerDown={(e) => dragText(e, t)}
              onClick={(e) => e.stopPropagation()}
            >
              {t.text}
            </div>
          ))}
        </div>
      </div>
      <PromptBar />
      <div className="preview-bar">
        <span className="tc">
          <b>{fmtTime(playhead, true)}</b> / {fmtTime(total, true)}
        </span>
        <div className="transport">
          <button className="icon-btn" title="Back 1s" onClick={() => setPlayhead(playhead - 1)}><SkipBack size={16} /></button>
          <button className="play-btn" title="Play / Pause (Space)" onClick={() => {
            if (!playing && playhead >= total - 0.01) setPlayhead(0)
            setPlaying(!playing)
          }}>
            {playing ? <Pause size={18} /> : <Play size={18} />}
          </button>
          <button className="icon-btn" title="Forward 1s" onClick={() => setPlayhead(playhead + 1)}><SkipForward size={16} /></button>
        </div>
        <div className="preview-right">
          <select
            className="ratio-select"
            value={project.aspect}
            title="Canvas ratio"
            onChange={(e) => commit((p) => { p.aspect = e.target.value })}
          >
            {ASPECTS.map((a) => <option key={a} value={a}>{a}</option>)}
          </select>
          <button className="icon-btn" title="Full screen" onClick={() => stageRef.current?.requestFullscreen?.()}>
            <Maximize2 size={15} />
          </button>
        </div>
      </div>
    </div>
  )
}
