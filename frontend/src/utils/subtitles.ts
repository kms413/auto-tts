/** Text-to-subtitle segmentation and timeline helpers. */

export interface SubtitleOptions {
  targetLength: number
  maxLength: number
  minLength: number
}

const CLOSING_CHARS = new Set(['”', '’', '」', '』', '》', '】', '）', ')', ']', '"', "'"])
const SOFT_BREAKS = new Set(['，', ',', '、', '：', ':', '；', ';', ' '])

function isSentenceBoundary(text: string, index: number): boolean {
  const char = text[index]
  if ('。！？!?；;…'.includes(char) || char === '\n') return true
  // A Latin full stop only ends a sentence when followed by whitespace or EOF.
  return char === '.' && (index + 1 === text.length || /\s/.test(text[index + 1]))
}

function splitSentences(block: string): string[] {
  const sentences: string[] = []
  let start = 0
  for (let index = 0; index < block.length; index += 1) {
    if (!isSentenceBoundary(block, index)) continue
    let end = index + 1
    if (block[index] !== '\n') {
      while (end < block.length && CLOSING_CHARS.has(block[end])) end += 1
    }
    const sentence = block.slice(start, end).trim()
    if (sentence) sentences.push(sentence)
    start = end
    while (start < block.length && /[\s\u3000]/.test(block[start])) start += 1
    index = start - 1
  }
  if (start < block.length) {
    const tail = block.slice(start).trim()
    if (tail) sentences.push(tail)
  }
  return sentences
}

function splitLongSentence(sentence: string, maxLength: number): string[] {
  const pieces: string[] = []
  let rest = sentence.trim()
  while (rest.length > maxLength) {
    const window = rest.slice(0, maxLength)
    let cut = -1
    for (let index = window.length - 1; index >= Math.max(1, Math.floor(maxLength * 0.45)); index -= 1) {
      if (SOFT_BREAKS.has(window[index])) {
        cut = index + 1
        break
      }
    }
    if (cut <= 0) {
      // Prefer a whitespace boundary for Latin text before hard-cutting a word.
      const space = window.lastIndexOf(' ')
      cut = space > maxLength * 0.45 ? space + 1 : maxLength
    }
    pieces.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  if (rest) pieces.push(rest)
  return pieces.filter(Boolean)
}

function packAtoms(atoms: string[], options: SubtitleOptions): string[] {
  const { targetLength, maxLength, minLength } = options
  const chunks: string[] = []
  let current = ''

  for (const atom of atoms) {
    if (!current) {
      current = atom
      continue
    }
    const separator =
      /[A-Za-z0-9.!?,;:'")\]]$/.test(current) && /^[A-Za-z0-9"'([\]]/.test(atom) ? ' ' : ''
    const nextLength = current.length + separator.length + atom.length
    const shouldGrow = nextLength <= targetLength || (current.length < minLength && nextLength <= maxLength)
    if (shouldGrow) {
      current += separator + atom
    } else {
      chunks.push(current)
      current = atom
    }
  }
  if (current) chunks.push(current)
  return chunks
}

/**
 * Split an article into readable subtitle-sized lines.
 *
 * It respects sentence punctuation first, then packs short sentences together
 * and breaks over-long sentences at commas / spaces. Blank-line paragraphs are
 * hard boundaries; single line wraps inside a paragraph are soft boundaries.
 */
export function splitIntoSubtitles(text: string, options: SubtitleOptions): string[] {
  const source = text.replace(/\r\n?/g, '\n').trim()
  if (!source) return []

  const targetLength = Math.max(4, Math.round(options.targetLength))
  const maxLength = Math.max(targetLength, Math.round(options.maxLength))
  const minLength = Math.max(2, Math.min(targetLength, Math.round(options.minLength)))
  const normalized: SubtitleOptions = { targetLength, maxLength, minLength }

  const atoms: string[] = []
  const paragraphs = source.split(/\n\s*\n/)
  for (const paragraph of paragraphs) {
    if (!paragraph.trim()) continue
    for (const sentence of splitSentences(paragraph)) {
      const flat = sentence.replace(/\s+/g, ' ').trim()
      if (!flat) continue
      if (flat.length <= maxLength) atoms.push(flat)
      else atoms.push(...splitLongSentence(flat, maxLength))
    }
    // Mark a hard paragraph break using an empty sentinel, preventing the
    // packing pass from joining the last line of one paragraph to the next.
    atoms.push('')
  }

  const chunks: string[] = []
  let currentAtoms: string[] = []
  for (const atom of atoms) {
    if (atom === '') {
      if (currentAtoms.length > 0) {
        chunks.push(...packAtoms(currentAtoms, normalized))
        currentAtoms = []
      }
      continue
    }
    currentAtoms.push(atom)
  }
  if (currentAtoms.length > 0) chunks.push(...packAtoms(currentAtoms, normalized))
  return chunks.map((chunk) => chunk.trim()).filter(Boolean)
}

/** Estimate speech duration before the real TTS file is available. */
export function estimateSpeechDurationMs(text: string, rate = 0): number {
  const cjkCount = (text.match(/[\u3400-\u9fff\uf900-\ufaff]/g) ?? []).length
  const latinWords = (text.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g) ?? []).length
  const punctuation = (text.match(/[，。！？、；：,.!?;:…]/g) ?? []).length
  const pauseSeconds = punctuation * 0.07
  const seconds = 0.32 + cjkCount / 4.6 + latinWords / 2.7 + pauseSeconds
  const speed = Math.max(0.5, 1 + rate / 100)
  return Math.max(240, Math.round((seconds / speed) * 1000))
}

/** Format milliseconds as m:ss.mmm, or h:mm:ss.mmm for long timelines. */
export function formatTimelineTime(value: number): string {
  const total = Math.max(0, Math.round(value))
  const millis = total % 1000
  const totalSeconds = Math.floor(total / 1000)
  const seconds = totalSeconds % 60
  const minutes = Math.floor(totalSeconds / 60) % 60
  const hours = Math.floor(totalSeconds / 3600)
  const prefix = hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}` : `${minutes}`
  return `${prefix}:${String(seconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}`
}
