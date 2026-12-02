import { ArrowUpRight, AudioLines, Check, Download, Film, Sparkles, Trash2, X } from 'lucide-react'
import { lazy, startTransition, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { clearJobs, createJobs, deleteJob, fetchJobs, fetchTones, fetchVoices, mergeJobs } from './api'
import AudioPlayer from './components/AudioPlayer'
import JobList from './components/JobList'
import LocaleSwitch from './components/LocaleSwitch'
import SynthesisPanel from './components/SynthesisPanel'
import TimelineEditor from './components/TimelineEditor'
import { useT } from './i18n/t'
import type { Energy, Job, JobMerge, SynthesisPayload, Tone, Voice } from './types'

const POLL_INTERVAL_MS = 2000
const SoundSculpture = lazy(() => import('./components/SoundSculpture'))


export default function App() {
  const [voices, setVoices] = useState<Voice[]>([])
  const [tones, setTones] = useState<Tone[]>([])
  const [jobs, setJobs] = useState<Job[]>([])
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [merging, setMerging] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [mergeResult, setMergeResult] = useState<JobMerge | null>(null)
  const [draftEnergy, setDraftEnergy] = useState<Energy>(0.12)
  const [timelineOpen, setTimelineOpen] = useState(false)
  const [timelineIds, setTimelineIds] = useState<string[]>([])
  const [timelineSeed, setTimelineSeed] = useState<Job[]>([])
  const [effectsEnabled, setEffectsEnabled] = useState(() => {
    const stored = window.localStorage.getItem('auto-tts:effects')
    if (stored === 'off') return false
    if (stored === 'on') return true
    return !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  })
  const [sceneArmed, setSceneArmed] = useState(false)
  const loaded = useRef(false)
  const jobsFingerprint = useRef('')
  const selectAllRef = useRef<HTMLInputElement>(null)
  const queueScrollRef = useRef<HTMLDivElement>(null)
  const t = useT()

  const refreshJobs = useCallback(async () => {
    try {
      const next = await fetchJobs()
      const fingerprint = JSON.stringify(next)
      if (fingerprint !== jobsFingerprint.current) {
        jobsFingerprint.current = fingerprint
        // Poll results are background data: never block a keystroke or click.
        startTransition(() => setJobs(next))
      }
    } catch (err) {
      setError((err as Error).message)
    }
  }, [])

  useEffect(() => {
    if (loaded.current) return
    loaded.current = true
    void refreshJobs()
    fetchVoices()
      .then(setVoices)
      .catch((err) => setError((err as Error).message))
    fetchTones()
      .then(setTones)
      .catch((err) => setError((err as Error).message))
  }, [refreshJobs])

  useEffect(() => {
    window.localStorage.setItem('auto-tts:effects', effectsEnabled ? 'on' : 'off')
  }, [effectsEnabled])

  // Keep the main UI responsive on first load: arm the heavy WebGL scene only
  // after the initial paint has had a chance to settle.
  useEffect(() => {
    if (!effectsEnabled) {
      setSceneArmed(false)
      return
    }
    type IdleWindow = Window & {
      requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number
      cancelIdleCallback?: (handle: number) => void
    }
    const idleWindow = window as IdleWindow
    let timer: number | null = null
    if (idleWindow.requestIdleCallback) {
      const handle = idleWindow.requestIdleCallback(() => setSceneArmed(true), { timeout: 2600 })
      return () => idleWindow.cancelIdleCallback?.(handle)
    }
    timer = window.setTimeout(() => setSceneArmed(true), 1200)
    return () => {
      if (timer !== null) window.clearTimeout(timer)
    }
  }, [effectsEnabled])

  const hasLiveJobs = useMemo(
    () => jobs.some((job) => job.status === 'pending' || job.status === 'processing'),
    [jobs],
  )

  // Idle queues should be completely quiet: poll only while at least one job is
  // pending/processing, and suspend polling while the tab is hidden.
  useEffect(() => {
    if (!hasLiveJobs) return
    let timer: number | null = null
    let cancelled = false

    const schedule = () => {
      if (cancelled) return
      timer = window.setTimeout(async () => {
        timer = null
        if (document.visibilityState !== 'visible') return
        await refreshJobs()
        schedule()
      }, POLL_INTERVAL_MS)
    }

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        if (timer === null) {
          void refreshJobs()
          schedule()
        }
      } else if (timer !== null) {
        window.clearTimeout(timer)
        timer = null
      }
    }

    if (document.visibilityState === 'visible') schedule()
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      cancelled = true
      if (timer !== null) window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [hasLiveJobs, refreshJobs])

  useEffect(() => {
    setSelected((prev) => {
      const mergeable = new Set(jobs.filter((job) => job.status === 'completed').map((job) => job.id))
      const next = new Set([...prev].filter((id) => mergeable.has(id)))
      return next.size === prev.size ? prev : next
    })
  }, [jobs])

  const handleDraftChange = useCallback(
    (energy: Energy) => {
      if (!effectsEnabled) return
      const next = Math.max(0, Math.min(1, energy))
      setDraftEnergy((prev) => (Math.abs(prev - next) < 0.008 ? prev : next))
    },
    [effectsEnabled],
  )

  const handleSubmit = useCallback(
    async (payload: SynthesisPayload): Promise<Job[]> => {
      setSubmitting(true)
      try {
        const created = await createJobs(payload)
        setError(null)
        await refreshJobs()
        return created
      } catch (err) {
        setError((err as Error).message)
        return []
      } finally {
        setSubmitting(false)
      }
    },
    [refreshJobs],
  )

  const handleOpenTimeline = useCallback((nextJobs: Job[]) => {
    if (nextJobs.length === 0) return
    setTimelineSeed(nextJobs)
    setTimelineIds(nextJobs.map((job) => job.id))
    setTimelineOpen(true)
  }, [])

  const handleOpenSelectedTimeline = useCallback(() => {
    const nextJobs = jobs
      .filter((job) => job.status === 'completed' && selected.has(job.id))
      .sort((a, b) => a.created_at - b.created_at)
    handleOpenTimeline(nextJobs)
  }, [handleOpenTimeline, jobs, selected])

  const handleDelete = useCallback(
    async (id: string) => {
      try {
        await deleteJob(id)
        await refreshJobs()
      } catch (err) {
        setError((err as Error).message)
      }
    },
    [refreshJobs],
  )

  const handleToggle = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const completedIds = useMemo(
    () => jobs.filter((job) => job.status === 'completed').map((job) => job.id),
    [jobs],
  )
  const selectedCompletedCount = useMemo(
    () => jobs.filter((job) => job.status === 'completed' && selected.has(job.id)).length,
    [jobs, selected],
  )
  const allSelected = completedIds.length > 0 && completedIds.every((id) => selected.has(id))
  const someSelected = !allSelected && completedIds.some((id) => selected.has(id))

  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = someSelected
  }, [someSelected])

  const handleSelectAll = useCallback(() => {
    setSelected(allSelected ? new Set() : new Set(completedIds))
  }, [allSelected, completedIds])

  const handleDeleteSelected = useCallback(async () => {
    const ids = jobs.filter((job) => selected.has(job.id)).map((job) => job.id)
    if (ids.length === 0) return
    if (!window.confirm(t('app.deleteSelectedConfirm', { count: ids.length }))) return
    setDeleting(true)
    try {
      await Promise.all(ids.map((id) => deleteJob(id)))
      setSelected(new Set())
      setError(null)
      await refreshJobs()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setDeleting(false)
    }
  }, [jobs, selected, refreshJobs, t])

  const handleMerge = useCallback(async () => {
    const ids = jobs
      .filter((job) => selected.has(job.id))
      .sort((a, b) => a.created_at - b.created_at)
      .map((job) => job.id)
    if (ids.length === 0) return
    setMerging(true)
    try {
      setMergeResult(await mergeJobs(ids))
      setError(null)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setMerging(false)
    }
  }, [jobs, selected])

  const handleClearAll = useCallback(async () => {
    if (!window.confirm(t('app.clearConfirm'))) return
    setClearing(true)
    try {
      await clearJobs()
      setSelected(new Set())
      setMergeResult(null)
      setError(null)
      await refreshJobs()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setClearing(false)
    }
  }, [refreshJobs, t])

  const stats = useMemo(() => {
    let live = 0
    let done = 0
    let failed = 0
    for (const job of jobs) {
      if (job.status === 'pending' || job.status === 'processing') live += 1
      else if (job.status === 'completed') done += 1
      else if (job.status === 'failed') failed += 1
    }
    return { live, done, failed }
  }, [jobs])

  const energy = Math.min(1, draftEnergy + (submitting ? 0.5 : 0) + Math.min(0.16, stats.live * 0.035))

  return (
    <div className="studio-shell">
      <header className="topbar">
        <a className="brand" href="/" aria-label="auto-tts">
          <span className="brand__mark">
            <AudioLines size={16} />
          </span>
          <span className="brand__word">auto—tts</span>
          <span className="brand__edition">SOUND ATELIER / 01</span>
        </a>

        <div className="topbar__right">
          <span className="engine-status">
            <i aria-hidden="true" />
            {t('app.engine')}
          </span>
          <button
            type="button"
            className={effectsEnabled ? 'effects-toggle is-on' : 'effects-toggle'}
            aria-pressed={effectsEnabled}
            title={t(effectsEnabled ? 'app.effects.disable' : 'app.effects.enable')}
            onClick={() => setEffectsEnabled((enabled) => !enabled)}
          >
            <Sparkles size={12} />
            <span>{t(effectsEnabled ? 'app.effects.on' : 'app.effects.off')}</span>
          </button>
          <LocaleSwitch />
          <a
            className="topbar__source"
            href="https://github.com/kms413/auto-tts"
            target="_blank"
            rel="noreferrer noopener"
            aria-label={t('app.source')}
            title={t('app.source')}
          >
            <ArrowUpRight size={15} />
          </a>
        </div>
      </header>

      <main className={effectsEnabled ? 'studio-main' : 'studio-main is-effects-off'}>
        <section className={`stage${submitting ? ' is-charged' : ''}${effectsEnabled ? '' : ' is-lite'}`}>
          {effectsEnabled && (
            <>
              <Suspense fallback={<div className="sculpture-fallback" aria-hidden="true" />}>
                {sceneArmed ? <SoundSculpture energy={energy} /> : <div className="sculpture-fallback" aria-hidden="true" />}
              </Suspense>
              <div className="stage__wash" aria-hidden="true" />
              <div className="stage__grid" aria-hidden="true" />
            </>
          )}

          <div className="hero">
            <div className="hero__overline hero-enter hero-enter--1">
              <span>{t('app.kicker')}</span>
              <i aria-hidden="true" />
              <span>{t('app.hero.note')}</span>
            </div>

            <h1 className="hero__title">
              <span className="hero-title-line hero-title-line--1">{t('app.hero.line1')}</span>
              <em className="hero-title-line hero-title-line--2">{t('app.hero.line2')}</em>
            </h1>

            <p className="hero__lede hero-enter hero-enter--4">{t('app.lede')}</p>
          </div>

          {effectsEnabled && (
          <div className="orbit-caption" aria-hidden="true">
            <svg viewBox="0 0 420 420">
              <defs>
                <path id="orbit-path" d="M 210,210 m -174,0 a 174,174 0 1,1 348,0 a 174,174 0 1,1 -348,0" />
              </defs>
              <text>
                <textPath href="#orbit-path">
                  {`${t('app.hero.note')}  /  ${t('app.hero.note')}  /  `}
                </textPath>
              </text>
            </svg>
          </div>
          )}

          <dl className="stage__metrics">
            <div>
              <dt>{t('app.tonesAvailable')}</dt>
              <dd>{String(voices.length).padStart(3, '0')}</dd>
            </div>
            <div>
              <dt>{t('app.live')}</dt>
              <dd>{String(stats.live).padStart(2, '0')}</dd>
            </div>
            <div>
              <dt>{t('app.done')}</dt>
              <dd>{String(stats.done).padStart(2, '0')}</dd>
            </div>
            {stats.failed > 0 && (
              <div className="is-alert">
                <dt>{t('app.failed')}</dt>
                <dd>{String(stats.failed).padStart(2, '0')}</dd>
              </div>
            )}
          </dl>

          <span className="stage__stamp" aria-hidden="true">
            EDGE / NEURAL / ∞
          </span>
        </section>

        <aside className="queue-rail" aria-label={t('app.queue')}>
          <header className="queue-head">
            <div>
              <p className="micro-label">02 / {t('app.queue')}</p>
              <p className="queue-head__subtitle">{t('app.queue.subtitle')}</p>
            </div>
            <div className="queue-total">
              <strong>{String(jobs.length).padStart(2, '0')}</strong>
              <span>{t('app.queue.takesUnit')}</span>
            </div>
          </header>

          {jobs.length > 0 && (
            <div className="queue-tools">
              <div className="queue-tools__selection">
                <label className="select-all">
                  <span className="take__check">
                    <input
                      ref={selectAllRef}
                      type="checkbox"
                      checked={allSelected}
                      disabled={completedIds.length === 0}
                      onChange={handleSelectAll}
                    />
                    <span className="take__check-mark" aria-hidden="true">
                      <Check size={9} strokeWidth={3} />
                    </span>
                  </span>
                  {t('app.selectAll')}
                </label>
                <span className="queue-tools__count">{t('app.selected', { count: selected.size })}</span>
              </div>

              <div className="queue-tools__actions">
                <button
                  className="queue-action queue-action--primary"
                  title={merging ? t('app.mergeBusy') : t('app.mergeButton')}
                  disabled={merging || selected.size === 0}
                  onClick={handleMerge}
                >
                  <Sparkles size={12} />
                  {merging ? t('app.mergeBusy') : t('app.mergeButton')}
                </button>
                <button
                  className="queue-action queue-action--timeline"
                  title={t('app.timelineButtonHint')}
                  disabled={selectedCompletedCount === 0}
                  onClick={handleOpenSelectedTimeline}
                >
                  <Film size={12} />
                  {t('app.timelineButton')}
                </button>
                <button
                  className="queue-action"
                  title={t('app.deleteSelected')}
                  disabled={deleting || selected.size === 0}
                  onClick={handleDeleteSelected}
                >
                  <Trash2 size={12} />
                  {t('app.deleteSelected')}
                </button>
                <button
                  className="queue-action queue-action--quiet"
                  title={t('app.clearAll')}
                  disabled={clearing || deleting}
                  onClick={handleClearAll}
                >
                  <X size={12} />
                  {t('app.clearAll')}
                </button>
              </div>
            </div>
          )}

          {mergeResult && (
            <section className="master-take master-take--enter">
                <div className="master-take__head">
                  <span className="master-take__title">
                    <Sparkles size={13} />
                    {t('merge.title')}
                  </span>
                  <button
                    className="master-take__close"
                    aria-label={t('merge.dismiss')}
                    title={t('merge.dismiss')}
                    onClick={() => setMergeResult(null)}
                  >
                    <X size={13} />
                  </button>
                </div>
                <p className="master-take__meta">
                  {t('merge.count', { count: mergeResult.count })} · {t('merge.duration', { value: mergeResult.duration })}
                </p>
                <AudioPlayer src={mergeResult.audio_url} variant="light" />
                <div className="file-actions master-take__links">
                  <a className="file-link file-link--on-accent" href={mergeResult.audio_url} download={`${mergeResult.id}.mp3`}>
                    <Download size={10} />
                    {t('merge.downloadAudio')}
                  </a>
                  {mergeResult.srt_url && (
                    <a className="file-link file-link--on-accent" href={mergeResult.srt_url} download={`${mergeResult.id}.srt`}>
                      <Download size={10} />
                      {t('merge.downloadSrt')}
                    </a>
                  )}
                </div>
            </section>
          )}

          <div className="queue-scroll" ref={queueScrollRef}>
            <JobList
              jobs={jobs}
              selected={selected}
              scrollRef={queueScrollRef}
              onToggle={handleToggle}
              onDelete={handleDelete}
            />
          </div>

          <footer className="queue-foot">
            <span>{t('app.license')}</span>
            <a href="https://github.com/kms413/auto-tts" target="_blank" rel="noreferrer noopener">
              {t('app.source')}
              <ArrowUpRight size={10} />
            </a>
          </footer>
        </aside>

        <SynthesisPanel
          voices={voices}
          tones={tones}
          submitting={submitting}
          onSubmit={handleSubmit}
          onOpenTimeline={handleOpenTimeline}
          onDraftChange={handleDraftChange}
        />
      </main>

      {timelineOpen && (
        <TimelineEditor
          open
          jobIds={timelineIds}
          initialJobs={timelineSeed}
          jobs={jobs}
          onClose={() => setTimelineOpen(false)}
        />
      )}

      {error && (
        <div className="alert alert--enter" role="alert">
          <span className="alert__mark" aria-hidden="true">
            !
          </span>
          <span className="alert__text">{error}</span>
          <button className="alert__dismiss" onClick={() => setError(null)}>
            {t('app.dismiss')}
          </button>
        </div>
      )}
    </div>
  )
}
