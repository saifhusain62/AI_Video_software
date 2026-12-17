import { useEffect, useRef, useState } from 'react'
import { useStore } from './store'
import { api } from './api'
import { newProject, projectLength } from './timeline'
import LeftPanel from './components/LeftPanel'
import Preview from './components/Preview'
import Inspector from './components/Inspector'
import Timeline, { deleteSelection, duplicateSelection, splitSelection } from './components/Timeline'
import { ExportDialog, SettingsDialog, TopBar, Toasts } from './components/Chrome'

export default function App() {
  const project = useStore((s) => s.project)
  const loaded = useStore((s) => s.loaded)
  const showExport = useStore((s) => s.showExport)
  const showSettings = useStore((s) => s.showSettings)
  const media = useStore((s) => s.media)
  const [tlH, setTlH] = useState(() => Number(localStorage.getItem('velorn.tlH')) || 290)
  const [offline, setOffline] = useState(false)

  // boot: status, media, last project
  useEffect(() => {
    const s = useStore.getState()
    ;(async () => {
      await Promise.all([s.refreshStatus(), s.refreshMedia()])
      try {
        const list = await api.projects()
        if (list.length) s.loadProject(await api.project(list[0].id))
        else {
          const p = newProject('My first project')
          await api.saveProject(p)
          s.loadProject(p)
        }
      } catch {
        setOffline(true)
      }
      useStore.setState({ loaded: true })
    })()
    const iv = setInterval(() => s.refreshStatus(), 8000)
    return () => clearInterval(iv)
  }, [])

  // refresh media while previews are being prepared
  useEffect(() => {
    if (!media.some((m) => m.status === 'processing')) return
    const iv = setInterval(() => useStore.getState().refreshMedia(), 2000)
    return () => clearInterval(iv)
  }, [media])

  // autosave
  const saveTimer = useRef<number>()
  useEffect(() => {
    if (!loaded) return
    clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => {
      api.saveProject(project).then(() => setOffline(false)).catch(() => setOffline(true))
    }, 700)
  }, [project, loaded])

  // keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target as HTMLElement)?.isContentEditable) return
      const s = useStore.getState()
      const mod = e.metaKey || e.ctrlKey
      if (e.code === 'Space') {
        e.preventDefault()
        if (!s.playing && s.playhead >= projectLength(s.project) - 0.01) s.setPlayhead(0)
        s.setPlaying(!s.playing)
      } else if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        e.shiftKey ? s.redo() : s.undo()
      } else if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault()
        s.redo()
      } else if (mod && e.key.toLowerCase() === 'd') {
        e.preventDefault()
        duplicateSelection()
      } else if (mod && e.key.toLowerCase() === 'e') {
        e.preventDefault()
        s.set({ showExport: true })
      } else if (!mod && e.key.toLowerCase() === 's') {
        splitSelection()
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        deleteSelection()
      } else if (e.key === 'ArrowLeft') {
        s.setPlayhead(s.playhead - (e.shiftKey ? 1 : 1 / 30))
      } else if (e.key === 'ArrowRight') {
        s.setPlayhead(s.playhead + (e.shiftKey ? 1 : 1 / 30))
      } else if (e.key === 'Home') {
        s.setPlayhead(0)
      } else if (e.key === 'End') {
        s.setPlayhead(projectLength(s.project))
      } else if (e.key === 'Escape') {
        s.select(null)
      } else if (e.key === '=' || e.key === '+') {
        s.setZoom(s.zoom * 1.25)
      } else if (e.key === '-') {
        s.setZoom(s.zoom / 1.25)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const startResize = (e: React.PointerEvent) => {
    e.preventDefault()
    const sy = e.clientY
    const h0 = tlH
    const mv = (ev: PointerEvent) => {
      const h = Math.max(170, Math.min(window.innerHeight - 260, h0 - (ev.clientY - sy)))
      setTlH(h)
      localStorage.setItem('velorn.tlH', String(h))
    }
    const up = () => {
      window.removeEventListener('pointermove', mv)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', mv)
    window.addEventListener('pointerup', up)
  }

  return (
    <div className="app" style={{ gridTemplateRows: `48px minmax(0,1fr) 6px ${tlH}px` }}>
      <TopBar />
      <div className="workspace">
        <LeftPanel />
        <Preview />
        <Inspector />
      </div>
      <div className="resize-h" onPointerDown={startResize} />
      <Timeline />
      {showExport && <ExportDialog />}
      {showSettings && <SettingsDialog />}
      {offline && <div className="offline">Velorn server is not responding — keep the Velorn window (Terminal) open.</div>}
      <Toasts />
    </div>
  )
}
