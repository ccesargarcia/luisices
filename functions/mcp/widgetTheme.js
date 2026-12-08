const MCP_WIDGET_THEME_CSS = `
  :root {
    color-scheme: dark;
    font-family: Manrope, system-ui, sans-serif;
    --canvas: rgb(22 18 20);
    --surface: rgb(36 28 32);
    --surface-raised: rgb(45 39 42);
    --text: rgb(245 239 241);
    --muted: rgb(207 190 197);
    --border: rgb(112 91 98);
    --accent: rgb(237 186 187);
    --accent-text: rgb(34 24 27);
    --danger: rgb(255 180 171);
    --success: rgb(110 226 176);
  }
  html, body { background: var(--canvas); color: var(--text); font-family: Manrope, system-ui, sans-serif; }
  body { padding: 16px; }
  main { max-width: 780px; }
  h2 { color: var(--text); font-size: 22px; line-height: 1.3; }
  h3 { color: var(--text); font-size: 17px; line-height: 1.4; }
  p, small, .item-fields label, .switch-copy small, .preview-item small, .summary span { color: var(--muted); }
  form { gap: 14px; }
  label { color: var(--text); font-size: 14px; line-height: 1.45; }
  input, textarea, select {
    min-width: 0; min-height: 46px; padding: 11px 12px;
    border: 1px solid var(--border); border-radius: 12px;
    background: rgb(27 22 25); color: var(--text); font: inherit;
  }
  input::placeholder, textarea::placeholder { color: rgb(181 163 171); opacity: 1; }
  input:focus, textarea:focus, select:focus { border-color: var(--accent); outline: 2px solid var(--accent); outline-offset: 1px; box-shadow: 0 0 0 3px rgb(237 186 187 / 20%); }
  input:disabled { background: var(--surface-raised); color: var(--muted); opacity: 1; }
  input[type="checkbox"] { width: 22px; min-width: 22px; height: 22px; min-height: 22px; padding: 0; accent-color: var(--accent); }
  .section, #preview { border-color: var(--border); border-radius: 16px; background: var(--surface); }
  .item-row, .preview-item { border-color: var(--border); border-radius: 14px; background: var(--surface-raised); }
  .item-row[data-is-gift="true"] { border-color: var(--accent); background: rgb(74 49 54); }
  .summary { border-color: var(--border); }
  .summary .grand-total, .gift-badge { color: var(--accent); }
  .gift-badge { background: rgb(97 61 62); }
  button { min-height: 46px; padding: 11px 16px; border-radius: 12px; background: var(--accent); color: var(--accent-text); font: inherit; font-weight: 700; }
  button.secondary, button.add { border: 1px solid var(--border); background: var(--surface-raised); color: var(--text); }
  button.ghost { min-height: 44px; color: var(--danger); }
  button.danger { background: rgb(145 42 48); color: rgb(255 245 245); }
  button:disabled { opacity: .6; }
  .actions { justify-content: stretch; }
  .actions button { flex: 1 1 160px; }
  #message { color: var(--danger); }
  .hint { border: 1px solid rgb(145 105 48); background: rgb(66 48 25); color: rgb(255 232 188); font-size: 13px; }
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
