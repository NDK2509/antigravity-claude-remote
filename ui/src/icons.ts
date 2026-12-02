const SVG_ATTRS =
  'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';

function svg(body: string, size = 15, extraClass = ""): string {
  const cls = extraClass ? ` class="${extraClass}"` : "";
  return `<svg width="${size}" height="${size}" ${SVG_ATTRS}${cls}>${body}</svg>`;
}

export const ICON_BRIDGE = svg(
  `<circle cx="7" cy="12" r="3"/><circle cx="17" cy="12" r="3"/><path d="M9.8 10.6a4.8 4.8 0 0 1 4.4 0"/><path d="M14.2 13.4a4.8 4.8 0 0 1-4.4 0"/>`,
  16,
);

export const ICON_SIDEBAR = svg(
  `<rect x="3" y="4" width="18" height="16" rx="2"/><line x1="9" y1="4" x2="9" y2="20"/>`,
  15,
);

export const ICON_SEARCH = svg(
  `<circle cx="11" cy="11" r="7"/><line x1="16.5" y1="16.5" x2="20" y2="20"/>`,
  14,
);

export const ICON_REFRESH = svg(
  `<path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/>`,
  14,
);

export const ICON_PLUS = svg(
  `<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>`,
  14,
);

export const ICON_STOP = `<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2.5"/></svg>`;

export const ICON_SEND = svg(
  `<line x1="12" y1="19" x2="12" y2="5"/><polyline points="6 11 12 5 18 11"/>`,
  15,
);

export const ICON_COPY = svg(
  `<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>`,
  13,
);

export const ICON_CHECK = svg(`<polyline points="20 6 9 17 4 12"/>`, 13);

export const ICON_FOLDER = svg(
  `<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>`,
  13,
);

export const ICON_SPARKLES = svg(
  `<path d="M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6Z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8Z"/>`,
  14,
);

export const ICON_ARROW_DOWN = svg(
  `<line x1="12" y1="5" x2="12" y2="19"/><polyline points="6 13 12 19 18 13"/>`,
  14,
);

export const ICON_CLOSE = svg(
  `<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>`,
  14,
);

export const ICON_CHEVRON = svg(`<polyline points="9 6 15 12 9 18"/>`, 13);

export const ICON_CHEVRON_DOWN = svg(`<polyline points="6 9 12 15 18 9"/>`, 12);

export const ICON_MODE_ACCEPT_EDITS = svg(
  `<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>`,
  14,
);

export const ICON_MODE_PLAN = svg(
  `<circle cx="12" cy="12" r="9"/><polygon points="16.2 7.8 14.1 14.1 7.8 16.2 9.9 9.9 16.2 7.8"/>`,
  14,
);

export const ICON_MODE_DEFAULT = svg(
  `<path d="M12 3l7 3v5c0 4.5-3 8.4-7 10-4-1.6-7-5.5-7-10V6l7-3Z"/>`,
  14,
);

export const ICON_MODE_BYPASS = svg(
  `<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>`,
  14,
);

export const ICON_MODEL = svg(
  `<rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9.5" y="9.5" width="5" height="5" rx="0.8"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>`,
  14,
);

export const ICON_MODEL_OPUS = svg(
  `<polygon points="12 2 20 9 12 22 4 9 12 2"/>`,
  14,
);

export const ICON_MODEL_SONNET = svg(
  `<path d="M4 12h3l2-6 4 12 2-6h5"/>`,
  14,
);

export const ICON_MODEL_HAIKU = svg(
  `<path d="M17.7 7.7A7.5 7.5 0 0 0 6 14v5h5a7.5 7.5 0 0 0 6.7-11.3Z"/><path d="M6 19 14 11"/>`,
  14,
);

export const ICON_TERMINAL = svg(
  `<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>`,
  13,
);

export const ICON_ALERT = svg(
  `<circle cx="12" cy="12" r="9"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>`,
  14,
);
