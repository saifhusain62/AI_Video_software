import { useEffect, useRef, useState } from 'react'
import { ArrowUp, Loader2, MessageSquare, Sparkles, Undo2 } from 'lucide-react'
import { useStore } from '../store'
import { api } from '../api'
import { runPrompt, useMagic, PromptMode } from '../magic'
import type { Quality } from '../actions'

const MODES: { id: PromptMode; label: string; tip: string }[] = [
  { id: 'auto', label: 'Auto', tip: 'Edits your timeline — or generates a new video when the timeline is empty or you ask for new footage' },
  { id: 'generate', label: 'Generate', tip: 'Always make new AI footage from your prompt' },
  { id: 'edit', label: 'Edit', tip: 'Only change the clips already on the timeline' },
]

export default function PromptBar() {
  const { busy, status, progress, log, mode, quality, exact } = useMagic()
  const empty = useStore((s) => s.project.clips.length === 0)
  const memFree = useStore((s) => s.status?.memFree)
  const videoName = useStore((s) => s.status?.video?.name || 'the AI video model')
  const [text, setText] = useState('')
  const ta = useRef<HTMLTextAreaElement>(null)
  const last = [...log].reverse().find((m) => m.role === 'ai' && m.text)

  useEffect(() => {
    const el = ta.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(120, el.scrollHeight) + 'px'
  }, [text])

  const send = () => {
    const q = text.trim()
    if (!q || busy) return
    setText('')
    runPrompt(q)
  }

  const willGenerate = mode === 'generate' || (mode === 'auto' && empty)
  const placeholder = willGenerate
    ? 'Describe the video to generate — e.g. “Cox’s Bazar beach at sunset, drone shot, waves rolling in”'
    : 'Tell Velorn what to do — “make it a 9:16 reel with fades”, “add a title”, or “generate a shot of …”'

  return (
    <div className="magic">
      {busy && (
        <div className="magic-status">
          <Loader2 size={13} className="spin" />
          <span>{status || 'Working…'}</span>
          {progress !== null && <div className="bar"><div style={{ width: `${Math.round(progress * 100)}%` }} /></div>}
          <button className="link" onClick={() => {
            useStore.getState().jobs.filter((j) => j.kind === 'generate' && (j.status === 'running' || j.status === 'queued'))
              .forEach((j) => api.cancelJob(j.id).catch(() => {}))
          }}>Cancel</button>
        </div>
      )}
      {!busy && last && (
        <div className={'magic-last' + (last.error ? ' err' : '')}>
          <span>{last.text}</span>
          {last.undo && <button className="link" onClick={() => { useStore.getState().undo(); last.undo = false; useMagic.setState({ log: [...log] }) }}><Undo2 size={12} /> Undo</button>}
          <button className="link" onClick={() => useStore.getState().setLeftTab('assist')}><MessageSquare size={12} /> History</button>
        </div>
      )}
      <div className={'magic-box' + (busy ? ' busy' : '')}>
        <Sparkles size={17} className="magic-ic" />
        <textarea
          ref={ta}
          rows={1}
          value={text}
          placeholder={placeholder}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              send()
            }
          }}
        />
        <div className="magic-opts">
          <div className="seg tiny">
            {MODES.map((m) => (
              <button key={m.id} className={mode === m.id ? 'on' : ''} title={m.tip} onClick={() => useMagic.setState({ mode: m.id })}>{m.label}</button>
            ))}
          </div>
          {mode !== 'edit' && (
            <label className="exact-toggle" title="On: your words go to the video model as written (only translated to English). Off: the local AI adds clear visual detail without adding anything new.">
              <input type="checkbox" checked={exact} onChange={(e) => useMagic.setState({ exact: e.target.checked })} /> Exact
            </label>
          )}
          {mode !== 'edit' && (
            <select className="mini-select" value={quality} title="Video quality (Fast is safest on a 16 GB Mac)" onChange={(e) => useMagic.setState({ quality: e.target.value as Quality })}>
              <option value="fast">Fast</option>
              <option value="balanced">Balanced</option>
              <option value="high">High</option>
            </select>
          )}
          <button className="magic-send" disabled={busy || !text.trim()} onClick={send} title="Send (Enter)">
            {busy ? <Loader2 size={16} className="spin" /> : <ArrowUp size={17} />}
          </button>
        </div>
      </div>
      {willGenerate && typeof memFree === 'number' && memFree < 25 && (
        <div className="magic-warn">⚠️ Only {memFree}% memory free. Quit Docker Desktop, extra Chrome tabs and other heavy apps before generating — on a 16 GB Mac video generation needs most of the Mac's memory.</div>
      )}
      <div className="magic-hint">
        {willGenerate ? `🎬 Will generate a new video with ${videoName}` : '✂️ Will edit your timeline (asks for new footage only if you do)'} · Enter to send · Shift+Enter new line
      </div>
    </div>
  )
}
