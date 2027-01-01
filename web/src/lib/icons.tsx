// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/** Stroke icons, drawn on a 24-unit grid in the current text colour. */

const PATHS = {
  horizontal: 'M3 12h18',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  clipboard: 'M9 3h6v3H9zM9 4.5H5V21h14V4.5h-4',
  folder: 'M3 6h6l2 2h10v11H3z',
  layers: 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5M3 17l9 5 9-5',
  vprofile: 'M4 3v18M4 5h6M4 9h11M4 13h16M4 17h8M4 21h4',
  pricerange: 'M12 3v18M8 7l4-4 4 4M8 17l4 4 4-4M5 3h14M5 21h14',
  flag: 'M5 21V3M5 4h13l-3 4 3 4H5',
  pin: 'M12 22s-6-7-6-12a6 6 0 0 1 12 0c0 5-6 12-6 12zM12 10h.01',
  tack: 'M8 3h8l-1.5 7 3.5 4v1H6v-1l3.5-4zM12 15v6',
  /** The drawing tools: a pencil over the line it drew, a path of straight legs. */
  tools: 'M14.5 3l3 3L9 14.5H6v-3zM13 4.5l3 3M3 21l4.5-3 4 2 4.5-3.5 5 2.5',
  magnet: 'M5 4h4v8a3 3 0 0 0 6 0V4h4v8a7 7 0 0 1-14 0zM5 8h4M15 8h4',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  eraser: 'M9 20h11M4 15l9-9 6 6-8 8H9z',
  eye: 'M2 12s3.5-7.5 10-7.5 10 7.5 10 7.5-3.5 7.5-10 7.5S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  eyeOff: 'M3 3l18 18M10.6 6.1A10 10 0 0 1 12 6c6.5 0 10 6 10 6a17 17 0 0 1-3 3.6M6.5 7.6C3.8 9.2 2 12 2 12s3.5 6 10 6a9.7 9.7 0 0 0 4.5-1.1',
  lock: 'M6 11h12v10H6zM8 11V7a4 4 0 0 1 8 0v4M12 15v2',
  unlock: 'M6 11h12v10H6zM8 11V7a4 4 0 0 1 7.6-1.8M12 15v2',
  close: 'M6 6l12 12M18 6L6 18',
  menu: 'M3 6h18M3 12h18M3 18h18',
  plus: 'M12 5v14M5 12h14',
  section: 'M4 6h16M4 6v12M9 12h11M9 18h11',
  search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM20 20l-4.8-4.8',
  chevron: 'M6 9l6 6 6-6',
  filter: 'M4 5h16l-6 7.5V19l-4-2v-4.5z',
  maximize: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  minimize: 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5',
  splitRight: 'M4 5h16v14H4zM12 5v14',
  splitDown: 'M4 5h16v14H4zM4 12h16',
  dock: 'M12 4v10M8 10.5l4 4 4-4M5 19h14',
  undock: 'M12 14.5V4.5M8 8.5l4-4 4 4M5 19h14',
  calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4',
  layout: 'M4 5h16v14H4zM12 5v14M4 12h16',
  /** A gear of eight teeth around a hole (it was a sun of rays, and read as one). */
  settings: 'M9.9 4.9L10.2 2.2L13.8 2.2L14.1 4.9L15.5 5.5L17.7 3.8L20.2 6.3L18.5 8.5L19.1 9.9L21.8 10.2L21.8 13.8L19.1 14.1L18.5 15.5L20.2 17.7L17.7 20.2L15.5 18.5L14.1 19.1L13.8 21.8L10.2 21.8L9.9 19.1L8.5 18.5L6.3 20.2L3.8 17.7L5.5 15.5L4.9 14.1L2.2 13.8L2.2 10.2L4.9 9.9L5.5 8.5L3.8 6.3L6.3 3.8L8.5 5.5zM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  command: 'M4 7l5 5-5 5M11 17h9',
  keyboard: 'M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M18 10h.01M8 14h8',
  indicators: 'M3 17l5-6 4 3 8-9M3 21h18',
  replay: 'M11 6l-7 6 7 6zM20 6l-7 6 7 6z',
  flask: 'M9 3h6M10 3v6l-5.4 9.2A1.9 1.9 0 0 0 6.2 21h11.6a1.9 1.9 0 0 0 1.6-2.8L14 9V3M7.2 15h9.6',
  play: 'M7 5l12 7-12 7z',
  pause: 'M8 5v14M16 5v14',
  stepForward: 'M6 5l10 7-10 7zM18 5v14',
  realTime: 'M3 6l7 6-7 6zM11 6l7 6-7 6zM21 5v14',
  reset: 'M4 12a8 8 0 1 0 2.3-5.7M4 4v5h5',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  server: 'M4 4h16v6H4zM4 14h16v6H4zM7 7h4M7 17h4',
  /** A signal into a station and on from it. */
  relay: 'M1.5 12h5M3.8 9l3 3-3 3M12.5 8.2a3.8 3.8 0 1 0 0 7.6a3.8 3.8 0 1 0 0-7.6M17.5 12h5M19.8 9l3 3-3 3',
  up: 'M6 15l6-6 6 6',
  alarm: 'M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM12 9v4l2.5 2M3.5 6.5l3-3M20.5 6.5l-3-3',
  camera: 'M3 8h3.5L8 5.5h8L17.5 8H21v11H3zM12 16.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v6M12 7.5v.5',
  warn: 'M12 3.5l9.5 17h-19zM12 10v5M12 17.5v.5',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  pencil: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
  undo: 'M9 14L4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
  redo: 'M15 14l5-5-5-5M20 9H9.5a5.5 5.5 0 0 0 0 11H13',
  sort: 'M7 4v16M4 17l3 3 3-3M14 6h6M14 11h4M14 16h2',
  down: 'M6 9l6 6 6-6',
  gift: 'M4 11h16v9H4zM3 7h18v4H3zM12 7v13M12 7C11 4.5 8.5 3 7.2 4.3S8.5 7 12 7zM12 7c1-2.5 3.5-4 4.8-2.7S15.5 7 12 7z',
  external: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
  /** Frost Script's mark: an ice crystal. */
  ice: 'M12 2L12 22M3.3 7L20.7 17M3.3 17L20.7 7M12 6.4L10 4.2M12 6.4L14 4.2M7.2 9.2L4.2 9.8M7.2 9.2L6.2 6.3M7.2 14.8L6.2 17.7M7.2 14.8L4.2 14.2M12 17.6L14 19.8M12 17.6L10 19.8M16.8 14.8L19.8 14.2M16.8 14.8L17.8 17.7M16.8 9.2L17.8 6.3M16.8 9.2L19.8 9.8',
  star: 'M12 3.8l2.5 5.2 5.7.8-4.1 4 1 5.6-5.1-2.7-5.1 2.7 1-5.6-4.1-4 5.7-.8z',
  user: 'M20 21v-1.5a4.5 4.5 0 0 0-4.5-4.5h-7A4.5 4.5 0 0 0 4 19.5V21M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z',
  send: 'M21 3L10 14M21 3l-6.5 18-4.5-7-7-4.5z',
  chat: 'M21 12a8 8 0 0 1-11.5 7.2L4 21l1.8-5.2A8 8 0 1 1 21 12zM8.5 12h.01M12 12h.01M15.5 12h.01',
  smile: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8.5 14.5a4.5 4.5 0 0 0 7 0M9 9.5h.01M15 9.5h.01',
  droplet: 'M12 3l5.5 5.5a7.8 7.8 0 1 1-11 0z',
  /** The order book heatmap: a flame, an inner one in it. */
  flame: 'M12 22a7 7 0 0 0 7-7c0-4-3-6-4-10-2 2-2 4-2 6-2-1-3-3-3-5-2 3-3 6-3 9a7 7 0 0 0 7 7zm0 0a3 3 0 0 1-3-3c0-2 2-3 3-5 1 2 3 3 3 5a3 3 0 0 1-3 3z',
  /** The chart's types: candles, a line through the closes, as steps and shaded, candles by their volume, a footprint's rows, TPO's letters stacked by price. */
  candles: 'M7 3v3M7 18v3M5 6h4v12H5zM17 4v4M17 14v4M15 8h4v6h-4z',
  linechart: 'M3 17l5-6 4 3 9-9',
  stepline: 'M3 17h5v-6h5v3h4V5h4',
  areachart: 'M3 13l5-6 4 3 9-7v17H3z',
  volumecandles: 'M6 3v3M6 18v3M4.5 6h3v12h-3zM16 4v4M16 16v4M11 8h10v8H11z',
  /** A strip with a window on it. */
  minimap: 'M3 8h18v8H3zM9 5v14M15 5v14',
  footprint: 'M3 4h18v16H3zM12 4v16M3 9h18M3 14h18',
  tpo: 'M4 4h3M4 8h8M4 12h14M4 16h9M4 20h4',
  check: 'M5 12l4.5 4.5L19 7',
  /** GitHub's mark, drawn filled (`fill`, no stroke). */
} as const;

export type IconName = keyof typeof PATHS;

/** `d`: a path of its own in place of a named one (tool-icons.tsx). */
export function Icon(props: { name?: IconName; d?: string; size?: number; stroke?: number; fill?: boolean }) {
  return (
    <svg
      width={props.size ?? 14}
      height={props.size ?? 14}
      viewBox="0 0 24 24"
      fill={props.fill ? 'currentColor' : 'none'}
      stroke="currentColor"
      stroke-width={props.stroke ?? 1.8}
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d={props.d ?? PATHS[props.name!]} />
    </svg>
  );
}
