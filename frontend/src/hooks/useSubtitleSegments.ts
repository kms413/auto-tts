import { startTransition, useEffect, useRef, useState } from 'react'

import { splitIntoSubtitles, type SubtitleOptions } from '../utils/subtitles'

interface SubtitleResult {
  segments: string[]
  totalEstimatedMs: number
}

interface WorkerResponse extends SubtitleResult {
  id: number
}

const EMPTY: SubtitleResult = { segments: [], totalEstimatedMs: 0 }

export function useSubtitleSegments(
  text: string,
  options: SubtitleOptions,
  rate: number,
  enabled: boolean,
): SubtitleResult {
  const [result, setResult] = useState<SubtitleResult>(() =>
    enabled ? { segments: splitIntoSubtitles(text, options), totalEstimatedMs: 0 } : EMPTY,
  )
  const workerRef = useRef<Worker | null>(null)
  const requestId = useRef(0)

  useEffect(() => {
    if (!enabled) return
    if (!text.trim()) {
      setResult(EMPTY)
      return
    }
    if (!workerRef.current) {
      workerRef.current = new Worker(new URL('../workers/subtitle.worker.ts', import.meta.url), {
        type: 'module',
      })
    }
    const worker = workerRef.current
    const id = ++requestId.current

    const onMessage = (event: MessageEvent<WorkerResponse>) => {
      if (event.data.id !== requestId.current) return
      startTransition(() => {
        setResult({ segments: event.data.segments, totalEstimatedMs: event.data.totalEstimatedMs })
      })
    }
    worker.addEventListener('message', onMessage)

    // Coalesce rapid keystrokes; the editor stays responsive and the worker
    // only ever needs to process the latest settled article.
    const timer = window.setTimeout(() => {
      worker.postMessage({ id, text, options, rate })
    }, 80)

    return () => {
      window.clearTimeout(timer)
      worker.removeEventListener('message', onMessage)
    }
  }, [enabled, options, rate, text])

  useEffect(
    () => () => {
      workerRef.current?.terminate()
      workerRef.current = null
    },
    [],
  )

  return result
}
