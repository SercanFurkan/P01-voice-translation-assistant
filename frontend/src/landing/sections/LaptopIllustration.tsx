/** Static laptop drawing for the fallback (no WebGL or reduced motion). Decorative. */
export function LaptopIllustration() {
  return (
    <svg className="lp-laptop-art" viewBox="0 0 640 400" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="lp-art-lid" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#dcd8d4" />
          <stop offset="1" stopColor="#aeaaa6" />
        </linearGradient>
        <linearGradient id="lp-art-screen" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fef5ef" />
          <stop offset="1" stopColor="#f4ebe5" />
        </linearGradient>
        <linearGradient id="lp-art-base" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#d4d0cc" />
          <stop offset="1" stopColor="#b2aeaa" />
        </linearGradient>
      </defs>
      <rect x="92" y="24" width="456" height="274" rx="16" fill="url(#lp-art-lid)" />
      <rect x="102" y="34" width="436" height="254" rx="10" fill="#1a1412" />
      <rect x="112" y="44" width="416" height="234" rx="6" fill="url(#lp-art-screen)" />
      <rect x="136" y="92" width="210" height="12" rx="6" fill="#211912" opacity="0.85" />
      <rect x="136" y="116" width="160" height="10" rx="5" fill="#147d6c" opacity="0.9" />
      <rect x="136" y="160" width="176" height="12" rx="6" fill="#211912" opacity="0.55" />
      <rect x="136" y="184" width="130" height="10" rx="5" fill="#147d6c" opacity="0.55" />
      <path d="M40 304h560l-24 40a14 14 0 0 1-12 7H76a14 14 0 0 1-12-7z" fill="url(#lp-art-base)" />
      <rect x="40" y="298" width="560" height="10" rx="5" fill="#e9e5e1" opacity="0.7" />
      <rect x="270" y="312" width="100" height="24" rx="6" fill="#bdb9b5" />
      <ellipse cx="320" cy="372" rx="260" ry="12" fill="#603818" opacity="0.2" />
    </svg>
  );
}
