/* ==========================================================
   Secret Santa au Bec — logique du site (100 % statique)
   ========================================================== */
(function () {
  'use strict';

  // ---------- Constantes ----------
  // Empreinte SHA-256 de la clé admin (la clé elle-même n'est jamais stockée).
  const ADMIN_HASH = '9323948c41181e9c348d470230eed7e93e52959dfb8191f65ad02b7ada6dd3a2';
  const MAX_CONFIGS = 10;
  const MIN_GUESTS = 3;
  const MAX_NAME = 40;
  const PBKDF2_ITERATIONS = 60000;
  const LS_CONFIGS = 'ssab.configs';
  const LS_ACTIVE = 'ssab.active';
  const LS_RESULT = 'ssab.result.';
  const SS_ADMIN = 'ssab.admin';

  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  // ==========================================================
  //  1. Utilitaires purs (testés par tests/run-tests.swift)
  // ==========================================================

  /** Nettoie un prénom : espaces superflus retirés, forme Unicode normalisée. */
  function cleanName(name) {
    return String(name || '').normalize('NFC').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
  }

  /** Clé de comparaison insensible à la casse et aux accents (« Élise » = « elise »). */
  function nameKey(name) {
    return cleanName(name).normalize('NFD').replace(/[̀-ͯ]/g, '').toLocaleLowerCase('fr');
  }

  /** Entier aléatoire uniforme dans [0, max) via crypto.getRandomValues (sans biais). */
  function randomInt(max) {
    const limit = Math.floor(0x100000000 / max) * max;
    const buf = new Uint32Array(1);
    let x;
    do { crypto.getRandomValues(buf); x = buf[0]; } while (x >= limit);
    return x % max;
  }

  /** Mélange de Fisher-Yates (copie). */
  function shuffle(list, rand = randomInt) {
    const a = list.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = rand(i + 1);
      const t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  /**
   * Tirage : mélange puis boucle unique A→B→C→…→A.
   * Chacun offre à la personne suivante dans l'ordre mélangé : personne ne se
   * tire soi-même et chacun est tiré exactement une fois.
   */
  function makeAssignments(names, rand = randomInt) {
    if (names.length < MIN_GUESTS) throw new Error('Il faut au moins ' + MIN_GUESTS + ' invités.');
    const order = shuffle(names, rand);
    const result = {};
    order.forEach((giver, i) => { result[giver] = order[(i + 1) % order.length]; });
    return result;
  }

  function toB64u(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function fromB64u(str) {
    if (!/^[A-Za-z0-9_-]*$/.test(str)) throw new Error('base64 invalide');
    let s = str.replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  /** Clé AES-GCM dérivée (PBKDF2) du prénom de l'invité et du sel du tirage. */
  async function deriveKey(name, salt) {
    const base = await crypto.subtle.importKey('raw', enc.encode(cleanName(name)), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
    );
  }

  /**
   * Encode un tirage dans un jeton pour la partie # de l'URL.
   * Les prénoms sont visibles (pour « Qui es-tu ? »), les attributions sont chiffrées.
   */
  async function encodeDraw(label, names, assignments) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const cipher = await Promise.all(names.map(async (name) => {
      const key = await deriveKey(name, salt);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(assignments[name])));
      const packed = new Uint8Array(iv.length + ct.length);
      packed.set(iv); packed.set(ct, iv.length);
      return toB64u(packed);
    }));
    const payload = { v: 1, l: label || '', s: toB64u(salt), g: names, c: cipher };
    return toB64u(enc.encode(JSON.stringify(payload)));
  }

  /** Décode le jeton (sans déchiffrer). Lève une erreur si le jeton est invalide. */
  function decodeDraw(token) {
    const data = JSON.parse(dec.decode(fromB64u(token)));
    if (!data || data.v !== 1 || !Array.isArray(data.g) || !Array.isArray(data.c) ||
        data.g.length !== data.c.length || data.g.length < MIN_GUESTS ||
        typeof data.s !== 'string' || !data.g.every((n) => typeof n === 'string' && n)) {
      throw new Error('Tirage invalide');
    }
    return { id: data.s, label: typeof data.l === 'string' ? data.l : '', salt: fromB64u(data.s), names: data.g, cipher: data.c };
  }

  /** Déchiffre la personne à qui `name` doit offrir un cadeau. */
  async function decryptFor(draw, name) {
    const idx = draw.names.indexOf(name);
    if (idx < 0) throw new Error('Invité inconnu');
    const packed = fromB64u(draw.cipher[idx]);
    const key = await deriveKey(name, draw.salt);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: packed.slice(0, 12) }, key, packed.slice(12));
    return dec.decode(plain);
  }

  async function sha256Hex(text) {
    const buf = await crypto.subtle.digest('SHA-256', enc.encode(text));
    return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  // Exposé pour les tests automatisés.
  window.SecretSanta = { cleanName, nameKey, shuffle, makeAssignments, encodeDraw, decodeDraw, decryptFor, sha256Hex, toB64u, fromB64u };

  // ==========================================================
  //  2. Petits outils d'interface
  // ==========================================================
  const $ = (sel) => document.querySelector(sel);

  function el(tag, props = {}, children = []) {
    const node = document.createElement(tag);
    Object.entries(props).forEach(([k, v]) => {
      if (k === 'text') node.textContent = v;
      else if (k === 'class') node.className = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else if (k === 'style') node.style.cssText = v;
      else node.setAttribute(k, v);
    });
    children.forEach((c) => node.append(c));
    return node;
  }

  const store = {
    get(key, fallback) {
      try { const v = localStorage.getItem(key); return v == null ? fallback : JSON.parse(v); }
      catch (e) { return fallback; }
    },
    set(key, value) {
      try { localStorage.setItem(key, JSON.stringify(value)); return true; }
      catch (e) { toast('Impossible d\'enregistrer dans ce navigateur.'); return false; }
    },
    remove(key) { try { localStorage.removeItem(key); } catch (e) { /* rien */ } },
  };

  let toastTimer;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
  }

  /** Fenêtre de confirmation maison (renvoie une promesse booléenne). */
  function ask(message, okLabel = 'Confirmer') {
    return new Promise((resolve) => {
      const modal = $('#askModal');
      $('#askText').textContent = message;
      $('#askOk').textContent = okLabel;
      modal.hidden = false;
      $('#askCancel').focus();
      const done = (val) => {
        modal.hidden = true;
        $('#askOk').removeEventListener('click', yes);
        $('#askCancel').removeEventListener('click', no);
        document.removeEventListener('keydown', esc, true);
        resolve(val);
      };
      const yes = () => done(true);
      const no = () => done(false);
      const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(false); } };
      $('#askOk').addEventListener('click', yes);
      $('#askCancel').addEventListener('click', no);
      document.addEventListener('keydown', esc, true);
    });
  }

  // ==========================================================
  //  3. Neige (canvas)
  // ==========================================================
  function startSnow() {
    const canvas = $('#snow');
    const ctx = canvas.getContext('2d');
    let w, h, dpr, flakes = [], running = true, last = performance.now();

    function makeFlake(initial) {
      const depth = Math.random();
      return {
        x: Math.random() * w,
        y: initial ? Math.random() * h : -10,
        r: 0.8 + depth * 2.6,
        vy: 12 + depth * 38,
        sway: 10 + Math.random() * 25,
        phase: Math.random() * Math.PI * 2,
        freq: 0.3 + Math.random() * 0.7,
        a: 0.35 + depth * 0.55,
      };
    }

    function resize() {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = window.innerWidth; h = window.innerHeight;
      canvas.width = w * dpr; canvas.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const target = Math.round(Math.min(170, (w * h) / 8500) * (reduceMotion.matches ? 0.3 : 1));
      while (flakes.length < target) flakes.push(makeFlake(true));
      flakes.length = target;
    }

    function frame(now) {
      const dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      const speed = reduceMotion.matches ? 0.35 : 1;
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = '#fff';
      for (const f of flakes) {
        f.y += f.vy * dt * speed;
        f.phase += f.freq * dt * speed;
        const x = f.x + Math.sin(f.phase) * f.sway;
        if (f.y > h + 10) Object.assign(f, makeFlake(false), { x: Math.random() * w });
        ctx.globalAlpha = f.a;
        ctx.beginPath();
        ctx.arc(x, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      if (running) requestAnimationFrame(frame);
    }

    resize();
    window.addEventListener('resize', resize);
    reduceMotion.addEventListener?.('change', resize);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) running = false;
      else if (!running) { running = true; last = performance.now(); requestAnimationFrame(frame); }
    });
    requestAnimationFrame(frame);
  }

  // ==========================================================
  //  4. Profondeur douce (parallaxe)
  // ==========================================================
  function startParallax() {
    const layer = $('#sceneDepth');
    const move = (nx, ny) => {
      if (reduceMotion.matches) return;
      layer.style.setProperty('--px', (nx * -14).toFixed(1) + 'px');
      layer.style.setProperty('--py', (ny * -10).toFixed(1) + 'px');
    };
    window.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'mouse') return;
      move(e.clientX / window.innerWidth - 0.5, e.clientY / window.innerHeight - 0.5);
    }, { passive: true });
    window.addEventListener('deviceorientation', (e) => {
      if (e.gamma == null || e.beta == null) return;
      move(Math.max(-1, Math.min(1, e.gamma / 30)) / 2, Math.max(-1, Math.min(1, (e.beta - 45) / 30)) / 2);
    }, { passive: true });
  }

  // ==========================================================
  //  5. Confettis et étincelles
  // ==========================================================
  const confetti = (function () {
    const canvas = $('#confetti');
    const ctx = canvas.getContext('2d');
    const COLORS = ['#c3303c', '#e04a55', '#1f6a47', '#2f9a64', '#f3c969', '#ffe3a1', '#ffffff'];
    let parts = [], raf = 0, w = 0, h = 0, last = 0, emitUntil = 0;

    function size() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = window.innerWidth; h = window.innerHeight;
      canvas.width = w * dpr; canvas.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function piece(x, y, burst) {
      const angle = burst ? Math.random() * Math.PI * 2 : Math.PI / 2;
      const speed = burst ? 250 + Math.random() * 650 : 40 + Math.random() * 80;
      const spark = Math.random() < 0.28;
      return {
        x, y,
        vx: Math.cos(angle) * speed * (burst ? 1 : 0) + (burst ? 0 : (Math.random() - 0.5) * 60),
        vy: Math.sin(angle) * speed - (burst ? 220 : 0),
        rot: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 12,
        wob: Math.random() * 10,
        size: spark ? 2 + Math.random() * 3 : 6 + Math.random() * 7,
        color: spark ? (Math.random() < 0.5 ? '#ffe3a1' : '#ffffff') : COLORS[Math.floor(Math.random() * COLORS.length)],
        spark, life: 0, ttl: spark ? 1.1 + Math.random() * 0.8 : 3.5 + Math.random() * 2,
      };
    }

    function tick(now) {
      const dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      if (now < emitUntil) for (let i = 0; i < 4; i++) parts.push(piece(Math.random() * w, -15, false));
      ctx.clearRect(0, 0, w, h);
      parts = parts.filter((p) => {
        p.life += dt;
        p.vx *= 1 - 1.6 * dt;
        p.vy = p.vy * (1 - 1.2 * dt) + (p.spark ? 120 : 420) * dt;
        p.x += p.vx * dt + Math.sin(p.life * 4 + p.wob) * (p.spark ? 0 : 0.8);
        p.y += p.vy * dt;
        p.rot += p.vr * dt;
        const fade = Math.max(0, 1 - Math.max(0, p.life - p.ttl * 0.7) / (p.ttl * 0.3));
        if (p.life > p.ttl || p.y > h + 30) return false;
        ctx.globalAlpha = fade;
        if (p.spark) {
          ctx.fillStyle = p.color;
          ctx.shadowColor = '#f3c969'; ctx.shadowBlur = 10;
          ctx.beginPath();
          const s = p.size * (1 + 0.4 * Math.sin(p.life * 20));
          ctx.moveTo(p.x, p.y - s * 2); ctx.lineTo(p.x + s * 0.5, p.y); ctx.lineTo(p.x, p.y + s * 2); ctx.lineTo(p.x - s * 0.5, p.y);
          ctx.closePath(); ctx.fill();
          ctx.moveTo(p.x - s * 2, p.y); ctx.lineTo(p.x, p.y + s * 0.5); ctx.lineTo(p.x + s * 2, p.y); ctx.lineTo(p.x, p.y - s * 0.5);
          ctx.fill();
          ctx.shadowBlur = 0;
        } else {
          ctx.save();
          ctx.translate(p.x, p.y); ctx.rotate(p.rot);
          ctx.scale(1, Math.cos(p.life * 6 + p.wob));
          ctx.fillStyle = p.color;
          ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
          ctx.restore();
        }
        return true;
      });
      ctx.globalAlpha = 1;
      if (parts.length || now < emitUntil) raf = requestAnimationFrame(tick);
      else { raf = 0; ctx.clearRect(0, 0, w, h); }
    }

    return {
      burst(count = 220, rainMs = 2200) {
        size();
        const cx = w / 2, cy = h * 0.47;
        for (let i = 0; i < count; i++) parts.push(piece(cx, cy, true));
        emitUntil = performance.now() + rainMs;
        if (!raf) { last = performance.now(); raf = requestAnimationFrame(tick); }
      },
      stop() {
        parts = []; emitUntil = 0;
        if (raf) cancelAnimationFrame(raf);
        raf = 0; ctx.clearRect(0, 0, w, h);
      },
    };
  })();

  // ==========================================================
  //  6. Parcours invité
  // ==========================================================
  let currentDraw = null;
  let chosenName = null;
  let animTimers = [];

  function showStep(step) {
    document.querySelectorAll('#guest .step').forEach((s) => { s.hidden = s.dataset.step !== step; });
  }

  function resetViews() {
    ['#hint', '#invalid', '#guest', '#stage'].forEach((s) => { $(s).hidden = true; });
    confetti.stop();
  }

  function route() {
    resetViews();
    const hash = location.hash.replace(/^#/, '');
    const token = new URLSearchParams(hash).get('t');
    if (!token) { currentDraw = null; $('#hint').hidden = false; return; }
    try {
      currentDraw = decodeDraw(token);
    } catch (e) {
      currentDraw = null;
      $('#invalid').hidden = false;
      return;
    }
    const saved = store.get(LS_RESULT + currentDraw.id, null);
    if (saved && currentDraw.names.includes(saved.me) && typeof saved.target === 'string') {
      showResult(saved.target, false);
      return;
    }
    renderGuestPicker();
  }

  function renderGuestPicker() {
    $('#guest').hidden = false;
    $('#drawLabel').textContent = currentDraw.label ? 'Secret Santa · ' + currentDraw.label : 'Secret Santa';
    const box = $('#guestPills');
    box.replaceChildren();
    const sorted = currentDraw.names.slice().sort((a, b) => a.localeCompare(b, 'fr', { sensitivity: 'base' }));
    sorted.forEach((name, i) => {
      box.append(el('button', {
        class: 'pill', type: 'button', role: 'listitem', style: '--i:' + i, text: name,
        onclick: () => {
          chosenName = name;
          $('#confirmName').textContent = name;
          showStep('confirm');
          $('#confirmYes').focus();
        },
      }));
    });
    showStep('who');
  }

  async function doDraw() {
    const btn = $('#drawBtn');
    if (btn.disabled) return;
    btn.disabled = true;
    btn.classList.add('loading');
    try {
      const target = await decryptFor(currentDraw, chosenName);
      store.set(LS_RESULT + currentDraw.id, { me: chosenName, target, at: Date.now() });
      $('#guest').hidden = true;
      showResult(target, true);
    } catch (e) {
      toast('Oups, impossible de lire ce tirage. Redemande le lien à l\'organisateur.');
    } finally {
      btn.disabled = false;
      btn.classList.remove('loading');
    }
  }

  function showResult(target, animate) {
    const stage = $('#stage');
    const nameEl = $('#targetName');
    nameEl.textContent = target;
    nameEl.classList.toggle('long', target.length > 12);
    animTimers.forEach(clearTimeout);
    animTimers = [];
    confetti.stop();
    stage.classList.remove('play', 'done');
    stage.hidden = false;
    void stage.offsetWidth; // relance les animations CSS
    if (animate) {
      stage.classList.add('play');
      if (reduceMotion.matches) {
        animTimers.push(setTimeout(() => confetti.burst(40, 0), 400));
      } else {
        animTimers.push(setTimeout(() => confetti.burst(240, 2400), 2100));
        animTimers.push(setTimeout(() => confetti.burst(90, 1200), 4300));
      }
    } else {
      stage.classList.add('done');
    }
  }

  function bindGuest() {
    $('#confirmYes').addEventListener('click', () => {
      $('#helloName').textContent = chosenName;
      showStep('draw');
      $('#drawBtn').focus();
    });
    $('#confirmNo').addEventListener('click', () => showStep('who'));
    $('#backToWho').addEventListener('click', () => showStep('who'));
    $('#drawBtn').addEventListener('click', doDraw);
    $('#replayBtn').addEventListener('click', () => showResult($('#targetName').textContent, true));
    window.addEventListener('hashchange', route);
  }

  // ==========================================================
  //  7. Espace organisateur
  // ==========================================================
  let state = { configs: [] };
  let activeId = null;

  function loadState() {
    const data = store.get(LS_CONFIGS, null);
    state = sanitizeState(data) || { configs: [] };
    activeId = store.get(LS_ACTIVE, null);
    if (!state.configs.some((c) => c.id === activeId)) activeId = state.configs[0]?.id || null;
  }

  function saveState() {
    store.set(LS_CONFIGS, { version: 1, configs: state.configs });
    store.set(LS_ACTIVE, activeId);
  }

  /** Valide un objet de configurations (stockage ou import). Renvoie null s'il est invalide. */
  function sanitizeState(data) {
    if (!data || !Array.isArray(data.configs)) return null;
    const configs = [];
    for (const c of data.configs.slice(0, MAX_CONFIGS)) {
      if (!c || typeof c.name !== 'string' || !Array.isArray(c.guests)) continue;
      const seen = new Set();
      const guests = [];
      c.guests.forEach((g) => {
        const n = cleanName(g);
        if (n && !seen.has(nameKey(n))) { seen.add(nameKey(n)); guests.push(n); }
      });
      let draw = null;
      if (c.draw && typeof c.draw.link === 'string' && c.draw.assignments && typeof c.draw.assignments === 'object') {
        draw = {
          link: c.draw.link,
          assignments: c.draw.assignments,
          guests: Array.isArray(c.draw.guests) ? c.draw.guests.map(String) : [],
          at: Number(c.draw.at) || Date.now(),
        };
      }
      configs.push({ id: typeof c.id === 'string' && c.id ? c.id : uid(), name: cleanName(c.name) || 'Sans nom', guests, draw });
    }
    return { configs };
  }

  function uid() { return toB64u(crypto.getRandomValues(new Uint8Array(8))); }

  const activeConfig = () => state.configs.find((c) => c.id === activeId) || null;

  function openAdmin() {
    loadState();
    $('#admin').hidden = false;
    document.body.style.overflow = 'hidden';
    renderAdmin();
    $('#adminClose').focus();
  }

  function closeAdmin() {
    $('#admin').hidden = true;
    document.body.style.overflow = '';
    hideAssignments();
  }

  function renderAdmin() {
    const tabs = $('#configTabs');
    tabs.replaceChildren();
    state.configs.forEach((c) => {
      tabs.append(el('button', {
        class: 'config-tab', type: 'button', role: 'tab', 'aria-selected': String(c.id === activeId), text: c.name,
        onclick: () => { activeId = c.id; saveState(); hideAssignments(); renderAdmin(); },
      }));
    });
    const full = state.configs.length >= MAX_CONFIGS;
    $('#configCount').textContent = state.configs.length + ' / ' + MAX_CONFIGS;
    $('#newConfigName').disabled = full;
    $('#newConfigForm button').disabled = full;
    $('#newConfigName').placeholder = full ? 'Maximum de 10 configurations atteint' : 'Nouvelle configuration (ex. Famille)';

    const cfg = activeConfig();
    $('#configEmpty').hidden = !!cfg;
    $('#configDetail').hidden = !cfg;
    if (!cfg) return;

    if (document.activeElement !== $('#configName')) $('#configName').value = cfg.name;

    // Invités
    const list = $('#guestList');
    list.replaceChildren();
    cfg.guests.forEach((g, i) => {
      const input = el('input', { type: 'text', value: g, maxlength: String(MAX_NAME), 'aria-label': 'Modifier ' + g });
      const commit = () => {
        const res = renameGuest(cfg, i, input.value);
        if (res !== true) { showGuestError(res); input.value = cfg.guests[i]; }
      };
      input.addEventListener('change', commit);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } });
      list.append(el('li', {}, [
        input,
        el('button', {
          class: 'icon-btn', type: 'button', 'aria-label': 'Supprimer ' + g, title: 'Supprimer', text: '×',
          onclick: () => { cfg.guests.splice(i, 1); saveState(); renderAdmin(); },
        }),
      ]));
    });
    const n = cfg.guests.length;
    $('#guestCount').textContent = n + (n > 1 ? ' invités' : ' invité') + (n < MIN_GUESTS ? ' · minimum ' + MIN_GUESTS : '');

    // Tirage
    $('#generateBtn').disabled = n < MIN_GUESTS;
    $('#drawHelp').textContent = n < MIN_GUESTS ? 'Ajoute au moins ' + MIN_GUESTS + ' invités pour générer un tirage.' : '';
    const d = cfg.draw;
    $('#drawResult').hidden = !d;
    if (d) {
      $('#shareLink').value = d.link;
      $('#openLink').href = d.link;
      const stale = d.guests.length !== cfg.guests.length || d.guests.some((g, k) => g !== cfg.guests[k]);
      $('#drawStale').hidden = !stale;
      $('#drawDate').textContent = 'Tirage généré le ' + new Date(d.at).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' });
      const al = $('#assignList');
      al.replaceChildren();
      Object.entries(d.assignments).forEach(([from, to]) => {
        al.append(el('li', {}, [el('span', { text: from }), el('span', { class: 'arrow', text: '→' }), el('span', { text: to })]));
      });
    }
  }

  function showGuestError(msg) {
    const p = $('#guestError');
    p.textContent = msg;
    p.hidden = false;
    clearTimeout(showGuestError.t);
    showGuestError.t = setTimeout(() => { p.hidden = true; }, 3500);
  }

  function validateGuestName(cfg, name, exceptIndex) {
    if (!name) return 'Le prénom ne peut pas être vide.';
    const k = nameKey(name);
    if (cfg.guests.some((g, i) => i !== exceptIndex && nameKey(g) === k)) return '« ' + name + ' » est déjà dans la liste. Les prénoms doivent être uniques.';
    return true;
  }

  function renameGuest(cfg, index, raw) {
    const name = cleanName(raw);
    const ok = validateGuestName(cfg, name, index);
    if (ok !== true) return ok;
    cfg.guests[index] = name;
    saveState();
    renderAdmin();
    return true;
  }

  function hideAssignments() {
    $('#assignBox').hidden = true;
    $('#assignList').classList.add('blurred');
    $('#revealBtn').textContent = 'Voir les attributions';
  }

  async function generateDraw() {
    const cfg = activeConfig();
    if (!cfg || cfg.guests.length < MIN_GUESTS) return;
    if (cfg.draw && !(await ask('Un tirage existe déjà. En générer un nouveau remplacera le lien : l\'ancien ne devra plus être utilisé. Continuer ?', 'Nouveau tirage'))) return;
    const btn = $('#generateBtn');
    btn.disabled = true;
    try {
      const names = cfg.guests.slice();
      const assignments = makeAssignments(names);
      const token = await encodeDraw(cfg.name, names, assignments);
      const base = location.href.split('#')[0];
      cfg.draw = { link: base + '#t=' + token, assignments, guests: names, at: Date.now() };
      saveState();
      hideAssignments();
      renderAdmin();
      toast('Tirage généré ✨ Copie le lien pour le partager.');
    } catch (e) {
      toast('Erreur pendant le tirage : ' + e.message);
    } finally {
      btn.disabled = activeConfig()?.guests.length < MIN_GUESTS;
    }
  }

  async function copyLink() {
    const input = $('#shareLink');
    try {
      await navigator.clipboard.writeText(input.value);
    } catch (e) {
      input.select();
      document.execCommand('copy');
    }
    toast('Lien copié 📋');
  }

  function exportConfigs() {
    const data = JSON.stringify({ app: 'secret-santa-au-bec', version: 1, exportedAt: new Date().toISOString(), configs: state.configs }, null, 2);
    const blob = new Blob([data], { type: 'application/json' });
    const a = el('a', { href: URL.createObjectURL(blob), download: 'secret-santa-configurations-' + new Date().toISOString().slice(0, 10) + '.json' });
    document.body.append(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    toast('Configurations exportées');
  }

  async function importConfigs(file) {
    try {
      const data = sanitizeState(JSON.parse(await file.text()));
      if (!data) throw new Error('format');
      if (!(await ask('Importer ' + data.configs.length + ' configuration(s) ? Elles remplaceront celles de ce navigateur.', 'Importer'))) return;
      state = data;
      activeId = state.configs[0]?.id || null;
      saveState();
      hideAssignments();
      renderAdmin();
      toast('Configurations importées ✨');
    } catch (e) {
      toast('Ce fichier n\'est pas une sauvegarde valide.');
    }
  }

  function bindAdmin() {
    const loginModal = $('#loginModal');
    const openLogin = () => {
      try { if (sessionStorage.getItem(SS_ADMIN) === '1') { openAdmin(); return; } } catch (e) { /* rien */ }
      loginModal.hidden = false;
      $('#loginError').hidden = true;
      $('#loginKey').value = '';
      setTimeout(() => $('#loginKey').focus(), 50);
    };
    const closeLogin = () => { loginModal.hidden = true; };

    $('#gearBtn').addEventListener('click', openLogin);
    loginModal.addEventListener('click', (e) => { if (e.target === loginModal || e.target.closest('[data-close]')) closeLogin(); });
    $('#loginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const hash = await sha256Hex($('#loginKey').value);
      if (hash === ADMIN_HASH) {
        try { sessionStorage.setItem(SS_ADMIN, '1'); } catch (err) { /* rien */ }
        closeLogin();
        openAdmin();
      } else {
        $('#loginError').hidden = false;
        const card = $('#loginForm');
        card.classList.remove('shake'); void card.offsetWidth; card.classList.add('shake');
        $('#loginKey').select();
      }
    });

    $('#adminClose').addEventListener('click', closeAdmin);
    $('#logoutBtn').addEventListener('click', () => {
      try { sessionStorage.removeItem(SS_ADMIN); } catch (e) { /* rien */ }
      closeAdmin();
      toast('Déconnexion effectuée');
    });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !$('#askModal').hidden) return;
      if (!loginModal.hidden) closeLogin();
      else if (!$('#admin').hidden) closeAdmin();
    });

    $('#newConfigForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const name = cleanName($('#newConfigName').value);
      if (!name) { $('#newConfigName').focus(); return; }
      if (state.configs.length >= MAX_CONFIGS) { toast('Maximum de 10 configurations.'); return; }
      const cfg = { id: uid(), name, guests: [], draw: null };
      state.configs.push(cfg);
      activeId = cfg.id;
      $('#newConfigName').value = '';
      saveState();
      hideAssignments();
      renderAdmin();
      $('#newGuestName').focus();
    });

    $('#renameForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const cfg = activeConfig();
      const name = cleanName($('#configName').value);
      if (!cfg || !name) return;
      cfg.name = name;
      saveState();
      $('#configName').blur();
      renderAdmin();
      toast('Configuration renommée');
    });

    $('#deleteConfigBtn').addEventListener('click', async () => {
      const cfg = activeConfig();
      if (!cfg) return;
      if (!(await ask('Supprimer la configuration « ' + cfg.name + ' » et son tirage ?', 'Supprimer'))) return;
      state.configs = state.configs.filter((c) => c.id !== cfg.id);
      activeId = state.configs[0]?.id || null;
      saveState();
      hideAssignments();
      renderAdmin();
    });

    $('#addGuestForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const cfg = activeConfig();
      if (!cfg) return;
      const name = cleanName($('#newGuestName').value);
      const ok = validateGuestName(cfg, name, -1);
      if (ok !== true) { showGuestError(ok); return; }
      cfg.guests.push(name);
      $('#newGuestName').value = '';
      $('#guestError').hidden = true;
      saveState();
      renderAdmin();
      $('#newGuestName').focus();
    });

    $('#generateBtn').addEventListener('click', generateDraw);
    $('#copyBtn').addEventListener('click', copyLink);
    $('#shareLink').addEventListener('focus', (e) => e.target.select());

    $('#revealBtn').addEventListener('click', () => {
      const box = $('#assignBox');
      if (box.hidden) {
        box.hidden = false;
        $('#revealBtn').textContent = 'Masquer les attributions';
      } else {
        hideAssignments();
      }
    });
    $('#assignList').addEventListener('click', (e) => e.currentTarget.classList.toggle('blurred'));

    $('#exportBtn').addEventListener('click', exportConfigs);
    $('#importFile').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (file) importConfigs(file);
      e.target.value = '';
    });
  }

  // ==========================================================
  //  8. Démarrage
  // ==========================================================
  function init() {
    startSnow();
    startParallax();
    bindGuest();
    bindAdmin();
    route();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
