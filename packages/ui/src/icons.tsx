import React from "react";

/* Minimal stroke icon set (14px viewBox 24). Stroke = currentColor. */
const paths = {
  play: "M8 5.5v13l11-6.5-11-6.5z",
  pause: "M7 5h4v14H7zM13 5h4v14h-4z",
  skipBack: "M6 5h2.5v14H6zM19 5.5v13L9.5 12 19 5.5z",
  skipFwd: "M15.5 5H18v14h-2.5zM5 5.5v13L14.5 12 5 5.5z",
  select: "M5 3l14 8-6 2.2L9.5 20 5 3z",
  blade: "M9 4 20 15M20 9 9 20M5 5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zm0 9a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z",
  scene: "M4 5h16v10H4zM7 18h10",
  intro: "M12 3v4M12 17v4M3 12h4M17 12h4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z",
  title: "M4 6h16M9 6v12M15 6v12M7 18h4M13 18h4",
  promo: "M3 6h13v12H3zM16 10l5-2.5v9L16 14z",
  link: "M9 12h6M8 7H6a4 4 0 0 0 0 8h2M16 7h2a4 4 0 0 1 0 8h-2",
  marker: "M6 4v16M6 5h12l-3 4 3 4H6",
  gear: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zm7 3 .8-2-2.2-1.3-.6-1.9-2.5.3-1.5-1.6-1.5 1.6-2.5-.3-.6 1.9L6.2 10 7 12l-.8 2 2.2 1.3.6 1.9 2.5-.3 1.5 1.6 1.5-1.6 2.5.3.6-1.9L18.8 14l-.8-2z",
  export: "M12 3v12M7 10l5 5 5-5M4 20h16",
  log: "M6 4h12v16H6zM9 8h6M9 12h6M9 16h4",
  import: "M12 15V3M7 10l5-5 5 5M4 20h16",
  wave: "M4 12h2l2-5 3 10 3-8 2 3h4",
  mute: "M4 10v4h4l5 4V6l-5 4H4zM16 9l5 6M21 9l-5 6",
  vol: "M4 10v4h4l5 4V6l-5 4H4zM16.5 9a4.5 4.5 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11",
  check: "M5 13l4 4L19 7",
  cross: "M6 6l12 12M18 6L6 18",
  warn: "M12 4l9 16H3l9-16zM12 10v4M12 17.5v.5",
  camera: "M4 8h4l2-2h4l2 2h4v10H4zM12 10a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  undo: "M8 6 4 10l4 4M4 10h11a5 5 0 0 1 0 10h-3",
} as const;

export type IconName = keyof typeof paths;

export function Icon({ name, size = 14 }: { name: IconName; size?: number }): React.ReactElement {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
