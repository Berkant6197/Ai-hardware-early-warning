const routes = {
  genel: ['Genel bakış', 'overview', './studio-overview.js'],
  canli: ['Canlı izleme', 'pulse', './studio-overview.js'],
  donanim: ['Donanım', 'chip', './studio-overview.js'],
  gecmis: ['Geçmiş ve analiz', 'history', './studio-history.js'],
  uyarilar: ['Uyarı merkezi', 'bell', './studio-alerts.js'],
  raporlar: ['Sağlık raporları', 'report', './studio-alerts.js'],
  modeller: ['Modeller', 'models', './studio-models.js'],
  asistan: ['Yapay zekâ asistanı', 'spark', './studio-assistant.js'],
  ayarlar: ['Ayarlar', 'settings'],
};

const paths = {
  models: 'M3 20h18 M5 16v-4h3v4z M11 16V8h3v8z M17 16V4h3v12z',
  overview: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  pulse: 'M2 12h5l3-7 4 14 3-7h5',
  chip: 'M7 7h10v10H7z M10 10h4v4h-4z M4 9h3m-3 6h3m10-6h3m-3 6h3M9 4v3m6-3v3m-6 10v3m6-3v3',
  history: 'M3 3v18h18 M6 15l4-5 4 2 6-7',
  bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9 M10 21h4',
  report: 'M6 3h8l4 4v14H6z M14 3v5h4 M9 12h6 M9 16h6',
  spark: 'M12 2l2.5 7.5L22 12l-7.5 2.5L12 22l-2.5-7.5L2 12l7.5-2.5L12 2z',
  settings: 'M4 6h16 M4 12h16 M4 18h16 M8 4v4m8 2v4m-6 2v4',
  collapse: 'M3 4h18v16H3z M9 4v16 M16 9l-3 3 3 3',
  device: 'M3 4h18v13H3z M8 21h8 M12 17v4',
};

const byId = (id) => document.getElementById(id);
const storage = {
  get(key) { try { return localStorage.getItem('studio.' + key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem('studio.' + key, value); } catch { /* optional preferences */ } },
};
const icon = (name) => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + paths[name] + '"/></svg>';
const shell = byId('app-shell');
const workspace = byId('workspace-view');
const drawer = byId('assistant-drawer');
const subscribers = new Set();
let state = { latest: null, health: null, alerts: { active: [], history: [] }, connected: null };
let host = null;
let refreshRunning = false;
let detailRefreshRunning = false;
let lastDetails = 0;
let socket;
let routeKey;
let pageController;
let pageCleanup;
let drawerController;
let drawerCleanup;
let drawerOpener;

async function api(path, options = {}) {
  const { body, method = body === undefined ? 'GET' : 'POST', signal, ...rest } = options;
  const timeout = AbortSignal.timeout(method === 'GET' ? 12_000 : 45_000);
  const response = await fetch('/api/' + path.replace(/^\/+/, ''), {
    ...rest, method, signal: signal ? AbortSignal.any([signal, timeout]) : timeout, cache: 'no-store',
    ...(body === undefined ? {} : {
      headers: { 'Content-Type': 'application/json', ...rest.headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  });
  if (!response.ok) throw new Error('İstek tamamlanamadı (HTTP ' + response.status + ').');
  const payload = await response.text();
  return payload ? JSON.parse(payload) : null;
}

function publish(change) {
  state = { ...state, ...change };
  const { latest, connected } = state;
  const fresh = latest?.dataStatus === 'CURRENT';
  const connection = byId('connection');
  const label = connected === null ? 'Bağlanıyor' : connected === false ? 'Bağlantı kesildi' :
    fresh ? 'Canlı ölçüm' : latest ? 'Ölçüm eski' : 'Ölçüm bekleniyor';
  if (connection.textContent !== label) connection.textContent = label;
  connection.dataset.tone = connected === false ? 'offline' : fresh ? 'good' : 'neutral';
  byId('device-name').textContent = host || 'Bu bilgisayar';
  byId('device-detail').textContent = latest?.gpuName ?? 'Yerel telemetri';
  const sampleTime = byId('sample-time');
  sampleTime.hidden = !latest?.timestampIso;
  if (latest?.timestampIso) {
    sampleTime.dateTime = latest.timestampIso;
    sampleTime.textContent = new Date(latest.timestampIso).toLocaleTimeString('tr-TR');
  }
  const count = state.alerts.active.filter((alert) => alert.severity !== 'INFO').length;
  byId('alert-count').hidden = count === 0;
  byId('alert-count').textContent = count;
  for (const subscriber of subscribers) {
    try { subscriber(state); } catch (error) { console.error(error); }
  }
}

function subscribe(fn, signal) {
  subscribers.add(fn);
  const dispose = () => subscribers.delete(fn);
  signal.addEventListener('abort', dispose, { once: true });
  fn(state);
  return dispose;
}

async function refreshDetails(force = false) {
  if (!host || detailRefreshRunning || (!force && Date.now() - lastDetails < 10_000)) return;
  const requestedHost = host;
  const query = '?host=' + encodeURIComponent(requestedHost);
  detailRefreshRunning = true;
  try {
    const [health, alerts] = await Promise.all([
      api('analysis/health-score' + query), api('analysis/alerts/groups' + query),
    ]);
    if (requestedHost === host) {
      lastDetails = Date.now();
      publish({ health, alerts });
    }
  } catch { /* live readings remain usable while analysis is unavailable */ }
  finally { detailRefreshRunning = false; }
}

function acceptSnapshot(latest) {
  if (!latest && state.latest && socket?.connected) return;
  const changedHost = latest?.host && latest.host !== host;
  if (changedHost) {
    host = latest.host;
    lastDetails = 0;
  }
  if (!changedHost && Date.parse(latest?.timestampIso) < Date.parse(state.latest?.timestampIso)) return;
  publish({ latest, connected: true, ...(changedHost ? { health: null, alerts: { active: [], history: [] } } : {}) });
  if (changedHost) void renderRoute(true);
  void refreshDetails();
}

async function refresh() {
  if (refreshRunning || document.hidden) return;
  refreshRunning = true;
  try {
    const query = host ? '?host=' + encodeURIComponent(host) : '';
    acceptSnapshot(await api('telemetry/latest' + query));
  } catch { publish({ connected: false }); }
  finally { refreshRunning = false; }
}

function connect() {
  if (socket || typeof window.io !== 'function' || document.hidden) return;
  socket = window.io({ transports: ['websocket', 'polling'] });
  socket.on('connect', refresh);
  socket.on('disconnect', refresh);
  socket.on('telemetry:update', (latest) => {
    if (!document.hidden && (!host || latest.host === host)) acceptSnapshot(latest);
  });
  socket.on('telemetry:alert', (alert) => {
    if (!document.hidden && alert.host === host) void refreshDetails(true);
  });
}

function go(route, params = {}) {
  const query = new URLSearchParams(params);
  const hash = route + (query.size ? '?' + query : '');
  if (location.hash.slice(1) === hash) void renderRoute(true);
  else location.hash = hash;
}

function context(route, params, controller) {
  const signal = controller.signal;
  return { route, host, params, signal, go, api: (path, options) => api(path, {
    ...options, signal: options?.signal ? AbortSignal.any([signal, options.signal]) : signal,
  }),
    subscribe: (fn) => subscribe(fn, signal), refresh: () => refreshDetails(true) };
}

function showMessage(root, message) {
  const panel = document.createElement('p');
  panel.className = 'panel empty';
  panel.textContent = message;
  root.replaceChildren(panel);
}

function mountSettings(root, ctx) {
  root.innerHTML = '<div class="page-heading"><h1>Ayarlar</h1></div><section class="panel studio-settings"><h2>Görünüm</h2><label><span><strong>Dar menü</strong><small>Gezinti alanında simgeleri göster.</small></span><input type="checkbox" name="compact"></label><label><span><strong>Hareketi azalt</strong><small>Panel geçişlerini ve animasyonları azalt.</small></span><input type="checkbox" name="motion"></label></section><section class="panel studio-settings"><h2>Bağlantı</h2><p id="settings-connection">Ölçüm bekleniyor</p></section>';
  const compact = root.querySelector('[name=compact]');
  const motion = root.querySelector('[name=motion]');
  compact.checked = shell.dataset.collapsed === 'true';
  motion.checked = document.documentElement.dataset.motion === 'reduced';
  compact.onchange = () => setCollapsed(compact.checked);
  motion.onchange = () => {
    storage.set('motion', motion.checked ? 'reduced' : 'auto');
    document.documentElement.dataset.motion = motion.checked ? 'reduced' : 'auto';
  };
  ctx.subscribe(({ latest, connected }) => {
    root.querySelector('#settings-connection').textContent = connected === false ? 'Yerel API’ye ulaşılamıyor.' :
      latest?.host ? 'İzlenen cihaz · ' + latest.host : 'Ölçüm bekleniyor';
  });
}

async function renderRoute(force = false) {
  if (location.hash === '#workspace-view') return;
  const [requested, query] = location.hash.slice(1).split('?');
  const route = Object.hasOwn(routes, requested) ? requested : 'genel';
  const key = route + '?' + (query ?? '');
  if (!force && key === routeKey) return;
  const first = routeKey === undefined;
  routeKey = key;
  pageController?.abort();
  if (typeof pageCleanup === 'function') pageCleanup();
  pageCleanup = undefined;
  const controller = new AbortController();
  pageController = controller;
  const [title, , modulePath] = routes[route];
  for (const link of byId('side-nav').querySelectorAll('a')) {
    if (link.dataset.route === route) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  byId('breadcrumb').textContent = title;
  document.title = title + ' · Donanım İzleyici';
  workspace.dataset.route = route;
  showMessage(workspace, 'Sayfa yükleniyor…');
  if (!first && !force) {
    window.scrollTo(0, 0);
    workspace.focus({ preventScroll: true });
  }
  try {
    const mount = modulePath ? (await import(modulePath)).mount : mountSettings;
    if (controller.signal.aborted) return;
    workspace.replaceChildren();
    pageCleanup = mount(workspace, context(route, new URLSearchParams(query), controller));
    workspace.classList.remove('page-enter');
    requestAnimationFrame(() => { if (!controller.signal.aborted) workspace.classList.add('page-enter'); });
  } catch (error) {
    if (controller.signal.aborted) return;
    showMessage(workspace, 'Bu sayfa yüklenemedi.');
    console.error(error);
  }
}

function setCollapsed(collapsed) {
  storage.set('collapsed', String(collapsed));
  shell.dataset.collapsed = String(collapsed);
  const button = byId('toggle-sidebar');
  button.setAttribute('aria-expanded', String(!collapsed));
  button.setAttribute('aria-label', collapsed ? 'Menüyü genişlet' : 'Menüyü daralt');
  const preference = workspace.querySelector('.studio-settings [name=compact]');
  if (preference) preference.checked = collapsed;
}

for (const [name, [label, glyph]] of Object.entries(routes)) {
  const link = document.createElement('a');
  link.href = '#' + name;
  link.dataset.route = name;
  link.title = label;
  const count = name === 'uyarilar' ? '<span class="nav-badge" id="alert-count" hidden></span>' : '';
  link.innerHTML = '<span class="nav-icon">' + icon(glyph) + '</span><span class="nav-label">' + label + '</span>' + count;
  byId('side-nav').append(link);
}
byId('brand-mark').innerHTML = icon('pulse');
byId('device-icon').innerHTML = icon('device');
byId('toggle-sidebar').innerHTML = icon('collapse');
byId('toggle-sidebar').onclick = () => setCollapsed(shell.dataset.collapsed !== 'true');
setCollapsed(storage.get('collapsed') === 'true');
document.documentElement.dataset.motion = storage.get('motion') ?? 'auto';
document.documentElement.dataset.visibility = document.visibilityState;

byId('quick-assistant').onclick = async (event) => {
  drawerOpener = event.currentTarget;
  const root = byId('assistant-drawer-content');
  drawer.showModal();
  showMessage(root, 'Asistan yükleniyor…');
  const controller = new AbortController();
  drawerController = controller;
  try {
    const { mount } = await import('./studio-assistant.js');
    if (controller.signal.aborted) return;
    root.replaceChildren();
    drawerCleanup = mount(root, { ...context('asistan', new URLSearchParams(), controller), compact: true });
  } catch { if (!controller.signal.aborted) showMessage(root, 'Asistan yüklenemedi.'); }
};
drawer.addEventListener('close', () => {
  drawerController?.abort();
  if (typeof drawerCleanup === 'function') drawerCleanup();
  byId('assistant-drawer-content').replaceChildren();
  drawerOpener?.focus();
});
window.addEventListener('hashchange', () => { if (drawer.open) drawer.close(); void renderRoute(); });
document.querySelector('.skip-link').addEventListener('click', (event) => {
  event.preventDefault();
  workspace.focus();
});
document.addEventListener('visibilitychange', () => {
  document.documentElement.dataset.visibility = document.visibilityState;
  if (!document.hidden) { connect(); void refresh(); }
  else if (socket) { socket.disconnect(); socket = undefined; }
});
void renderRoute();
window.addEventListener('load', connect, { once: true });
connect();
void refresh();
setInterval(() => {
  const age = Date.now() - Date.parse(state.latest?.timestampIso);
  if (!socket?.connected || age > 12_000 || !state.latest) void refresh();
}, 6_000);
