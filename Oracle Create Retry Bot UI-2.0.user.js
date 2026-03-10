// ==UserScript==
// @name         Oracle Create Retry Bot UI
// @namespace    https://tampermonkey.net/
// @version      2.0
// @description  Bot com painel visual para Oracle Cloud, inicializando apenas no frame correto onde o botão Criar existe
// @match        https://cloud.oracle.com/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  // Guard por janela/frame, não global no top window.
  if (window.__oracleCreateBotFrameLoaded) {
    console.log('[OracleBotUI] Esta janela/frame já carregou o script. Abortando.');
    return;
  }
  window.__oracleCreateBotFrameLoaded = true;

  const CONFIG = {
    minDelayMs: 65000,
    maxDelayMs: 250000,
    responseTimeoutMs: 20000,
    apiPattern: /\/20160918\/instances(\?|$)/,
    stopOnUnexpectedError: true,
    autoStart: false,
    debug: true,
    uiTitle: 'Oracle Create Bot',
    storageKey: '__oracle_create_bot_ui_state_v2',
    waitForButtonMs: 15000,
    pollIntervalMs: 500
  };

  const state = {
    running: false,
    waiting: false,
    attempts: 0,
    timer: null,
    responseTimer: null,
    bootstrapTimer: null,
    lastError: '-',
    lastStatus: '-',
    nextDelay: '-',
    minimized: false,
    hooksInstalled: false,
    observerInstalled: false,
    menuLeft: null,
    menuTop: null,
    lastUpdateTime: '-',
    initialized: false
  };

  const originalFetch = window.fetch.bind(window);
  const originalXhrOpen = XMLHttpRequest.prototype.open;
  const originalXhrSend = XMLHttpRequest.prototype.send;

  let ui = {};
  let observer = null;

  function log(...args) {
    if (CONFIG.debug) console.log('[OracleBotUI]', ...args);
  }

  function getFormattedTimestamp() {
    const now = new Date();
    const d = String(now.getDate()).padStart(2, '0');
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const y = now.getFullYear();
    const h = String(now.getHours()).padStart(2, '0');
    const mi = String(now.getMinutes()).padStart(2, '0');
    const s = String(now.getSeconds()).padStart(2, '0');
    return `${d}/${m}/${y} ${h}:${mi}:${s}`;
  }

  function updateTimestamp() {
    state.lastUpdateTime = getFormattedTimestamp();
  }

  function loadPersistedState() {
    try {
      const raw = localStorage.getItem(CONFIG.storageKey);
      if (!raw) return;
      const saved = JSON.parse(raw);

      if (typeof saved.minimized === 'boolean') state.minimized = saved.minimized;
      if (typeof saved.menuLeft === 'string') state.menuLeft = saved.menuLeft;
      if (typeof saved.menuTop === 'string') state.menuTop = saved.menuTop;
    } catch (e) {
      log('Falha ao carregar estado salvo:', e);
    }
  }

  function savePersistedState() {
    try {
      const payload = {
        minimized: state.minimized,
        menuLeft: state.menuLeft,
        menuTop: state.menuTop,
        minDelayMs: ui.minDelayInput?.value || CONFIG.minDelayMs,
        maxDelayMs: ui.maxDelayInput?.value || CONFIG.maxDelayMs,
        responseTimeoutMs: ui.responseTimeoutInput?.value || CONFIG.responseTimeoutMs
      };
      localStorage.setItem(CONFIG.storageKey, JSON.stringify(payload));
    } catch (e) {
      log('Falha ao salvar estado:', e);
    }
  }

  function loadPersistedInputs() {
    try {
      const raw = localStorage.getItem(CONFIG.storageKey);
      if (!raw) return;
      const saved = JSON.parse(raw);

      if (ui.minDelayInput && saved.minDelayMs) ui.minDelayInput.value = saved.minDelayMs;
      if (ui.maxDelayInput && saved.maxDelayMs) ui.maxDelayInput.value = saved.maxDelayMs;
      if (ui.responseTimeoutInput && saved.responseTimeoutMs) ui.responseTimeoutInput.value = saved.responseTimeoutMs;
    } catch (e) {
      log('Falha ao carregar inputs salvos:', e);
    }
  }

  function randDelay() {
    const min = Number(ui.minDelayInput?.value || CONFIG.minDelayMs);
    const max = Number(ui.maxDelayInput?.value || CONFIG.maxDelayMs);
    const safeMin = Math.min(min, max);
    const safeMax = Math.max(min, max);
    return Math.floor(safeMin + Math.random() * (safeMax - safeMin + 1));
  }

  function currentResponseTimeout() {
    return Number(ui.responseTimeoutInput?.value || CONFIG.responseTimeoutMs);
  }

  function updateUI() {
    if (!ui.root || !document.contains(ui.root)) return;

    ui.statusValue.textContent = state.running
      ? (state.waiting ? 'Aguardando resposta' : 'Rodando')
      : 'Parado';

    ui.attemptsValue.textContent = String(state.attempts);
    ui.errorValue.textContent = state.lastError || '-';
    ui.httpValue.textContent = state.lastStatus || '-';
    ui.delayValue.textContent = state.nextDelay || '-';
    ui.lastUpdateValue.textContent = state.lastUpdateTime || '-';

    ui.startBtn.disabled = state.running;
    ui.stopBtn.disabled = !state.running;

    ui.body.style.display = state.minimized ? 'none' : 'block';
    ui.minBtn.textContent = state.minimized ? '▣' : '—';
  }

  function setStatusError(msg) {
    state.lastError = msg || '-';
    updateTimestamp();
    updateUI();
  }

  function setHttpStatus(msg) {
    state.lastStatus = msg || '-';
    updateTimestamp();
    updateUI();
  }

  function setNextDelay(msg) {
    state.nextDelay = msg || '-';
    updateTimestamp();
    updateUI();
  }

  function normalizeText(s) {
    return String(s || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function isVisible(el) {
    return !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
  }

  function isEnabled(el) {
    return !!el && !el.disabled && el.getAttribute('aria-disabled') !== 'true';
  }

  function findButtonByExactAriaLabel(label) {
    const buttons = Array.from(document.querySelectorAll('button[aria-label]'));
    const wanted = normalizeText(label);

    for (const btn of buttons) {
      const aria = normalizeText(btn.getAttribute('aria-label'));
      if (!isVisible(btn) || !isEnabled(btn)) continue;
      if (aria === wanted) return btn;
    }
    return null;
  }

  function findButtonByExactText(label) {
    const buttons = Array.from(document.querySelectorAll('button'));
    const wanted = normalizeText(label);

    for (const btn of buttons) {
      const text = normalizeText(btn.innerText || btn.textContent || '');
      if (!isVisible(btn) || !isEnabled(btn)) continue;
      if (text === wanted) return btn;
    }
    return null;
  }

  function findCreateButton() {
    let btn = null;

    // Lógica antiga, priorizando Criar
    btn = findButtonByExactAriaLabel('Criar');
    if (btn) return btn;

    btn = findButtonByExactText('Criar');
    if (btn) return btn;

    // fallback para inglês
    btn = findButtonByExactAriaLabel('Create');
    if (btn) return btn;

    btn = findButtonByExactText('Create');
    if (btn) return btn;

    // fallback por includes
    const buttons = Array.from(document.querySelectorAll('button'));
    for (const b of buttons) {
      if (!isVisible(b) || !isEnabled(b)) continue;

      const aria = normalizeText(b.getAttribute('aria-label') || '');
      const text = normalizeText(b.innerText || b.textContent || '');

      if (
        aria.includes('criar') ||
        text.includes('criar') ||
        aria.includes('create') ||
        text.includes('create')
      ) {
        return b;
      }
    }

    return null;
  }

  function isHostPageInsteadOfInnerFrame() {
    // No documento principal da Oracle, existe o iframe container.
    // No frame interno onde está o botão, esse elemento não existe.
    return !!document.querySelector('#sandbox-maui-preact-container');
  }

  function isCorrectExecutionContext() {
    // Se já tem o botão aqui, este é o contexto certo.
    if (findCreateButton()) return true;

    // Se é a página host com iframe embutido, este NÃO é o contexto certo.
    if (isHostPageInsteadOfInnerFrame()) return false;

    // Se está dentro de frame e não é host, provavelmente é o conteúdo interno.
    if (window.self !== window.top) return true;

    return false;
  }

  function cleanupHooks() {
    if (!state.hooksInstalled) return;

    window.fetch = originalFetch;
    XMLHttpRequest.prototype.open = originalXhrOpen;
    XMLHttpRequest.prototype.send = originalXhrSend;
    state.hooksInstalled = false;
  }

  function clearTimers() {
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = null;
    }
    if (state.responseTimer) {
      clearTimeout(state.responseTimer);
      state.responseTimer = null;
    }
    if (state.bootstrapTimer) {
      clearTimeout(state.bootstrapTimer);
      state.bootstrapTimer = null;
    }
  }

  function playSuccessSound() {
    try {
      const audio = new Audio(
        'data:audio/wav;base64,UklGRlYAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YTIAAACA'
      );
      audio.play().catch(() => {});
    } catch {}
  }

  function stop(reason) {
    if (!state.running) return;

    state.running = false;
    state.waiting = false;

    clearTimers();
    cleanupHooks();
    setStatusError(reason || 'Parado');
    setNextDelay('-');
    updateUI();

    log('Parado:', reason);
  }

  function scheduleNextTry(reason) {
    if (!state.running) return;

    state.waiting = false;
    if (state.responseTimer) {
      clearTimeout(state.responseTimer);
      state.responseTimer = null;
    }

    const delay = randDelay();
    const secs = Math.round(delay / 1000);

    setStatusError(reason || '-');
    setNextDelay(`${secs}s`);

    log(`${reason} Próxima tentativa em ${secs}s.`);

    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(() => {
      state.timer = null;
      setNextDelay('-');
      clickCreate();
    }, delay);

    updateUI();
  }

  function bodyLooksLikeCapacityError(text) {
    const t = String(text || '').toLowerCase();
    return (
      t.includes('out of host capacity') ||
      t.includes('outofhostcapacity') ||
      (t.includes('capacity') && t.includes('host'))
    );
  }

  function bodyLooksLikeRateLimit(text) {
    const t = String(text || '').toLowerCase();
    return t.includes('too many requests') || t.includes('rate limit');
  }

  function handleApiResult(status, bodyText) {
    if (!state.running) return;

    state.waiting = false;
    if (state.responseTimer) {
      clearTimeout(state.responseTimer);
      state.responseTimer = null;
    }

    setHttpStatus(String(status));

    const text = String(bodyText || '');

    if (status >= 200 && status < 300) {
      setStatusError('Sucesso');
      setNextDelay('-');
      updateUI();
      playSuccessSound();
      alert('OracleBot: criação enviada com sucesso.');
      stop(`Sucesso detectado (${status})`);
      return;
    }

    if ((status === 500 || status >= 500) && bodyLooksLikeCapacityError(text)) {
      scheduleNextTry('Sem capacidade disponível');
      return;
    }

    if (status === 429 || bodyLooksLikeRateLimit(text)) {
      scheduleNextTry('Rate limit detectado');
      return;
    }

    log('Resposta inesperada:', status, text);

    if (CONFIG.stopOnUnexpectedError) {
      alert(`OracleBot parou em erro inesperado (${status}). Veja o console.`);
      stop(`Erro inesperado (${status})`);
    } else {
      scheduleNextTry(`Erro inesperado (${status})`);
    }
  }

  function clickCreate() {
    if (!state.running) return;

    if (state.waiting) {
      log('Ainda aguardando resposta da tentativa anterior.');
      return;
    }

    const btn = findCreateButton();
    if (!btn) {
      stop('Botão "Criar" não encontrado neste frame');
      alert('OracleBot parou: botão "Criar" não encontrado neste frame.');
      return;
    }

    state.attempts += 1;
    state.waiting = true;

    setStatusError('Clicando em Criar');
    setNextDelay('-');
    updateUI();

    log(`Tentativa #${state.attempts}: clicando em Criar.`, btn);

    btn.click();

    if (state.responseTimer) clearTimeout(state.responseTimer);
    state.responseTimer = setTimeout(() => {
      if (state.running && state.waiting) {
        scheduleNextTry('Timeout aguardando resposta');
      }
    }, currentResponseTimeout());
  }

  function installHooks() {
    if (state.hooksInstalled) return;

    window.fetch = async (...args) => {
      const resp = await originalFetch(...args);

      try {
        const url = String(args[0]?.url || args[0] || '');
        if (CONFIG.apiPattern.test(url)) {
          const clone = resp.clone();
          const text = await clone.text();
          log('fetch capturado:', resp.status, url);
          handleApiResult(resp.status, text);
        }
      } catch (e) {
        log('Erro no fetch hook:', e);
      }

      return resp;
    };

    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      this.__oracleBotUrl = String(url || '');
      return originalXhrOpen.call(this, method, url, ...rest);
    };

    XMLHttpRequest.prototype.send = function (...args) {
      if (CONFIG.apiPattern.test(this.__oracleBotUrl || '')) {
        this.addEventListener('load', function () {
          try {
            log('xhr capturado:', this.status, this.__oracleBotUrl);
            handleApiResult(this.status, this.responseText || '');
          } catch (e) {
            log('Erro no XHR hook:', e);
          }
        });
      }
      return originalXhrSend.apply(this, args);
    };

    state.hooksInstalled = true;
  }

  function start() {
    if (state.running) {
      log('Já está rodando.');
      return;
    }

    installHooks();
    state.running = true;
    state.waiting = false;
    state.attempts = 0;
    state.lastError = '-';
    state.lastStatus = '-';
    state.nextDelay = '-';
    updateTimestamp();
    updateUI();
    savePersistedState();

    log('Iniciado.');
    clickCreate();
  }

  function ensureStyle() {
    if (document.getElementById('oracle-bot-style')) return;

    const style = document.createElement('style');
    style.id = 'oracle-bot-style';
    style.textContent = `
      #oracle-bot-ui {
        position: fixed;
        top: 18px;
        right: 18px;
        width: 320px;
        z-index: 999999;
        background: #111827;
        color: #f9fafb;
        border: 1px solid rgba(255,255,255,0.12);
        border-radius: 14px;
        box-shadow: 0 12px 30px rgba(0,0,0,0.35);
        font-family: Arial, sans-serif;
        font-size: 13px;
        overflow: hidden;
      }

      #oracle-bot-ui * { box-sizing: border-box; }

      #oracle-bot-ui .ob-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 12px 14px;
        background: #1f2937;
        cursor: move;
        user-select: none;
      }

      #oracle-bot-ui .ob-title {
        font-weight: 700;
        font-size: 14px;
      }

      #oracle-bot-ui .ob-body {
        padding: 12px 14px 14px;
      }

      #oracle-bot-ui .ob-row {
        display: flex;
        justify-content: space-between;
        gap: 10px;
        margin-bottom: 8px;
      }

      #oracle-bot-ui .ob-row span {
        color: #cbd5e1;
      }

      #oracle-bot-ui .ob-row strong {
        text-align: right;
        max-width: 170px;
        word-break: break-word;
      }

      #oracle-bot-ui .ob-label {
        display: block;
        margin: 10px 0 6px;
        color: #cbd5e1;
      }

      #oracle-bot-ui .ob-input {
        width: 100%;
        padding: 8px 10px;
        border-radius: 8px;
        border: 1px solid #374151;
        background: #0f172a;
        color: #f9fafb;
        outline: none;
      }

      #oracle-bot-ui .ob-input:focus {
        border-color: #60a5fa;
      }

      #oracle-bot-ui .ob-sep {
        height: 1px;
        background: rgba(255,255,255,0.1);
        margin: 12px 0;
      }

      #oracle-bot-ui .ob-buttons {
        display: flex;
        gap: 10px;
        margin-top: 12px;
      }

      #oracle-bot-ui .ob-btn {
        border: 0;
        border-radius: 10px;
        padding: 9px 12px;
        color: white;
        cursor: pointer;
        font-weight: 700;
      }

      #oracle-bot-ui .ob-btn:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }

      #oracle-bot-ui .ob-start {
        flex: 1;
        background: #16a34a;
      }

      #oracle-bot-ui .ob-stop {
        flex: 1;
        background: #dc2626;
      }

      #oracle-bot-ui .ob-min {
        background: #374151;
        width: 32px;
        height: 32px;
        padding: 0;
      }
    `;

    document.head.appendChild(style);
  }

  function buildUI() {
    ensureStyle();

    const old = document.getElementById('oracle-bot-ui');
    if (old) old.remove();

    const root = document.createElement('div');
    root.id = 'oracle-bot-ui';

    if (state.menuLeft && state.menuTop) {
      root.style.left = state.menuLeft;
      root.style.top = state.menuTop;
      root.style.right = 'auto';
    }

    root.innerHTML = `
      <div class="ob-header">
        <div class="ob-title">${CONFIG.uiTitle}</div>
        <div class="ob-actions">
          <button class="ob-btn ob-min">${state.minimized ? '▣' : '—'}</button>
        </div>
      </div>
      <div class="ob-body" style="display: ${state.minimized ? 'none' : 'block'}">
        <div class="ob-row"><span>Status:</span><strong id="ob-status">Parado</strong></div>
        <div class="ob-row"><span>Tentativas:</span><strong id="ob-attempts">0</strong></div>
        <div class="ob-row"><span>Último HTTP:</span><strong id="ob-http">-</strong></div>
        <div class="ob-row"><span>Último erro:</span><strong id="ob-error">-</strong></div>
        <div class="ob-row"><span>Próximo retry:</span><strong id="ob-delay">-</strong></div>
        <div class="ob-row"><span>Atualizado em:</span><strong id="ob-last-update">${state.lastUpdateTime}</strong></div>

        <div class="ob-sep"></div>

        <label class="ob-label">Delay mínimo (ms)</label>
        <input id="ob-min-delay" class="ob-input" type="number" value="${CONFIG.minDelayMs}" min="1000" step="500" />

        <label class="ob-label">Delay máximo (ms)</label>
        <input id="ob-max-delay" class="ob-input" type="number" value="${CONFIG.maxDelayMs}" min="1000" step="500" />

        <label class="ob-label">Timeout resposta (ms)</label>
        <input id="ob-timeout" class="ob-input" type="number" value="${CONFIG.responseTimeoutMs}" min="3000" step="1000" />

        <div class="ob-sep"></div>

        <div class="ob-buttons">
          <button id="ob-start" class="ob-btn ob-start">Iniciar</button>
          <button id="ob-stop" class="ob-btn ob-stop">Parar</button>
        </div>
      </div>
    `;

    document.body.appendChild(root);

    ui = {
      root,
      body: root.querySelector('.ob-body'),
      minBtn: root.querySelector('.ob-min'),
      startBtn: root.querySelector('#ob-start'),
      stopBtn: root.querySelector('#ob-stop'),
      statusValue: root.querySelector('#ob-status'),
      attemptsValue: root.querySelector('#ob-attempts'),
      httpValue: root.querySelector('#ob-http'),
      errorValue: root.querySelector('#ob-error'),
      delayValue: root.querySelector('#ob-delay'),
      lastUpdateValue: root.querySelector('#ob-last-update'),
      minDelayInput: root.querySelector('#ob-min-delay'),
      maxDelayInput: root.querySelector('#ob-max-delay'),
      responseTimeoutInput: root.querySelector('#ob-timeout'),
      header: root.querySelector('.ob-header'),
    };

    loadPersistedInputs();

    ui.startBtn.addEventListener('click', start);
    ui.stopBtn.addEventListener('click', () => stop('Parado manualmente'));

    ui.minBtn.addEventListener('click', () => {
      state.minimized = !state.minimized;
      savePersistedState();
      updateUI();
    });

    ui.minDelayInput.addEventListener('change', savePersistedState);
    ui.maxDelayInput.addEventListener('change', savePersistedState);
    ui.responseTimeoutInput.addEventListener('change', savePersistedState);

    makeDraggable(root, ui.header);
    updateUI();
  }

  function makeDraggable(el, handle) {
    let isDragging = false;
    let startX = 0;
    let startY = 0;
    let initialLeft = 0;
    let initialTop = 0;

    handle.addEventListener('mousedown', (e) => {
      if (e.target.tagName === 'BUTTON') return;

      isDragging = true;

      const rect = el.getBoundingClientRect();
      initialLeft = rect.left;
      initialTop = rect.top;
      startX = e.clientX;
      startY = e.clientY;

      el.style.left = `${rect.left}px`;
      el.style.top = `${rect.top}px`;
      el.style.right = 'auto';

      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });

    function onMove(e) {
      if (!isDragging) return;

      const dx = e.clientX - startX;
      const dy = e.clientY - startY;

      state.menuLeft = `${initialLeft + dx}px`;
      state.menuTop = `${initialTop + dy}px`;

      el.style.left = state.menuLeft;
      el.style.top = state.menuTop;
    }

    function onUp() {
      isDragging = false;
      savePersistedState();
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    }
  }

  function ensureUI() {
    if (!document.body) return;
    if (!document.getElementById('oracle-bot-ui')) {
      buildUI();
      log('UI criada/recriada.');
    }
  }

  function installObserver() {
    if (state.observerInstalled) return;

    observer = new MutationObserver(() => {
      ensureUI();
    });

    observer.observe(document.documentElement, {
      childList: true,
      subtree: true
    });

    state.observerInstalled = true;
  }

  function initRealBot() {
    if (state.initialized) return;
    state.initialized = true;

    loadPersistedState();
    ensureUI();
    installObserver();
    log('Inicializado no frame correto.');

    if (CONFIG.autoStart) {
      start();
    }
  }

  function waitForCorrectContextAndInit() {
    const startedAt = Date.now();

    function tick() {
      if (isCorrectExecutionContext()) {
        initRealBot();
        return;
      }

      if (Date.now() - startedAt >= CONFIG.waitForButtonMs) {
        log('Este contexto não é o frame correto. Script ignorado aqui.');
        return;
      }

      state.bootstrapTimer = setTimeout(tick, CONFIG.pollIntervalMs);
    }

    tick();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', waitForCorrectContextAndInit, { once: true });
  } else {
    waitForCorrectContextAndInit();
  }

  window.oracleBotStart = start;
  window.oracleBotStop = stop;
})();