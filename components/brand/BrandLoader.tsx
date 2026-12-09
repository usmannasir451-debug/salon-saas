/**
 * SnipForce loading mark: the two halves of the logo slide into place, hold, and slide out again.
 * It stays invisible for the first 300 ms, so quick loads never flash a loader.
 * Reduced-motion users get a soft fade instead of movement.
 */
export function BrandLoader({ size = 28, label = 'Loading', className = '' }: { size?: number; label?: string; className?: string }) {
  return (
    <span role="status" aria-live="polite" className={`sf-loader inline-flex flex-col items-center gap-2 ${className}`}>
      <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true">
        <rect width="100" height="100" rx="24" fill="#1f1d4f" />
        <path className="sf-loader-top" d="M70 21H45a12.5 12.5 0 0 0 0 25h25z" fill="#ffffff" />
        <path className="sf-loader-bottom" d="M30 54h25a12.5 12.5 0 0 1 0 25H30z" fill="#f2a7c9" />
      </svg>
      <span className="sr-only">{label}</span>
    </span>
  )
}

/** Full-area loader for a page or panel that has nothing to show yet. */
export function PageLoader({ label = 'Loading', className = 'min-h-[50vh]' }: { label?: string; className?: string }) {
  return (
    <div className={`flex items-center justify-center ${className}`}>
      <BrandLoader size={36} label={label} />
    </div>
  )
}
