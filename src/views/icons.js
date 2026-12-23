const ICONS = {
  "home": '<path d="M3.5 10.6 12 3.7l8.5 6.9"/><path d="M5.4 9.6v9.7a1 1 0 0 0 1 1h3.9v-5.6h3.4v5.6h3.9a1 1 0 0 0 1-1V9.6"/>',
  "sliders": '<path d="M4 6.5h8.5M17 6.5h3M4 12h3M11.5 12h8.5M4 17.5h7M15.5 17.5h4.5"/><circle cx="14.8" cy="6.5" r="2.1"/><circle cx="9.3" cy="12" r="2.1"/><circle cx="13.3" cy="17.5" r="2.1"/>',
  "bot": '<rect x="4" y="8" width="16" height="12" rx="4.2"/><path d="M12 8V5.2"/><path d="M9.6 5h4.8"/><path d="M9 13.4v1.8M15 13.4v1.8"/><path d="M9.8 17.2h4.4"/>',
  "cloud": '<path d="M7 18.2a4.4 4.4 0 0 1-.55-8.77 6 6 0 0 1 11.4 1.24A4.15 4.15 0 0 1 17.25 18.2H7z"/>',
  "blocks": '<rect x="14" y="3" width="7" height="7" rx="1.8"/><path d="M10 21V8.4a1 1 0 0 0-1-1H4.6a1 1 0 0 0-1 1V20a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-5.1a1 1 0 0 0-1-1H3.6"/>',
  "download": '<path d="M12 3.5v11.4"/><path d="m7.6 10.7 4.4 4.4 4.4-4.4"/><path d="M4.5 19.5h15"/>',
  "check-circle": '<circle cx="12" cy="12" r="8.8"/><path d="m8.2 12.2 2.5 2.5 5.2-5.2"/>',
  "x-circle": '<circle cx="12" cy="12" r="8.8"/><path d="m9.3 9.3 5.4 5.4M14.7 9.3l-5.4 5.4"/>',
  "package": '<path d="M12 3.2 4.3 7.4v9.2L12 20.8l7.7-4.2V7.4z"/><path d="m4.5 7.5 7.5 4.1 7.5-4.1"/><path d="M12 11.6v9.2"/><path d="m8.1 5.4 7.8 4.1"/>',
  "clipboard-list": '<rect x="5" y="4.6" width="14" height="16.4" rx="2.6"/><path d="M9 4.6V3.5a.9.9 0 0 1 .9-.9h4.2a.9.9 0 0 1 .9.9v1.1"/><path d="M9 10.3h6M9 14h6M9 17.7h3.6"/>',
  "alert-triangle": '<path d="M10.5 4.2 3 17.2a1.8 1.8 0 0 0 1.55 2.7h14.9a1.8 1.8 0 0 0 1.55-2.7L13.5 4.2a1.73 1.73 0 0 0-3 0z"/><path d="M12 9.2v4.3"/><path d="M12 16.6h.01"/>',
  "rocket": '<path d="M12.2 3.3c3 1.9 4.8 4.8 4.8 8.2 0 2.3-1.1 4.4-2.8 5.8l-2 1.5-2-1.5a9.4 9.4 0 0 1-2.8-5.8c0-3.4 1.8-6.3 4.8-8.2z"/><circle cx="12.2" cy="9.7" r="1.7"/><path d="M8.2 14.4 5 16.3l1.5 2.5 2.8-.7"/><path d="m16.2 14.4 3.2 1.9-1.5 2.5-2.8-.7"/><path d="M10 18.2c.3 1.3 1 2.4 2.2 3.2 1.2-.8 1.9-1.9 2.2-3.2"/>',
  "loader": '<path d="M20.5 12a8.5 8.5 0 1 0-2.6 6.1"/><path d="M20.5 12v-4.2M20.5 12h-4.2"/>',
  "wrench": '<path d="M14.7 6.5a4.4 4.4 0 0 0-5.9 5.6l-5 5a1.9 1.9 0 0 0 2.7 2.7l5-5a4.4 4.4 0 0 0 5.6-5.9l-2.8 2.8-2.4-2.4z"/>',
  "plus": '<path d="M12 5v14M5 12h14"/>',
  "x": '<path d="m6.4 6.4 11.2 11.2M17.6 6.4 6.4 17.6"/>',
  "check": '<path d="m4.8 12.4 4.6 4.6L19.2 7.2"/>',
  "chevron-down": '<path d="m6.4 9.2 5.6 5.6 5.6-5.6"/>',
  "chevron-right": '<path d="m9.2 6.4 5.6 5.6-5.6 5.6"/>',
  "arrow-down": '<path d="M12 4.5v15M6.5 14l5.5 5.5 5.5-5.5"/>',
  "arrow-left": '<path d="M19.5 12h-15M11 5.5 4.5 12l6.5 6.5"/>',
  "arrow-down-left": '<path d="M17 7 7 17M7 9v8h8"/>',
  "arrow-up-right": '<path d="M7 17 17 7M9 7h8v8"/>',
  "rotate-ccw": '<path d="M3.8 4.6v5h5"/><path d="M4.6 9.6a8 8 0 1 1-.2 4.7"/>',
  "diamond": '<path d="M10.4 3.9a2.3 2.3 0 0 1 3.2 0l6.5 6.5a2.3 2.3 0 0 1 0 3.2l-6.5 6.5a2.3 2.3 0 0 1-3.2 0l-6.5-6.5a2.3 2.3 0 0 1 0-3.2z"/>',
  "split": '<path d="M4 6.5h4.7c2.2 0 3.5 1.2 4.5 3l1.4 2.5c1 1.8 2.4 3 4.7 3h.7"/><path d="M4 17.5h4.7c1.6 0 2.7-.6 3.5-1.6M13.5 9.4c.8-1.7 2-2.9 4.3-2.9h2.2"/><path d="m17.4 3.9 2.6 2.6-2.6 2.6M17.4 12.4l2.6 2.6-2.6 2.6"/>',
  "trending-up": '<path d="m4 16 5.2-5.2 3.6 3.6L20 7.2"/><path d="M15.2 7.2H20v4.8"/>',
  "edit": '<path d="M4 20l.7-4.3L16 4.4a2.1 2.1 0 0 1 3 3L7.7 18.8z"/><path d="m13.8 6.6 3.1 3.1"/><path d="M4 20h6"/>',
  "folder": '<path d="M3.6 6.8a2 2 0 0 1 2-2h4.1l2 2.4h6.7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5.6a2 2 0 0 1-2-2z"/>',
  "trash": '<path d="M4.5 7h15"/><path d="M9.5 7V4.8a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1V7"/><path d="m6.5 7 .8 11.2a1.8 1.8 0 0 0 1.8 1.7h5.8a1.8 1.8 0 0 0 1.8-1.7L17.5 7"/><path d="M10 11v5M14 11v5"/>',
  "list": '<path d="M8.5 6.3h11M8.5 12h11M8.5 17.7h11"/><path d="M4.3 6.3h.01M4.3 12h.01M4.3 17.7h.01"/>',
  "check-square": '<rect x="3.8" y="3.8" width="16.4" height="16.4" rx="4"/><path d="m8.2 12.3 2.6 2.6 5.2-5.4"/>',
  "zap": '<path d="M13.2 2.8 4.6 13.3h6.4l-.9 7.9 8.7-10.5h-6.4z"/>',
  "layers": '<path d="m12 3.2 8.8 4.5L12 12.2 3.2 7.7z"/><path d="m3.8 12.1 8.2 4.2 8.2-4.2"/><path d="m3.8 16.4 8.2 4.2 8.2-4.2"/>',
  "message-circle": '<path d="M20.6 11.6a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3.4 21l1.8-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.4 8.4 0 0 1 7.3 8.1z"/>',
  "paperclip": '<path d="m20.8 11.3-8.8 8.8a5.6 5.6 0 0 1-7.9-7.9l8.8-8.8a3.8 3.8 0 0 1 5.4 5.4l-8.8 8.8a1.9 1.9 0 0 1-2.7-2.7l8.1-8.1"/>',
  "square": '<rect x="6" y="6" width="12" height="12" rx="2.4"/>',
  "arrow-up": '<path d="M12 19.5V4.5M6.5 10 12 4.5 17.5 10"/>',
  "minimize": '<path d="M4.2 14h5.6v5.6M19.8 10h-5.6V4.4"/><path d="m14.2 9.8 5.6-5.6M9.8 14.2 4.2 19.8"/>',
  "sparkles": '<path d="M12 3.2 13.9 8.3 19 10.2l-5.1 1.9L12 17.2l-1.9-5.1L5 10.2l5.1-1.9z"/><path d="m19 14.8.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/>',
  "file-text": '<path d="M14 2.8H6.8a2.3 2.3 0 0 0-2.3 2.3v13.8a2.3 2.3 0 0 0 2.3 2.3h10.4a2.3 2.3 0 0 0 2.3-2.3V8.1z"/><path d="M14 2.8v5.3h5.5"/><path d="M8.4 12.8h7.2M8.4 16.3h5.2"/>',
  "circle": '<circle cx="12" cy="12" r="7.6"/>',
  "circle-dot": '<circle cx="12" cy="12" r="7.8"/><circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/>',
  "refresh": '<path d="M19.5 7.4v4.8h-4.8"/><path d="M4.5 16.6v-4.8h4.8"/><path d="M6.4 8.6a7 7 0 0 1 12.4-1.2l.7 4.8"/><path d="M17.6 15.4a7 7 0 0 1-12.4 1.2l-.7-4.8"/>',
  "search": '<circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 4.2 4.2"/>',
  "upload": '<path d="M12 16V4.8"/><path d="m7.6 9.2 4.4-4.4 4.4 4.4"/><path d="M4.5 19.5h15"/>'
};

export const ICON_NAMES = Object.keys(ICONS);

export function icon(name, size = 16) {
  var body = ICONS[name];
  if (!body) body = '<circle cx="12" cy="12" r="8"/>';
  return '<svg class="adm-icon adm-icon-' + name + '" viewBox="0 0 24 24" width="' + size + '" height="' + size +
    '" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + body + "</svg>";
}