import { useEffect, useState } from 'react';

interface TeamCrestProps {
  code: string;
  color?: string;
  size?: 'sm' | 'md' | 'lg';
  imgUrl?: string;
}

const SIZE_CLASSES: Record<'sm' | 'md' | 'lg', string> = {
  sm: 'h-5 w-5 text-[8px]',
  md: 'h-7 w-7 text-[9px]',
  lg: 'h-10 w-10 text-xs',
};

function isSafeImgUrl(url?: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Self-contained inline SVG crests/flags for known teams with optional verified
 * teamInfo logo image and clean monogram fallback.
 */
export function TeamCrest({ code, color = '#0f766e', size = 'md', imgUrl }: TeamCrestProps) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [imgUrl]);

  const upper = code.toUpperCase();
  const box = SIZE_CLASSES[size];

  if (imgUrl && !imgFailed && isSafeImgUrl(imgUrl)) {
    return (
      <span
        className={`inline-flex shrink-0 overflow-hidden rounded-full bg-white ring-1 ring-black/15 ${box}`}
        aria-label={upper}
      >
        <img
          src={imgUrl}
          alt={upper}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="h-full w-full object-cover"
        />
      </span>
    );
  }

  if (upper === 'IND') {
    return (
      <span
        className={`inline-flex shrink-0 overflow-hidden rounded-full ring-1 ring-black/15 ${box}`}
        aria-label="India"
      >
        <svg viewBox="0 0 24 24" className="h-full w-full">
          <rect width="24" height="8" y="0" fill="#f97316" />
          <rect width="24" height="8" y="8" fill="#ffffff" />
          <rect width="24" height="8" y="16" fill="#15803d" />
          <circle cx="12" cy="12" r="2.6" fill="none" stroke="#1e3a8a" strokeWidth="1" />
          <circle cx="12" cy="12" r="0.8" fill="#1e3a8a" />
        </svg>
      </span>
    );
  }

  if (upper === 'AUS') {
    return (
      <span
        className={`inline-flex shrink-0 overflow-hidden rounded-full ring-1 ring-black/15 ${box}`}
        aria-label="Australia"
      >
        <svg viewBox="0 0 24 24" className="h-full w-full">
          <rect width="24" height="24" fill="#1e3a8a" />
          <rect width="11" height="10" fill="#1e3a8a" />
          <path d="M0 4.2h11M4.6 0v10" stroke="#fff" strokeWidth="2.4" />
          <path d="M0 4.2h11M4.6 0v10" stroke="#dc2626" strokeWidth="1.1" />
          <circle cx="17" cy="6.5" r="1.1" fill="#fff" />
          <circle cx="19.5" cy="11" r="0.9" fill="#fff" />
          <circle cx="15" cy="13.5" r="1" fill="#fff" />
          <circle cx="17.5" cy="17.5" r="1.2" fill="#fff" />
          <circle cx="7" cy="17" r="1.6" fill="#fff" />
        </svg>
      </span>
    );
  }

  if (upper === 'MI') {
    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-sky-500 to-blue-700 font-display font-extrabold tracking-tight text-amber-300 ring-1 ring-amber-300/40 ${box}`}
        aria-label="Mumbai"
      >
        MI
      </span>
    );
  }

  if (upper === 'CSK') {
    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-yellow-400 to-amber-500 font-display font-extrabold tracking-tight text-slate-950 ring-1 ring-black/15 ${box}`}
        aria-label="Chennai"
      >
        CSK
      </span>
    );
  }

  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-full font-display font-extrabold tracking-tight text-white ring-1 ring-white/20 ${box}`}
      style={{ backgroundColor: color }}
      aria-label={upper}
    >
      {upper.slice(0, 3)}
    </span>
  );
}
