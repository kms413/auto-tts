import { ArrowUpRight, FileUp, Film } from 'lucide-react'
import { memo, useDeferredValue, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'

import { useSubtitleSegments } from '../hooks/useSubtitleSegments'
import { useT } from '../i18n/t'
import { toneHintText, toneLabelText } from '../i18n/tones'
import type { Job, SynthesisPayload, Tone, Voice } from '../types'
import { formatTimelineTime, splitIntoSubtitles } from '../utils/subtitles'
import ProsodySlider from './ProsodySlider'
import VoicePicker from './VoicePicker'

interface Props {
  voices: Voice[]
  tones: Tone[]
  submitting: boolean
  onSubmit: (payload: SynthesisPayload) => Promise<Job[]>
  onOpenTimeline: (jobs: Job[]) => void
  onDraftChange?: (energy: number) => void
}

const DEFAULT_VOICE = 'zh-CN-XiaoxiaoNeural'
const DEFAULT_TONE = 'natural'
const CUSTOM_TONE = 'custom'

function SynthesisPanel({ voices, tones, submitting, onSubmit, onOpenTimeline, onDraftChange }: Props) {
  const t = useT()
  const [mode, setMode] = useState<'single' | 'batch' | 'subtitle'>('single')
  const [text, setText] = useState('')
  const [voice, setVoice] = useState(DEFAULT_VOICE)
  const [toneKey, setToneKey] = useState(DEFAULT_TONE)
  const [rate, setRate] = useState(0)
  const [volume, setVolume] = useState(0)
  const [pitch, setPitch] = useState(0)
  const [subtitleLength, setSubtitleLength] = useState(22)
  const [importing, setImporting] = useState(false)
  const [importError, setImportError] = useState<string | null>(null)
  const [draggingFile, setDraggingFile] = useState(false)
  const dragDepth = useRef(0)

  // Batch mode treats every blank-line separated block as an independent job.
  const batchSegments = useMemo(
    () => text.split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean),
    [text],
  )

  // Text input updates immediately; article splitting and duration estimates
  // are deferred so a long paste never blocks the caret or keyboard.
  const deferredText = useDeferredValue(text)
  const subtitleOptions = useMemo(
    () => ({
      targetLength: subtitleLength,
      maxLength: Math.round(subtitleLength * 1.7),
      minLength: Math.round(subtitleLength * 0.5),
    }),
    [subtitleLength],
  )
  const { segments: subtitleSegments, totalEstimatedMs } = useSubtitleSegments(
    deferredText,
    subtitleOptions,
    rate,
    mode === 'subtitle',
  )

  const outputSegments = mode === 'batch' ? batchSegments : mode === 'subtitle' ? subtitleSegments : []

  const trimmed = text.trim()
  const activeTone = tones.find((tone) => tone.key === toneKey)
  const canSubmit =
    !submitting &&
    (mode === 'subtitle' ? trimmed.length > 0 : mode === 'single' ? trimmed.length > 0 : outputSegments.length > 0)

  useEffect(() => {
    if (!onDraftChange) return
    // Typing must only re-render the editor. The decorative energy signal is
    // low priority and can follow after a short idle window.
    const timer = window.setTimeout(() => {
      onDraftChange(Math.min(1, trimmed.length / 640))
    }, 140)
    return () => window.clearTimeout(timer)
  }, [onDraftChange, trimmed.length])

  /** Apply a preset's prosody, or keep the current values for the custom tone. */
  function applyTone(tone: Tone) {
    setToneKey(tone.key)
    if (tone.key === CUSTOM_TONE) return
    setRate(tone.rate)
    setVolume(tone.volume)
    setPitch(tone.pitch)
  }

  /** Any manual adjustment moves the selection back to the custom tone. */
  function adjust(setter: (value: number) => void) {
    return (value: number) => {
      setter(value)
      setToneKey(CUSTOM_TONE)
    }
  }

  async function importDocxFile(file: File) {
    if (!file.name.toLowerCase().endsWith('.docx')) {
      setImportError(t('panel.import.invalid'))
      return
    }
    setImporting(true)
    setImportError(null)
    try {
      const arrayBuffer = await file.arrayBuffer()
      const module = await import('mammoth')
      const mammoth = ('default' in module ? module.default : module) as {
        extractRawText: (input: { arrayBuffer: ArrayBuffer }) => Promise<{ value: string }>
      }
      const result = await mammoth.extractRawText({ arrayBuffer })
      const extracted = result.value.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
      if (!extracted) {
        setImportError(t('panel.import.empty'))
        return
      }
      setText((previous) => (previous.trim() ? `${previous.trim()}\n\n${extracted}` : extracted))
      setMode('subtitle')
    } catch {
      setImportError(t('panel.import.failed'))
    } finally {
      setImporting(false)
    }
  }

  function hasFiles(event: DragEvent<HTMLElement>) {
    return Array.from(event.dataTransfer.types).includes('Files')
  }

  function handleDragEnter(event: DragEvent<HTMLLabelElement>) {
    if (!hasFiles(event)) return
    event.preventDefault()
    dragDepth.current += 1
    setDraggingFile(true)
  }

  function handleDragOver(event: DragEvent<HTMLLabelElement>) {
    if (!hasFiles(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }

  function handleDragLeave(event: DragEvent<HTMLLabelElement>) {
    if (!hasFiles(event)) return
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (dragDepth.current === 0) setDraggingFile(false)
  }

  function handleDrop(event: DragEvent<HTMLLabelElement>) {
    if (!hasFiles(event)) return
    event.preventDefault()
    dragDepth.current = 0
    setDraggingFile(false)
    const file = event.dataTransfer.files[0]
    if (file) void importDocxFile(file)
  }

  async function handleSubmit() {
    if (!canSubmit) return
    const payload: SynthesisPayload = { voice, tone: toneKey, rate, volume, pitch }
    if (mode === 'single') {
      payload.text = trimmed
    } else {
      payload.texts = outputSegments
    }
    if (mode === 'subtitle') {
      // The worker result is normally current by the time the user submits.
      // Only fall back to a synchronous split if they click immediately after
      // typing, before the deferred worker result has returned.
      payload.texts =
        deferredText === text && subtitleSegments.length > 0
          ? subtitleSegments
          : splitIntoSubtitles(text, subtitleOptions)
    }
    const created = await onSubmit(payload)
    if (mode === 'subtitle' && created.length > 0) onOpenTimeline(created)
  }

  function handleTextKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault()
      void handleSubmit()
    }
  }

  return (
    <section className="console" aria-label={t('panel.settings')}>
      <div className="console__input">
        <div className="console__topline">
          <div className="console__identity">
            <span className="console__index">01</span>
            <span className="console__label">{t('panel.settings')}</span>
          </div>

          <div className="mode-switch" role="group" aria-label={t('panel.mode')}>
            {(['single', 'batch', 'subtitle'] as const).map((item) => (
              <button
                key={item}
                type="button"
                className={mode === item ? 'mode-switch__btn is-on' : 'mode-switch__btn'}
                aria-pressed={mode === item}
                onClick={() => setMode(item)}
              >
                {mode === item && <span className="mode-switch__indicator" />}
                <span className="mode-switch__label">
                  {t(item === 'single' ? 'panel.mode.single' : item === 'batch' ? 'panel.mode.batch' : 'panel.mode.subtitle')}
                </span>
              </button>
            ))}
          </div>
        </div>

        <label
          className={`console__editor${draggingFile ? ' is-dragging' : ''}${importing ? ' is-importing' : ''}`}
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          <span className="sr-only">
            {mode === 'single'
              ? t('panel.text.label.single')
              : mode === 'batch'
                ? t('panel.text.label.batch')
                : t('panel.text.label.subtitle')}
          </span>
          <textarea
            value={text}
            rows={4}
            placeholder={
              mode === 'single'
                ? t('panel.text.placeholder.single')
                : mode === 'batch'
                  ? t('panel.text.placeholder.batch')
                  : t('panel.text.placeholder.subtitle')
            }
            onChange={(event) => setText(event.target.value)}
            onKeyDown={handleTextKeyDown}
          />
          {(draggingFile || importing) && (
            <span className="console__drop-overlay" aria-live="polite">
              {importing ? <span className="console__drop-spinner" aria-hidden="true" /> : <FileUp size={17} aria-hidden="true" />}
              {importing ? t('panel.import.busy') : t('panel.import.drop')}
            </span>
          )}
        </label>

        {importError && <p className="console__import-error">{importError}</p>}

        {mode === 'subtitle' && (
          <div className="console__subtitle">
            <div className="subtitle-toolbar">
              <label className="subtitle-length">
                <span>{t('panel.subtitle.length')}</span>
                <select value={subtitleLength} onChange={(event) => setSubtitleLength(Number(event.target.value))}>
                  {[14, 22, 32, 42].map((value) => (
                    <option key={value} value={value}>
                      {t('panel.subtitle.lengthOption', { count: value })}
                    </option>
                  ))}
                </select>
              </label>
              <span className="subtitle-stat">
                {t('panel.subtitle.detected', { count: subtitleSegments.length })}
              </span>
              <span className="subtitle-stat subtitle-stat--dim">
                {t('panel.subtitle.estimated', { duration: formatTimelineTime(totalEstimatedMs) })}
              </span>
            </div>
            {subtitleSegments.length > 0 && (
              <div className="subtitle-preview" aria-label={t('panel.subtitle.preview')}>
                {subtitleSegments.slice(0, 7).map((segment, index) => (
                  <span key={`${index}-${segment.slice(0, 8)}`} className="subtitle-preview__item">
                    <i>{String(index + 1).padStart(2, '0')}</i>
                    <b>{segment}</b>
                  </span>
                ))}
                {subtitleSegments.length > 7 && (
                  <span className="subtitle-preview__more">+{subtitleSegments.length - 7}</span>
                )}
              </div>
            )}
          </div>
        )}

        <div className="console__readout">
          <span className="console__label">
            {mode === 'single' ? t('panel.mode.single') : mode === 'batch' ? t('panel.mode.batch') : t('panel.mode.subtitle')}
          </span>
          <div className="console__readout-values">
            <span>{t('panel.readout.chars', { count: trimmed.length })}</span>
            {mode !== 'single' && <span>{t('panel.readout.segments', { count: outputSegments.length })}</span>}
            {mode === 'subtitle' && (
              <span>
                {t('panel.readout.timelineHint', { count: outputSegments.length })}
              </span>
            )}
            <span className="console__shortcut">{t('panel.shortcut')}</span>
          </div>
        </div>
      </div>

      <div className="console__settings">
        <div className="console__voice">
          <span className="console__label">{t('panel.voice.label', { count: voices.length })}</span>
          <VoicePicker voices={voices} value={voice} label={t('panel.voice.label', { count: voices.length })} onChange={setVoice} />
        </div>

        <fieldset className="console__tones">
          <legend className="console__label">{t('panel.tone.legend')}</legend>
          <div className="chips">
            {tones.map((tone) => (
              <button
                key={tone.key}
                type="button"
                className={tone.key === toneKey ? 'chip is-on' : 'chip'}
                aria-pressed={tone.key === toneKey}
                onClick={() => applyTone(tone)}
              >
                {toneLabelText(t, tone.key)}
              </button>
            ))}
          </div>
          <p className="tone__hint">{activeTone ? toneHintText(t, activeTone.key) : t('panel.tone.hintFallback')}</p>
        </fieldset>

        <div className="console__prosody">
          <div className="console__label-row">
            <span className="console__label">{t('panel.prosody.heading')}</span>
            <span className="console__preset">
              <i aria-hidden="true" />
              {toneLabelText(t, toneKey)}
            </span>
          </div>
          <div className="prosody">
            <ProsodySlider id="rate" label={t('panel.prosody.rate')} value={rate} unit="%" min={-50} max={100} onChange={adjust(setRate)} />
            <ProsodySlider id="volume" label={t('panel.prosody.volume')} value={volume} unit="%" min={-100} max={100} onChange={adjust(setVolume)} />
            <ProsodySlider id="pitch" label={t('panel.prosody.pitch')} value={pitch} unit="Hz" min={-50} max={50} onChange={adjust(setPitch)} />
          </div>
        </div>
      </div>

      <div className="console__action">
        <div className="console__action-top">
          <span className="console__label">{t('panel.output')}</span>
          <span className="console__preset">
            <i aria-hidden="true" />
            {toneLabelText(t, toneKey)}
          </span>
        </div>

        <button
          type="button"
          className={submitting ? 'create is-busy' : 'create'}
          disabled={!canSubmit}
          onClick={handleSubmit}
        >
          <span className="create__ring" aria-hidden="true" />
          <span className="create__core">
            <span className="create__eyebrow">
              {submitting
                ? t('panel.submit.busy')
                : mode === 'subtitle'
                  ? t('panel.submit.shortSubtitle')
                  : t('panel.submit.short')}
            </span>
            <span className="create__meta">
              {mode === 'single'
                ? t('panel.submit.single')
                : mode === 'batch'
                  ? t('panel.submit.batch', { count: outputSegments.length })
                  : t('panel.submit.subtitle', { count: outputSegments.length })}
            </span>
            {!submitting &&
              (mode === 'subtitle' ? (
                <Film className="create__arrow" size={16} aria-hidden="true" />
              ) : (
                <ArrowUpRight className="create__arrow" size={17} aria-hidden="true" />
              ))}
            {submitting && <span className="spinner" aria-hidden="true" />}
          </span>
        </button>

        <p className="console__note">
          {mode === 'subtitle' ? t('panel.note.subtitle') : t('panel.note')}
        </p>
      </div>
    </section>
  )
}

export default memo(SynthesisPanel)
