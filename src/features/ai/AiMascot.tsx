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
  md: 'h-12 w-12',
  lg: 'h-16 w-16',
} as const

/**
 * Official G-Bot mascot component using /g-bot.png with animated mood states.
 */
export function AiMascot({
  mood = 'idle',
  size = 'sm',
  waving = false,
  showSparkles = false,
  showShadow = false,
  className,
}: AiMascotProps) {
  const isAwake = mood !== 'sleeping'

  const motionClass =
    mood === 'happy' || waving
      ? 'ai-mascot-hop'
      : mood === 'thinking'
        ? 'ai-mascot-tilt'
        : mood === 'sleeping'
          ? 'opacity-75 grayscale-[30%]'
          : 'ai-mascot-float'

  return (
    <span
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
          className="pointer-events-none absolute -inset-1 rounded-full border-2 border-dashed border-rose-400/80 animate-spin"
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
            <path d="M12 2 L14.5 9.5 L22 12 L14.5 14.5 L12 22 L9.5 14.5 L2 12 L9.5 9.5 Z" fill="#38bdf8" />
          </svg>
        </>
      )}

      {/* Official G-Bot artwork */}
      <img
        src="/g-bot.png"
        alt="G-Bot mascot"
        draggable={false}
        className={cn(
          'h-full w-full object-contain drop-shadow-sm transition-transform',
          motionClass,
        )}
      />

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
