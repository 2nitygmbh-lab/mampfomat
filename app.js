// Mampfomat – App-Logik. Alles läuft lokal im Browser, Daten bleiben auf dem Gerät.
// Rezeptquelle ist austauschbar: später kann hier eine KI-Quelle neben "fest" eingehängt werden.

const KEY = 'einkaufshelfer-v1';
const DEFAULTS = () => ({
  profile: { store: null, persons: 2, budget: 40, dishes: 4, meals: ['H'], cuisines: [], diet: 'alles', allergies: [], devices: ['herd'], pantry: ['salz', 'pfeffer', 'oel'] },
  plan: null, checked: {}, onboarded: false,
  have: [], // in der Liste mit "hab ich" markiert; wird bei "Neu starten" geleert
  other: null, // die zweite Woche in Reserve: { profile, plan, checked, have }
  old: false, // true, solange gerade "Letzte Woche" angezeigt wird
  pending: null, // Stand vor "Neu starten", bis der neue Plan steht
  theme: 'hell', // hell | dunkel | auto
  favs: [], // Favoriten: Rezept-IDs, die öfter vorgeschlagen werden
  nope: [], // aussortierte Rezept-IDs, die nie wieder vorgeschlagen werden
  prices: {}, // eigene Preise: { supermarkt: { zutat: Preis pro Packung } }
});

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s && s.profile) {
      const d = DEFAULTS(), st = { ...d, ...s, profile: { ...d.profile, ...s.profile } };
      // Gespeicherten Plan absichern: Rezepte, die es nach einem Update nicht mehr gibt, werden entfernt
      if (st.plan && Array.isArray(st.plan.ids)) {
        st.plan.ids = st.plan.ids.filter(id => R[id]);
        st.plan.keep = (st.plan.keep || []).filter(id => st.plan.ids.includes(id));
      }
      st.favs = (st.favs || []).filter(id => R[id]);
      st.nope = (st.nope || []).filter(id => R[id]);
      // Früher landete "hab ich" bei den Vorräten: was nicht im Fragebogen steht, gehört in die neue Liste
      if (!s.have) {
        st.have = st.profile.pantry.filter(k => !PANTRY_OPTIONS.includes(k));
        st.profile.pantry = st.profile.pantry.filter(k => PANTRY_OPTIONS.includes(k));
      }
      // "Neu starten" angefangen und App geschlossen: der bisherige Stand gilt weiter
      if (st.pending) { Object.assign(st, st.pending); st.pending = null; }
      if (st.other?.plan) {
        st.other.plan.ids = st.other.plan.ids.filter(id => R[id]);
        st.other.plan.keep = (st.other.plan.keep || []).filter(id => st.other.plan.ids.includes(id));
      }
      return st;
    }
  } catch (e) {}
  return DEFAULTS();
}
let S = load();
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} };
const ui = { tab: 'plan', wizard: !S.onboarded, step: 0, sheet: null, toast: null };

// ---------- Hilfsfunktionen ----------
const eur = n => n.toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// Favoriten kommen ungefähr FAV_WEIGHT-mal so oft vor wie andere Gerichte (aber nicht garantiert)
const FAV_WEIGHT = 3;
const isFav = id => (S.favs || []).includes(id);
const isNope = id => (S.nope || []).includes(id);
// Bevorzugte Richtungen: passende Rezepte werden deutlich öfter gezogen, andere füllen nur auf
const CUISINE_WEIGHT = 12;
const cuisineOn = r => { const c = S.profile.cuisines || []; return c.length > 0 && [...r.cuisine].some(x => c.includes(x)); };
const wshuffle = arr => arr.map(r => ({ r, k: -Math.log(Math.random() || 1e-9) / ((isFav(r.id) ? FAV_WEIGHT : 1) * (cuisineOn(r) ? CUISINE_WEIGHT : 1)) })).sort((x, y) => x.k - y.k).map(x => x.r);
const shuffle = a => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const num = n => n.toLocaleString('de-DE', { maximumFractionDigits: 2 });

function fmtQty(it, q) {
  if (it.unit === 'g') { q = Math.max(5, Math.round(q / 5) * 5); return q >= 1000 ? num(q / 1000) + ' kg' : q + ' g'; }
  if (it.unit === 'ml') { q = Math.max(10, Math.round(q / 10) * 10); return q >= 1000 ? num(q / 1000) + ' l' : q + ' ml'; }
  q = Math.max(0.5, Math.round(q * 2) / 2);
  const w = Math.floor(q), h = q - w ? '½' : '';
  const unit = it.unit === 'Zehe' ? (q > 1 ? 'Zehen' : 'Zehe') : it.unit;
  return (w || '') + h + ' ' + unit;
}
function packLabel(it, pack = it.pack) {
  if (it.unit === 'g' || it.unit === 'ml') return fmtQty(it, pack);
  if (it.unit === 'Stk') return pack > 1 ? pack + ' Stück' : '1 Stück';
  return it.unit === 'Zehe' ? 'Knolle' : 'Packung';
}

// ---------- Plan-Logik ----------
// Art des Gerichts: F = Frühstück, H = Hauptgericht (warm, sättigend), L = Leichtes
const KIND_LABEL = { F: 'Frühstück', H: 'Hauptgericht', L: 'Leichtes' };
const KIND_ORDER = { F: 0, H: 1, L: 2 };
const kindText = r => [...r.kind].map(c => KIND_LABEL[c]).join(' / ');

// Zu Hause: Vorräte aus dem Fragebogen plus alles, was in der Liste mit "hab ich" markiert wurde
const atHome = (p, k) => p.pantry.includes(k) || S.have.includes(k);

function eligible(p, kind) {
  const missing = LIVE_PRICES[p.store]?.missing || [];
  return Object.values(R).filter(r => {
    if (isNope(r.id)) return false; // aussortiert
    if (kind && !r.kind.includes(kind)) return false;
    if (!kind && ![...r.kind].some(c => (p.meals || ['H']).includes(c))) return false;
    if (r.ing.some(([k]) => missing.includes(k))) return false; // Zutat gibt es im gewählten Supermarkt nicht
    if (p.diet === 'vegan' && r.diet !== 'vegan') return false;
    if (p.diet === 'vegetarisch' && r.diet === 'alles') return false;
    if (r.allergens.some(a => p.allergies.includes(a))) return false;
    return r.dev.every(group => group.split('|').some(d => p.devices.includes(d)));
  });
}

// Preis pro Packung: eigener Preis (falls gespeichert), sonst Schätzung
// Reihenfolge: dein Preis > echter Preis aus dem Shop (LIVE_PRICES) > Schätzung
const ownPrice = (k, p) => S.prices?.[p.store]?.[k];
const liveInfo = (k, p) => LIVE_PRICES[p.store]?.items?.[k]; // [Preis, Packungsgröße, Text]
const livePrice = (k, p) => liveInfo(k, p)?.[0];
const estPrice = (k, p) => C[k].price * STORES[p.store].f;
const packPrice = (k, p) => ownPrice(k, p) ?? livePrice(k, p) ?? estPrice(k, p);
// Packungsgröße: bei echten Shop-Preisen die echte Packung des Shops, sonst die Katalog-Packung
const effPack = (k, p) => liveInfo(k, p)?.[1] ?? C[k].pack;
const packText = (k, p) => liveInfo(k, p)?.[2] ?? packLabel(C[k], effPack(k, p));

function buildList(ids, p) {
  const sc = p.persons / 2, m = {};
  ids.forEach(id => R[id].ing.forEach(([k, q]) => { m[k] = (m[k] || 0) + q * sc; }));
  const rows = [], home = [];
  Object.keys(m).forEach(k => {
    const it = C[k];
    if (atHome(p, k)) { home.push({ k, it, q: m[k] }); return; }
    const packs = Math.max(1, Math.ceil(m[k] / effPack(k, p) - 1e-9));
    const own = ownPrice(k, p) != null, live = !own && livePrice(k, p) != null;
    rows.push({ k, it, q: m[k], packs, txt: packText(k, p), own, live, cost: packs * packPrice(k, p) });
  });
  return { rows, home, total: rows.reduce((s, r) => s + r.cost, 0), ownCount: rows.filter(r => r.own).length, liveCount: rows.filter(r => r.live).length };
}

function portionCost(r, p) {
  return r.ing.reduce((s, [k, q]) => atHome(p, k) ? s : s + (q / effPack(k, p)) * packPrice(k, p), 0) / 2;
}

// Verschenkte Reste: Wert des Teils jeder gekauften Packung, der übrig bleibt.
// Frisches (Fleisch, Fisch, Gemüse) hält nicht lange und zählt deshalb weniger.
const WASTE_W = { 'Fleisch & Fisch': 0.25, 'Obst & Gemüse': 0.35, 'Kühlregal': 0.6 };
function wasteOf(L, p) {
  return L.rows.reduce((s, r) => {
    const pk = effPack(r.k, p), left = Math.max(0, r.packs * pk - r.q) / pk;
    return s + left * packPrice(r.k, p) * (WASTE_W[r.it.cat] ?? 1);
  }, 0);
}

// Wie viele Gerichte je Art? Hauptgerichte bekommen den größten Teil, jede weitere Art höchstens ein Drittel.
function quotas(p) {
  const types = ['H', 'L', 'F'].filter(t => (p.meals || ['H']).includes(t));
  const n = p.dishes, q = {};
  if (types.length === 1) { q[types[0]] = n; return q; }
  if (types.includes('H')) {
    const each = Math.max(1, Math.floor(n / 3)); let rest = n;
    types.filter(t => t !== 'H').forEach(t => { const c = Math.min(each, Math.max(0, rest - 1)); q[t] = c; rest -= c; });
    q.H = rest;
  } else {
    types.forEach((t, i) => { q[t] = Math.floor(n / types.length) + (i < n % types.length ? 1 : 0); });
  }
  return q;
}

// locked = Gerichte, die behalten werden sollen. Nur der Rest wird neu gezogen.
function generate(p, locked = []) {
  const q = quotas(p), kinds = Object.keys(q).filter(k => q[k] > 0);
  const rem = { ...q };
  locked.forEach(id => {
    const r = R[id];
    const k = kinds.find(x => r.kind.includes(x) && rem[x] > 0) || kinds.find(x => r.kind.includes(x));
    if (k) rem[k] = Math.max(0, rem[k] - 1);
  });
  const lockedSet = new Set(locked);
  const pools = {}; kinds.forEach(k => { pools[k] = eligible(p, k).filter(r => !lockedSet.has(r.id)); });
  const want = kinds.reduce((s, k) => s + Math.min(rem[k], pools[k].length), 0);
  const byKind = ids => [...ids].sort((x, y) => KIND_ORDER[R[x].kind[0]] - KIND_ORDER[R[y].kind[0]]);
  let best = null, bestOk = null, okCount = 0;
  const coverable = (p.cuisines || []).filter(c => kinds.some(k => pools[k].some(r => r.cuisine.includes(c)))).length;
  const matchAvail = new Set([...locked, ...kinds.flatMap(k => pools[k].map(r => r.id))].filter(id => (p.cuisines || []).some(c => R[id].cuisine.includes(c)))).size;
  for (let t = 0; t < 400 && want; t++) {
    const pick = [...locked], used = new Set(locked);
    const sty = {}; locked.forEach(id => { const st = R[id].style; if (st) sty[st] = (sty[st] || 0) + 1; });
    const styLimit = p.dishes > 6 ? 2 : 1; // z. B. nicht dreimal Curry in einem Plan
    for (const k of kinds) {
      const n = Math.min(rem[k], pools[k].length), limit = Math.max(1, Math.ceil(q[k] / 2)), cnt = {};
      if (k === 'H') locked.forEach(id => { if (R[id].kind.includes('H')) cnt[R[id].base] = (cnt[R[id].base] || 0) + 1; });
      let got = 0;
      for (const r of wshuffle(pools[k])) {
        if (got === n) break;
        if (used.has(r.id)) continue;
        if (k === 'H' && (cnt[r.base] || 0) >= limit && r.base !== 'sonst') continue;
        if (r.style && (sty[r.style] || 0) >= styLimit) continue;
        if (r.style) sty[r.style] = (sty[r.style] || 0) + 1;
        pick.push(r.id); used.add(r.id); cnt[r.base] = (cnt[r.base] || 0) + 1; got++;
      }
    }
    if (pick.length < locked.length + want) continue;
    const L0 = buildList(pick, p), total = L0.total;
    // Verteilung auf die gewählten Richtungen: jede einmal, danach möglichst gleichmäßig
    const sel = p.cuisines || [], cc = {};
    pick.forEach(id => { const m = sel.find(c => R[id].cuisine.includes(c)); if (m) cc[m] = (cc[m] || 0) + 1; });
    const cov = Object.keys(cc).length, cap = sel.length ? Math.ceil(pick.length / sel.length) : 99;
    const balanced = Object.values(cc).every(n => n <= cap);
    const misses = pick.filter(id => !sel.some(c => R[id].cuisine.includes(c))).length;
    const good = !sel.length || (cov >= Math.min(sel.length, coverable, pick.length) && balanced && misses <= Math.max(0, pick.length - matchAvail));
    const score = (total <= p.budget ? 1000 : 0) + cov * 10 + (balanced ? 5 : 0) - (total <= p.budget ? 0 : total / 1000);
    if (total <= p.budget && good) {
      // passenden Plan mit den wenigsten verschenkten Resten merken, noch ein paar weitere Pläne ausprobieren
      const w = wasteOf(L0, p); okCount++;
      if (!bestOk || w < bestOk.w) bestOk = { ids: pick, over: false, w };
      if (okCount >= 120) break;
      continue;
    }
    if (!best || score > best.score) best = { ids: pick, over: total > p.budget, total, score };
  }
  if (bestOk) best = bestOk;
  if (!best) {
    const ids = [...locked, ...kinds.flatMap(k => pools[k].slice(0, rem[k]).map(r => r.id))];
    best = { ids, over: ids.length ? buildList(ids, p).total > p.budget : false };
  }
  const poolSize = new Set([...locked, ...kinds.flatMap(k => pools[k].map(r => r.id))]).size;
  const ids = byKind([...new Set(best.ids)]);
  const cu = p.cuisines || [];
  const hits = ids.filter(id => cuisineOn(R[id])).length;
  const avail = new Set([...locked, ...kinds.flatMap(k => pools[k].filter(cuisineOn).map(r => r.id))].filter(id => cuisineOn(R[id]))).size;
  const fill = cu.length > 0 && hits < ids.length && avail <= hits;
  return { ids, over: !!best.over, short: locked.length + want < p.dishes, poolSize, fill };
}

function newPlan(keep = []) {
  S.plan = generate(S.profile, keep);
  S.plan.keep = keep.filter(id => S.plan.ids.includes(id));
  S.checked = {};
  save();
}

// ---------- Zwei Wochen ----------
// Sichtbar ist immer eine Woche (S.profile, S.plan, …), die andere liegt in S.other
const snapshot = () => JSON.parse(JSON.stringify({ profile: S.profile, plan: S.plan, checked: S.checked, have: S.have }));
function swapWeek() {
  if (!S.other) return;
  const shown = snapshot();
  Object.assign(S, S.other);
  S.other = shown; S.old = !S.old;
}
const thisWeek = () => { if (S.old) swapWeek(); };
// Plan aus dem Fragebogen erstellen. Nach "Neu starten" wandert der bisherige Plan in die Reserve.
function createPlan() {
  if (S.pending) {
    if (S.pending.plan?.ids.length) S.other = S.pending;
    S.pending = null; S.have = [];
  }
  newPlan();
}
const weekSwitch = () => S.other ? `<div class="weeks">${[[false, 'Diese Woche'], [true, 'Letzte Woche']].map(([o, l]) => `<button class="${S.old === o ? 'on' : ''}" data-act="week" data-v="${o ? 'alt' : 'neu'}" aria-pressed="${S.old === o}">${l}</button>`).join('')}</div>` : '';

// ---------- Rendering ----------
const app = document.getElementById('app');

function flash(msg) { ui.toast = msg; render(); clearTimeout(flash.t); flash.t = setTimeout(() => { ui.toast = null; render(); }, 2200); }

const ICON = {
  plan: '<path d="M6 3v6a3 3 0 0 0 6 0V3M9 3v18M17 21V3c-2.5 1.2-4 4-4 7.5V14h4"/>',
  list: '<circle cx="9" cy="20" r="1.4"/><circle cx="18" cy="20" r="1.4"/><path d="M3 4h2.5l2.2 11h10.8l2-8H6.5"/>',
  me: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
  restart: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/>',
  star: '<path d="M12 3.6l2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9-4.3-4.1 5.9-.8z"/>',
  nope: '<circle cx="12" cy="12" r="8.5"/><path d="M6 6l12 12"/>',
  heart: '<path d="M12 20.5s-7.5-4.6-7.5-10.3A4.2 4.2 0 0 1 12 7.7a4.2 4.2 0 0 1 7.5 2.5c0 5.7-7.5 10.3-7.5 10.3z"/>',
};
const icon = k => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${ICON[k]}</svg>`;

// Hell / Dunkel / Automatisch
const darkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
function applyTheme() {
  const t = S.theme || 'hell';
  const dark = t === 'dunkel' || (t === 'auto' && darkQuery && darkQuery.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const m = document.querySelector('meta[name=theme-color]'); if (m) m.content = dark ? '#131110' : '#FBF6EE';
}
if (darkQuery && darkQuery.addEventListener) darkQuery.addEventListener('change', applyTheme);

function render() {
  applyTheme();
  const keepScroll = document.querySelector('.scroll')?.scrollTop || 0;
  const sheetEl = document.querySelector('.sheet'), keepSheet = sheetEl && ui.sheetShown === ui.sheet ? sheetEl.scrollTop : 0;
  app.innerHTML = (ui.wizard ? wizardView() : mainView()) + (ui.sheet ? sheetView() : '') + (ui.priceEdit ? priceSheetView() : '') + (ui.toast ? `<div class="toast">${esc(ui.toast)}</div>` : '');
  const sc = document.querySelector('.scroll'); if (sc && !ui.resetScroll) sc.scrollTop = keepScroll;
  ui.resetScroll = false;
  const sh = document.querySelector('.sheet'); if (sh && keepSheet) { sh.style.animation = 'none'; sh.scrollTop = keepSheet; }
  ui.sheetShown = ui.sheet;
  if (ui.priceEdit && ui.focusPrice) { const i = document.getElementById('pinp'); if (i) { i.focus(); i.select(); } ui.focusPrice = false; }
}

// --- Fragebogen ---
const STEPS = [
  { title: 'Wo kaufst du ein?', sub: '' },
  { title: 'Für wen und wie viel?', sub: '' },
  { title: 'Wofür kaufst du ein?', sub: 'Mehrfachauswahl möglich' },
  { title: 'Worauf hast du Lust?', sub: 'Mehrfachauswahl möglich, ohne Auswahl wird es bunt gemischt' },
  { title: 'Wie isst du?', sub: '' },
  { title: 'Allergien & Unverträglichkeiten', sub: '' },
  { title: 'Was steht in deiner Küche?', sub: 'Tippe auf das Plus bei den Geräten, die du hast.' },
  { title: 'Was hast du zu Hause?', sub: 'Diese Sachen kommen nicht auf die Einkaufsliste.' },
];
// Symbole für die Fragen: Emoji, weil sie auf dem iPhone gut erkennbar sind
const WI = {
  I: '🍕', D: '🥨', A: '🍜', O: '🍛', M: '🌮', G: '🫒',
  H: '🍝', F: '🥐', L: '🥗',
  alles: '🍗', vegetarisch: '🥕', vegan: '🌱',
  Gluten: '🍞', Laktose: '🥛', Eier: '🥚', 'Nüsse': '🌰', 'Erdnüsse': '🥜', Soja: '🫘', Fisch: '🐟', Sellerie: '🥬',
};
const wi = k => WI[k] ? `<span class="wi" aria-hidden="true">${WI[k]}</span>` : '';
// Markenfarben der Supermärkte (keine Logos, nur Name in den Hausfarben)
const BRAND = {
  rewe: ['#CC071E', '#FFFFFF'], edeka: ['#FFE500', '#005CA9'], netto: ['#FFE500', '#E2001A'], aldi: ['#00005F', '#FFFFFF'],
  lidl: ['#0050AA', '#FFF000'], norma: ['#FFD500', '#D5001C'], flink: ['#FF0A78', '#FFFFFF'], flaschenpost: ['#6DB33F', '#FFFFFF'],
};
const chip = (act, v, label, on, ic) => `<button class="chip ${on ? 'on' : ''} ${ic ? 'wic' : ''}" data-act="${act}" data-v="${v}">${ic ? wi(ic) : ''}${esc(label)}</button>`;
const stepper = (field, label, val, unit) => `
  <div class="row-card"><div><div class="lbl">${label}</div></div>
  <div class="stepper"><button data-act="dec" data-v="${field}" aria-label="weniger">−</button><span>${val}${unit || ''}</span><button data-act="inc" data-v="${field}" aria-label="mehr">+</button></div></div>`;

// Küchenbild mit klickbaren Pluszeichen auf den Geräten.
// Koordinaten in Prozent des sichtbaren Bildausschnitts (img/kueche.jpg, Frontansicht, unten leicht angeschnitten).
const KLABEL = { herd: 'Herd', backofen: 'Backofen', mikrowelle: 'Mikrowelle', airfryer: 'Airfryer', mixer: 'Pürierstab', wasserkocher: 'Wasserkocher' };
const SPOTS = {
  mikrowelle:   { x: 50.0, y: 22.4, label: 'above' },
  herd:         { x: 50.0, y: 53.3, label: 'below' },
  backofen:     { x: 50.0, y: 70.8, label: 'below' },
  airfryer:     { x: 16.2, y: 46.9, label: 'below' },
  wasserkocher: { x: 74.2, y: 49.5, label: 'below' },
  mixer:        { x: 83.9, y: 40.1, label: 'above' },
};

function kitchenView() {
  const have = S.profile.devices;
  const spot = k => {
    const sp = SPOTS[k], on = have.includes(k);
    return `<button class="spot ${sp.label} ${sp.align || ''} ${on ? 'on' : ''}" style="left:${sp.x}%;top:${sp.y}%" data-act="device" data-v="${k}" aria-pressed="${on}" aria-label="${KLABEL[k]}${on ? ', vorhanden' : ', hinzufügen'}">
      <span class="mark">${on ? '✓' : '+'}</span><b>${KLABEL[k]}</b></button>`;
  };
  return `<div class="kphoto"><img src="img/kueche.jpg" width="896" height="1200" alt="Küche mit Wasserkocher, Pürierstab, Airfryer, Mikrowelle, Herd und Backofen">${Object.keys(SPOTS).map(spot).join('')}</div>`;
}

const MEAL_TEXT = {
  H: ['Hauptgerichte', 'Warm und sättigend: Nudeln, Aufläufe, Eintöpfe, Currys'],
  F: ['Frühstück', 'Müsli, Brötchen, Porridge, French Toast'],
  L: ['Leichte Gerichte', 'Salate, Wraps, Suppen, Omelett'],
};

function wizardBody() {
  const p = S.profile;
  switch (ui.step) {
    case 0: return `<div class="grid2">${Object.entries(STORES).map(([k, s]) => `<button class="store ${p.store === k ? 'on' : ''}" data-act="store" data-v="${k}" style="--sb:${(BRAND[k] || ['#FFF', '#000'])[0]};--sf:${(BRAND[k] || ['#FFF', '#000'])[1]}"><span>${s.name}</span></button>`).join('')}</div>`;
    case 1: return stepper('persons', 'Personen', p.persons) + stepper('budget', 'Budget für den Einkauf', p.budget, ' €') + stepper('dishes', 'Anzahl Gerichte', p.dishes);
    case 2: return ['H', 'F', 'L'].map(k => `<button class="opt ${p.meals.includes(k) ? 'on' : ''}" data-act="meal" data-v="${k}">${wi(k)}<span><b>${MEAL_TEXT[k][0]}</b><small>${MEAL_TEXT[k][1]}</small></span></button>`).join('') + `<p class="hint">Bei mehreren Arten verteile ich deine Gerichte: das Meiste sind Hauptgerichte, von den anderen Arten je höchstens ein Drittel.</p>`;
    case 3: return `<div class="chips">${Object.entries(CUISINES).map(([k, n]) => chip('cuisine', k, n, p.cuisines.includes(k), k)).join('')}</div>`;
    case 4: return ['alles', 'vegetarisch', 'vegan'].map(d => `<button class="opt ${p.diet === d ? 'on' : ''}" data-act="diet" data-v="${d}">${wi(d)}<span><b>${{ alles: 'Ich esse alles', vegetarisch: 'Vegetarisch', vegan: 'Vegan' }[d]}</b><small>${{ alles: 'Fleisch, Fisch, alles', vegetarisch: 'Kein Fleisch und kein Fisch', vegan: 'Keine tierischen Produkte' }[d]}</small></span></button>`).join('');
    case 5: return `<div class="chips">${ALLERGENS.map(a => chip('allergy', a, a, p.allergies.includes(a), a)).join('')}</div><p class="hint">Allergene sind nach bestem Wissen hinterlegt, aber nicht garantiert. Bitte prüfe bei einer Allergie immer die Packungen.</p>`;
    case 6: return kitchenView();
    case 7: return `<div class="chips">${PANTRY_OPTIONS.map(k => chip('pantry', k, C[k].name, p.pantry.includes(k))).join('')}</div>`;
  }
}

function wizardView() {
  const last = ui.step === STEPS.length - 1, s = STEPS[ui.step];
  const canNext = ui.step !== 0 || S.profile.store;
  return `<div class="screen">
    <header class="top">${ui.step > 0 || S.onboarded ? `<button class="ghost" data-act="back">‹ Zurück</button>` : '<span></span>'}<div class="dots">${STEPS.map((_, i) => `<i class="${i <= ui.step ? 'on' : ''}"></i>`).join('')}</div><span style="width:70px"></span></header>
    <main class="scroll pad"><h1>${s.title}</h1>${s.sub ? `<p class="sub">${s.sub}</p>` : '<div class="subgap"></div>'}${wizardBody()}</main>
    <footer class="bar"><button class="primary" data-act="next" ${canNext ? '' : 'disabled'}>${last ? 'Plan erstellen' : 'Weiter'}</button>${S.onboarded && !last && S.profile.store ? `<button class="linkbtn" data-act="skip">Direkt zum Plan</button>` : ''}</footer>
  </div>`;
}

// --- Hauptansicht ---
function mainView() {
  const p = S.profile;
  return `<div class="screen">
    <header class="top big"><div><h1>${{ plan: 'Dein Plan', list: 'Einkaufsliste', me: 'Einstellungen' }[ui.tab]}</h1><div class="pills"><span class="pill">${STORES[p.store].name}</span><span class="pill">${p.persons} ${p.persons === 1 ? 'Person' : 'Personen'}</span></div></div><button class="restart" data-act="restart">${icon('restart')}Neu starten</button></header>
    ${weekSwitch()}
    <main class="scroll pad">${{ plan: planTab, list: listTab, me: meTab }[ui.tab]()}</main>
    <nav class="tabs">${[['plan', 'Rezepte'], ['list', 'Liste'], ['me', 'Angaben']].map(([k, l]) => `<button class="${ui.tab === k ? 'on' : ''}" data-act="tab" data-v="${k}"><span>${icon(k)}</span>${l}</button>`).join('')}</nav>
  </div>`;
}

function summaryCard(L) {
  const p = S.profile, pct = Math.min(100, Math.round(L.total / p.budget * 100)), over = L.total > p.budget;
  return `<div class="card sum"><div class="sumtop"><div><div class="lbl">${(L.rows.length && L.liveCount + L.ownCount === L.rows.length ? 'Kosten' : 'Geschätzte Kosten') + (over ? ', über Budget' : '')}</div><div class="big">${eur(L.total)}</div></div><div class="r"><div class="lbl">Budget</div><div class="mid">${eur(p.budget)}</div></div></div>
    <div class="perf"></div>
    <div class="meter"><i class="${over ? 'over' : ''}" style="width:${pct}%"></i></div></div>`;
}

function priceNote(L) {
  const p = S.profile, n = L.rows.length, lp = LIVE_PRICES[p.store];
  if (!L.ownCount && !L.liveCount) return `Alle Preise sind Schätzwerte für ${STORES[p.store].name}. Tippe in der Liste auf einen Preis, um ihn zu korrigieren.`;
  if (L.liveCount + L.ownCount === n) return `Alle Preise sind echt: ${L.liveCount} ${lp.label.replace('-Preis', '')}-Preise (Stand ${lp.date})${L.ownCount ? ` und ${L.ownCount} eigene` : ''}. Es zählen die ganzen Packungen, die du kaufen musst.`;
  const parts = [];
  if (L.liveCount) parts.push(`${L.liveCount} echte ${lp.label.replace('-Preis', '')}-Preise (Stand ${lp.date})`);
  if (L.ownCount) parts.push(`${L.ownCount} eigene`);
  return `${parts.join(', ')} von ${n} Preisen, der Rest sind Schätzwerte.`;
}

function planTab() {
  const p = S.profile;
  if (!S.plan || !S.plan.ids.length) return `<div class="card"><p>Mit deinen Angaben gibt es keine passenden Rezepte. Versuche, Allergien oder Ernährung zu lockern oder weitere Geräte anzugeben.</p><button class="primary" data-act="edit">Angaben ändern</button></div>`;
  const L = buildList(S.plan.ids, p);
  const keep = (S.plan.keep || []).filter(id => S.plan.ids.includes(id)), rest = S.plan.ids.length - keep.length;
  const rerollLabel = !keep.length ? 'Alle neu würfeln' : rest === 0 ? 'Alle Gerichte behalten' : rest === 1 ? 'Das übrige Gericht neu würfeln' : `Die übrigen ${rest} neu würfeln`;
  return summaryCard(L) +
    (S.plan.short ? `<p class="hint">Nur ${S.plan.poolSize} passende Rezepte gefunden, daher weniger Gerichte als gewünscht.</p>` : '') +
    (S.plan.fill ? `<p class="hint">Für deine Richtung gab es nicht genug passende Rezepte, den Rest habe ich bunt aufgefüllt.</p>` : '') +
    `<h2>Rezepte</h2>` +
    (S.old ? '' : `<div class="chips mood">${chip('mood', '*', 'Bunt', !(p.cuisines || []).length)}${Object.entries(CUISINES).map(([k, n]) => chip('mood', k, n, (p.cuisines || []).includes(k))).join('')}</div>`) +
    (keep.length || S.old ? '' : `<p class="hint hint-top">Tippe auf das Herz, um ein Gericht zu behalten.</p>`) +
    S.plan.ids.map(id => { const r = R[id], kept = keep.includes(id); return `<article class="recipe ${kept ? 'kept' : ''}" data-act="open" data-v="${id}">
      <div class="rtop"><h3>${esc(r.n)}${isFav(id) ? ` <span class="favmark" title="Favorit">${icon('star')}</span>` : ''}</h3>${S.old ? '' : `<button class="heart ${kept ? 'on' : ''}" data-act="keep" data-v="${id}" aria-pressed="${kept}" aria-label="${kept ? 'Nicht mehr behalten' : 'Gericht behalten'}">${icon('heart')}</button>`}</div>
      <div class="tags"><span class="k-${r.kind[0]}">${kindText(r)}</span><span>${r.t} Min.</span><span>ca. ${r.kcal} kcal</span><span class="d-${r.diet}">${r.diet === 'alles' ? 'mit Fleisch/Fisch' : r.diet}</span>${isNope(id) ? '<span class="nopetag">aussortiert</span>' : ''}</div></article>`; }).join('') +
    (S.old ? '' : `<button class="secondary" data-act="reroll" ${rest === 0 ? 'disabled' : ''}>🎲 ${rerollLabel}</button>`) + compareCard();
}

// Derselbe Plan, durchgerechnet für alle Supermärkte (eigene Preise zählen mit)
function compareCard() {
  const p = S.profile;
  const rows = Object.keys(STORES).map(k => { const L = buildList(S.plan.ids, { ...p, store: k }); return { k, total: L.total, real: L.liveCount + L.ownCount, n: L.rows.length }; }).sort((a, b) => a.total - b.total);
  const max = rows[rows.length - 1].total || 1;
  return `<h2>Derselbe Plan im Vergleich</h2><div class="card list">${rows.map((r, i) => `
    <button class="cmprow ${r.k === p.store ? 'on' : ''}" data-act="switchStore" data-v="${r.k}"><span class="cn">${STORES[r.k].name}${r.real === r.n ? '<em>echte Preise</em>' : r.real ? `<em class="est">teils echt (${r.real}/${r.n})</em>` : '<em class="est">geschätzt</em>'}</span><span class="cbar"><i style="width:${Math.round(r.total / max * 100)}%"></i></span><b>${eur(r.total)}</b></button>`).join('')}</div>
    <p class="hint">Tippe auf einen Supermarkt, um dorthin zu wechseln. Deine eigenen Preise zählen mit. Nur „echte Preise" sind mit den echten Packungen gerechnet, teils oder ganz geschätzte Märkte sind nicht direkt vergleichbar.</p>`;
}

function listTab() {
  if (!S.plan || !S.plan.ids.length) return `<div class="card"><p>Noch kein Plan vorhanden.</p></div>`;
  const p = S.profile, L = buildList(S.plan.ids, p);
  const done = L.rows.filter(r => S.checked[r.k]).length;
  const groups = CATS.map(c => [c, L.rows.filter(r => r.it.cat === c).sort((a, b) => a.it.name.localeCompare(b.it.name))]).filter(([, r]) => r.length);
  return summaryCard(L) +
    `<div class="progress">${done} von ${L.rows.length} erledigt</div>` +
    groups.map(([c, rows]) => `<h2>${c}</h2><div class="card list">${rows.map(r => `
      <div class="item ${S.checked[r.k] ? 'done' : ''}" data-act="check" data-v="${r.k}">
        <span class="box">${S.checked[r.k] ? '✓' : ''}</span>
        <div class="grow">
          <div class="l1"><span class="nm">${esc(r.it.name)}</span><i class="lead"></i><button class="pr" data-act="price" data-v="${r.k}" aria-label="Preis korrigieren">${eur(r.cost)}</button></div>
          <div class="meta">benötigt ${fmtQty(r.it, r.q)}, kaufen: ${r.packs} × ${r.txt}</div>
          <div class="l3"><span class="src ${r.own || r.live ? 'real' : ''}">${r.own ? 'dein Preis' : r.live ? LIVE_PRICES[p.store].label : 'geschätzt'}</span><button class="have" data-act="have" data-v="${r.k}" aria-label="Habe ich schon">hab ich</button></div>
        </div>
      </div>`).join('')}</div>`).join('') +
    (L.home.length ? `<h2>Schon zu Hause</h2><div class="card"><p class="meta">${L.home.map(h => esc(h.it.name)).join(', ')}</p></div>` : '') +
    `<button class="secondary" data-act="share">Liste teilen / kopieren</button>`;
}

function meTab() {
  const p = S.profile;
  const row = (l, v) => `<div class="kv"><span>${l}</span><b>${esc(v)}</b></div>`;
  return `<div class="card">${row('Supermarkt', STORES[p.store].name)}${row('Personen', p.persons)}${row('Budget', eur(p.budget))}${row('Gerichte', p.dishes)}${row('Mahlzeiten', p.meals.map(k => KIND_LABEL[k]).join(', '))}${row('Richtung', (p.cuisines || []).map(k => CUISINES[k]).join(', ') || 'bunt gemischt')}${row('Ernährung', p.diet)}${row('Allergien', p.allergies.join(', ') || 'keine')}${row('Geräte', p.devices.map(d => DEVICES[d]).join(', '))}${row('Vorräte', p.pantry.map(k => C[k].name).join(', ') || 'keine')}</div>
    ${Object.keys(S.prices[p.store] || {}).length ? `<div class="card">${row('Eigene Preise (' + STORES[p.store].name + ')', Object.keys(S.prices[p.store]).length)}<button class="secondary" data-act="clearPrices">Eigene Preise für ${STORES[p.store].name} löschen</button></div>` : ''}
    <div class="card"><div class="lbl" style="font-size:16px;color:var(--ink)">Favoriten</div>
      ${(S.favs || []).length ? (S.favs || []).map(id => `<div class="favrow"><button class="favname" data-act="open" data-v="${id}">${esc(R[id].n)}</button><button class="favx" data-act="fav" data-v="${id}" aria-label="Aus Favoriten entfernen">${icon('star')}</button></div>`).join('') : `<p class="meta" style="margin:8px 0 0">Noch keine. Öffne ein Rezept und tippe auf „Als Favorit merken".</p>`}</div>
    ${(S.nope || []).length ? `<div class="card"><div class="lbl" style="font-size:16px;color:var(--ink)">Aussortiert</div>
      ${S.nope.map(id => `<div class="favrow"><button class="favname" data-act="open" data-v="${id}">${esc(R[id].n)}</button><button class="unnope" data-act="nope" data-v="${id}">Wieder zulassen</button></div>`).join('')}</div>` : ''}
    <div class="card"><div class="lbl" style="font-size:16px;color:var(--ink)">Design</div>
      <div class="seg" role="group" aria-label="Design">${[['hell', 'Hell'], ['dunkel', 'Dunkel'], ['auto', 'Automatisch']].map(([k, l]) => `<button class="${(S.theme || 'hell') === k ? 'on' : ''}" data-act="theme" data-v="${k}">${l}</button>`).join('')}</div></div>
    <button class="primary" data-act="edit">Angaben ändern</button>
    <p class="hint">Alle Daten bleiben nur auf diesem Gerät. Rezepte: ${Object.keys(R).length} feste Rezepte.</p>`;
}

function priceSheetView() {
  const k = ui.priceEdit, it = C[k], p = S.profile, cur = packPrice(k, p), own = ownPrice(k, p) != null;
  return `<div class="backdrop" data-act="closePrice"></div><section class="sheet upper">
    <div class="shead"><h2>${esc(it.name)}</h2><button class="ghost" data-act="closePrice">Abbrechen</button></div>
    <p class="sub">Was kostet eine Packung (${packText(k, p)}) bei ${STORES[p.store].name}?</p>
    <div class="priceform"><input id="pinp" type="text" inputmode="decimal" autocomplete="off" value="${cur.toFixed(2).replace('.', ',')}" aria-label="Preis in Euro"><span>€</span></div>
    <button class="primary" data-act="savePrice">Preis speichern</button>
    ${own ? `<button class="secondary" data-act="resetPrice">${livePrice(k, p) != null ? `Zurück zum ${LIVE_PRICES[p.store].label} (${eur(livePrice(k, p))})` : `Zurück zur Schätzung (${eur(estPrice(k, p))})`}</button>` : ''}
    <p class="hint">Der Preis wird für ${STORES[p.store].name} gemerkt und gilt auch bei künftigen Plänen.</p></section>`;
}

// Passendes Gericht-Symbol aus dem Namen, Zutaten-Symbole aus dem Schlüssel
const DISH_RULES = [
  [/pizza/i, '🍕'], [/suppe|eintopf/i, '🥣'], [/curry|dal\b|tikka|masala/i, '🍛'], [/wrap|fajita|taco|quesadilla|enchilada|burrito/i, '🌯'],
  [/nachos/i, '🧀'], [/pita|gyros/i, '🥙'], [/spaghetti|nudel|penne|pasta|mac and|lasagne|gnocchi|spätzle/i, '🍝'], [/salat|mezze|bowl/i, '🥗'],
  [/pfannkuchen|french toast/i, '🥞'], [/porridge|oats|müsli|quark/i, '🥣'], [/kartoffel|puffer|gratin/i, '🥔'], [/omelett|rührei|frittata|shakshuka|spiegelei/i, '🍳'],
  [/toast|brot|bruschetta|brötchen/i, '🥪'], [/lachs|fisch/i, '🐟'], [/reis|couscous/i, '🍚'], [/chili/i, '🌶️'], [/hähnchen/i, '🍗'], [/feta|halloumi|käse/i, '🧀'],
];
const dishEmoji = r => (DISH_RULES.find(([re]) => re.test(r.n)) || [0, '🍽️'])[1];
const ING_EMO = {
  zwiebel: '🧅', knoblauch: '🧄', tomate: '🍅', paprika: '🫑', gurke: '🥒', karotte: '🥕', kartoffel: '🥔', suesskartoffel: '🍠', zucchini: '🥒', brokkoli: '🥦',
  champignon: '🍄', lauch: '🥬', salat: '🥬', zitrone: '🍋', apfel: '🍎', banane: '🍌', milch: '🥛', butter: '🧈', eier: '🥚', kaese: '🧀', mozzarella: '🧀', feta: '🧀',
  joghurt: '🥛', sahne: '🥛', parmesan: '🧀', tofu: '⬜', hafermilch: '🥛', hack: '🥩', haehnchen: '🍗', speck: '🥓', lachs: '🐟', spinat: '🥬', gemuesemix: '🥦',
  brot: '🍞', baguette: '🥖', wraps: '🌯', spaghetti: '🍝', penne: '🍝', reis: '🍚', couscous: '🌾', haferflocken: '🌾', mehl: '🌾', zucker: '🍬', linsen: '🫘',
  erdnussbutter: '🥜', walnuss: '🌰', honig: '🍯', tomaten_dose: '🥫', tomatenmark: '🥫', kichererbsen: '🫘', kidneybohnen: '🫘', mais: '🌽', kokosmilch: '🥥',
  thunfisch: '🐟', salz: '🧂', pfeffer: '🧂', oel: '🫒', essig: '🍶', paprikapulver: '🌶️', curry: '🍛', zimt: '🌿', kraeuter: '🌿', bruehe: '🍲', sojasauce: '🍶',
  lasagneplatten: '🍝', spaetzle: '🍝', gnocchi: '🥔', frischkaese: '🧀', quark: '🥛', wuerstchen: '🌭', kochschinken: '🥓', fischstaebchen: '🐟', erbsen: '🫛',
  blumenkohl: '🥦', toastbrot: '🍞', broetchen: '🥖', pesto: '🌿', passata: '🥫', weisse_bohnen: '🫘', marmelade: '🍓', muesli: '🥣', apfelmus: '🍎',
  roestzwiebeln: '🧅', hummus: '🫘', bechamel: '🥛', kartoffelpueree: '🥔', kartoffelsalat: '🥔', mie_nudeln: '🍜', teriyaki: '🍶', suess_sauer: '🥫',
  sweetchili: '🌶️', currypaste: '🌶️', fruehlingszwiebel: '🧅', fruehlingsrollen: '🥟', ananas: '🍍', tikka_sauce: '🥫', falafel: '🧆', kreuzkuemmel: '🌿',
  tortillachips: '🌽', salsa: '🥫', tacoschalen: '🌮', avocado: '🥑', halloumi: '🧀', oliven: '🫒', tzatziki: '🥛', gyros: '🥩', pita: '🫓',
};
const DEV_EMO = { herd: '🍳', backofen: '♨️', mikrowelle: '📡', airfryer: '💨', mixer: '🌀', wasserkocher: '☕' };

function sheetView() {
  const r = R[ui.sheet], p = S.profile, sc = p.persons / 2, done = ui.stepsDone || (ui.stepsDone = {});
  const dev = r.dev.length ? r.dev.map(g => g.split('|').map(d => KLABEL[d] || DEVICES[d]).join(' oder ')).join(' + ') : 'Kein Gerät nötig';
  const devIc = r.dev.length ? r.dev.map(g => DEV_EMO[g.split('|')[0]] || '🔥').join(' ') : '👌';
  // Zutaten, die auch in anderen Gerichten des Plans vorkommen (eine Packung reicht dann für mehrere)
  const others = (S.plan?.ids || []).filter(id => id !== r.id);
  const shared = k => { const n = others.filter(id => R[id].ing.some(([x]) => x === k)).map(id => R[id].n.replace(/ \(vegan\)$/, '')); return n.length ? `<small class="share">auch in: ${esc(n.slice(0, 2).join(', '))}${n.length > 2 ? ' + ' + (n.length - 2) + ' weiteren' : ''}</small>` : ''; };
  const cu = [...r.cuisine].map(c => CUISINES[c]).filter(Boolean)[0];
  return `<div class="backdrop" data-act="close"></div><section class="sheet"><div class="grab"></div>
    <div class="dtitle"><div class="dtop"><div class="dsub">${[kindText(r), cu].filter(Boolean).join(' · ')}</div><button class="ghost" data-act="close">Fertig</button></div><h2>${esc(r.n)}</h2></div>
    <div class="facts"><div><span>⏱️</span><b>${r.t} Min.</b></div><div><span>🍽️</span><b>${p.persons} ${p.persons === 1 ? 'Portion' : 'Portionen'}</b></div><div><span>⚡</span><b>ca. ${r.kcal}<small>kcal pro Portion</small></b></div><div><span>${devIc}</span><b>${esc(dev)}</b></div></div>
    <button class="favbtn ${isFav(r.id) ? 'on' : ''}" data-act="fav" data-v="${r.id}" aria-pressed="${isFav(r.id)}">${icon('star')}${isFav(r.id) ? 'Favorit' : 'Als Favorit merken'}</button>
    <button class="nopebtn ${isNope(r.id) ? 'on' : ''}" data-act="nope" data-v="${r.id}" aria-pressed="${isNope(r.id)}">${icon('nope')}${isNope(r.id) ? 'Aussortiert' : 'Nicht mehr vorschlagen'}</button>
    ${isNope(r.id) ? '<p class="hint">Dieses Gericht wird nicht mehr ausgewählt. Tippe noch einmal, um das rückgängig zu machen.</p>' : ''}
    <h3>Zutaten</h3><ul class="ing">${r.ing.map(([k, q]) => `<li class="${atHome(p, k) ? 'home' : ''}"><i>${ING_EMO[k] || '•'}</i><span>${esc(C[k].name)}${atHome(p, k) ? ' <em>zu Hause</em>' : shared(k)}</span><b>${fmtQty(C[k], q * sc)}</b></li>`).join('')}</ul>
    <h3>Zubereitung</h3><ol class="steps">${r.st.map((s, i) => `<li class="${done[r.id + i] ? 'done' : ''}" data-act="stepdone" data-v="${r.id}|${i}"><i>${done[r.id + i] ? '✓' : i + 1}</i><span>${esc(s)}</span></li>`).join('')}</ol>
    <p class="hint dend">Tippe einen Schritt an, um ihn abzuhaken.</p></section>`;
}

// ---------- Aktionen ----------
const LIMITS = { persons: [1, 10, 1], budget: [5, 500, 5], dishes: [1, 7, 1] };
const toggle = (arr, v) => { const i = arr.indexOf(v); i < 0 ? arr.push(v) : arr.splice(i, 1); };

const actions = {
  store: v => { S.profile.store = v; },
  inc: v => { const [, mx, st] = LIMITS[v]; S.profile[v] = Math.min(mx, S.profile[v] + st); },
  dec: v => { const [mn, , st] = LIMITS[v]; S.profile[v] = Math.max(mn, S.profile[v] - st); },
  diet: v => { S.profile.diet = v; },
  theme: v => { S.theme = v; },
  meal: v => { const m = S.profile.meals; if (m.includes(v)) { if (m.length > 1) m.splice(m.indexOf(v), 1); } else m.push(v); },
  cuisine: v => toggle(S.profile.cuisines, v),
  mood: v => { const c = S.profile.cuisines; if (v === '*') c.length = 0; else toggle(c, v); actions.reroll(); },
  allergy: v => toggle(S.profile.allergies, v),
  device: v => toggle(S.profile.devices, v),
  pantry: v => toggle(S.profile.pantry, v),
  back: () => {
    if (ui.step > 0) ui.step--;
    else { ui.wizard = false; if (S.pending) { Object.assign(S, S.pending); S.pending = null; } } // abgebrochen: alles wie vorher
    ui.resetScroll = true;
  },
  next: () => {
    if (ui.step < STEPS.length - 1) { ui.step++; ui.resetScroll = true; return; }
    S.onboarded = true; ui.wizard = false; ui.tab = 'plan'; createPlan(); ui.resetScroll = true;
  },
  tab: v => { ui.tab = v; ui.resetScroll = true; },
  week: v => { if ((v === 'alt') !== S.old) { swapWeek(); ui.resetScroll = true; } },
  edit: () => { thisWeek(); ui.wizard = true; ui.step = 0; ui.resetScroll = true; },
  restart: () => { thisWeek(); S.pending = snapshot(); actions.edit(); },
  skip: () => { ui.wizard = false; ui.tab = 'plan'; createPlan(); ui.resetScroll = true; },
  switchStore: v => {
    S.profile.store = v;
    if (S.plan) S.plan.over = buildList(S.plan.ids, S.profile).total > S.profile.budget;
    flash('Jetzt bei ' + STORES[v].name);
  },
  reroll: () => {
    const keep = (S.plan.keep || []).filter(id => S.plan.ids.includes(id));
    if (keep.length >= S.plan.ids.length) return flash('Alle Gerichte sind behalten.');
    newPlan(keep); ui.resetScroll = true;
  },
  fav: v => { S.favs = S.favs || []; toggle(S.favs, v); if (isFav(v)) S.nope = (S.nope || []).filter(id => id !== v); },
  nope: v => {
    S.nope = S.nope || []; toggle(S.nope, v);
    if (!isNope(v)) return;
    S.favs = (S.favs || []).filter(id => id !== v);
    [S.plan, S.other?.plan].forEach(pl => { if (pl?.keep) pl.keep = pl.keep.filter(id => id !== v); });
  },
  keep: v => { S.plan.keep = S.plan.keep || []; toggle(S.plan.keep, v); },
  open: v => { ui.sheet = v; },
  close: () => { ui.sheet = null; ui.stepsDone = {}; },
  stepdone: v => { const [id, i] = v.split('|'); ui.stepsDone = ui.stepsDone || {}; ui.stepsDone[id + i] = !ui.stepsDone[id + i]; },
  check: v => { S.checked[v] = !S.checked[v]; },
  have: v => { if (!atHome(S.profile, v)) S.have.push(v); },
  price: v => { ui.priceEdit = v; ui.focusPrice = true; },
  closePrice: () => { ui.priceEdit = null; },
  savePrice: () => {
    const val = parseFloat(String(document.getElementById('pinp').value).replace(',', '.'));
    if (!isFinite(val) || val <= 0 || val > 500) return flash('Bitte einen gültigen Preis eingeben.');
    const st = S.profile.store; S.prices[st] = S.prices[st] || {};
    S.prices[st][ui.priceEdit] = Math.round(val * 100) / 100; ui.priceEdit = null;
    if (S.plan) S.plan.over = buildList(S.plan.ids, S.profile).total > S.profile.budget;
  },
  resetPrice: () => { const st = S.profile.store; if (S.prices[st]) delete S.prices[st][ui.priceEdit]; ui.priceEdit = null; },
  clearPrices: () => { if (confirm('Alle eigenen Preise für ' + STORES[S.profile.store].name + ' löschen?')) delete S.prices[S.profile.store]; },
  share: () => {
    const L = buildList(S.plan.ids, S.profile);
    const text = 'Einkaufsliste (' + STORES[S.profile.store].name + ')\n' + CATS.map(c => {
      const rows = L.rows.filter(r => r.it.cat === c); if (!rows.length) return '';
      return '\n' + c + '\n' + rows.map(r => `- ${r.it.name}: ${r.packs} × ${r.txt}`).join('\n');
    }).join('') + '\n\nGeschätzt: ' + eur(L.total);
    if (navigator.share) navigator.share({ text }).catch(() => {});
    else if (navigator.clipboard) navigator.clipboard.writeText(text).then(() => flash('Liste kopiert'));
  },
};

app.addEventListener('click', e => {
  const el = e.target.closest('[data-act]'); if (!el || el.disabled) return;
  e.stopPropagation();
  const a = el.dataset.act; if (!actions[a]) return;
  actions[a](el.dataset.v);
  // Änderungen am Plan durch "hab ich" → Liste neu berechnen (Plan bleibt)
  save(); render();
});
// Klick auf Button innerhalb eines Rezeptkarten-Containers soll nicht zusätzlich das Rezept öffnen
app.addEventListener('click', () => {}, true);

if ('serviceWorker' in navigator && !['localhost', '127.0.0.1'].includes(location.hostname)) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
if (!ui.wizard && !S.plan && S.onboarded) newPlan();
render();
