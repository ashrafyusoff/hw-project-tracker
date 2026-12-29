import { useEffect, useId, useRef, useState } from 'react'
import { cn } from '@/utils/helpers'

export type MascotMood = 'idle' | 'thinking' | 'listening' | 'happy' | 'sleeping' | 'error'

interface AiMascotProps {
  mood?: MascotMood
  size?: 'xs' | 'sm' | 'md' | 'lg'
  waving?: boolean
  showSparkles?: boolean
  showShadow?: boolean
  trackCursor?: boolean
  className?: string
}

const SIZE_MAP = {
  xs: 'h-7 w-7',
  sm: 'h-10 w-10',
  md: 'h-12 w-12',
  lg: 'h-16 w-16',
} as const

/**
 * OpenBot-inspired G-Bot mascot: crisp, high-resolution round peach SVG orb
 * with two simple glossy black circular eyes (no blush), periodic blinking,
 * smooth cursor-tracking eyes, and playful float/hop/tilt animations.
 */
export function AiMascot({
  mood = 'idle',
  size = 'sm',
  waving = false,
  showSparkles = false,
  showShadow = false,
  trackCursor = true,
  className,
}: AiMascotProps) {
  const uid = useId().replace(/:/g, '')
  const rootRef = useRef<HTMLSpanElement | null>(null)
  const [eyeOffset, setEyeOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 })

  const isAwake = mood !== 'sleeping'
  const shouldTrack = trackCursor && isAwake && mood !== 'thinking'

  useEffect(() => {
    if (!shouldTrack || typeof window === 'undefined') {
      setEyeOffset({ x: 0, y: 0 })
      return
    }
    let rafId = 0
    const maxOffset = 4.2

    const handlePointerMove = (e: PointerEvent) => {
      if (rafId) return
      rafId = window.requestAnimationFrame(() => {
        rafId = 0
        const el = rootRef.current
        if (!el) return
        const rect = el.getBoundingClientRect()
        const cx = rect.left + rect.width / 2
        const cy = rect.top + rect.height / 2
        const dx = e.clientX - cx
        const dy = e.clientY - cy
        const dist = Math.hypot(dx, dy)
        if (dist < 1) {
          setEyeOffset({ x: 0, y: 0 })
          return
        }
        const strength = Math.min(1, dist / 180)
        setEyeOffset({
          x: (dx / dist) * maxOffset * strength,
          y: (dy / dist) * maxOffset * strength,
        })
      })
    }

    const handlePointerLeave = () => setEyeOffset({ x: 0, y: 0 })

    window.addEventListener('pointermove', handlePointerMove, { passive: true })
    window.addEventListener('pointerleave', handlePointerLeave)
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId)
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerleave', handlePointerLeave)
    }
  }, [shouldTrack])

  const motionClass =
    mood === 'happy' || waving
      ? 'ai-mascot-hop'
      : mood === 'thinking'
        ? 'ai-mascot-tilt'
        : mood === 'sleeping'
          ? 'opacity-80'
          : 'ai-mascot-float'

  const gradId = `gbot-peach-${uid}`
  const shadowId = `gbot-soft-${uid}`

  return (
    <span
      ref={rootRef}
      className={cn(
        'relative inline-flex flex-col items-center justify-center shrink-0 select-none',
        SIZE_MAP[size],
        className,
      )}
    >
      {/* Listening pulse halo */}
      {mood === 'listening' && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -inset-1 rounded-full border-2 border-dashed border-orange-400/85 animate-spin"
          style={{ animationDuration: '4s' }}
        />
      )}

      {/* Twinkling sparkles when awake */}
      {showSparkles && isAwake && (
        <>
          <svg
            viewBox="0 0 24 24"
            aria-hidden="true"
            className="pointer-events-none absolute -top-1 -left-1 h-3 w-3 ai-mascot-sparkle"
          >
            <path d="M12 2 L14.5 9.5 L22 12 L14.5 14.5 L12 22 L9.5 14.5 L2 12 L9.5 9.5 Z" fill="#fbbf24" />
          </svg>
          <svg
            viewBox="0 0 24 24"
            aria-hidden="true"
            className="pointer-events-none absolute -top-1 -right-1 h-2.5 w-2.5 ai-mascot-sparkle-delay"
          >
            <path d="M12 2 L14.5 9.5 L22 12 L14.5 14.5 L12 22 L9.5 14.5 L2 12 L9.5 9.5 Z" fill="#ff9a76" />
          </svg>
        </>
      )}

      {/* High-resolution OpenBot-inspired peach orb SVG */}
      <svg
        viewBox="0 0 100 100"
        role="img"
        aria-label="G-Bot mascot"
        className={cn('h-full w-full overflow-visible drop-shadow-sm', motionClass)}
      >
        <defs>
          <radialGradient id={gradId} cx="34%" cy="28%" r="72%" fx="30%" fy="24%">
            <stop offset="0%" stopColor="#FFE1D2" />
            <stop offset="46%" stopColor="#FFB090" />
            <stop offset="86%" stopColor="#F58A6B" />
            <stop offset="100%" stopColor="#E67456" />
          </radialGradient>
          <radialGradient id={shadowId} cx="50%" cy="85%" r="55%">
            <stop offset="0%" stopColor="#B84A32" stopOpacity="0.22" />
            <stop offset="100%" stopColor="#B84A32" stopOpacity="0" />
          </radialGradient>
        </defs>

        {/* Smooth round peach body (no blush) */}
        <circle cx="50" cy="50" r="44" fill={`url(#${gradId})`} stroke="#F28B6D" strokeOpacity="0.45" strokeWidth="1.5" />

        {/* Subtle lower ambient occlusion */}
        <circle cx="50" cy="50" r="44" fill={`url(#${shadowId})`} />

        {/* Soft top-left specular highlight */}
        <ellipse
          cx="35"
          cy="26"
          rx="14"
          ry="7.5"
          transform="rotate(-24 35 26)"
          fill="#FFFFFF"
          fillOpacity="0.34"
        />

        {/* Two simple glossy black circular eyes in all moods */}
        <g
          style={{
            transform: `translate(${eyeOffset.x.toFixed(2)}px, ${eyeOffset.y.toFixed(2)}px)`,
            transition: 'transform 90ms ease-out',
          }}
        >
          <g className={cn(mood === 'thinking' ? 'ai-mascot-glance' : isAwake && 'ai-mascot-blink')}>
            {/* Left eye */}
            <circle cx="37" cy="49" r="7.2" fill="#111827" />
            <circle cx="39.3" cy="46.4" r="2.2" fill="#FFFFFF" fillOpacity="0.92" />

            {/* Right eye */}
            <circle cx="63" cy="49" r="7.2" fill="#111827" />
            <circle cx="65.3" cy="46.4" r="2.2" fill="#FFFFFF" fillOpacity="0.92" />
          </g>
        </g>
      </svg>

      {/* Mood indicator overlays */}
      {mood === 'sleeping' && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -top-1 -right-1 text-[10px] font-bold leading-none text-slate-400 ai-mascot-zzz"
        >
          zZ
        </span>
      )}
      {mood === 'thinking' && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-amber-400 text-[10px] font-extrabold text-slate-900 shadow-sm"
        >
          ?
        </span>
      )}
      {mood === 'error' && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-red-500 text-[10px] font-extrabold text-white shadow-sm"
        >
          !
        </span>
      )}

      {/* Soft ground shadow */}
      {showShadow && (
        <span
          aria-hidden="true"
          className={cn(
            'pointer-events-none -mt-0.5 h-1.5 w-10 rounded-full bg-slate-900/15 blur-[1px]',
            isAwake && 'ai-mascot-shadow-float',
          )}
        />
      )}
    </span>
  )
}
