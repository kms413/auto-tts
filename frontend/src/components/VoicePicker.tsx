import * as Popover from '@radix-ui/react-popover'
import { Check, ChevronDown, Search } from 'lucide-react'
import { memo, useEffect, useMemo, useRef, useState, type UIEvent } from 'react'

import { useT } from '../i18n/t'
import type { Voice } from '../types'

interface Props {
  voices: Voice[]
  value: string
  label: string
  onChange: (value: string) => void
}

const ROW_HEIGHT = 46
const OVERSCAN = 6

function initials(voice: Voice) {
  const stem = voice.name.split('-').pop()?.replace(/Neural$/i, '') || voice.name
  return stem.slice(0, 2).toUpperCase()
}

function filterVoices(voices: Voice[], query: string): Voice[] {
  const q = query.trim().toLowerCase()
  if (!q) return voices
  return voices.filter((voice) =>
    `${voice.friendly_name} ${voice.name} ${voice.locale} ${voice.gender}`.toLowerCase().includes(q),
  )
}

function VoicePicker({ voices, value, label, onChange }: Props) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(360)
  const listRef = useRef<HTMLDivElement>(null)
  const scrollFrame = useRef<number | null>(null)

  const filtered = useMemo(() => filterVoices(voices, query), [query, voices])
  const selectedIndex = useMemo(() => voices.findIndex((voice) => voice.name === value), [value, voices])

  const selected = voices.find((voice) => voice.name === value)
  const selectedGender = selected?.gender === 'Female' ? t('voice.female') : t('voice.male')

  const startIndex = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN)
  const endIndex = Math.min(
    filtered.length,
    Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN,
  )
  const visibleVoices = filtered.slice(startIndex, endIndex)

  useEffect(() => {
    if (!open) return
    const list = listRef.current
    if (!list) return
    setViewportHeight(list.clientHeight)
    const observer = new ResizeObserver(() => setViewportHeight(list.clientHeight))
    observer.observe(list)
    return () => observer.disconnect()
  }, [open])

  // Keep the active row in view. This also scrolls the current voice into view
  // when the popover opens instead of always starting at the first locale.
  useEffect(() => {
    if (!open) return
    const frame = window.requestAnimationFrame(() => {
      const list = listRef.current
      if (!list) return
      const rowTop = activeIndex * ROW_HEIGHT
      const rowBottom = rowTop + ROW_HEIGHT
      if (rowTop < list.scrollTop) list.scrollTop = rowTop
      else if (rowBottom > list.scrollTop + list.clientHeight) {
        list.scrollTop = rowBottom - list.clientHeight
      }
      setScrollTop(list.scrollTop)
    })
    return () => window.cancelAnimationFrame(frame)
  }, [activeIndex, filtered.length, open, viewportHeight])

  useEffect(
    () => () => {
      if (scrollFrame.current !== null) window.cancelAnimationFrame(scrollFrame.current)
    },
    [],
  )

  function handlePopoverOpen(next: boolean) {
    setOpen(next)
    if (next) {
      setQuery('')
      setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0)
    }
  }

  function handleScroll(event: UIEvent<HTMLDivElement>) {
    const element = event.currentTarget
    if (scrollFrame.current !== null) return
    scrollFrame.current = window.requestAnimationFrame(() => {
      scrollFrame.current = null
      setScrollTop(element.scrollTop)
    })
  }

  function selectVoice(voice: Voice) {
    onChange(voice.name)
    setOpen(false)
  }

  return (
    <Popover.Root open={open} onOpenChange={handlePopoverOpen}>
      <Popover.Trigger asChild>
        <button type="button" className={open ? 'voice-trigger is-open' : 'voice-trigger'} aria-label={label}>
          <span className={`voice-avatar voice-avatar--${selected?.gender.toLowerCase() ?? 'neutral'}`} aria-hidden="true">
            {selected ? initials(selected) : 'A'}
          </span>
          <span className="voice-trigger__body">
            <span className="voice-trigger__name">{selected?.friendly_name ?? selected?.name ?? value}</span>
            <span className="voice-trigger__meta">
              {selected ? `${selected.locale} · ${selectedGender}` : label}
            </span>
          </span>
          <ChevronDown className="voice-trigger__chevron" size={16} aria-hidden="true" />
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content className="voice-popover" side="top" align="start" sideOffset={8} collisionPadding={14}>
          <div className="voice-command">
            <div className="voice-command__searchbar">
              <Search size={15} aria-hidden="true" />
              <input
                className="voice-command__input"
                value={query}
                placeholder={t('panel.voice.searchPlaceholder')}
                aria-label={t('panel.voice.filter')}
                autoFocus
                onChange={(event) => {
                  setQuery(event.target.value)
                  setActiveIndex(0)
                  setScrollTop(0)
                  if (listRef.current) listRef.current.scrollTop = 0
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    setOpen(false)
                  } else if (event.key === 'ArrowDown') {
                    event.preventDefault()
                    setActiveIndex((index) => Math.min(filtered.length - 1, index + 1))
                  } else if (event.key === 'ArrowUp') {
                    event.preventDefault()
                    setActiveIndex((index) => Math.max(0, index - 1))
                  } else if (event.key === 'Enter') {
                    const matches = filterVoices(voices, query)
                    const voice = matches[activeIndex] ?? matches[0]
                    if (voice) {
                      event.preventDefault()
                      selectVoice(voice)
                    }
                  }
                }}
              />
              <span className="voice-command__esc">ESC</span>
            </div>

            <div className="voice-command__list voice-command__list--virtual" ref={listRef} onScroll={handleScroll}>
              {filtered.length === 0 ? (
                <div className="voice-command__empty">{t('panel.voice.empty')}</div>
              ) : (
                <div style={{ height: `${filtered.length * ROW_HEIGHT}px`, position: 'relative' }}>
                  {visibleVoices.map((voice, offset) => {
                    const index = startIndex + offset
                    const name = voice.friendly_name || voice.name
                    const gender = voice.gender === 'Female' ? t('voice.female') : t('voice.male')
                    return (
                      <button
                        key={voice.name}
                        type="button"
                        className="voice-option voice-option--virtual"
                        data-active={index === activeIndex ? 'true' : undefined}
                        data-current={voice.name === value ? 'true' : undefined}
                        style={{ transform: `translateY(${index * ROW_HEIGHT}px)` }}
                        onMouseEnter={() => setActiveIndex(index)}
                        onClick={() => selectVoice(voice)}
                      >
                        <span className={`voice-avatar voice-avatar--${voice.gender.toLowerCase()}`} aria-hidden="true">
                          {initials(voice)}
                        </span>
                        <span className="voice-option__body">
                          <span className="voice-option__name">{name}</span>
                          <span className="voice-option__meta">
                            {voice.name} · {gender}
                          </span>
                        </span>
                        {voice.name === value && <Check className="voice-option__check" size={15} aria-hidden="true" />}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>

            <div className="voice-command__foot">
              <span>{label}</span>
              <kbd>↑↓</kbd>
              <kbd>↵</kbd>
            </div>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

export default memo(VoicePicker)
