const MCP_WIDGET_THEME_CSS = `
  :root {
    color-scheme: light dark;
    font-family: var(--font-sans, system-ui, sans-serif);
    --canvas: var(--color-background-primary, Canvas);
    --surface: var(--color-background-secondary, color-mix(in srgb, CanvasText 4%, Canvas));
    --surface-raised: var(--color-background-tertiary, color-mix(in srgb, CanvasText 7%, Canvas));
    --text: var(--color-text-primary, CanvasText);
    --muted: var(--color-text-secondary, color-mix(in srgb, CanvasText 68%, transparent));
    --border: var(--color-border-primary, color-mix(in srgb, CanvasText 16%, transparent));
    --accent: rgb(112 72 73);
    --accent-text: var(--color-text-on-accent, Canvas);
    --danger: var(--color-text-danger, rgb(180 35 24));
    --success: var(--color-text-success, rgb(24 121 78));
    --warning-surface: var(--color-background-warning, color-mix(in srgb, rgb(230 182 92) 16%, var(--surface)));
  }
  html { color-scheme: light dark; background: transparent; }
  body { padding: 16px; color: var(--text); background: transparent; font-family: var(--font-sans, system-ui, sans-serif); }
  * { box-sizing: border-box; }
  main { max-width: 780px; }
  h2 { color: var(--text); font-size: 22px; line-height: 1.3; }
  h3 { color: var(--text); font-size: 17px; line-height: 1.4; }
  p, small, .item-fields label, .switch-copy small, .preview-item small, .summary span { color: var(--muted); }
  form { gap: 14px; }
  label { color: var(--text); font-size: 14px; line-height: 1.45; }
  input:not([type="checkbox"]), textarea, select {
    display: block; min-width: 0; width: 100%; height: auto !important;
    min-height: 48px !important; padding: 11px 12px !important;
    border: 1px solid var(--border); border-radius: 12px;
    background: var(--surface); color: var(--text); font: inherit; line-height: 1.4;
  }
  textarea { min-height: 72px !important; }
  input::placeholder, textarea::placeholder { color: var(--muted); opacity: 1; }
  input:focus-visible, textarea:focus-visible, select:focus-visible { border-color: var(--accent); outline: 2px solid var(--accent); outline-offset: 1px; }
  input:disabled { background: var(--surface-raised); color: var(--muted); opacity: 1; }
  input[type="checkbox"] { width: 22px; min-width: 22px; height: 22px; min-height: 22px; padding: 0; accent-color: var(--accent); }
  .section, #preview, .card { border-color: var(--border); border-radius: 16px; background: var(--surface); }
  .item-row, .preview-item, .item { border-color: var(--border); border-radius: 14px; background: var(--surface-raised); }
  .item-row[data-is-gift="true"] { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 12%, var(--surface)); }
  .summary { border-color: var(--border); background: var(--surface-raised); }
  .summary .grand-total, .summary strong, .gift-badge { color: var(--accent); }
  .gift-badge { background: color-mix(in srgb, var(--accent) 14%, var(--surface)); }
  button { min-height: 46px !important; padding: 11px 16px !important; border-radius: 12px; background: var(--accent); color: var(--accent-text); font: inherit; font-weight: 700; }
  button.secondary, button.add { border: 1px solid var(--border); background: var(--surface-raised); color: var(--text); }
  button.ghost { min-height: 44px; color: var(--danger); }
  button.danger { background: var(--danger); color: var(--color-text-on-danger, Canvas); }
  button:disabled { opacity: .6; }
  .actions { justify-content: stretch; }
  .actions button { flex: 1 1 160px; }
  #message { color: var(--danger); }
  .hint, .notice { border: 1px solid var(--border); background: var(--warning-surface); color: var(--text); font-size: 13px; }
  .delta-up { color: var(--danger); } .delta-down { color: var(--success); }
  @media (max-width: 600px) {
    body { padding: 14px; }
    main { width: 100%; }
    .section, #preview { padding: 14px; }
    .item-row { padding: 14px; }
    .actions { display: grid; grid-template-columns: 1fr; }
    .actions button { width: 100%; }
  }
`;

module.exports = { MCP_WIDGET_THEME_CSS };
