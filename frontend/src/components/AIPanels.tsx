import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, ChevronDown, Loader2, Plus, ScanEye, Send, Sparkles, Undo2, Wand2 } from 'lucide-react'
import { getMedia, useStore, watchJob } from '../store'
import { api, mediaUrl, thumbUrl } from '../api'
import { applyOps, keepBestParts, timelineContext } from '../aiOps'
import { clipStarts, makeText } from '../timeline'
import type { Job } from '../types'
import { PRESETS, Quality, Shape, StartFrom, addMediaToTimeline, shapeForProject, startGeneration } from '../actions'

const STYLES = ['Cinematic', 'Photorealistic', 'Anime', '3D render', 'Documentary', 'Product ad', 'Drone shot', 'Slow motion', 'Vintage film', 'Neon night']
const CAMERAS = ['Static shot', 'Slow dolly in', 'Slow dolly out', 'Pan left', 'Pan right', 'Orbit around subject', 'Handheld tracking shot', 'Crane up', 'Drone flyover', 'Low angle tilt up']

function EngineStatus() {
  const status = useStore((s) => s.status)
  const set = useStore((s) => s.set)
  if (!status) return null
  const c = status.comfy
  const o = status.ollama
  return (
    <div className={'engine-card' + (c.ready ? ' ok' : '')}>
      <div className="engine-row">
        {o.online ? <CheckCircle2 size={14} className="ok-ic" /> : <AlertTriangle size={14} className="warn-ic" />}
        <span>Ollama {o.online ? `· ${o.models.length} models` : '· not running (open the Ollama app)'}</span>
      </div>
      <div className="engine-row">
        {c.ready ? <CheckCircle2 size={14} className="ok-ic" /> : <AlertTriangle size={14} className="warn-ic" />}
        <span>
          {!c.online
            ? 'AI video engine not installed / not running'
            : !c.ltxNodes
              ? 'ComfyUI is too old for LTX-Video — update it'
              : !c.checkpoints.length
                ? 'LTX-Video model not installed'
                : !c.textEncoders.length
                  ? 'T5 text encoder not installed'
                  : `LTX-Video ready · ${c.checkpoint}`}
        </span>
      </div>
      {!c.ready && (
        <div className="engine-help">
          In the Velorn folder: double-click <b>Setup AI Models.command</b> once (needs ~15 GB free), then close and reopen Velorn.
          <button className="link" onClick={() => set({ showSettings: true })}>Settings</button>
        </div>
      )}
    </div>
  )
}

export function AIVideoPanel() {
  const status = useStore((s) => s.status)
  const jobs = useStore((s) => s.jobs)
  const media = useStore((s) => s.media)
  const selection = useStore((s) => s.selection)
  const { toast } = useStore.getState()
  const [idea, setIdea] = useState('')
  const [style, setStyle] = useState('Cinematic')
  const [camera, setCamera] = useState('Slow dolly in')
  const [prompt, setPrompt] = useState('')
  const [negative, setNegative] = useState('')
  const [title, setTitle] = useState('')
  const [enhancing, setEnhancing] = useState(false)
  const [shape, setShape] = useState<Shape>(shapeForProject)
  const [preset, setPreset] = useState<Quality>('fast')
  const [seconds, setSeconds] = useState(2)
  const [startMode, setStartMode] = useState<'none' | 'playhead' | 'last' | 'image'>('none')
  const [imageId, setImageId] = useState('')
  const [continueClip, setContinueClip] = useState<string | null>(null)
  const [enhanceOut, setEnhanceOut] = useState(true)
  const [autoAdd, setAutoAdd] = useState(true)
  const [adv, setAdv] = useState(false)
  const [steps, setSteps] = useState(0)
  const [cfg, setCfg] = useState(0)
  const [seed, setSeed] = useState('')
  const [strength, setStrength] = useState(1)

  useEffect(() => {
    const h = (e: Event) => {
      setContinueClip((e as CustomEvent).detail)
      setStartMode('last')
      toast('Start image = last frame of the selected clip. Describe what happens next.')
    }
    window.addEventListener('velorn:continue', h)
    return () => window.removeEventListener('velorn:continue', h)
  }, [])

  const enhance = async () => {
    if (!idea.trim()) return toast('Write your idea first')
    setEnhancing(true)
    try {
      const r = await api.enhance(idea, style, camera)
      setPrompt(r.prompt)
      setNegative(r.negative)
      setTitle(r.title)
      toast(`Prompt written by ${r.model}`, 'success')
    } catch (e: any) {
      toast(e.message, 'error')
    } finally {
      setEnhancing(false)
    }
  }

  const generate = async () => {
    const finalPrompt = (prompt || [idea, style && `${style} style`, camera].filter(Boolean).join(', ')).trim()
    if (!finalPrompt) return toast('Write an idea or a prompt first')
    const start: StartFrom =
      startMode === 'image' ? (imageId ? { mode: 'image', mediaId: imageId } : { mode: 'none' })
        : startMode === 'last' ? { mode: 'continue', clipId: continueClip || undefined }
          : startMode === 'playhead' ? { mode: 'playhead' } : { mode: 'none' }
    if (startMode === 'image' && !imageId) return toast('Pick a photo first')
    try {
      await startGeneration({
        prompt: finalPrompt, negative, title: title || idea.slice(0, 30), shape, quality: preset, seconds, start,
        enhance: enhanceOut, autoAdd, steps, cfg, seed: seed ? Number(seed) : undefined, imageStrength: strength,
      })
      toast('Generation started — you can keep editing')
    } catch (e: any) {
      toast(e.message, 'error')
    }
  }

  const genJobs = jobs.filter((j) => j.kind === 'generate').slice(0, 6)
  const images = media.filter((m) => m.kind === 'image')
  const ollamaOnline = status?.ollama.online

  return (
    <div className="panel-body">
      <EngineStatus />
      <div className="field-label">1 · Your idea</div>
      <textarea
        className="input"
        rows={3}
        placeholder="e.g. A red sports car drifting through a rainy neon street at night"
        value={idea}
        onChange={(e) => setIdea(e.target.value)}
      />
      <div className="pill-row wrap">
        {STYLES.map((s) => (
          <button key={s} className={'pill' + (style === s ? ' on' : '')} onClick={() => setStyle(style === s ? '' : s)}>{s}</button>
        ))}
      </div>
      <select className="input" value={camera} onChange={(e) => setCamera(e.target.value)}>
        {CAMERAS.map((c) => <option key={c}>{c}</option>)}
      </select>
      <button className="btn accent wide" onClick={enhance} disabled={enhancing || !ollamaOnline} title={ollamaOnline ? '' : 'Start the Ollama app first'}>
        {enhancing ? <Loader2 size={15} className="spin" /> : <Wand2 size={15} />} Write pro prompt with Ollama
      </button>

      <div className="field-label">2 · Final prompt <span className="muted">(edit freely)</span></div>
      <textarea className="input" rows={5} placeholder="Written by AI from your idea, or type your own detailed shot description" value={prompt} onChange={(e) => setPrompt(e.target.value)} />

      <div className="field-label">3 · Start from an image <span className="muted">(more control, better motion)</span></div>
      <div className="seg small">
        {([['none', 'None'], ['playhead', 'Playhead frame'], ['last', 'Continue clip'], ['image', 'Photo']] as const).map(([k, l]) => (
          <button key={k} className={startMode === k ? 'on' : ''} onClick={() => setStartMode(k)}>{l}</button>
        ))}
      </div>
      {startMode === 'image' && (
        images.length ? (
          <div className="mini-grid">
            {images.map((m) => (
              <button key={m.id} className={'mini' + (imageId === m.id ? ' on' : '')} onClick={() => setImageId(m.id)} style={{ backgroundImage: `url("${thumbUrl(m)}")` }} title={m.name} />
            ))}
          </div>
        ) : <div className="muted small">Import a photo in Media first.</div>
      )}
      {startMode === 'last' && <div className="muted small">Uses the last frame of the selected clip, so the new clip continues it seamlessly.</div>}
      {startMode === 'playhead' && <div className="muted small">Uses the frame under the playhead as the first frame.</div>}

      <div className="field-label">4 · Format</div>
      <div className="seg small">
        {(['landscape', 'portrait', 'square'] as const).map((s) => (
          <button key={s} className={shape === s ? 'on' : ''} onClick={() => setShape(s)}>{s === 'landscape' ? '16:9' : s === 'portrait' ? '9:16' : '1:1'}</button>
        ))}
      </div>
      <div className="preset-row">
        {Object.entries(PRESETS).map(([k, p]) => (
          <button key={k} className={'preset' + (preset === k ? ' on' : '')} onClick={() => setPreset(k as Quality)}>
            <b>{p.label}</b>
            <span>{shape === 'square' ? `${p.sq}²` : `${p.long}×${p.short}`}</span>
            <small>{p.note}</small>
          </button>
        ))}
      </div>
      <label className="slider">
        <div className="slider-top"><span>Length</span><span className="slider-val">{seconds.toFixed(1)}s</span></div>
        <input type="range" min={1} max={preset === 'high' ? 4 : 6} step={0.5} value={seconds} onChange={(e) => setSeconds(+e.target.value)} />
      </label>
      <label className="check"><input type="checkbox" checked={enhanceOut} onChange={(e) => setEnhanceOut(e.target.checked)} /> Upscale 2× + smooth motion (FFmpeg post-process)</label>
      <label className="check"><input type="checkbox" checked={autoAdd} onChange={(e) => setAutoAdd(e.target.checked)} /> Add to timeline when ready</label>

      <button className="adv-toggle" onClick={() => setAdv(!adv)}>Advanced <ChevronDown size={14} style={{ transform: adv ? 'rotate(180deg)' : undefined }} /></button>
      {adv && (
        <div className="adv">
          <label className="num-field">Steps (0 = auto) <input className="input" type="number" min={0} max={60} value={steps} onChange={(e) => setSteps(+e.target.value)} /></label>
          <label className="num-field">CFG (0 = auto) <input className="input" type="number" min={0} max={10} step={0.5} value={cfg} onChange={(e) => setCfg(+e.target.value)} /></label>
          <label className="num-field">Seed (empty = random) <input className="input" value={seed} onChange={(e) => setSeed(e.target.value.replace(/[^0-9]/g, ''))} /></label>
          {startMode !== 'none' && (
            <label className="num-field">Image strength <input className="input" type="number" min={0.1} max={1} step={0.05} value={strength} onChange={(e) => setStrength(+e.target.value)} /></label>
          )}
          <label className="num-field wide">Negative prompt <textarea className="input" rows={2} value={negative} onChange={(e) => setNegative(e.target.value)} /></label>
        </div>
      )}

      <button className="btn primary wide big" onClick={generate}>
        <Sparkles size={16} /> Generate video
      </button>
      <div className="muted small center">Runs fully on your Mac with LTX-Video. A 2-second clip can take several minutes.</div>

      {genJobs.length > 0 && <div className="panel-sub">Generations</div>}
      {genJobs.map((j) => <GenJob key={j.id} j={j} />)}
    </div>
  )
}

function GenJob({ j }: { j: Job }) {
  const m = j.result?.media ? getMedia(j.result.media.id) || j.result.media : null
  return (
    <div className={'job-card ' + j.status}>
      <div className="job-top">
        <b>{j.title}</b>
        {j.status === 'running' || j.status === 'queued' ? <Loader2 size={14} className="spin" /> : null}
      </div>
      {(j.status === 'running' || j.status === 'queued') && (
        <>
          <div className="bar"><div style={{ width: `${Math.round(j.progress * 100)}%` }} /></div>
          <div className="muted small">{j.message}</div>
        </>
      )}
      {j.status === 'error' && <div className="err small">{j.error}</div>}
      {j.status === 'done' && m && (
        <div className="job-result">
          <video src={mediaUrl(m)} muted loop autoPlay playsInline />
          <button className="btn" onClick={() => addMediaToTimeline(m)}><Plus size={14} /> Add</button>
        </div>
      )}
    </div>
  )
}

// ------------------------------------------------------------------ AI assist
type ChatMsg = { role: 'user' | 'ai'; text: string; undo?: boolean; jobId?: string; prompt?: string; stage?: string }
const chatLog: ChatMsg[] = []

// detects "make me a video of …" in English, Bangla and Banglish
const GEN_RE = /\b(generate|create|render|produce)\b.{0,40}\b(video|clip|footage|scene|shot|animation)\b|\bmake\b.{0,12}\b(a|an|new|another)\b.{0,30}\b(video|clip|footage|animation)\b|\b(video|clip)\s+(of|showing|about)\b|(video|clip|bhidio)\s*(ta|ti)?\s*(banao|banau|banaw|bana|toiri|tairi|generate|create|kor)|ভিডিও|বানাও|বানান|তৈরি/i

const EXAMPLES = [
  'Generate a 3 second video of ocean waves crashing on rocks at golden hour',
  'ekta video banao: Dhaka er rastay brishti, rickshaw cholche, cinematic',
  'Continue the selected clip: the camera slowly flies up into the clouds',
  'Make it a 9:16 reel with smooth fade transitions',
  'Add a big title "Summer Vibes" at the start for 3 seconds',
  'Give every clip a cinematic look and a slow zoom in',
  'Shorten the whole video to 15 seconds',
  'Make clip 2 slow motion and mute it',
]

export function AssistPanel() {
  const [, force] = useState(0)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [minScore, setMinScore] = useState(6)
  const status = useStore((s) => s.status)
  const selection = useStore((s) => s.selection)
  const project = useStore((s) => s.project)
  const analyses = useStore((s) => s.analyses)
  const jobs = useStore((s) => s.jobs)
  const logRef = useRef<HTMLDivElement>(null)
  const { toast, commit, undo } = useStore.getState()

  useEffect(() => {
    logRef.current?.scrollTo(0, logRef.current.scrollHeight)
  })

  const runGenerate = async (op: any, userText: string) => {
    const msg: ChatMsg = { role: 'ai', text: '', stage: 'Writing a pro prompt with Ollama…' }
    chatLog.push(msg)
    force((x) => x + 1)
    let prompt = String(op.prompt || userText)
    let negative = ''
    let title = ''
    try {
      const r = await api.enhance(prompt, op.style || 'Cinematic', op.camera || '')
      prompt = r.prompt
      negative = r.negative
      title = r.title
    } catch {
      /* Ollama offline: use the text as written */
    }
    msg.prompt = prompt
    msg.stage = 'Sending to LTX-Video…'
    force((x) => x + 1)
    const start: StartFrom = op.start === 'continue' ? { mode: 'continue' } : op.start === 'playhead' ? { mode: 'playhead' } : { mode: 'none' }
    const shape: Shape | undefined = ['landscape', 'portrait', 'square'].includes(op.shape) ? op.shape : undefined
    const quality: Quality = ['fast', 'balanced', 'high'].includes(op.quality) ? op.quality : 'fast'
    try {
      const job = await startGeneration({
        prompt, negative, title, shape, quality, seconds: Number(op.seconds) || 3, start, enhance: true, autoAdd: true,
        onDone: () => force((x) => x + 1),
      })
      msg.jobId = job.id
      msg.stage = undefined
      msg.text = `Generating “${title || 'your clip'}” — it will be added to the timeline when ready.`
    } catch (e: any) {
      msg.stage = undefined
      msg.text = '⚠️ ' + e.message
    }
    force((x) => x + 1)
  }

  const send = async (msg?: string) => {
    const q = (msg ?? text).trim()
    if (!q) return
    setText('')
    chatLog.push({ role: 'user', text: q })
    force((x) => x + 1)
    setBusy(true)
    try {
      const st = useStore.getState()
      let ops: any[] = []
      let reply = ''
      if (status?.ollama.online) {
        try {
          const r = await api.command(q, timelineContext(st.project, st.selection, st.playhead))
          ops = r.ops
          reply = r.reply
        } catch (e: any) {
          reply = '⚠️ ' + e.message
        }
      }
      let gens = ops.filter((o) => o.op === 'generate_video')
      const edits = ops.filter((o) => o.op !== 'generate_video')
      // safety net: the request clearly asks for new footage but the model didn't say so
      if (!gens.length && !edits.length && GEN_RE.test(q)) {
        gens = [{ op: 'generate_video', prompt: q, start: /continue|selected clip|ager clip/i.test(q) ? 'continue' : 'none' }]
      }
      let n = 0
      if (edits.length) commit((p) => { n = applyOps(p, edits, st.selection) })
      if (n || (!gens.length && reply)) {
        chatLog.push({ role: 'ai', text: (reply || 'Done.') + (n ? ` (${n} change${n > 1 ? 's' : ''})` : ''), undo: n > 0 })
      } else if (!gens.length) {
        chatLog.push({ role: 'ai', text: status?.ollama.online ? "I couldn't turn that into an edit." : 'Open the Ollama app to edit by typing. To make a video, start with “Generate a video of …”.' })
      }
      setBusy(false)
      force((x) => x + 1)
      for (const g of gens.slice(0, 3)) await runGenerate(g, q)
    } finally {
      setBusy(false)
      force((x) => x + 1)
    }
  }

  const clip = selection?.kind === 'clip' ? project.clips.find((c) => c.id === selection.id) : undefined
  const media = clip ? getMedia(clip.mediaId) : undefined
  const analysis = clip ? analyses[clip.mediaId] : undefined
  const analyzing = jobs.find((j) => j.kind === 'analyze' && (j.status === 'running' || j.status === 'queued'))

  const analyze = async () => {
    if (!clip || media?.kind !== 'video') return toast('Select a video clip on the timeline')
    try {
      const job = await api.analyze(clip.mediaId, 8)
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

  const keepBest = () => {
    if (!clip || !analysis) return
    let n = 0
    commit((p) => { n = keepBestParts(p, clip.id, analysis, minScore) })
    toast(n ? `Kept ${n} best part${n > 1 ? 's' : ''}` : 'No part reached that score', n ? 'success' : 'info')
  }

  return (
    <div className="panel-body assist">
      {!status?.ollama.online && <div className="engine-card"><AlertTriangle size={14} className="warn-ic" /> Open the Ollama app to use AI Assist.</div>}
      <div className="panel-sub">Type to generate or edit</div>
      <div className="chat" ref={logRef}>
        {!chatLog.length && (
          <div className="chat-empty">
            Describe a new video to generate it, or tell Velorn what to change — your local model ({status?.settings.prompt_model || 'gemma3:4b'}) does the rest.
            <div className="pill-row wrap">
              {EXAMPLES.map((e) => <button key={e} className="pill" onClick={() => send(e)}>{e}</button>)}
            </div>
          </div>
        )}
        {chatLog.map((m, i) => (
          <div key={i} className={'bubble ' + m.role + (m.jobId || m.stage ? ' gen' : '')}>
            {m.stage && <span className="row"><Loader2 size={13} className="spin" /> {m.stage}</span>}
            {m.text}
            {m.prompt && <details className="gen-prompt"><summary>Prompt</summary>{m.prompt}</details>}
            {m.jobId && <ChatJob id={m.jobId} />}
            {m.undo && i === chatLog.length - 1 && (
              <button className="link" onClick={() => { undo(); m.undo = false; force((x) => x + 1) }}><Undo2 size={12} /> Undo</button>
            )}
          </div>
        ))}
        {busy && <div className="bubble ai"><Loader2 size={14} className="spin" /> thinking…</div>}
      </div>
      <div className="chat-input">
        <input className="input" placeholder="Edit or generate: “make a video of…”, “add fade transitions”" value={text} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') send() }} />
        <button className="btn primary" onClick={() => send()} disabled={busy}><Send size={15} /></button>
      </div>

      <div className="panel-sub">Smart scene analysis <span className="muted">({status?.settings.vision_model || 'qwen3-vl:4b'})</span></div>
      {!clip ? (
        <div className="muted small">Select a video clip on the timeline.</div>
      ) : (
        <>
          <button className="btn wide" onClick={analyze} disabled={!!analyzing}>
            {analyzing ? <Loader2 size={15} className="spin" /> : <ScanEye size={15} />} {analyzing ? `${analyzing.message || 'Analyzing…'}` : 'Analyze selected clip'}
          </button>
          {analyzing && <div className="bar"><div style={{ width: `${Math.round(analyzing.progress * 100)}%` }} /></div>}
          {analysis && (
            <div className="analysis">
              <p><b>{analysis.title || 'Summary'}</b>{analysis.mood ? <span className="badge">{analysis.mood}</span> : null}</p>
              <p className="muted">{analysis.summary}</p>
              <div className="scores">
                {analysis.frames.map((f, i) => (
                  <div key={i} className="score" title={`${f.time}s — ${f.description}`}>
                    <div className="score-bar" style={{ height: `${f.score * 10}%`, background: f.score >= minScore ? 'var(--accent)' : '#555' }} />
                    <span>{f.score}</span>
                  </div>
                ))}
              </div>
              <label className="slider">
                <div className="slider-top"><span>Keep shots scoring at least</span><span className="slider-val">{minScore}/10</span></div>
                <input type="range" min={1} max={10} step={1} value={minScore} onChange={(e) => setMinScore(+e.target.value)} />
              </label>
              <div className="grid2">
                <button className="btn accent" onClick={keepBest}><Sparkles size={14} /> Keep best parts</button>
                <button className="btn" onClick={() => {
                  const st = useStore.getState()
                  const t = makeText(st.playhead, { text: analysis.title || 'Title', font: 'impact', size: 0.1, y: 0.45, animation: 'slide-up' })
                  commit((p) => { p.texts.push(t) })
                }}>Use title as text</button>
              </div>
              {analysis.suggestions.length > 0 && (
                <ul className="suggest">{analysis.suggestions.map((s, i) => <li key={i}>{s}</li>)}</ul>
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}

function ChatJob({ id }: { id: string }) {
  const j = useStore((s) => s.jobs.find((x) => x.id === id))
  if (!j) return null
  if (j.status === 'error') return <div className="err small" style={{ width: '100%' }}>{j.error}</div>
  if (j.status !== 'done') {
    return (
      <div style={{ width: '100%' }}>
        <div className="bar"><div style={{ width: `${Math.round(j.progress * 100)}%` }} /></div>
        <div className="muted small">{j.message}</div>
      </div>
    )
  }
  const m = j.result?.media ? getMedia(j.result.media.id) || j.result.media : null
  return m ? (
    <div className="job-result" style={{ width: '100%' }}>
      <video src={mediaUrl(m)} muted loop autoPlay playsInline />
      <span className="muted small">Added to the timeline ✓<br />{j.result.seconds}s to generate</span>
    </div>
  ) : null
}
