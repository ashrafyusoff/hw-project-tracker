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
  xs: 'h-6 w-6',
  sm: 'h-9 w-9',
  md: 'h-11 w-11',
  lg: 'h-16 w-16',
} as const

/**
 * Clean high-resolution vector Quby mascot (no glasses, no laptop):
 * Faithful squishy marshmallow-white silhouette with crisp dark outlines,
 * wide-set dot eyes, rosy pink oval blush cheeks, and live animated moods.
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
  const bodyGradId = `mascotWhite-${uid}`

  const isAwake = mood !== 'sleeping'

  const motionClass =
    mood === 'happy'
      ? 'ai-mascot-hop'
      : mood === 'thinking'
        ? 'ai-mascot-tilt'
        : mood === 'sleeping'
          ? ''
          : 'ai-mascot-float'

  return (
    <span
      className={cn(
        'relative inline-flex flex-col items-center justify-center shrink-0 select-none',
        className,
      )}
    >
      <svg
        viewBox="0 0 160 160"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        shapeRendering="geometricPrecision"
        aria-hidden="true"
        className={cn(SIZE_MAP[size], 'overflow-visible')}
      >
        <defs>
          <radialGradient id={bodyGradId} cx="45%" cy="32%" r="70%">
            <stop offset="0%" stopColor="#ffffff" />
            <stop offset="85%" stopColor="#ffffff" />
            <stop offset="100%" stopColor="#f1f5f9" />
          </radialGradient>
        </defs>

        {/* Soft ground shadow */}
        {showShadow && (
          <ellipse
            cx="80"
            cy="151"
            rx="38"
            ry="6"
            fill="#0f172a"
            opacity="0.16"
            className={isAwake ? 'ai-mascot-shadow-float' : ''}
          />
        )}

        {/* Twinkling sparkles when awake */}
        {showSparkles && isAwake && (
          <>
            <path
              d="M19 30 L22 21 L25 30 L34 33 L25 36 L22 45 L19 36 L10 33 Z"
              fill="#fbbf24"
              className="ai-mascot-sparkle"
            />
            <path
              d="M139 24 L141.5 17 L144 24 L151 26.5 L144 29 L141.5 36 L139 29 L132 26.5 Z"
              fill="#fb7185"
              className="ai-mascot-sparkle-delay"
            />
          </>
        )}

        <g className={motionClass}>
          {/* Listening pulse halo */}
          {mood === 'listening' && (
            <circle cx="80" cy="78" r="68" stroke="#fb7185" strokeWidth="4" strokeDasharray="9 9" opacity="0.75">
              <animateTransform
                attributeName="transform"
                type="rotate"
                from="0 80 78"
                to="360 80 78"
                dur="4s"
                repeatCount="indefinite"
              />
            </circle>
          )}

          {/* Clean classic sitting body & folded legs */}
          <path
            d="M54 96
               C53 108, 53 119, 55 127
               C47 132, 49 144, 65 146
               C73 147, 78 144, 80 142
               C83 146, 94 148, 105 144
               C114 140, 114 129, 107 124
               C108 115, 108 104, 106 96 Z"
            fill={`url(#${bodyGradId})`}
            stroke="#111827"
            strokeWidth="5.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />

          {/* Inner sitting knee line */}
          <path
            d="M80 142 C72 136, 73 126, 84 124"
            stroke="#111827"
            strokeWidth="5"
            strokeLinecap="round"
            fill="none"
          />

          {/* Classic small resting arms (left waves gently when awake & waving) */}
          {waving && isAwake ? (
            <g className="ai-mascot-wave">
              <path
                d="M53 108 C35 103, 26 90, 33 81 C40 74, 49 84, 51 98"
                fill={`url(#${bodyGradId})`}
                stroke="#111827"
                strokeWidth="5.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </g>
          ) : (
            <path
              d="M64 108 C64 116, 67 122, 71 124"
              stroke="#111827"
              strokeWidth="5.2"
              strokeLinecap="round"
              fill="none"
            />
          )}

          {/* Right tucked arm (just like classic sitting pose) */}
          <path
            d="M97 107 C97 119, 89 127, 81 124 C78 122.5, 79 118, 84 116 C87 114.5, 89 110, 89 106"
            stroke="#111827"
            strokeWidth="5.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />

          {/* Clean Classic Big Squishy White Head */}
          <path
            d="M82 16
               C116 16, 141 37, 141 67
               C141 91, 121 105, 103 105
               C93 105, 86 104, 80 104
               C73 104, 65 105, 55 104
               C33 102, 17 88, 19 67
               C20 58, 26 52, 30 43
               C38 25, 57 16, 82 16 Z"
            fill={`url(#${bodyGradId})`}
            stroke="#111827"
            strokeWidth="5.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />

          {/* Signature wide soft rosy pink blush ovals */}
          <ellipse cx="42" cy="72" rx="13" ry="6.5" fill="#ffb6c1" opacity={isAwake ? 0.95 : 0.45} />
          <ellipse cx="117" cy="72" rx="13" ry="6.5" fill="#ffb6c1" opacity={isAwake ? 0.95 : 0.45} />

          {/* Clean Expressive Faces by Mood */}
          {mood === 'idle' && (
            <>
              <g className="ai-mascot-glance">
                <g className="ai-mascot-blink">
                  <circle cx="57" cy="61" r="6" fill="#111827" />
                  <circle cx="99" cy="61" r="6" fill="#111827" />
                </g>
              </g>
              <path
                d="M65 76 Q78 86 92 76"
                stroke="#111827"
                strokeWidth="4.8"
                strokeLinecap="round"
                fill="none"
              />
            </>
          )}

          {mood === 'happy' && (
            <>
              <path d="M49 62 Q57 52 65 62" stroke="#111827" strokeWidth="5" strokeLinecap="round" fill="none" />
              <path d="M91 62 Q99 52 107 62" stroke="#111827" strokeWidth="5" strokeLinecap="round" fill="none" />
              <path
                d="M65 75 Q78 91 92 75 Z"
                fill="#fb7185"
                stroke="#111827"
                strokeWidth="4.2"
                strokeLinejoin="round"
              />
            </>
          )}

          {mood === 'thinking' && (
            <>
              <circle cx="60" cy="59" r="5.8" fill="#111827" />
              <circle cx="102" cy="59" r="5.8" fill="#111827" />
              <path d="M71 78 Q78 75 86 78" stroke="#111827" strokeWidth="4.5" strokeLinecap="round" fill="none" />
              <text x="128" y="34" fill="#f59e0b" fontSize="24" fontWeight="800">?</text>
            </>
          )}

          {mood === 'listening' && (
            <>
              <circle cx="57" cy="61" r="6.8" fill="#111827" />
              <circle cx="99" cy="61" r="6.8" fill="#111827" />
              <circle cx="59.2" cy="58.5" r="2.2" fill="#ffffff" />
              <circle cx="101.2" cy="58.5" r="2.2" fill="#ffffff" />
              <ellipse cx="78" cy="79" rx="5.5" ry="5" fill="#fb7185" stroke="#111827" strokeWidth="3.8" />
            </>
          )}

          {mood === 'sleeping' && (
            <>
              <path d="M50 63 Q57 69 64 63" stroke="#334155" strokeWidth="4.6" strokeLinecap="round" fill="none" />
              <path d="M92 63 Q99 69 106 63" stroke="#334155" strokeWidth="4.6" strokeLinecap="round" fill="none" />
              <circle cx="78" cy="78" r="3.4" fill="#334155" />
              <g className="ai-mascot-zzz">
                <text x="122" y="30" fill="#94a3b8" fontSize="22" fontWeight="800">z</text>
                <text x="136" y="16" fill="#94a3b8" fontSize="16" fontWeight="800">z</text>
              </g>
            </>
          )}

          {mood === 'error' && (
            <>
              <path d="M51 56 L63 62 L51 68" stroke="#111827" strokeWidth="4.6" strokeLinecap="round" strokeLinejoin="round" fill="none" />
              <path d="M105 56 L93 62 L105 68" stroke="#111827" strokeWidth="4.6" strokeLinecap="round" strokeLinejoin="round" fill="none" />
              <path d="M66 80 Q72 75 78 80 Q84 85 90 80" stroke="#111827" strokeWidth="4.4" strokeLinecap="round" fill="none" />
            </>
          )}
        </g>
      </svg>
    </span>
  )
}
