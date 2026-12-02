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
      <rect x="120" y="52" width="84" height="54" rx="6" fill="#fffaf6" stroke="#e3dbd5" strokeWidth="1" />
      <circle cx="162" cy="76" r="12" fill="#f1b97f" />
      <rect x="128" y="95" width="26" height="5" rx="2.5" fill="#211912" opacity="0.55" />
      <rect x="210" y="52" width="84" height="54" rx="6" fill="#fffaf6" stroke="#e8a868" strokeWidth="2.5" />
      <circle cx="252" cy="76" r="12" fill="#9bdccd" />
      <rect x="218" y="95" width="26" height="5" rx="2.5" fill="#211912" opacity="0.55" />
      <rect x="120" y="112" width="84" height="54" rx="6" fill="#fffaf6" stroke="#e3dbd5" strokeWidth="1" />
      <circle cx="162" cy="136" r="12" fill="#f4d8c4" />
      <rect x="128" y="155" width="26" height="5" rx="2.5" fill="#211912" opacity="0.55" />
      <rect x="210" y="112" width="84" height="54" rx="6" fill="#fffaf6" stroke="#e3dbd5" strokeWidth="1" />
      <circle cx="252" cy="136" r="12" fill="#cfe9e2" />
      <rect x="218" y="155" width="26" height="5" rx="2.5" fill="#211912" opacity="0.55" />
      <rect x="120" y="172" width="174" height="98" rx="8" fill="#fffaf6" stroke="#e3dbd5" />
      <rect x="130" y="182" width="40" height="8" rx="4" fill="#f4d8c4" />
      <rect x="130" y="200" width="120" height="8" rx="4" fill="#211912" opacity="0.85" />
      <rect x="130" y="218" width="100" height="8" rx="4" fill="#147d6c" />
      <rect x="130" y="240" width="130" height="6" rx="3" fill="#211912" opacity="0.4" />
      <rect x="130" y="252" width="90" height="6" rx="3" fill="#147d6c" opacity="0.6" />
      <rect x="302" y="52" width="218" height="218" rx="8" fill="#fffaf6" stroke="#e3dbd5" />
      <circle cx="318" cy="68" r="5" fill="none" stroke="#e8a868" strokeWidth="2" />
      <circle cx="324" cy="68" r="5" fill="none" stroke="#147d6c" strokeWidth="2" />
      <rect x="336" y="63" width="64" height="8" rx="4" fill="#211912" opacity="0.85" />
      <rect x="314" y="90" width="30" height="5" rx="2.5" fill="#147d6c" />
      <rect x="314" y="102" width="180" height="7" rx="3.5" fill="#211912" opacity="0.7" />
      <rect x="314" y="114" width="140" height="7" rx="3.5" fill="#211912" opacity="0.7" />
      <rect x="314" y="138" width="30" height="5" rx="2.5" fill="#147d6c" />
      <rect x="314" y="150" width="150" height="7" rx="3.5" fill="#211912" opacity="0.85" />
      <rect x="314" y="174" width="30" height="5" rx="2.5" fill="#147d6c" />
      <rect x="314" y="186" width="34" height="12" rx="6" fill="#f4d8c4" />
      <rect x="354" y="189" width="90" height="7" rx="3.5" fill="#211912" opacity="0.7" />
      <rect x="314" y="226" width="30" height="5" rx="2.5" fill="#147d6c" />
      <rect x="314" y="238" width="44" height="14" rx="7" fill="#f4ebe5" />
      <rect x="364" y="238" width="38" height="14" rx="7" fill="#f4ebe5" />
      <rect x="408" y="238" width="44" height="14" rx="7" fill="#f4ebe5" />
      <path d="M40 304h560l-24 40a14 14 0 0 1-12 7H76a14 14 0 0 1-12-7z" fill="url(#lp-art-base)" />
      <rect x="40" y="298" width="560" height="10" rx="5" fill="#e9e5e1" opacity="0.7" />
      <rect x="270" y="312" width="100" height="24" rx="6" fill="#bdb9b5" />
      <ellipse cx="320" cy="372" rx="260" ry="12" fill="#603818" opacity="0.2" />
    </svg>
  );
}
