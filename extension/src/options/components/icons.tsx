/* Row glyphs for the settings page. Like the popup's icons (popup/components/
   icons.tsx), these are our own simple line drawings standing in for the SF
   Symbols the Mac settings use (textformat.size, rectangle.3.group,
   info.circle, star, ladybug, cup.and.saucer…), since this page also ships to
   Chrome and Edge. One 16-unit grid, 1.25 stroke, drawn in currentColor. */

import type { ComponentChildren } from 'preact';

function Glyph({ children, size = 16 }: { children: ComponentChildren; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.25"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

export const IconChevronRight = () => (
  <Glyph size={16}>
    <path d="M6 3.5L10.5 8L6 12.5" />
  </Glyph>
);

export const IconChevronLeft = () => (
  <Glyph size={12}>
    <path d="M10 3.5L5.5 8L10 12.5" />
  </Glyph>
);

declare const __SAFARI_BUILD__: boolean;

/** Opens outside this page (a new tab). Each browser gets its own platform's
    mark: Safari the SF Symbol arrow.up.forward.square (as the Mac app's link
    rows use), Chrome and Edge Material's open_in_new (as their own settings). */
export const IconExternal = __SAFARI_BUILD__
  ? () => (
      <Glyph size={16}>
        <rect x="2" y="2" width="12" height="12" rx="3" />
        <path d="M6 10L10 6M6.75 6H10V9.25" />
      </Glyph>
    )
  : () => (
      <svg width={16} height={16} viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true" focusable="false">
        <path d="M200-120q-33 0-56.5-23.5T120-200v-560q0-33 23.5-56.5T200-840h280v80H200v560h560v-280h80v280q0 33-23.5 56.5T760-120H200Zm188-212-56-56 372-372H560v-80h280v280h-80v-144L388-332Z" />
      </svg>
    );

export const IconTextSize = () => (
  <Glyph>
    {/* Shifted so the letters' ink sits centered in the box. */}
    <path transform="translate(0.25 -0.5)" d="M1.5 13L5 4L8.5 13M2.8 10H7.2M9.5 13L11.75 7.5L14 13M10.3 11.2H13.2" />
  </Glyph>
);

export const IconColor = () => (
  <Glyph>
    <circle cx="8" cy="8" r="6" />
    <path d="M8 2V14M8 5H13.2M8 8H14M8 11H13.2" />
  </Glyph>
);

export const IconGroup = () => (
  <Glyph>
    <rect x="1.5" y="3" width="13" height="10" rx="2" />
    <path d="M6 3V13M10.5 3V13" />
  </Glyph>
);

export const IconLabels = () => (
  <Glyph>
    <path d="M2 4.5H14M2 8H11M2 11.5H8" />
  </Glyph>
);

export const IconInfo = () => (
  <Glyph>
    <circle cx="8" cy="8" r="6.5" />
    <path d="M8 7.25V11.25" />
    <circle cx="8" cy="4.9" r="0.4" fill="currentColor" />
  </Glyph>
);

export const IconStar = () => (
  <Glyph>
    <path d="M8 1.75L9.9 5.7L14.2 6.25L11.05 9.2L11.85 13.5L8 11.4L4.15 13.5L4.95 9.2L1.8 6.25L6.1 5.7Z" />
  </Glyph>
);

export const IconLaptop = () => (
  <Glyph>
    <rect x="3" y="3" width="10" height="7.5" rx="1" />
    <path d="M1.5 12.5H14.5" />
  </Glyph>
);

export const IconBug = () => (
  <Glyph>
    <rect x="5" y="5" width="6" height="8.5" rx="3" />
    <path d="M6 5.2C6 3.8 6.9 3 8 3C9.1 3 10 3.8 10 5.2M8 7V13.5M5 8.5H2.5M11 8.5H13.5M5 11.5L3 13M11 11.5L13 13M5.3 6.3L3.2 4.8M10.7 6.3L12.8 4.8" />
  </Glyph>
);

export const IconCup = () => (
  <Glyph>
    {/* Shifted so cup + handle sit centered in the box. */}
    <g transform="translate(-0.5 0.25)">
      <path d="M3 6H11V9.5C11 11.4 9.4 13 7.5 13H6.5C4.6 13 3 11.4 3 9.5Z" />
      <path d="M11 7H12.25C13.2 7 14 7.8 14 8.75C14 9.7 13.2 10.5 12.25 10.5H10.8M5.5 2.5V4M8.5 2.5V4" />
    </g>
  </Glyph>
);

export const IconTrash = () => (
  <Glyph>
    <path d="M2.5 4.5H13.5M6 4.5V3H10V4.5M4 4.5L4.75 13.5H11.25L12 4.5" />
  </Glyph>
);

export const IconGlobe = () => (
  <Glyph>
    <circle cx="8" cy="8" r="6.5" />
    <path d="M1.5 8H14.5M8 1.5C9.8 3.3 10.6 5.6 10.6 8C10.6 10.4 9.8 12.7 8 14.5C6.2 12.7 5.4 10.4 5.4 8C5.4 5.6 6.2 3.3 8 1.5Z" />
  </Glyph>
);

export const IconShield = () => (
  <Glyph>
    <path d="M8 1.75L13 3.75V7.5C13 10.6 10.9 13.1 8 14.25C5.1 13.1 3 10.6 3 7.5V3.75Z" />
  </Glyph>
);

export const IconCode = () => (
  <Glyph>
    <path d="M5.5 4.5L2 8L5.5 11.5M10.5 4.5L14 8L10.5 11.5M9.25 3L6.75 13" />
  </Glyph>
);

/** AI Connections (the Mac's circle.grid.2x2). */
export const IconConnections = () => (
  <Glyph>
    <circle cx="4.75" cy="4.75" r="2.5" />
    <circle cx="11.25" cy="4.75" r="2.5" />
    <circle cx="4.75" cy="11.25" r="2.5" />
    <circle cx="11.25" cy="11.25" r="2.5" />
  </Glyph>
);

/* Where a service is read, on the AI Connections rows: the browser's own
   extensions icon (Chrome's Material "extension"; Safari's puzzlepiece.extension
   look) and a laptop for the Mac app. */
export const IconSourceBrowser = __SAFARI_BUILD__
  ? ({ size = 13 }: { size?: number }) => (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true" focusable="false">
        <path d="M4 8.5h4V7a2 2 0 1 1 4 0v1.5h4v4h1.5a2 2 0 1 1 0 4H16V20H4v-4h1.5a2 2 0 1 0 0-4H4z" />
      </svg>
    )
  : ({ size = 13 }: { size?: number }) => (
      <svg width={size} height={size} viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true" focusable="false">
        <path d="M352-120H200q-33 0-56.5-23.5T120-200v-152q48 0 84-30.5t36-77.5q0-47-36-77.5T120-568v-152q0-33 23.5-56.5T200-800h160q0-42 29-71t71-29q42 0 71 29t29 71h160q33 0 56.5 23.5T800-720v160q42 0 71 29t29 71q0 42-29 71t-71 29v160q0 33-23.5 56.5T720-120H568q0-50-31.5-85T460-240q-45 0-76.5 35T352-120Zm-152-80h85q24-66 77-93t98-27q45 0 98 27t77 93h85v-240h80q8 0 14-6t6-14q0-8-6-14t-14-6h-80v-240H480v-80q0-8-6-14t-14-6q-8 0-14 6t-6 14v80H200v88q54 20 87 67t33 105q0 57-33 104t-87 68v88Zm260-260Z" />
      </svg>
    );

export const IconSourceMac = ({ size = 13 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <path d="M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9m16 0H4m16 0 1.28 2.55a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45L4 16" />
  </svg>
);
