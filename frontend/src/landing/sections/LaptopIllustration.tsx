/** Static laptop drawing for the fallback (no WebGL or reduced motion). Decorative. */
export function LaptopIllustration() {
  return (
    <svg className="lp-laptop-art" viewBox="0 0 640 400" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="lp-art-lid" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#5a4f48" />
          <stop offset="1" stopColor="#2e2723" />
        </linearGradient>
        <linearGradient id="lp-art-screen" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#2a1b11" />
          <stop offset="1" stopColor="#120c08" />
        </linearGradient>
        <linearGradient id="lp-art-base" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#4d443f" />
          <stop offset="1" stopColor="#2a2421" />
        </linearGradient>
      </defs>
      <rect x="92" y="24" width="456" height="274" rx="16" fill="url(#lp-art-lid)" />
      <rect x="102" y="34" width="436" height="254" rx="10" fill="#050302" />
      <rect x="112" y="44" width="416" height="234" rx="6" fill="url(#lp-art-screen)" />
      <rect x="136" y="92" width="210" height="12" rx="6" fill="#fcefe6" opacity="0.85" />
      <rect x="136" y="116" width="160" height="10" rx="5" fill="#2cb69e" opacity="0.9" />
      <rect x="136" y="160" width="176" height="12" rx="6" fill="#fcefe6" opacity="0.55" />
      <rect x="136" y="184" width="130" height="10" rx="5" fill="#2cb69e" opacity="0.55" />
      <path d="M40 304h560l-24 40a14 14 0 0 1-12 7H76a14 14 0 0 1-12-7z" fill="url(#lp-art-base)" />
      <rect x="40" y="298" width="560" height="10" rx="5" fill="#6a5d55" opacity="0.7" />
      <rect x="270" y="312" width="100" height="24" rx="6" fill="#3a322e" />
      <ellipse cx="320" cy="372" rx="260" ry="12" fill="#000" opacity="0.35" />
    </svg>
  );
}
