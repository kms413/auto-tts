import { Download, Film, Minus, Plus, Sparkles, X } from 'lucide-react'
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react'

import { exportTimeline } from '../api'
import { useT } from '../i18n/t'
import type { Job, JobMerge, JobStatus } from '../types'
import { estimateSpeechDurationMs, formatTimelineTime } from '../utils/subtitles'
import AudioPlayer from './AudioPlayer'

interface Props {
  open: boolean
  jobIds: string[]
  initialJobs: Job[]
  jobs: Job[]
  onClose: () => void
}

interface TimelineItem {
  id: string
  text: string
  status: JobStatus
  durationMs: number
  startMs: number
  progress: number
  estimated: boolean
  audioUrl: string | null
  srtUrl: string | null
}

const DEFAULT_GAP_MS = 180
const DEFAULT_ZOOM = 72
const SNAP_MS = 10
const GAP_OPTIONS = [0, 120, 180, 300, 500, 1000]

function itemDuration(job: Job | undefined): { durationMs: number; estimated: boolean } {
  if (job?.status === 'completed' && job.duration_ms > 0) {
    return { durationMs: job.duration_ms, estimated: false }
  }
  return { durationMs: estimateSpeechDurationMs(job?.text ?? '', job?.rate ?? 0), estimated: true }
}

function makeItem(job: Job | undefined, id: string, startMs: number): TimelineItem {
  const duration = itemDuration(job)
  return {
    id,
    text: job?.text ?? '',
    status: job?.status ?? 'pending',
    durationMs: duration.durationMs,
    startMs,
    progress: job?.progress ?? 0,
    estimated: duration.estimated,
    audioUrl: job?.audio_url ?? null,
    srtUrl: job?.srt_url ?? null,
  }
}

function packItems(items: TimelineItem[], gapMs: number): TimelineItem[] {
  let cursor = 0
  return items.map((item, index) => {
    const startMs = index === 0 ? 0 : cursor + gapMs
    cursor = startMs + item.durationMs
    return { ...item, startMs }
  })
}

function TimeField({
  label,
  valueMs,
  onCommit,
}: {
  label: string
  valueMs: number
  onCommit: (value: number) => void
}) {
  const [draft, setDraft] = useState(() => formatTimelineTime(valueMs))
  const [focused, setFocused] = useState(false)

  useEffect(() => {
    if (!focused) setDraft(formatTimelineTime(valueMs))
  }, [focused, valueMs])

  function commit() {
    setFocused(false)
    const trimmed = draft.trim()
    const match = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?$/.exec(trimmed)
    if (match) {
      const [, hours, minutes, seconds, millis] = match
      const value =
        (Number(hours ?? 0) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000 +
        Number((millis ?? '').padEnd(3, '0'))
      onCommit(value)
      return
    }
    const numeric = Number(trimmed)
    if (Number.isFinite(numeric)) onCommit(Math.round(numeric))
    else setDraft(formatTimelineTime(valueMs))
  }

  return (
    <label className="tl-time-field">
      <span>{label}</span>
      <input
        value={draft}
        inputMode="decimal"
        onFocus={() => setFocused(true)}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            event.currentTarget.blur()
          }
          if (event.key === 'Escape') {
            event.preventDefault()
            setDraft(formatTimelineTime(valueMs))
            event.currentTarget.blur()
          }
        }}
      />
    </label>
  )
}

function TimelineEditor({ open, jobIds, initialJobs, jobs, onClose }: Props) {
  const t = useT()
  const [items, setItems] = useState<TimelineItem[]>([])
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [zoom, setZoom] = useState(DEFAULT_ZOOM)
  const [defaultGapMs, setDefaultGapMs] = useState(DEFAULT_GAP_MS)
  const [exporting, setExporting] = useState(false)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [exportResult, setExportResult] = useState<JobMerge | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [viewport, setViewport] = useState({ startMs: 0, endMs: 12_000 })
  const stageScrollRef = useRef<HTMLDivElement>(null)
  const scrollFrame = useRef<number | null>(null)
  const editedByUser = useRef(false)
  const dragState = useRef<{ index: number; clientX: number; startMs: number } | null>(null)
  const dragFrame = useRef<number | null>(null)
  const pendingDrag = useRef<{ index: number; targetStartMs: number } | null>(null)

  const latestJobs = useMemo(() => {
    const map = new Map<string, Job>()
    for (const job of initialJobs) map.set(job.id, job)
    for (const job of jobs) map.set(job.id, job)
    return map
  }, [initialJobs, jobs])

  const idsKey = jobIds.join('|')

  useEffect(() => {
    if (!open) return
    editedByUser.current = false
    setExportResult(null)
    setError(null)
    setSelectedIndex(0)
    if (jobIds.length === 0) {
      setItems([])
      return
    }
    let cursor = 0
    const next = jobIds.map((id, index) => {
      const item = makeItem(latestJobs.get(id), id, 0)
      const startMs = index === 0 ? 0 : cursor + DEFAULT_GAP_MS
      cursor = startMs + item.durationMs
      return { ...item, startMs }
    })
    setItems(next)
    // The modal should only reset when a different set of clips is opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idsKey, open])

  useEffect(() => {
    if (!open) return
    setItems((previous) => {
      if (previous.length === 0) return previous
      let changed = false
      const next = previous.map((item) => {
        const job = latestJobs.get(item.id)
        if (!job) return item
        const duration = itemDuration(job)
        const status = job.status
        const progress = job.progress
        const text = job.text || item.text
        if (
          item.status === status &&
          item.durationMs === duration.durationMs &&
          item.estimated === duration.estimated &&
          item.progress === progress &&
          item.text === text &&
          item.audioUrl === (job.audio_url ?? null) &&
          item.srtUrl === (job.srt_url ?? null)
        ) {
          return item
        }
        changed = true
        return {
          ...item,
          text,
          status,
          progress,
          durationMs: duration.durationMs,
          estimated: duration.estimated,
          audioUrl: job.audio_url,
          srtUrl: job.srt_url,
        }
      })
      if (!changed) return previous
      return editedByUser.current ? next : packItems(next, defaultGapMs)
    })
  }, [defaultGapMs, latestJobs, open])

  useEffect(() => {
    if (!open) return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose, open])

  useEffect(
    () => () => {
      if (dragFrame.current !== null) window.cancelAnimationFrame(dragFrame.current)
    },
    [],
  )

  const totalMs = useMemo(
    () => items.reduce((maximum, item) => Math.max(maximum, item.startMs + item.durationMs), 0),
    [items],
  )
  const readyCount = items.filter((item) => item.status === 'completed' && item.audioUrl).length
  const allReady = items.length > 0 && readyCount === items.length
  const selected = items[selectedIndex] ?? null
  const previousEndMs =
    selectedIndex > 0 && items[selectedIndex - 1]
      ? items[selectedIndex - 1].startMs + items[selectedIndex - 1].durationMs
      : 0
  const selectedGapMs = selected ? Math.max(0, selected.startMs - previousEndMs) : 0
  const timelineWidth = Math.max(760, (totalMs / 1000) * zoom + 120)
  const tickMs = useMemo(() => {
    const candidates = [500, 1000, 2000, 5000, 10_000, 15_000, 30_000, 60_000, 120_000, 300_000, 600_000]
    let interval = candidates.find((candidate) => (candidate / 1000) * zoom >= 68) ?? candidates[candidates.length - 1]
    // Very long articles must not create thousands of ruler nodes.
    while (totalMs / interval > 260) interval *= 2
    return interval
  }, [totalMs, zoom])
  const ticks = useMemo(() => {
    const result: number[] = []
    const limit = Math.max(tickMs, Math.ceil(totalMs / tickMs) * tickMs)
    for (let value = 0; value <= limit; value += tickMs) result.push(value)
    return result
  }, [tickMs, totalMs])

  const updateViewport = useCallback(() => {
    const element = stageScrollRef.current
    if (!element) return
    const overscanMs = 1800
    const startMs = Math.max(0, ((element.scrollLeft - 24) / zoom) * 1000 - overscanMs)
    const endMs = Math.max(startMs + 4000, ((element.scrollLeft + element.clientWidth - 24) / zoom) * 1000 + overscanMs)
    setViewport((previous) =>
      Math.abs(previous.startMs - startMs) < 4 && Math.abs(previous.endMs - endMs) < 4
        ? previous
        : { startMs, endMs },
    )
  }, [zoom])

  useLayoutEffect(() => {
    if (!open) return
    updateViewport()
    const element = stageScrollRef.current
    if (!element) return
    const observer = new ResizeObserver(updateViewport)
    observer.observe(element)
    return () => {
      observer.disconnect()
      if (scrollFrame.current !== null) window.cancelAnimationFrame(scrollFrame.current)
    }
  }, [open, updateViewport])

  const visibleClipIndices = useMemo(() => {
    const indices: number[] = []
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index]
      if (item.startMs + item.durationMs < viewport.startMs) continue
      if (item.startMs > viewport.endMs) break
      indices.push(index)
    }
    return indices
  }, [items, viewport.endMs, viewport.startMs])

  useEffect(() => {
    setPreviewOpen(false)
  }, [selectedIndex])

  const clearOutput = useCallback(() => {
    setExportResult(null)
    setError(null)
  }, [])

  const markEdited = useCallback(() => {
    editedByUser.current = true
    clearOutput()
  }, [clearOutput])

  const moveItemTo = useCallback(
    (index: number, targetStartMs: number, snapToGrid = true) => {
      setItems((previous) => {
        const item = previous[index]
        if (!item) return previous
        const previousEnd = index > 0 ? previous[index - 1].startMs + previous[index - 1].durationMs : 0
        const rounded = snapToGrid ? Math.round(targetStartMs / SNAP_MS) * SNAP_MS : Math.round(targetStartMs)
        const nextStart = Math.max(previousEnd, rounded)
        const delta = nextStart - item.startMs
        if (delta === 0) return previous
        return previous.map((entry, entryIndex) =>
          entryIndex >= index ? { ...entry, startMs: Math.max(0, entry.startMs + delta) } : entry,
        )
      })
      markEdited()
    },
    [markEdited],
  )

  function setSelectedStart(value: number) {
    if (selectedIndex < items.length) moveItemTo(selectedIndex, value)
  }

  function setSelectedGap(value: number) {
    if (selectedIndex < items.length) moveItemTo(selectedIndex, previousEndMs + Math.max(0, value), false)
  }

  function repack() {
    editedByUser.current = true
    setItems((previous) => packItems(previous, defaultGapMs))
    clearOutput()
  }

  function handleStageScroll() {
    if (scrollFrame.current !== null) return
    scrollFrame.current = window.requestAnimationFrame(() => {
      scrollFrame.current = null
      updateViewport()
    })
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>, index: number) {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    setSelectedIndex(index)
    dragState.current = { index, clientX: event.clientX, startMs: items[index].startMs }
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // Synthetic pointers (and some older browsers) cannot be captured; the
      // clip still selects and can be moved with the precise inputs.
    }
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragState.current
    if (!drag) return
    const deltaMs = ((event.clientX - drag.clientX) / zoom) * 1000
    pendingDrag.current = { index: drag.index, targetStartMs: drag.startMs + deltaMs }
    // Coalesce pointer events to one state commit per animation frame.
    if (dragFrame.current === null) {
      dragFrame.current = window.requestAnimationFrame(() => {
        dragFrame.current = null
        const pending = pendingDrag.current
        pendingDrag.current = null
        if (pending) moveItemTo(pending.index, pending.targetStartMs)
      })
    }
  }

  function handlePointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    if (!dragState.current) return
    dragState.current = null
    if (dragFrame.current !== null) {
      window.cancelAnimationFrame(dragFrame.current)
      dragFrame.current = null
    }
    const pending = pendingDrag.current
    pendingDrag.current = null
    if (pending) moveItemTo(pending.index, pending.targetStartMs)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  async function handleExport() {
    if (!allReady || items.length === 0) return
    setExporting(true)
    setError(null)
    try {
      const result = await exportTimeline(
        items.map((item) => ({ id: item.id, start_ms: Math.round(item.startMs) })),
      )
      setExportResult(result)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setExporting(false)
    }
  }

  if (!open) return null

  return (
    <div className="timeline-overlay" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="timeline-modal" role="dialog" aria-modal="true" aria-label={t('timeline.title')}>
        <header className="timeline-head">
          <div className="timeline-head__title">
            <span className="timeline-head__mark" aria-hidden="true">
              <Film size={16} />
            </span>
            <div>
              <p className="micro-label">{t('timeline.kicker')}</p>
              <h2>{t('timeline.title')}</h2>
            </div>
          </div>
          <div className="timeline-head__stats">
            <span>{t('timeline.clipCount', { count: items.length })}</span>
            <strong>{formatTimelineTime(totalMs)}</strong>
            <button className="timeline-close" aria-label={t('timeline.close')} title={t('timeline.close')} onClick={onClose}>
              <X size={16} />
            </button>
          </div>
        </header>

        <div className="timeline-toolbar">
          <div className="timeline-toolbar__group">
            <span className="timeline-tool__label">{t('timeline.zoom')}</span>
            <button
              className="timeline-icon-btn"
              aria-label={t('timeline.zoomOut')}
              onClick={() => setZoom((value) => Math.max(24, Math.round(value / 1.25)))}
            >
              <Minus size={12} />
            </button>
            <input
              className="timeline-zoom"
              type="range"
              min={24}
              max={220}
              step={4}
              value={zoom}
              aria-label={t('timeline.zoom')}
              onChange={(event) => setZoom(Number(event.target.value))}
            />
            <button
              className="timeline-icon-btn"
              aria-label={t('timeline.zoomIn')}
              onClick={() => setZoom((value) => Math.min(220, Math.round(value * 1.25)))}
            >
              <Plus size={12} />
            </button>
          </div>

          <div className="timeline-toolbar__group">
            <label className="timeline-gap-select">
              <span className="timeline-tool__label">{t('timeline.defaultGap')}</span>
              <select value={defaultGapMs} onChange={(event) => setDefaultGapMs(Number(event.target.value))}>
                {GAP_OPTIONS.map((gap) => (
                  <option key={gap} value={gap}>
                    {gap} ms
                  </option>
                ))}
              </select>
            </label>
            <button className="timeline-tool-btn" onClick={repack}>
              <Sparkles size={12} />
              {t('timeline.repack')}
            </button>
          </div>

          <span className="timeline-toolbar__hint">{t('timeline.dragHint')}</span>
        </div>

        <div className="timeline-workspace">
          <aside className="timeline-inspector">
            {selected ? (
              <>
                <div className="timeline-inspector__head">
                  <span className="micro-label">{t('timeline.clip', { index: selectedIndex + 1, count: items.length })}</span>
                  <span className={`timeline-ready timeline-ready--${selected.status}`}>
                    <i aria-hidden="true" />
                    {t(selected.status === 'completed' ? 'timeline.ready' : selected.status === 'failed' ? 'timeline.failed' : 'timeline.rendering')}
                  </span>
                </div>
                <p className="timeline-inspector__text">{selected.text}</p>

                <div className="timeline-times">
                  <TimeField label={t('timeline.start')} valueMs={selected.startMs} onCommit={setSelectedStart} />
                  <div className="timeline-time-readout">
                    <span>{t('timeline.end')}</span>
                    <strong>{formatTimelineTime(selected.startMs + selected.durationMs)}</strong>
                  </div>
                  <div className="timeline-time-readout">
                    <span>{t('timeline.duration')}</span>
                    <strong>
                      {formatTimelineTime(selected.durationMs)}
                      {selected.estimated && <em>{t('timeline.estimated')}</em>}
                    </strong>
                  </div>
                </div>

                <label className="timeline-gap-field">
                  <span>{t('timeline.gapBefore')}</span>
                  <span className="timeline-gap-field__input">
                    <input
                      type="number"
                      min={0}
                      step={SNAP_MS}
                      value={selectedIndex === 0 ? selected.startMs : selectedGapMs}
                      onChange={(event) => {
                        const value = Number(event.target.value)
                        if (Number.isFinite(value)) {
                          if (selectedIndex === 0) setSelectedStart(value)
                          else setSelectedGap(value)
                        }
                      }}
                    />
                    <em>ms</em>
                  </span>
                </label>

                <div className="timeline-quick">
                  <button onClick={() => setSelectedGap(selectedGapMs + 100)}>+100 ms</button>
                  <button onClick={() => setSelectedGap(Math.max(0, selectedGapMs - 100))}>−100 ms</button>
                </div>

                {selected.audioUrl && (
                  <div className="timeline-preview">
                    <button className="timeline-preview__toggle" type="button" onClick={() => setPreviewOpen((open) => !open)}>
                      {t('timeline.preview')}
                    </button>
                    {previewOpen && <AudioPlayer src={selected.audioUrl} variant="light" />}
                  </div>
                )}

                {selected.status === 'processing' && (
                  <div className="timeline-item-progress">
                    <span style={{ width: `${Math.round(selected.progress * 100)}%` }} />
                  </div>
                )}
              </>
            ) : (
              <p className="timeline-empty">{t('timeline.empty')}</p>
            )}
          </aside>

          <div className="timeline-stage">
            <div className="timeline-stage__scroll" ref={stageScrollRef} onScroll={handleStageScroll}>
              <div className="timeline-canvas" style={{ width: `${timelineWidth}px` }}>
                <div className="timeline-ruler" aria-hidden="true">
                  {ticks.map((tick) => (
                    <span key={tick} className="timeline-tick" style={{ left: `${(tick / 1000) * zoom}px` }}>
                      <i />
                      <em>{formatTimelineTime(tick)}</em>
                    </span>
                  ))}
                </div>

                <div className="timeline-track">
                  {visibleClipIndices.map((index) => {
                    const item = items[index]
                    const width = Math.max(8, (item.durationMs / 1000) * zoom)
                    const previous = items[index - 1]
                    const gap = previous ? item.startMs - (previous.startMs + previous.durationMs) : item.startMs
                    return (
                      <div key={item.id} className="timeline-clip-wrap">
                        {gap > 0 && (
                          <span
                            className="timeline-gap-mark"
                            style={{
                              left: `${((item.startMs - gap) / 1000) * zoom}px`,
                              width: `${Math.max(2, (gap / 1000) * zoom)}px`,
                            }}
                          >
                            {gap >= 120 && <em>{gap}ms</em>}
                          </span>
                        )}
                        <div
                          className={
                            index === selectedIndex
                              ? `timeline-clip timeline-clip--${item.status} is-selected`
                              : `timeline-clip timeline-clip--${item.status}`
                          }
                          style={{
                            left: `${(item.startMs / 1000) * zoom}px`,
                            width: `${width}px`,
                          }}
                          role="button"
                          tabIndex={0}
                          aria-label={`${t('timeline.select')} ${index + 1}`}
                          onPointerDown={(event) => handlePointerDown(event, index)}
                          onPointerMove={handlePointerMove}
                          onPointerUp={handlePointerUp}
                          onPointerCancel={handlePointerUp}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' || event.key === ' ') setSelectedIndex(index)
                          }}
                        >
                          <span className="timeline-clip__number">{String(index + 1).padStart(2, '0')}</span>
                          <span className="timeline-clip__text">{item.text || t('timeline.pendingText')}</span>
                          <span className="timeline-clip__meta">
                            {formatTimelineTime(item.startMs)} — {formatTimelineTime(item.startMs + item.durationMs)}
                          </span>
                          {!item.estimated && <span className="timeline-clip__wave" aria-hidden="true" />}
                        </div>
                      </div>
                    )
                  })}
                  {selected && (
                    <span
                      className="timeline-playhead"
                      style={{ left: `${(selected.startMs / 1000) * zoom}px` }}
                      aria-hidden="true"
                    />
                  )}
                </div>
              </div>
            </div>
            <footer className="timeline-stage__foot">
              <span>{t('timeline.frameHint')}</span>
              <span>
                {t('timeline.readyCount', { ready: readyCount, count: items.length })}
                {!allReady && ` · ${t('timeline.waitHint')}`}
              </span>
            </footer>
          </div>
        </div>

        <footer className="timeline-footer">
          <div className="timeline-footer__message">
            {error ? (
              <span className="timeline-error">{error}</span>
            ) : exportResult ? (
              <span className="timeline-success">
                {t('timeline.exported', { duration: formatTimelineTime(exportResult.duration * 1000) })}
              </span>
            ) : (
              <span>{t('timeline.footerHint')}</span>
            )}
          </div>

          {exportResult && (
            <div className="timeline-output">
              <AudioPlayer src={exportResult.audio_url} variant="light" />
              <div className="timeline-output__links">
                <a href={exportResult.audio_url} download={`${exportResult.id}.mp3`}>
                  <Download size={11} />
                  MP3
                </a>
                {exportResult.srt_url && (
                  <a href={exportResult.srt_url} download={`${exportResult.id}.srt`}>
                    <Download size={11} />
                    SRT
                  </a>
                )}
              </div>
            </div>
          )}

          <button className="timeline-export" disabled={!allReady || exporting} onClick={handleExport}>
            {exporting ? t('timeline.exporting') : allReady ? t('timeline.export') : t('timeline.waiting', { count: items.length - readyCount })}
          </button>
        </footer>
      </section>
    </div>
  )
}

export default memo(TimelineEditor)
