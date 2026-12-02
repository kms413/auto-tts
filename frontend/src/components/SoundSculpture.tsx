import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Component, memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import * as THREE from 'three'

import type { Energy } from '../types'

const STRAND_COUNT = 32
const STEP_COUNT = 50
const SEGMENT_VERTICES = STRAND_COUNT * (STEP_COUNT - 1) * 2

const BONE = new THREE.Color('#f2efe5')
const ACID = new THREE.Color('#c8f647')
const MIST = new THREE.Color('#7f8d7c')

function buildColors() {
  const colors = new Float32Array(SEGMENT_VERTICES * 3)
  let cursor = 0

  for (let strand = 0; strand < STRAND_COUNT; strand += 1) {
    const wave = Math.sin(strand * 1.73)
    let color: THREE.Color
    let intensity = 0.74 + wave * 0.15

    if (strand % 9 === 0) {
      color = ACID
      intensity = 1
    } else if (strand % 4 === 0) {
      color = BONE
      intensity = 0.86
    } else {
      color = MIST
    }

    for (let step = 0; step < STEP_COUNT - 1; step += 1) {
      for (let point = 0; point < 2; point += 1) {
        colors[cursor] = color.r * intensity
        colors[cursor + 1] = color.g * intensity
        colors[cursor + 2] = color.b * intensity
        cursor += 3
      }
    }
  }

  return colors
}

function SoundTorus({ energy }: { energy: Energy }) {
  const group = useRef<THREE.Group>(null)
  const smoothEnergy = useRef(0)
  const smoothPointer = useRef({ x: 0, y: 0 })
  const lastFrame = useRef(0)
  const { viewport } = useThree()

  const geometry = useMemo(() => {
    const next = new THREE.BufferGeometry()
    next.setAttribute('position', new THREE.BufferAttribute(new Float32Array(SEGMENT_VERTICES * 3), 3))
    next.setAttribute('color', new THREE.BufferAttribute(buildColors(), 3))
    return next
  }, [])

  useFrame((state, delta) => {
    const now = state.clock.elapsedTime
    // The sculpture is decorative. Rendering at 30 fps keeps it fluid while
    // halving the per-frame geometry and GPU work on high-refresh displays.
    if (now - lastFrame.current < 1 / 30) return
    lastFrame.current = now

    const ease = Math.min(1, delta * 3.5)
    smoothEnergy.current += (energy - smoothEnergy.current) * ease
    smoothPointer.current.x += (state.pointer.x - smoothPointer.current.x) * Math.min(1, delta * 2)
    smoothPointer.current.y += (state.pointer.y - smoothPointer.current.y) * Math.min(1, delta * 2)

    const positions = geometry.attributes.position.array as Float32Array
    const pulse = smoothEnergy.current
    const pointerX = smoothPointer.current.x
    const pointerY = smoothPointer.current.y
    let cursor = 0

    for (let strand = 0; strand < STRAND_COUNT; strand += 1) {
      const phi = (strand / STRAND_COUNT) * Math.PI * 2
      const strandPhase = Math.sin(phi * 3.2 + now * 0.22) * 0.12

      let previousX = 0
      let previousY = 0
      let previousZ = 0

      for (let step = 0; step < STEP_COUNT; step += 1) {
        const theta = (step / (STEP_COUNT - 1)) * Math.PI * 2
        const ridge =
          Math.sin(theta * 3.1 + phi * 2.4 + now * 0.72 + pointerX * 1.8) * (0.1 + pulse * 0.1) +
          Math.cos(theta * 5.3 - phi * 1.6 - now * 0.46 + pointerY) * 0.045
        const breath = 1 + Math.sin(now * 0.48 + phi * 1.8) * 0.035 + pulse * 0.06
        const major = (1.13 + ridge) * breath
        const minor = 0.34 + Math.sin(phi * 4.2 - now * 0.52) * 0.055 + pulse * 0.035
        const twist = Math.sin(theta * 2.2 + phi * 3.1 + now * 0.62) * 0.16

        const x = (major + minor * Math.cos(phi + strandPhase)) * Math.cos(theta)
        const y = (major + minor * Math.cos(phi + strandPhase)) * Math.sin(theta)
        const z = minor * Math.sin(phi + strandPhase) + twist

        if (step > 0) {
          positions[cursor] = previousX
          positions[cursor + 1] = previousY
          positions[cursor + 2] = previousZ
          positions[cursor + 3] = x
          positions[cursor + 4] = y
          positions[cursor + 5] = z
          cursor += 6
        }

        previousX = x
        previousY = y
        previousZ = z
      }
    }

    geometry.attributes.position.needsUpdate = true

    if (group.current) {
      group.current.rotation.y = now * 0.055 + pointerX * 0.28
      group.current.rotation.x = 0.88 + pointerY * 0.13
      group.current.rotation.z = -0.14 + pointerX * 0.05
      group.current.position.x = viewport.width > 5.4 ? viewport.width * 0.2 : 0.18
      group.current.position.y = viewport.width > 5.4 ? -0.08 : -0.05
      group.current.scale.setScalar(viewport.width > 5.4 ? 1.06 : 0.78)
    }
  })

  return (
    <group ref={group}>
      <lineSegments geometry={geometry}>
        <lineBasicMaterial
          vertexColors
          transparent
          opacity={0.56}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
          toneMapped={false}
        />
      </lineSegments>
    </group>
  )
}

class SceneBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (this.state.failed) return <div className="sculpture-fallback" aria-hidden="true" />
    return this.props.children
  }
}

function SoundSculpture({ energy }: { energy: Energy }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const [inView, setInView] = useState(true)
  const [tabVisible, setTabVisible] = useState(() => document.visibilityState === 'visible')
  const [paused, setPaused] = useState(false)
  const pausedRef = useRef(false)
  const idleTimer = useRef<number | null>(null)
  const active = inView && tabVisible && !paused

  useEffect(() => {
    const pause = () => {
      if (!pausedRef.current) {
        pausedRef.current = true
        setPaused(true)
      }
      if (idleTimer.current !== null) window.clearTimeout(idleTimer.current)
      idleTimer.current = window.setTimeout(() => {
        pausedRef.current = false
        setPaused(false)
      }, 900)
    }
    const options: AddEventListenerOptions = { capture: true, passive: true }
    const events = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const
    for (const event of events) window.addEventListener(event, pause, options)
    return () => {
      for (const event of events) window.removeEventListener(event, pause, options)
      if (idleTimer.current !== null) window.clearTimeout(idleTimer.current)
    }
  }, [])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const observer = new IntersectionObserver(
      ([entry]) => setInView(entry.isIntersecting),
      { rootMargin: '120px 0px' },
    )
    observer.observe(host)

    const handleVisibility = () => setTabVisible(document.visibilityState === 'visible')
    document.addEventListener('visibilitychange', handleVisibility)

    return () => {
      observer.disconnect()
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [])

  return (
    <div className={paused ? 'sculpture is-paused' : 'sculpture'} ref={hostRef} aria-hidden="true">
      <div className="sculpture__halo" />
      <SceneBoundary>
        <Canvas
          camera={{ position: [0, 0, 5], fov: 42 }}
          dpr={[1, 1]}
          frameloop={active ? 'always' : 'never'}
          gl={{ alpha: true, antialias: true, powerPreference: 'high-performance' }}
          onCreated={({ gl }) => gl.setClearColor(0x000000, 0)}
        >
          <SoundTorus energy={energy} />
        </Canvas>
      </SceneBoundary>
    </div>
  )
}

export default memo(SoundSculpture)
