import React from "react";

// Draw at the sidebar's native 16-unit size so fine details stay on the same grid.
function icon(shapes) {
  return function SettingsIcon({ className }) {
    return (
      <svg
        width="1rem" height="1rem" viewBox="0 0 16 16" fill="none"
        stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" strokeLinejoin="round"
        className={className} aria-hidden="true"
      >
        {shapes}
      </svg>
    );
  };
}

export const IconGear = icon(
  <>
    <path d="M6.6 2.45a1.47 1.47 0 0 1 2.8 0 1.55 1.55 0 0 0 2.08.86 1.47 1.47 0 0 1 1.98 1.98 1.55 1.55 0 0 0 .86 2.08 1.47 1.47 0 0 1 0 2.8 1.55 1.55 0 0 0-.86 2.08 1.47 1.47 0 0 1-1.98 1.98 1.55 1.55 0 0 0-2.08.86 1.47 1.47 0 0 1-2.8 0 1.55 1.55 0 0 0-2.08-.86 1.47 1.47 0 0 1-1.98-1.98 1.55 1.55 0 0 0-.86-2.08 1.47 1.47 0 0 1 0-2.8 1.55 1.55 0 0 0 .86-2.08 1.47 1.47 0 0 1 1.98-1.98 1.55 1.55 0 0 0 2.08-.86Z" transform="translate(.8 .1) scale(.9)" />
    <circle cx="8" cy="8" r="2.15" />
  </>,
);

export const IconUser = icon(
  <>
    <circle cx="8" cy="5" r="3" />
    <path d="M2.67 14a5.33 5.33 0 0 1 10.66 0" />
  </>,
);

export const IconPalette = icon(
  <>
    <path d="M8 14a6 6 0 1 1 6-6c0 1.7-1 2.67-2.67 2.67H10a1 1 0 0 0-.8 1.6C10 13.33 9.33 14 8 14Z" />
    <path strokeWidth="1.65" d="M5 6.67h0M8 4.67h0M11 6.67h0" />
  </>,
);

export const IconMic = icon(
  <>
    <rect x="5.33" y="1.67" width="5.34" height="8" rx="2.67" />
    <path d="M3.33 9a4.82 4.82 0 0 0 9.34 0M8 12.67v1.66" />
  </>,
);

const shield = (
  <path d="M8 1.6c-.48 0-.9.2-1.67.56L4 3.2c-1.1.5-1.33.9-1.33 2.13v3.34c0 2.66 1.33 4.1 4 5.33.66.3 1 .4 1.33.4s.67-.1 1.33-.4c2.67-1.23 4-2.67 4-5.33V5.33C13.33 4.1 13.1 3.7 12 3.2l-2.33-1.04C8.9 1.8 8.48 1.6 8 1.6Z" />
);
export const IconShield = icon(shield);
export const IconConfiguration = icon(
  <>
    {shield}
    <path d="m5.5 5.5 1 1.5-1 1.5m3 0h2" />
  </>,
);

export const IconPersonalization = icon(
  <>
    <circle cx="8" cy="8" r="6" />
    <path d="m7.33 5.33-1.5 2.84a.67.67 0 0 0 .6 1H7m1.33 1.5a3 3 0 0 0 2.34-2.34" />
  </>,
);

export const IconKeyboard = icon(
  <>
    <rect x="2.67" y="2.67" width="10.66" height="10.66" rx="2.33" />
    <path d="M8 6 6.67 8.33h2.66L8 10.67" />
  </>,
);

export const IconCard = icon(
  <>
    <rect x="1.67" y="3.33" width="12.66" height="9.34" rx="2.33" />
    <path d="M2 6.33h12M4.33 10h2" />
  </>,
);

export const IconHook = icon(
  <>
    <circle cx="8" cy="4.17" r="2" />
    <path d="M8 6.17v5a2.67 2.67 0 0 1-5.33 0V9.33l1.66 1.34M8 11.17a2.67 2.67 0 0 0 5.33 0V9.33l-1.66 1.34" />
  </>,
);

export const IconGlobe = icon(
  <>
    <circle cx="8" cy="8" r="6" />
    <ellipse cx="8" cy="8" rx="2.67" ry="6" />
    <path d="M2 8h12" />
  </>,
);

export const IconArchive = icon(
  <>
    <rect x="2.33" y="2.67" width="11.34" height="3.33" rx="1.33" />
    <path d="M2.75 6v4.33c0 2.33.67 3 3 3h4.5c2.33 0 3-.67 3-3V6M6.5 8.67h3" />
  </>,
);

export const IconFolder = icon(
  <path d="M2 5.67c0-2.33.67-3 3-3h.67c1.16 0 1.46.13 2.33 1.33h3c2.33 0 3 .67 3 3v3.33c0 2.33-.67 3-3 3H5c-2.33 0-3-.67-3-3ZM2 7.33h12" />,
);
