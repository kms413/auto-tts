import { Pause, Play } from 'lucide-react'
import { memo, useEffect, useRef, useState, type CSSProperties } from 'react'

import { useT } from '../i18n/t'

interface Props {
  src: string
  variant?: 'light' | 'dark'
  preload?: 'none' | 'metadata' | 'auto'
}

function formatTime(value: number) {
  if (!Number.isFinite(value) || value <= 0) return '0:00'
  const minutes = Math.floor(value / 60)
  const seconds = Math.floor(value % 60)
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

function AudioPlayer({ src, variant = 'dark', preload = 'metadata' }: Props) {
  const t = useT()
  const audioRef = useRef<HTMLAudioElement>(null)
  const [playing, setPlaying] = useState(false)
  const [current, setCurrent] = useState(0)
  const [duration, setDuration] = useState(0)

  useEffect(() => {
    setPlaying(false)
    setCurrent(0)
    setDuration(0)
  }, [src])

  const progress = duration > 0 ? Math.min(1, current / duration) : 0

  function togglePlayback() {
    const audio = audioRef.current
    if (!audio) return
    if (audio.paused) {
      void audio.play().catch(() => setPlaying(false))
    } else {
      audio.pause()
    }
  }

  function seek(value: number) {
    const audio = audioRef.current
    if (!audio) return
    audio.currentTime = value
    setCurrent(value)
  }

  return (
    <div className={`audio-player audio-player--${variant}`}>
      <button
        type="button"
        className="audio-player__button"
        aria-label={playing ? t('player.pause') : t('player.play')}
        onClick={togglePlayback}
      >
        {playing ? <Pause size={11} fill="currentColor" /> : <Play size={11} fill="currentColor" />}
      </button>

      <div className="audio-player__timeline">
        <input
          className="audio-player__range"
          type="range"
          min={0}
          max={duration || 0}
          step={0.01}
          value={Math.min(current, duration || 0)}
          aria-label={t('player.seek')}
          style={{ '--fill': `${progress * 100}%` } as CSSProperties}
          onChange={(event) => seek(Number(event.target.value))}
        />
        <div className="audio-player__time" aria-hidden="true">
          <span>{formatTime(current)}</span>
          <span>{formatTime(duration)}</span>
        </div>
      </div>

      <audio
        ref={audioRef}
        src={src}
        preload={preload}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false)
          setCurrent(0)
        }}
        onTimeUpdate={(event) => setCurrent(event.currentTarget.currentTime)}
        onLoadedMetadata={(event) => {
          const next = event.currentTarget.duration
          if (Number.isFinite(next)) setDuration(next)
        }}
      />
    </div>
  )
}

export default memo(AudioPlayer)
