const STYLE_ID = 'night-train-metro-ui';

/** Injected once so the UI can be mounted by an otherwise style-free canvas host. */
export function ensureMetroStyles(doc: Document): void {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .nt-root {
      --nt-bg: #000;
      --nt-panel: rgba(11, 11, 11, .92);
      --nt-line: #9f9f9f;
      --nt-muted: #747474;
      --nt-text: #f4f4f4;
      --nt-yellow: #ffe600;
      --nt-red: #d20e12;
      --nt-blue: #1a4dff;
      box-sizing: border-box;
      color: var(--nt-text);
      font-family: "Segoe UI", "Noto Sans", Arial, sans-serif;
      font-weight: 300;
      inset: 0;
      letter-spacing: .02em;
      pointer-events: none;
      position: fixed;
      z-index: 10;
    }
    .nt-root *, .nt-root *::before, .nt-root *::after { box-sizing: border-box; }
    .nt-root button, .nt-root input { font: inherit; }
    .nt-root button { -webkit-tap-highlight-color: transparent; }
    .nt-root button:focus-visible { outline: 3px solid var(--nt-yellow); outline-offset: 3px; }
    .nt-screen, .nt-hud, .nt-controls { pointer-events: auto; }
    .nt-screen {
      align-items: stretch;
      background: var(--nt-bg);
      display: flex;
      flex-direction: column;
      min-height: 100%;
      overflow: auto;
      overscroll-behavior: contain;
      padding: calc(20px + env(safe-area-inset-top)) max(20px, env(safe-area-inset-right)) calc(24px + env(safe-area-inset-bottom)) max(20px, env(safe-area-inset-left));
    }
    .nt-screen--overlay {
      background: linear-gradient(135deg, rgba(0,0,0,.96), rgba(0,0,0,.84));
      backdrop-filter: blur(5px);
    }
    .nt-header {
      align-items: flex-start;
      display: flex;
      justify-content: space-between;
      margin: 0 auto 24px;
      max-width: 980px;
      width: 100%;
    }
    .nt-kicker {
      color: var(--nt-yellow);
      font-size: 12px;
      font-weight: 600;
      letter-spacing: .17em;
      margin: 0 0 2px;
      text-transform: uppercase;
    }
    .nt-title {
      font-size: clamp(39px, 8vw, 76px);
      font-weight: 200;
      letter-spacing: -.055em;
      line-height: .96;
      margin: 0;
      text-transform: lowercase;
    }
    .nt-title--small { font-size: clamp(35px, 6vw, 58px); }
    .nt-subtitle { color: #c5c5c5; font-size: 15px; margin: 12px 0 0; }
    .nt-icon-button, .nt-button, .nt-menu-button, .nt-hud-button, .nt-switch-button, .nt-brake-button {
      background: transparent;
      border: 1px solid var(--nt-line);
      color: var(--nt-text);
      cursor: pointer;
      min-height: 44px;
      touch-action: manipulation;
    }
    .nt-icon-button {
      align-items: center;
      display: inline-flex;
      font-size: 18px;
      justify-content: center;
      min-width: 44px;
    }
    .nt-icon-button:hover, .nt-button:hover, .nt-menu-button:hover, .nt-hud-button:hover { background: rgba(255,255,255,.12); }
    .nt-menu { margin: auto 0; }
    .nt-menu-grid {
      display: grid;
      gap: 8px;
      grid-template-columns: repeat(2, minmax(150px, 255px));
      max-width: 526px;
    }
    .nt-menu-button {
      align-items: flex-end;
      background: #1d1d1d;
      border: 0;
      display: flex;
      font-size: 24px;
      justify-content: flex-start;
      min-height: 116px;
      padding: 16px;
      text-align: left;
    }
    .nt-menu-button--yellow { background: var(--nt-yellow); color: #000; }
    .nt-menu-button--red { background: var(--nt-red); }
    .nt-menu-button--wide { grid-column: span 2; min-height: 72px; }
    .nt-menu-footer {
      align-items: center;
      color: var(--nt-muted);
      display: flex;
      flex-wrap: wrap;
      gap: 8px 18px;
      margin-top: 25px;
    }
    .nt-text-button {
      background: none;
      border: 0;
      color: inherit;
      cursor: pointer;
      font-size: 14px;
      padding: 8px 0;
      text-align: left;
      text-decoration: underline;
      touch-action: manipulation;
    }
    .nt-text-button:hover { color: var(--nt-yellow); }
    .nt-content { margin: 0 auto auto; max-width: 980px; width: 100%; }
    .nt-level-grid, .nt-train-grid, .nt-help-grid { display: grid; gap: 10px; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); }
    .nt-level-card, .nt-train-card, .nt-help-card, .nt-stat-card, .nt-panel {
      background: #161616;
      border-left: 5px solid var(--nt-line);
      min-height: 124px;
      padding: 16px;
    }
    .nt-level-card { border: 0; color: inherit; cursor: pointer; text-align: left; touch-action: manipulation; }
    .nt-level-card:not(:disabled):hover { background: #282828; }
    .nt-level-card--selected { box-shadow: inset 0 -5px var(--nt-yellow); }
    .nt-level-card:disabled { color: #777; cursor: not-allowed; }
    .nt-card-title { display: block; font-size: 21px; font-weight: 300; line-height: 1.1; }
    .nt-card-detail { color: #bcbcbc; display: block; font-size: 14px; margin-top: 10px; }
    .nt-card-detail--accent { color: var(--nt-yellow); }
    .nt-action-row { align-items: center; display: flex; flex-wrap: wrap; gap: 10px; margin-top: 22px; }
    .nt-button { background: #2a2a2a; border: 0; font-size: 17px; min-height: 52px; padding: 12px 18px; }
    .nt-button--accent { background: var(--nt-yellow); color: #000; }
    .nt-button--danger { background: var(--nt-red); }
    .nt-button:disabled { background: #242424; color: #777; cursor: not-allowed; }
    .nt-toggle-row, .nt-select-row {
      align-items: center;
      border-bottom: 1px solid #373737;
      display: flex;
      gap: 18px;
      justify-content: space-between;
      max-width: 560px;
      min-height: 68px;
    }
    .nt-toggle-label { font-size: 18px; }
    .nt-toggle {
      background: #333;
      border: 0;
      color: #fff;
      cursor: pointer;
      font-size: 13px;
      min-width: 74px;
      padding: 10px;
      text-transform: uppercase;
    }
    .nt-toggle--on { background: var(--nt-yellow); color: #000; }
    .nt-region-list { display: flex; flex-wrap: wrap; gap: 8px; margin: 17px 0; }
    .nt-region-button { background: #202020; border: 1px solid #555; color: #fff; cursor: pointer; min-height: 45px; min-width: 68px; padding: 7px 12px; }
    .nt-region-button--selected { border-color: var(--nt-yellow); color: var(--nt-yellow); }
    .nt-train-card { border-left-color: #8b8b8b; display: flex; flex-direction: column; gap: 8px; min-height: 185px; }
    .nt-train-card--selected { border-left-color: var(--nt-yellow); }
    .nt-train-name { font-size: 24px; line-height: 1.08; }
    .nt-train-price { color: var(--nt-yellow); font-size: 17px; }
    .nt-train-meta { color: #bbb; font-size: 13px; }
    .nt-train-card .nt-button { margin-top: auto; }
    .nt-hud {
      align-items: flex-start;
      display: grid;
      gap: 10px;
      grid-template-columns: minmax(130px, 1fr) minmax(160px, 1fr) auto;
      left: max(10px, env(safe-area-inset-left));
      pointer-events: none;
      position: absolute;
      right: max(10px, env(safe-area-inset-right));
      top: max(10px, env(safe-area-inset-top));
    }
    .nt-hud-block {
      background: rgba(0,0,0,.72);
      border-top: 2px solid #888;
      min-height: 61px;
      padding: 7px 10px;
    }
    .nt-hud-value { display: block; font-size: 26px; font-variant-numeric: tabular-nums; line-height: 1; }
    .nt-hud-label { color: #aaa; display: block; font-size: 11px; margin-top: 5px; text-transform: uppercase; }
    .nt-hud-warning { border-top-color: var(--nt-red); color: #ffae00; }
    .nt-hud-actions { display: flex; flex-wrap: wrap; gap: 4px; justify-content: flex-end; pointer-events: auto; }
    .nt-hud-button { align-items: center; background: rgba(0,0,0,.72); display: inline-flex; font-size: 11px; justify-content: center; min-height: 61px; min-width: 53px; padding: 6px; text-transform: uppercase; }
    .nt-controls { bottom: max(14px, env(safe-area-inset-bottom)); left: max(14px, env(safe-area-inset-left)); position: absolute; right: max(14px, env(safe-area-inset-right)); top: 96px; }
    .nt-switch-button {
      align-items: center;
      background: rgba(0,0,0,.85);
      border: 5px solid var(--nt-red);
      border-radius: 50%;
      bottom: 0;
      display: flex;
      flex-direction: column;
      font-size: 13px;
      height: 104px;
      justify-content: center;
      left: 0;
      padding: 8px;
      position: absolute;
      width: 104px;
    }
    .nt-switch-button::before { background: #fff; border-radius: 50%; content: ""; height: 14px; margin-bottom: 7px; width: 14px; }
    .nt-switch-button:hover { background: rgba(210,14,18,.3); }
    .nt-drive-stack { align-items: flex-end; bottom: 0; display: flex; flex-direction: column; gap: 8px; position: absolute; right: 0; }
    .nt-brake-button { background: var(--nt-red); border: 0; font-size: 14px; font-weight: 600; height: 47px; min-width: 102px; text-transform: uppercase; }
    .nt-brake-button:active { background: #ff3a3a; }
    .nt-throttle-wrap { align-items: center; display: flex; gap: 8px; }
    .nt-throttle-labels { color: #ddd; display: flex; flex-direction: column; font-size: 10px; height: 188px; justify-content: space-between; text-align: right; text-transform: uppercase; }
    .nt-throttle {
      background: rgba(0,0,0,.85);
      border: 1px solid #999;
      cursor: ns-resize;
      height: 188px;
      position: relative;
      touch-action: none;
      width: 43px;
    }
    .nt-throttle::before { background: #777; content: ""; height: 1px; left: 0; position: absolute; right: 0; top: 71.4%; }
    .nt-throttle-fill { background: linear-gradient(to top, #505050 0%, #f1f1f1 55%, var(--nt-yellow) 100%); bottom: 0; left: 0; opacity: .68; position: absolute; right: 0; }
    .nt-throttle-knob { background: #fff; border: 3px solid #333; border-radius: 50%; height: 29px; left: 5px; position: absolute; transform: translateY(-50%); width: 29px; }
    .nt-overlay-content { margin: auto; max-width: 850px; width: 100%; }
    .nt-stat-grid { display: grid; gap: 9px; grid-template-columns: repeat(3, minmax(140px, 1fr)); }
    .nt-stat-card { border-left-color: var(--nt-yellow); min-height: 108px; }
    .nt-stat-value { display: block; font-size: 28px; font-variant-numeric: tabular-nums; margin-top: 11px; }
    .nt-stat-label { color: #bbb; font-size: 13px; }
    .nt-help-card { border-left-color: var(--nt-yellow); min-height: 158px; }
    .nt-help-number { color: var(--nt-yellow); font-size: 13px; font-weight: 600; }
    .nt-help-title { display: block; font-size: 21px; margin: 10px 0 7px; }
    .nt-help-copy { color: #ccc; font-size: 14px; line-height: 1.45; margin: 0; }
    .nt-keyboard-help { color: #bbb; font-size: 13px; line-height: 1.5; margin: 24px 0 0; }
    .nt-score-list { border-top: 1px solid #555; max-width: 660px; }
    .nt-score-row { align-items: center; border-bottom: 1px solid #333; display: grid; gap: 10px; grid-template-columns: 38px 1fr auto; min-height: 48px; }
    .nt-score-rank { color: var(--nt-yellow); font-size: 18px; }
    .nt-score-meta { color: #bbb; font-size: 13px; }
    .nt-empty { color: #aaa; margin: 28px 0; }
    @media (max-width: 650px) {
      .nt-screen { padding: calc(16px + env(safe-area-inset-top)) 16px calc(18px + env(safe-area-inset-bottom)); }
      .nt-menu-grid { grid-template-columns: 1fr 1fr; }
      .nt-menu-button { font-size: 20px; min-height: 96px; }
      .nt-level-grid, .nt-train-grid, .nt-help-grid { grid-template-columns: 1fr; }
      .nt-hud { grid-template-columns: 1fr 1fr auto; gap: 5px; }
      .nt-hud-block { min-height: 52px; padding: 6px; }
      .nt-hud-value { font-size: 19px; }
      .nt-hud-label { font-size: 9px; }
      .nt-hud-actions { display: grid; gap: 3px; grid-template-columns: repeat(2, 38px); }
      .nt-hud-button { font-size: 0; min-height: 25px; min-width: 38px; padding: 2px; }
      .nt-hud-button::first-letter { font-size: 14px; }
      .nt-controls { top: 80px; }
      .nt-switch-button { height: 82px; width: 82px; }
      .nt-throttle { height: 160px; }
      .nt-throttle-labels { height: 160px; }
      .nt-stat-grid { grid-template-columns: repeat(2, 1fr); }
    }
    @media (orientation: landscape) and (max-height: 520px) {
      .nt-screen { padding-top: 13px; }
      .nt-header { margin-bottom: 12px; }
      .nt-title { font-size: 41px; }
      .nt-menu { margin: 0; }
      .nt-menu-grid { grid-template-columns: repeat(3, minmax(130px, 1fr)); max-width: 760px; }
      .nt-menu-button { min-height: 76px; }
      .nt-menu-button--wide { grid-column: span 1; }
      .nt-controls { top: 72px; }
      .nt-throttle { height: 132px; }
      .nt-throttle-labels { height: 132px; }
      .nt-switch-button { height: 75px; width: 75px; }
      .nt-stat-card { min-height: 80px; }
    }
  `;
  doc.head.append(style);
}
