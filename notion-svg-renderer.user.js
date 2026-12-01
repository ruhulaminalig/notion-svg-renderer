// ==UserScript==
// @name         Notion SVG Code Block Renderer
// @namespace    http://tampermonkey.net/
// @version      2026-04-16.5
// @description  Jitter-free SVG renderer for Notion code blocks
// @author       You
// @match        https://app.notion.com/*
// @match        https://www.notion.so/*
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  // Mount overlay + <style> on <html> (outside <body> / #notion-app)
  const overlayRoot = document.createElement('div');
  overlayRoot.id = 'tm-svg-overlay-root';
  overlayRoot.style.cssText =
    'position:fixed;top:45px;left:0;right:0;bottom:0;pointer-events:none;z-index:999;overflow:hidden;';

  const hideStyleEl = document.createElement('style');
  hideStyleEl.id = 'tm-svg-hide-style';

  document.documentElement.appendChild(hideStyleEl);
  document.documentElement.appendChild(overlayRoot);

  const cards = new Map();
  let lastStyleCss = '';

  function findSvgBlocks() {
    const found = new Map();
    // Query only code blocks (fast — avoids scanning every block on huge pages)
    const nodes = document.querySelectorAll('.notion-code-block, pre');

    for (const el of nodes) {
      const host = el.closest('[data-block-id]') || el;
      if (found.has(host)) continue;

      const raw = (el.textContent || '').replace(/\u00A0/g, ' ');
      if (!raw.includes('<svg')) continue;

      const match = raw.match(/<svg\b[\s\S]*?<\/svg>/i);
      if (!match) continue;

      let svg = match[0].trim();
      if (!/xmlns\s*=/i.test(svg)) {
        svg = svg.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
      }
      found.set(host, svg);
    }
    return found;
  }

  function updateHideStyles() {
    const rules = [];
    for (const [host, state] of cards.entries()) {
      if (state.collapsed || state.height <= 40) continue;
      const blockId = host.getAttribute('data-block-id');
      if (!blockId) continue;

      rules.push(`
        [data-block-id="${blockId}"] {
          height: ${state.height}px !important;
          min-height: ${state.height}px !important;
          max-height: ${state.height}px !important;
          overflow: hidden !important;
        }
        [data-block-id="${blockId}"] > * {
          opacity: 0 !important;
          pointer-events: none !important;
        }
      `);
    }

    const css = rules.join('\n');
    if (css !== lastStyleCss) {
      lastStyleCss = css;
      hideStyleEl.textContent = css;
      schedulePosition();
    }
  }

  const cardResizeObserver = new ResizeObserver((entries) => {
    let changed = false;
    for (const entry of entries) {
      for (const state of cards.values()) {
        if (state.card !== entry.target || state.collapsed) continue;
        const h = Math.ceil(entry.borderBoxSize?.[0]?.blockSize || state.card.offsetHeight);
        // Never overwrite cached height with 0 — prevents scroll-offscreen height snapping!
        if (h > 40 && Math.abs(h - state.height) > 1) {
          state.height = h;
          changed = true;
        }
      }
    }
    if (changed) updateHideStyles();
  });

  function createCard(host) {
    const card = document.createElement('div');
    card.style.cssText =
      'position:absolute;top:0;left:0;will-change:transform;pointer-events:auto;box-sizing:border-box;background:#fff;border:1px solid #cbd5e1;border-radius:8px;box-shadow:0 4px 14px rgba(15,23,42,0.08);padding:10px 12px;';

    const bar = document.createElement('div');
    bar.style.cssText =
      'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;font-family:system-ui,sans-serif;';

    const title = document.createElement('span');
    title.textContent = 'SVG Diagram';
    title.style.cssText = 'font-size:11px;font-weight:700;color:#64748b;';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = 'Show Code';
    btn.style.cssText =
      'padding:3px 9px;font-size:11px;font-weight:600;cursor:pointer;border:1px solid #cbd5e1;border-radius:5px;background:#f8fafc;color:#334155;';

    const canvas = document.createElement('div');
    canvas.style.cssText = 'width:100%;overflow-x:auto;';
    const shadow = canvas.attachShadow({ mode: 'open' });

    const state = {
      card,
      shadow,
      canvas,
      btn,
      title,
      lastSvg: '',
      lastWidth: 0,
      height: 0,
      collapsed: false,
    };

    btn.addEventListener('click', () => {
      state.collapsed = !state.collapsed;
      canvas.style.display = state.collapsed ? 'none' : 'block';
      title.style.display = state.collapsed ? 'none' : 'inline';
      bar.style.marginBottom = state.collapsed ? '0' : '8px';
      btn.textContent = state.collapsed ? 'Hide Code (Show SVG)' : 'Show Code';

      if (!state.collapsed) {
        // Re-measure synchronously once when expanding back to diagram
        const h = Math.ceil(card.offsetHeight);
        if (h > 40) state.height = h;
      }
      updateHideStyles();
      schedulePosition();
    });

    bar.appendChild(title);
    bar.appendChild(btn);
    card.appendChild(bar);
    card.appendChild(canvas);
    overlayRoot.appendChild(card);

    cardResizeObserver.observe(card);
    cards.set(host, state);
    return state;
  }

  function renderIntoShadow(shadow, svg) {
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    if (!doc.querySelector('parsererror') && doc.documentElement?.nodeName.toLowerCase() === 'svg') {
      const svgEl = document.importNode(doc.documentElement, true);
      svgEl.style.cssText = 'width:100%;max-width:820px;height:auto;display:block;margin:0 auto;';
      shadow.replaceChildren(svgEl);
    } else {
      shadow.innerHTML = svg;
      const svgEl = shadow.querySelector('svg');
      if (svgEl) {
        svgEl.style.cssText = 'width:100%;max-width:820px;height:auto;display:block;margin:0 auto;';
      }
    }
  }

  function positionCards() {
    // 1. Batch ALL layout reads first (zero forced reflows)
    const batch = [];
    const vh = window.innerHeight;

    for (const [host, state] of cards.entries()) {
      if (!host.isConnected) {
        batch.push({ host, state, remove: true });
        continue;
      }
      const rect = host.getBoundingClientRect();
      batch.push({ host, state, rect, remove: false });
    }

    // 2. Batch ALL style writes second (GPU transform only)
    for (const item of batch) {
      const { host, state, rect, remove } = item;
      if (remove) {
        cardResizeObserver.unobserve(state.card);
        state.card.remove();
        cards.delete(host);
        continue;
      }

      const offscreen = rect.width < 20 || rect.bottom < 45 || rect.top > vh;
      if (offscreen) {
        // Use visibility:hidden (NOT display:none) so height stays intact while offscreen
        state.card.style.visibility = 'hidden';
        state.card.style.pointerEvents = 'none';
        continue;
      }

      state.card.style.visibility = 'visible';
      state.card.style.pointerEvents = 'auto';

      if (state.collapsed) {
        if (state.lastWidth !== -1) {
          state.lastWidth = -1;
          state.card.style.width = 'auto';
        }
        const x = Math.round(Math.max(8, rect.right - 154));
        const y = Math.round(Math.max(4, rect.top - 45 + 6));
        state.card.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      } else {
        const w = Math.round(rect.width);
        if (state.lastWidth !== w) {
          state.lastWidth = w;
          state.card.style.width = `${w}px`;
        }
        const x = Math.round(rect.left);
        const y = Math.round(rect.top - 45);
        state.card.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      }
    }
  }

  function sync() {
    const svgBlocks = findSvgBlocks();
    let changed = false;

    for (const [host, state] of cards.entries()) {
      if (!svgBlocks.has(host)) {
        cardResizeObserver.unobserve(state.card);
        state.card.remove();
        cards.delete(host);
        changed = true;
      }
    }

    for (const [host, svg] of svgBlocks.entries()) {
      let state = cards.get(host);
      if (!state) {
        state = createCard(host);
        changed = true;
      }
      if (state.lastSvg !== svg) {
        state.lastSvg = svg;
        renderIntoShadow(state.shadow, svg);
        changed = true;
      }
    }

    if (changed) {
      positionCards();
      updateHideStyles();
    } else {
      schedulePosition();
    }
  }

  let syncTimer = null;
  const scheduleSync = () => {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(sync, 450);
  };

  let rafPending = false;
  function schedulePosition() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      positionCards();
    });
  }

  new MutationObserver(scheduleSync).observe(document.body, {
    childList: true,
    subtree: true,
  });
  window.addEventListener('scroll', schedulePosition, true);
  window.addEventListener('resize', schedulePosition);
  setInterval(sync, 3000);
  scheduleSync();
})();
