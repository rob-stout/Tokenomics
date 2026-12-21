/* Inline SVG icons for the popup.

   The footer icons (refresh, display mode, chevron, gear) mirror the SF
   Symbols in the Mac popover footer (arrow.clockwise, circle.circle /
   pin.fill, chevron.down, gearshape). Apple licenses SF Symbols for Apple
   platforms only and this popup also ships to Chrome and Edge, so these are
   our own drawings from circles, arcs and straight lines, sized against the
   Mac footer's layout rather than traced from Apple's outlines.

   Each footer icon's viewBox is a window onto the Mac's 28pt button, in
   points: drawn at its default size, one unit is one CSS pixel and the
   icon lands where the Mac symbol sits in a 28px button. */

interface IconProps {
  size?: number;
  class?: string;
}

/** Centre of the arrow's circle in IconRefresh's viewBox — the point the
    refresh spin turns around. Not the box centre: the arrowhead sits above
    the circle, so the circle is lower in the box. */
export const REFRESH_ARC_CENTER = { x: 13.86, y: 14.95 } as const;
const REFRESH_BOX = { x: 7, y: 7, size: 14 } as const;
/** REFRESH_ARC_CENTER as a CSS transform-origin for the icon at its default size. */
export const REFRESH_SPIN_ORIGIN = `${REFRESH_ARC_CENTER.x - REFRESH_BOX.x}px ${REFRESH_ARC_CENTER.y - REFRESH_BOX.y}px`;

export function IconRefresh({ size = REFRESH_BOX.size, class: className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox={`${REFRESH_BOX.x} ${REFRESH_BOX.y} ${REFRESH_BOX.size} ${REFRESH_BOX.size}`}
      fill="none"
      stroke="currentColor"
      stroke-width="0.95"
      stroke-linecap="round"
      stroke-linejoin="round"
      class={className}
      aria-hidden="true"
    >
      {/* Clockwise from three o'clock round to the top, then on into the
          arrowhead. One path, so where the strokes cross a translucent
          colour isn't painted twice. */}
      <path d="M18.6 14.95A4.74 4.74 0 1 1 14.84 10.32L16.15 10.4M13.68 7.95L16.15 10.4L13.68 12.85" />
    </svg>
  );
}

export function IconGear({ size = 14, class: className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="7 7 14 14"
      fill="none"
      stroke="currentColor"
      stroke-width="1"
      stroke-linejoin="round"
      class={className}
      aria-hidden="true"
    >
      {/* Eight flat-topped teeth, slightly narrower at the tip, joined by arcs. */}
      <path d="M12.29 9.32L12.64 7.89Q12.74 7.5 13.14 7.5L14.44 7.5Q14.84 7.5 14.94 7.89L15.29 9.32A4.71 4.71 0 0 1 15.89 9.56L17.15 8.8Q17.49 8.6 17.77 8.88L18.69 9.8Q18.97 10.08 18.77 10.42L18.01 11.68A4.71 4.71 0 0 1 18.25 12.28L19.68 12.63Q20.07 12.73 20.07 13.13L20.07 14.43Q20.07 14.83 19.68 14.93L18.25 15.28A4.71 4.71 0 0 1 18.01 15.88L18.77 17.14Q18.97 17.48 18.69 17.76L17.77 18.68Q17.49 18.96 17.15 18.76L15.89 18A4.71 4.71 0 0 1 15.29 18.24L14.94 19.67Q14.84 20.06 14.44 20.06L13.14 20.06Q12.74 20.06 12.64 19.67L12.29 18.24A4.71 4.71 0 0 1 11.69 18L10.43 18.76Q10.09 18.96 9.81 18.68L8.89 17.76Q8.61 17.48 8.81 17.14L9.57 15.88A4.71 4.71 0 0 1 9.33 15.28L7.9 14.93Q7.51 14.83 7.51 14.43L7.51 13.13Q7.51 12.73 7.9 12.63L9.33 12.28A4.71 4.71 0 0 1 9.57 11.68L8.81 10.42Q8.61 10.08 8.89 9.8L9.81 8.88Q10.09 8.6 10.43 8.8L11.69 9.56A4.71 4.71 0 0 1 12.29 9.32Z" />
      <circle cx="13.79" cy="13.78" r="1.92" />
    </svg>
  );
}

export function IconPinFill({ size = 10, class: className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="5 9 10 10"
      fill="currentColor"
      class={className}
      aria-hidden="true"
    >
      {/* Mirror-symmetric about x = 9.61: capped head, neck, domed skirt, needle. */}
      <path d="M7.55 9.5H11.67C12.35 9.5 12.45 10.1 12 10.5C11.6 10.9 11 11.2 10.8 11.35L10.92 13.1C12 13.5 12.7 14.2 12.7 15.05C12.7 15.45 12.55 15.7 12.25 15.7H10V17.6C10 18 9.8 18.5 9.61 18.5C9.42 18.5 9.22 18 9.22 17.6V15.7H6.97C6.67 15.7 6.52 15.45 6.52 15.05C6.52 14.2 7.22 13.5 8.3 13.1L8.42 11.35C8.22 11.2 7.62 10.9 7.22 10.5C6.77 10.1 6.87 9.5 7.55 9.5Z" />
    </svg>
  );
}

/** Outer ring about the size of the refresh arrow's circle and the gear, with
    their stroke weight, so the three footer icons read as one size. */
export function IconCircleCircle({ size = 14, class: className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="2.6 7 14 14"
      fill="none"
      stroke="currentColor"
      class={className}
      aria-hidden="true"
    >
      <circle cx="9.6" cy="14" r="4.9" stroke-width="0.95" />
      <circle cx="9.6" cy="14" r="2.35" stroke-width="0.9" />
    </svg>
  );
}

export function IconCheck({ size = 12, class: className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="3"
      stroke-linecap="round"
      stroke-linejoin="round"
      class={className}
      aria-hidden="true"
    >
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

export function IconChevronDown({ size = 6, class: className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="17 11 6 6"
      fill="none"
      stroke="currentColor"
      stroke-width="0.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      class={className}
      aria-hidden="true"
    >
      <path d="M17.45 12.9L19.63 15.1L21.81 12.9" />
    </svg>
  );
}
