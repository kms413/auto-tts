import { useVirtualizer } from '@tanstack/react-virtual'
import { AudioLines, Check, Download, Trash2 } from 'lucide-react'
import { memo, useMemo } from 'react'

import type { MessageId } from '../i18n/messages/zh-CN'
import { useT } from '../i18n/t'
import { useLocale } from '../i18n/locale-context'
import { toneLabelText } from '../i18n/tones'
import type { Job, JobStatus } from '../types'
import AudioPlayer from './AudioPlayer'

interface Props {
  jobs: Job[]
  selected: Set<string>
  scrollRef: { current: HTMLDivElement | null }
  onToggle: (id: string) => void
  onDelete: (id: string) => void
}

const STATUS_ID: Record<JobStatus, MessageId> = {
  pending: 'job.status.pending',
  processing: 'job.status.processing',
  completed: 'job.status.completed',
  failed: 'job.status.failed',
}

function signed(value: number, unit: string) {
  return `${value > 0 ? '+' : ''}${value}${unit}`
}

function JobList({ jobs, selected, scrollRef, onToggle, onDelete }: Props) {
  const t = useT()
  const { locale } = useLocale()
  const timeFormatter = useMemo(
    () => new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }),
    [locale],
  )

  const virtualizer = useVirtualizer({
    count: jobs.length,
    getScrollElement: () => scrollRef.current,
    getItemKey: (index) => jobs[index].id,
    estimateSize: (index) => (jobs[index].status === 'completed' ? 238 : 178),
    overscan: 5,
  })

  if (jobs.length === 0) {
    return (
      <div className="queue-empty">
        <div className="queue-empty__disc" aria-hidden="true">
          <AudioLines size={24} />
          <span />
        </div>
        <p className="queue-empty__overline">00 / {t('app.queue.takesUnit')}</p>
        <h3>{t('job.empty.title')}</h3>
        <p>{t('job.empty.hint')}</p>
      </div>
    )
  }

  function formatSize(bytes: number) {
    if (!bytes) return t('job.size.dash')
    return bytes > 1024 * 1024
      ? t('job.size.mb', { value: (bytes / 1024 / 1024).toFixed(2) })
      : t('job.size.kb', { value: (bytes / 1024).toFixed(1) })
  }

  return (
    <div
      className="take-list take-list--virtual"
      role="list"
      style={{ height: `${virtualizer.getTotalSize()}px` }}
    >
      {virtualizer.getVirtualItems().map((virtualItem) => {
        const job = jobs[virtualItem.index]
        const index = virtualItem.index
        const duration = job.finished_at ? (job.finished_at - job.created_at).toFixed(1) : null
        const live = job.status === 'pending' || job.status === 'processing'
        const percent = Math.round(Math.max(0, Math.min(1, job.progress)) * 100)

        return (
          <div
            key={virtualItem.key}
            className="take-row"
            role="listitem"
            aria-posinset={index + 1}
            aria-setsize={jobs.length}
            data-index={virtualItem.index}
            ref={virtualizer.measureElement}
            style={{ transform: `translateY(${virtualItem.start}px)` }}
          >
            <article className={`take take--${job.status}`}>
              <div className="take__top">
                {job.status === 'completed' ? (
                  <label className="take__check">
                    <input
                      type="checkbox"
                      checked={selected.has(job.id)}
                      aria-label={t('job.select')}
                      onChange={() => onToggle(job.id)}
                    />
                    <span className="take__check-mark" aria-hidden="true">
                      <Check size={9} strokeWidth={3} />
                    </span>
                  </label>
                ) : (
                  <span className="take__check take__check--empty" aria-hidden="true" />
                )}

                <span className="take__number">{String(index + 1).padStart(2, '0')}</span>
                <span className={`take__status take__status--${job.status}`}>
                  <i aria-hidden="true" />
                  {t(STATUS_ID[job.status])}
                </span>
                {live && <span className="take__percent">{percent}%</span>}
                <span className="take__voice" title={job.voice}>
                  {job.voice}
                </span>
                <button
                  className="take__delete"
                  title={t('job.remove')}
                  aria-label={t('job.remove')}
                  onClick={() => onDelete(job.id)}
                >
                  <Trash2 size={13} />
                </button>
              </div>

              <p className="take__text">{job.text}</p>

              <div className="take__meta">
                <span>
                  <i>{t('job.spec.tone')}</i>
                  {toneLabelText(t, job.tone)}
                </span>
                <span>
                  <i>{t('job.spec.rate')}</i>
                  {signed(job.rate, '%')}
                </span>
                <span>
                  <i>{t('job.spec.pitch')}</i>
                  {signed(job.pitch, 'Hz')}
                </span>
                <span>
                  <i>{t('job.spec.chars')}</i>
                  {job.chars}
                </span>
                <span>
                  <i>{t('job.spec.size')}</i>
                  {formatSize(job.size_bytes)}
                </span>
                <span>
                  <i>{t('job.spec.submitted')}</i>
                  {timeFormatter.format(new Date(job.created_at * 1000))}
                </span>
                {duration && (
                  <span>
                    <i>{t('job.spec.duration')}</i>
                    {t('job.duration', { value: duration })}
                  </span>
                )}
              </div>

              {live && (
                <div className="take__progress">
                  <div className="take__progress-head">
                    <span>{t(STATUS_ID[job.status])}</span>
                    <strong>{percent}%</strong>
                  </div>
                  <div className="take__progress-track">
                    <span style={{ width: `${percent}%` }} />
                  </div>
                </div>
              )}

              {job.status === 'failed' && job.error && <p className="take__error">{job.error}</p>}

              {job.status === 'completed' && job.audio_url && (
                <div className="take__listen">
                  <AudioPlayer src={job.audio_url} variant="dark" preload="none" />
                  <div className="file-actions">
                    <a className="file-link" href={job.audio_url} download={`${job.id}.mp3`}>
                      <Download size={10} />
                      {t('job.download')}
                    </a>
                    {job.srt_url && (
                      <a className="file-link" href={job.srt_url} download={`${job.id}.srt`}>
                        <Download size={10} />
                        {t('job.downloadSrt')}
                      </a>
                    )}
                  </div>
                </div>
              )}
            </article>
          </div>
        )
      })}
    </div>
  )
}

export default memo(JobList)
