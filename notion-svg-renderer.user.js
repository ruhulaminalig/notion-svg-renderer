// ==UserScript==
// @name         Notion SVG Code Block Renderer
// @namespace    http://tampermonkey.net/
// @version      2026-04-16.3
// @description  Render <svg> code blocks in Notion without touching Notion's DOM
// @author       You
// @match        https://app.notion.com/*
// @match        https://www.notion.so/*
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  // Mount overlay on <html> (outside <body> / #notion-app) so Notion never reverts it
  const overlayRoot = document.createElement('div');
  overlayRoot.id = 'tm-svg-overlay-root';
  overlayRoot.style.cssText =
    'position:fixed;top:45px;left:0;right:0;bottom:0;pointer-events:none;z-index:999;overflow:hidden;';
  document.documentElement.appendChild(overlayRoot);

  // Track host -> { card, shadow, lastSvg, collapsed } in JS (zero attributes added to Notion DOM)
  const cards = new Map();

  function findSvgBlocks() {
    const found = new Map(); // hostEl -> svgText
    const candidates = new Set([
      ...document.querySelectorAll('.notion-code-block, pre'),
      ...Array.from(document.querySelectorAll('[data-block-id]')).filter(
        (el) => !el.querySelector('[data-block-id]')
      ),
    ]);

    for (const el of candidates) {
      const host = el.closest('[data-block-id]') || el;
      if (found.has(host)) continue;

      const raw = (el.textContent || '').replace(/\u00A0/g, ' ');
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

  function createCard(host) {
    const card = document.createElement('div');
    card.style.cssText =
      'position:absolute;pointer-events:auto;box-sizing:border-box;background:#fff;border:1px solid #cbd5e1;border-radius:8px;box-shadow:0 4px 14px rgba(15,23,42,0.08);padding:10px 12px;';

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

    const state = { card, shadow, canvas, btn, title, lastSvg: '', collapsed: false };

    btn.addEventListener('click', () => {
      state.collapsed = !state.collapsed;
      canvas.style.display = state.collapsed ? 'none' : 'block';
      title.style.display = state.collapsed ? 'none' : 'inline';
      bar.style.marginBottom = state.collapsed ? '0' : '8px';
      btn.textContent = state.collapsed ? 'Show SVG' : 'Show Code';
      positionCards();
    });

    bar.appendChild(title);
    bar.appendChild(btn);
    card.appendChild(bar);
    card.appendChild(canvas);
    overlayRoot.appendChild(card);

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
    for (const [host, state] of cards.entries()) {
      if (!host.isConnected) {
        state.card.remove();
        cards.delete(host);
        continue;
      }

      const rect = host.getBoundingClientRect();
      if (rect.width < 20 || rect.bottom < 45 || rect.top > window.innerHeight) {
        state.card.style.display = 'none';
        continue;
      }

      state.card.style.display = 'block';
      if (state.collapsed) {
        state.card.style.width = 'auto';
        state.card.style.left = `${Math.max(8, rect.right - 96)}px`;
        state.card.style.top = `${Math.max(4, rect.top - 45 + 6)}px`;
      } else {
        state.card.style.width = `${rect.width}px`;
        state.card.style.left = `${rect.left}px`;
        state.card.style.top = `${rect.top - 45}px`;
      }
    }
  }

  function sync() {
    const svgBlocks = findSvgBlocks();

    // Remove stale cards
    for (const [host, state] of cards.entries()) {
      if (!svgBlocks.has(host)) {
        state.card.remove();
        cards.delete(host);
      }
    }

    // Create / update cards
    for (const [host, svg] of svgBlocks.entries()) {
      const state = cards.get(host) || createCard(host);
      if (state.lastSvg !== svg) {
        state.lastSvg = svg;
        renderIntoShadow(state.shadow, svg);
      }
    }

    positionCards();
  }

  let syncTimer = null;
  const scheduleSync = () => {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(sync, 200);
  };

  let rafPending = false;
  const schedulePosition = () => {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      positionCards();
    });
  };

  new MutationObserver(scheduleSync).observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  window.addEventListener('scroll', schedulePosition, true);
  window.addEventListener('resize', schedulePosition);
  setInterval(sync, 1500);
  scheduleSync();
})();
