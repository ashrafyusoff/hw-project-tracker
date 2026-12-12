import { useId } from 'react'
import { cn } from '@/utils/helpers'

export type MascotMood = 'idle' | 'thinking' | 'listening' | 'happy' | 'sleeping' | 'error'

interface AiMascotProps {
  mood?: MascotMood
  size?: 'xs' | 'sm' | 'md' | 'lg'
  waving?: boolean
  showSparkles?: boolean
  showShadow?: boolean
  className?: string
}

const SIZE_MAP = {
  xs: 'h-7 w-7',
  sm: 'h-10 w-10',
  md: 'h-14 w-14',
  lg: 'h-20 w-20',
} as const

/**
 * Cute animated hardware-chip companion mascot for the HW Tracker AI Assistant.
 * Uses a vibrant warm coral-orange palette so it pops clearly against both
 * the light and dark blue/slate themes of HW Tracker.
 */
export function AiMascot({
  mood = 'idle',
  size = 'sm',
  waving = false,
  showSparkles = false,
  showShadow = false,
  className,
}: AiMascotProps) {
  const uid = useId().replace(/:/g, '')
  const bodyGradId = `mascotBody-${uid}`
  const visorGradId = `mascotVisor-${uid}`

  const isAwake = mood !== 'sleeping'

  const motionClass =
    mood === 'happy'
      ? 'ai-mascot-hop'
      : mood === 'thinking'
        ? 'ai-mascot-tilt'
        : mood === 'sleeping'
          ? ''
          : 'ai-mascot-float'

  const antennaColor =
    mood === 'error'
      ? '#f87171'
      : mood === 'listening'
        ? '#fb7185'
        : mood === 'happy'
          ? '#34d399'
          : mood === 'thinking'
            ? '#fde047'
            : mood === 'sleeping'
              ? '#94a3b8'
              : '#2dd4bf'

  return (
    <span
      className={cn(
        'relative inline-flex flex-col items-center justify-center shrink-0 select-none',
        className,
      )}
    >
      <svg
        viewBox="0 0 64 64"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className={cn(SIZE_MAP[size], 'overflow-visible')}
      >
        <defs>
          <linearGradient id={bodyGradId} x1="12" y1="14" x2="52" y2="58" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor={isAwake ? '#fb923c' : '#a8a29e'} />
            <stop offset="100%" stopColor={isAwake ? '#ea580c' : '#57534e'} />
          </linearGradient>
          <linearGradient id={visorGradId} x1="16" y1="24" x2="48" y2="48" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#1e1b4b" />
            <stop offset="100%" stopColor="#0f172a" />
          </linearGradient>
        </defs>

        {/* Ground shadow */}
        {showShadow && (
          <ellipse
            cx="32"
            cy="61"
            rx="15"
            ry="3"
            fill="#0f172a"
            opacity="0.22"
            className={isAwake ? 'ai-mascot-shadow-float' : ''}
          />
        )}

        {/* Twinkling awake sparkles around mascot */}
        {showSparkles && isAwake && (
          <>
            <path
              d="M8 14 L9.5 10 L11 14 L15 15.5 L11 17 L9.5 21 L8 17 L4 15.5 Z"
              fill="#facc15"
              className="ai-mascot-sparkle"
            />
            <path
              d="M54 11 L55 8 L56 11 L59 12 L56 13 L55 16 L54 13 L51 12 Z"
              fill="#2dd4bf"
              className="ai-mascot-sparkle-delay"
            />
          </>
        )}

        <g className={motionClass}>
          {/* Listening pulse halo */}
          {mood === 'listening' && (
            <circle cx="32" cy="36" r="26" stroke="#fb7185" strokeWidth="2" strokeDasharray="4 4" opacity="0.75">
              <animateTransform
                attributeName="transform"
                type="rotate"
                from="0 32 36"
                to="360 32 36"
                dur="4s"
                repeatCount="indefinite"
              />
            </circle>
          )}

          {/* Wiggling Antenna */}
          <g className={isAwake ? 'ai-mascot-antenna-wiggle' : ''}>
            <path d="M32 16V9.5" stroke={isAwake ? '#c2410c' : '#78716c'} strokeWidth="3" strokeLinecap="round" />
            <circle cx="32" cy="7.5" r="4.4" fill={antennaColor}>
              {isAwake && (
                <animate attributeName="r" values="4;5.2;4" dur="1.4s" repeatCount="indefinite" />
              )}
            </circle>
            <circle cx="30.8" cy="6.3" r="1.2" fill="#ffffff" opacity="0.9" />
          </g>

          {/* Cute golden-amber side ears / chip pins */}
          <rect x="6.5" y="29" width="5.5" height="10" rx="2.75" fill={isAwake ? '#fcd34d' : '#d6d3d1'} />
          <rect x="52" y="29" width="5.5" height="10" rx="2.75" fill={isAwake ? '#fcd34d' : '#d6d3d1'} />

          {/* Waving little paw when awake */}
          {(waving || mood === 'happy') && isAwake && (
            <g className="ai-mascot-wave">
              <path
                d="M11 43 C5.5 40, 3.5 33, 8 30 C11 28, 14 31, 13 36"
                fill="#fb923c"
                stroke="#c2410c"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </g>
          )}

          {/* Rounded main head/body */}
          <rect
            x="11"
            y="16"
            width="42"
            height="38"
            rx="16"
            fill={`url(#${bodyGradId})`}
            stroke={isAwake ? '#c2410c' : '#57534e'}
            strokeWidth="1.8"
          />
          {/* Glossy top highlight */}
          <path d="M20 20.5H44" stroke="#ffffff" strokeWidth="2.5" strokeLinecap="round" opacity="0.4" />

          {/* Face visor screen */}
          <rect
            x="16"
            y="24"
            width="32"
            height="23"
            rx="10"
            fill={`url(#${visorGradId})`}
            stroke={isAwake ? '#fde68a' : '#78716c'}
            strokeWidth="1.2"
            strokeOpacity="0.55"
          />

          {/* Cute rosy cheeks */}
          <ellipse cx="21" cy="39.5" rx="2.6" ry="1.5" fill="#f472b6" opacity={isAwake ? 0.78 : 0.25} />
          <ellipse cx="43" cy="39.5" rx="2.6" ry="1.5" fill="#f472b6" opacity={isAwake ? 0.78 : 0.25} />

          {/* Expressive Eyes & Mouth by mood */}
          {mood === 'happy' && (
            <>
              <path d="M21 34.5 Q24.5 30.5 28 34.5" stroke="#34d399" strokeWidth="2.5" strokeLinecap="round" fill="none" />
              <path d="M36 34.5 Q39.5 30.5 43 34.5" stroke="#34d399" strokeWidth="2.5" strokeLinecap="round" fill="none" />
              <path d="M27.5 39.5 Q32 44 36.5 39.5" stroke="#34d399" strokeWidth="2.2" strokeLinecap="round" fill="none" />
            </>
          )}

          {mood === 'sleeping' && (
            <>
              <path d="M21 35 Q24.5 37.5 28 35" stroke="#cbd5e1" strokeWidth="2.2" strokeLinecap="round" fill="none" />
              <path d="M36 35 Q39.5 37.5 43 35" stroke="#cbd5e1" strokeWidth="2.2" strokeLinecap="round" fill="none" />
              <circle cx="32" cy="40.5" r="1.4" fill="#cbd5e1" />
              <g className="ai-mascot-zzz">
                <text x="47" y="18" fill="#fb923c" fontSize="9.5" fontWeight="700">z</text>
                <text x="53" y="12" fill="#fb923c" fontSize="7.5" fontWeight="700">z</text>
              </g>
            </>
          )}

          {mood === 'thinking' && (
            <>
              <circle cx="24.5" cy="33" r="2.8" fill="#fde047" />
              <circle cx="39.5" cy="33" r="2.8" fill="#fde047" />
              <circle cx="25.5" cy="32" r="1" fill="#ffffff" />
              <circle cx="40.5" cy="32" r="1" fill="#ffffff" />
              <path d="M29 40.5 H35" stroke="#fde047" strokeWidth="2" strokeLinecap="round" />
            </>
          )}

          {mood === 'listening' && (
            <>
              <circle cx="24.5" cy="34" r="3.2" fill="#fda4af" />
              <circle cx="39.5" cy="34" r="3.2" fill="#fda4af" />
              <circle cx="25.5" cy="32.8" r="1.1" fill="#ffffff" />
              <circle cx="40.5" cy="32.8" r="1.1" fill="#ffffff" />
              <ellipse cx="32" cy="40.8" rx="2.6" ry="2" fill="#fda4af" />
            </>
          )}

          {mood === 'error' && (
            <>
              <path d="M22 32 L27 36 M27 32 L22 36" stroke="#f87171" strokeWidth="2.2" strokeLinecap="round" />
              <path d="M37 32 L42 36 M42 32 L37 36" stroke="#f87171" strokeWidth="2.2" strokeLinecap="round" />
              <path d="M28.5 41.5 Q32 39 35.5 41.5" stroke="#f87171" strokeWidth="2" strokeLinecap="round" fill="none" />
            </>
          )}

          {mood === 'idle' && (
            <>
              <g className="ai-mascot-glance">
                <g className="ai-mascot-blink">
                  <circle cx="24.5" cy="34" r="3.1" fill="#2dd4bf" />
                  <circle cx="39.5" cy="34" r="3.1" fill="#2dd4bf" />
                  <circle cx="25.6" cy="32.8" r="1.15" fill="#ffffff" />
                  <circle cx="40.6" cy="32.8" r="1.15" fill="#ffffff" />
                </g>
              </g>
              <path d="M28 39.5 Q32 43 36 39.5" stroke="#2dd4bf" strokeWidth="2.1" strokeLinecap="round" fill="none" />
            </>
          )}

          {/* Cute little feet */}
          <rect x="20" y="53" width="8" height="4.8" rx="2.4" fill={isAwake ? '#c2410c' : '#57534e'} />
          <rect x="36" y="53" width="8" height="4.8" rx="2.4" fill={isAwake ? '#c2410c' : '#57534e'} />
        </g>
      </svg>
    </span>
  )
}
