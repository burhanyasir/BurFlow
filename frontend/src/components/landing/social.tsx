const capabilities = [
  'Website-grounded answers',
  'Lead capture',
  'Demo requests',
  'Intent qualification',
  'Website knowledge',
];

export function RatingProof() {
  return (
    <div className="flex flex-wrap items-center gap-4">
      <div className="text-sm text-muted-foreground">
        {capabilities.slice(0, 3).join(' · ')}
      </div>
    </div>
  );
}

export function TrustMarquee() {
  return (
    <div className="relative overflow-hidden [mask-image:linear-gradient(to_right,transparent,black_12%,black_88%,transparent)]">
      <div className="marquee-track flex w-max gap-14 py-1">
        {[...capabilities, ...capabilities].map((b, i) => (
          <span
            key={`${b}-${i}`}
            className="font-display text-lg font-semibold tracking-tight text-muted-foreground/70"
          >
            {b}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Removed: fabricated live-activity toasts. Kept as a no-op export so
 *  existing imports keep working; do not reintroduce invented activity. */
export function LiveActivity() {
  return null;
}
