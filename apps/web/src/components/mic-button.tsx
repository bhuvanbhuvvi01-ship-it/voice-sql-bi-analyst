import clsx from 'clsx';
import { Mic, MicOff, Square } from 'lucide-react';

/** Large circular microphone button with an animated "listening" state. */
export function MicButton({
  listening,
  supported,
  denied,
  disabled,
  onStart,
  onStop,
}: {
  listening: boolean;
  supported: boolean;
  denied: boolean;
  disabled?: boolean;
  onStart: () => void;
  onStop: () => void;
}) {
  const unavailable = !supported || denied;
  const label = !supported ? 'Voice input is not supported in this browser' : denied ? 'Microphone access is blocked' : listening ? 'Stop listening' : 'Ask with your voice';
  return (
    <div className="relative flex size-28 items-center justify-center">
      {listening && (
        <>
          <span className="vox-ring absolute inset-0 rounded-full bg-accent/40" aria-hidden />
          <span className="vox-ring vox-ring-delay absolute inset-0 rounded-full bg-accent/30" aria-hidden />
        </>
      )}
      <button
        type="button"
        onClick={listening ? onStop : onStart}
        disabled={disabled || unavailable}
        aria-label={label}
        aria-pressed={listening}
        title={label}
        className={clsx(
          'relative flex size-24 items-center justify-center rounded-full shadow-lg transition-all',
          'focus-visible:outline-4 focus-visible:outline-offset-4 focus-visible:outline-accent/50',
          unavailable
            ? 'cursor-not-allowed bg-surface-2 text-muted shadow-none'
            : listening
              ? 'scale-105 bg-err text-white shadow-err/30'
              : 'bg-accent text-accent-fg shadow-accent/30 hover:scale-105 active:scale-95',
          disabled && !unavailable && 'opacity-60',
        )}
      >
        {unavailable ? <MicOff className="size-9" /> : listening ? <Square className="size-8 fill-current" /> : <Mic className="size-10" />}
      </button>
    </div>
  );
}

/** Small animated level bars shown next to the live transcript while listening. */
export function ListeningBars() {
  return (
    <span className="inline-flex h-4 items-center gap-0.5" aria-hidden>
      {[0, 0.15, 0.3, 0.45].map((d) => (
        <span key={d} className="vox-bar h-4 w-0.5 rounded-full bg-accent" style={{ animationDelay: `${d}s` }} />
      ))}
    </span>
  );
}
