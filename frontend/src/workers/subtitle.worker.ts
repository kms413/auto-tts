/** Off-main-thread article segmentation and duration estimation. */

import { estimateSpeechDurationMs, splitIntoSubtitles, type SubtitleOptions } from '../utils/subtitles'

interface SubtitleRequest {
  id: number
  text: string
  options: SubtitleOptions
  rate: number
}

interface SubtitleResponse {
  id: number
  segments: string[]
  totalEstimatedMs: number
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<SubtitleRequest>) => void) | null
  postMessage: (message: SubtitleResponse) => void
}

scope.onmessage = (event) => {
  const { id, text, options, rate } = event.data
  const segments = splitIntoSubtitles(text, options)
  let totalEstimatedMs = 0
  for (const segment of segments) totalEstimatedMs += estimateSpeechDurationMs(segment, rate)
  scope.postMessage({ id, segments, totalEstimatedMs })
}
