let currentPage = 'eew';
let settings = {};
let allEEWData = [];
let allEQData = [];
let previousPage = 'eew';

function t(key, ...args) {
  return window.electronAPI.t(key, ...args);
}

let toastTimer = null;
function showToast(message, type = 'error', duration = 2600) {
  const el = document.getElementById('app-toast');
  if (!el) return;
  el.textContent = message;
  el.className = `app-toast show ${type}`;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('show');
  }, duration);
}

function showConfirmDialog(message, callback) {
  const overlay = document.getElementById('app-confirm');
  const textEl = document.getElementById('app-confirm-text');
  const okBtn = document.getElementById('app-confirm-ok');
  const cancelBtn = document.getElementById('app-confirm-cancel');
  if (!overlay) {
    callback(true);
    return;
  }
  textEl.textContent = message;
  overlay.style.display = 'flex';

  const cleanup = (result) => {
    overlay.style.display = 'none';
    okBtn.onclick = null;
    cancelBtn.onclick = null;
    callback(result);
  };
  okBtn.onclick = () => cleanup(true);
  cancelBtn.onclick = () => cleanup(false);
}

function setupTitlebar() {
  const bind = (id, handler) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('click', handler);
  };
  bind('minBtn', () => window.electronAPI.winMinimize());
  bind('macMinBtn', () => window.electronAPI.winMinimize());
  bind('maxBtn', () => window.electronAPI.winToggleMaximize());
  bind('macMaxBtn', () => window.electronAPI.winToggleMaximize());
  bind('closeBtn', () => window.electronAPI.winClose());
  bind('macCloseBtn', () => window.electronAPI.winClose());

  const statusBox = document.getElementById('statusBox');
  if (statusBox) statusBox.addEventListener('click', () => runHealthCheck(true));

  if (window.electronAPI.onMaximizeChange) {
    window.electronAPI.onMaximizeChange(updateMaximizeIcon);
  }

  const titlebar = document.getElementById('titlebar');
  if (titlebar) {
    titlebar.addEventListener('dblclick', (e) => {
      if (e.target.closest('button') || e.target.closest('.status')) return;
      window.electronAPI.winToggleMaximize();
    });
  }
  updateMaximizeIcon(window.electronAPI.winIsMaximized ? window.electronAPI.winIsMaximized() : false);
}

function updateMaximizeIcon(isMaximized) {
  const btn = document.getElementById('maxBtn');
  if (!btn) return;
  btn.innerHTML = isMaximized
    ? '<svg width="11" height="11" viewBox="0 0 12 12"><rect x="2.6" y="2.6" width="6.6" height="6.6" fill="none" stroke="currentColor" stroke-width="1"/><path d="M4 2.6 V1.6 H10.4 V8 H9.4" fill="none" stroke="currentColor" stroke-width="1"/></svg>'
    : '<svg width="11" height="11" viewBox="0 0 12 12"><rect x="1.5" y="1.5" width="9" height="9" fill="none" stroke="currentColor" stroke-width="1"/></svg>';
}

let healthRunning = false;
async function runHealthCheck(manual) {
  if (healthRunning || !window.electronAPI.runHealthCheck) return;
  healthRunning = true;
  const dot = document.getElementById('statusDot');
  const textEl = document.getElementById('statusText');
  const pingEl = document.getElementById('statusPing');
  dot.className = 'status-dot checking';
  textEl.textContent = manual ? t('status.checking') : t('status.running');
  try {
    const r = await window.electronAPI.runHealthCheck();
    pingEl.textContent = (r.net && r.pingMs !== null) ? `${r.pingTarget} ${r.pingMs}ms` : '';
    if (r.api) {
      dot.className = 'status-dot ok';
      textEl.textContent = t('status.running');
    } else if (r.net) {
      dot.className = 'status-dot danger';
      textEl.textContent = t('status.apiError');
    } else {
      dot.className = 'status-dot danger';
      textEl.textContent = t('status.netError');
    }
  } catch (error) {
    dot.className = 'status-dot danger';
    textEl.textContent = t('status.netError');
    pingEl.textContent = '';
  } finally {
    healthRunning = false;
  }
}

// 悬浮底栏：开关强制启用；或窗口宽度达到阈值时，普通底栏自动切换为悬浮底栏
const NAV_FLOATING_MIN_WIDTH = 720;
function shouldUseFloatingNav() {
  return !!settings.floatingNav || window.innerWidth >= NAV_FLOATING_MIN_WIDTH;
}
function updateNavLayout() {
  document.body.classList.toggle('floating-nav', shouldUseFloatingNav());
  updateNavBlob(false);
}

function applyAppearance() {
  // 未设置时按当前系统给出默认值：macOS 用红绿灯，Windows/Linux 用窗口按钮
  const platformDefault = window.electronAPI.platform === 'darwin' ? 'mac' : 'windows';
  const style = settings.titleBarStyle || platformDefault;
  document.body.classList.toggle('titlebar-mac', style === 'mac');
  // 皮肤：blue / black / white；液态玻璃材质开关
  const skin = ['blue', 'black', 'white'].includes(settings.skin) ? settings.skin : 'blue';
  document.body.dataset.skin = skin;
  document.body.classList.toggle('liquid-glass', settings.liquidGlass === true);
  document.querySelectorAll('.skin-option').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.skinOption === skin);
  });
  updateNavLayout();
  const radio = document.querySelector(`input[name="titleBarStyle"][value="${style}"]`);
  if (radio) radio.checked = true;
}

// 切换皮肤：即时预览并实时持久化
function selectSkin(skin) {
  if (!['blue', 'black', 'white'].includes(skin)) return;
  if (settings.skin === skin) return;
  settings.skin = skin;
  persistSetting({ skin });
  applyAppearance();
  // 暗夜黑皮肤会切换地图底图样式，需立即刷新所有已创建的地图
  applySettingsToMaps();
}

function translatePage() {
  document.querySelectorAll('[data-i18n]').forEach(el => {
    const key = el.getAttribute('data-i18n');
    const attr = el.getAttribute('data-i18n-attr');
    if (attr) {
      el.setAttribute(attr, t(key));
    } else {
      // Only set textContent if element has no child elements (safety check)
      if (el.children.length === 0) {
        el.textContent = t(key);
      } else {
        // Element has child elements - skip to avoid destroying them
        console.warn('translatePage: skipping element with children:', key, el.tagName);
      }
    }
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
    const key = el.getAttribute('data-i18n-placeholder');
    el.placeholder = t(key);
  });
  document.title = t('app.title');
  document.documentElement.lang = window.electronAPI.getCurrentLang();
}

function changeLanguage(lang) {
  try {
    window.electronAPI.setLanguage(lang);
  } catch (error) {
    console.error('Failed to set language:', error);
  }
  settings.language = lang;
  persistSetting({ language: lang });
  translatePage();
  try {
    if (window.SeismicMap && window.SeismicMap.clearI18nCache) window.SeismicMap.clearI18nCache();
  } catch (error) {}
  if (currentPage === 'eew') {
    loadEEWHistory();
  } else if (currentPage === 'eq') {
    loadEQHistory();
  } else if (currentPage === 'map' && mapPageInited) {
    renderMapSidebar();
    updateWaveStatus();
    renderTyphoonPanel();
    applyMapOverlays();
    applyWeatherToMap();
    renderMapWeatherAlert();
  } else if (currentPage === 'weather-detail') {
    renderWeatherDetailPage();
  }
  renderFollowedCities();
}

function init() {
  document.body.classList.add('normal-mode');

  try {
    const ver = `V${window.electronAPI.getVersion()}`;
    const badge = document.getElementById('appVersionBadge');
    const about = document.getElementById('appVersionAbout');
    if (badge) badge.textContent = ver;
    if (about) about.textContent = ver;
  } catch (error) {}

  setupTitlebar();
  setupAppearancePreview();
  loadSettings();
  translatePage();
  loadEEWHistory();
  loadEQHistory();
  setupEventListeners();
  window.addEventListener('resize', updateNavLayout);
  if ('ResizeObserver' in window) {
    const navBar = document.querySelector('.nav-bar');
    if (navBar) new ResizeObserver(() => updateNavBlob(false)).observe(navBar);
  }
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => updateNavBlob(false));
  }
  runHealthCheck(true);
  setInterval(() => runHealthCheck(false), 120000);
  maybeStartOnboarding();
}

function loadSettings() {
  try {
    settings = window.electronAPI.getSettings();
    applySettings();
  } catch (error) {
    console.error('Failed to load settings:', error);
  }
}

function getEqSourcesFromSettings() {
  const raw = settings.eqSources;
  const list = Array.isArray(raw) && raw.length ? raw : [settings.eqSource || 'cenc'];
  return [...new Set(list.filter((value) => value === 'cenc' || value === 'jma'))];
}

function applySettings() {
  const eewSourceEl = document.getElementById('eewSource');
  if (eewSourceEl) eewSourceEl.value = settings.eewSource || 'cenc';
  const eqSources = getEqSourcesFromSettings();
  document.querySelectorAll('input[name="eqSources"]').forEach((box) => {
    box.checked = eqSources.includes(box.value);
  });
  document.getElementById('eewPollInterval').value = (settings.eewPollInterval || 1000) / 1000;
  document.getElementById('eewCount').value = settings.eewCount || 10;
  document.getElementById('eqPollInterval').value = (settings.eqPollInterval || 5000) / 1000;
  document.getElementById('eqCount').value = settings.eqCount || 20;
  document.getElementById('requestTimeout').value = (settings.requestTimeout || 30000) / 1000;
  loadPushSettingsUI();
  document.getElementById('minLocalIntensity').value = settings.minLocalIntensity || 0;
  document.getElementById('minEpicenterIntensity').value = settings.minEpicenterIntensity || 0;
  document.getElementById('minEQIntensity').value = settings.minEQIntensity || 0;
  document.getElementById('strongShakeIntensity').value = settings.strongShakeIntensity || 5;
  document.getElementById('criticalIntensity').value = settings.criticalIntensity || 1;
  document.getElementById('userLatitude').value = settings.userLatitude || 30.67;
  document.getElementById('userLongitude').value = settings.userLongitude || 104.07;

  const mapKeys = settings.mapApiKeys || {};
  toggleSwitchState('mapEnabled', settings.mapEnabled !== false);
  toggleSwitchState('mapPageEnabled', settings.mapPageEnabled !== false);
  toggleSwitchState('mapDetailEnabled', settings.mapDetailEnabled !== false);
  toggleSwitchState('mapAlertEnabled', settings.mapAlertEnabled !== false);
  updateMapToggleStates();
  const mapProviderEl = document.getElementById('mapProvider');
  if (mapProviderEl) mapProviderEl.value = settings.mapProvider || 'osm';
  document.getElementById('mapKeyBaidu').value = mapKeys.baidu || '';
  document.getElementById('mapKeyAmap').value = mapKeys.amap || '';
  document.getElementById('mapKeyMapbox').value = mapKeys.mapbox || '';
  document.getElementById('mapKeyGoogle').value = mapKeys.google || '';
  toggleSwitchState('mapPageNotice', settings.mapPageNotice !== false);
  toggleSwitchState('typhoonEnabled', settings.typhoonEnabled !== false);
  toggleSwitchState('terminatorEnabled', settings.terminatorEnabled === true);
  const typhoonSourceEl = document.getElementById('typhoonSource');
  if (typhoonSourceEl) typhoonSourceEl.value = settings.typhoonSource || 'taifengshuo';
  // 天气信息：主开关 / 子开关 / 数据源 / 和风天气凭据 / 关注城市
  toggleSwitchState('weatherEnabled', settings.weatherEnabled !== false);
  toggleSwitchState('weatherAlertEnabled', settings.weatherAlertEnabled !== false);
  toggleSwitchState('weatherTempEnabled', settings.weatherTempEnabled !== false);
  toggleSwitchState('weatherConditionEnabled', settings.weatherConditionEnabled !== false);
  toggleSwitchState('weatherRainEnabled', settings.weatherRainEnabled !== false);
  const weatherSourceEl = document.getElementById('weatherSource');
  if (weatherSourceEl) weatherSourceEl.value = settings.weatherSource || 'open-meteo';
  document.getElementById('qweatherApiHost').value = settings.qweatherApiHost || '';
  document.getElementById('qweatherKeyId').value = settings.qweatherKeyId || '';
  document.getElementById('qweatherDeveloperId').value = settings.qweatherDeveloperId || '';
  document.getElementById('qweatherProjectId').value = settings.qweatherProjectId || '';
  document.getElementById('qweatherPrivateKey').value = settings.qweatherPrivateKey || '';
  updateWeatherAvailability();
  renderFollowedCities();
  onMapProviderChange();

  toggleSwitchState('autoStart', getActualAutoStartState());
  toggleSwitchState('autoLocate', settings.autoLocate || false);
  toggleSwitchState('soundEnabled', settings.soundEnabled || true);
  toggleSwitchState('enableLogging', settings.enableLogging || false);
  toggleSwitchState('minimizeToTray', settings.minimizeToTray || true);
  toggleSwitchState('aiFullUrl', settings.aiFullUrl || false);
  toggleSwitchState('eewCWA', settings.eewCWA || false);
  toggleSwitchState('floatingNav', settings.floatingNav || false);
  toggleSwitchState('liquidGlass', settings.liquidGlass === true);
  applyAppearance();
  updateMapSovereigntyNotice();
  updateTyphoonAvailability();

  document.getElementById('aiDomain').value = settings.aiDomain || '';
  document.getElementById('aiApiKey').value = settings.aiApiKey || '';
  document.getElementById('aiModel').value = settings.aiModel || '';
  
  if (settings.language) {
    window.electronAPI.setLanguage(settings.language);
    const langSelect = document.getElementById('languageSelect');
    if (langSelect) langSelect.value = settings.language;
  }
}

function getActualAutoStartState() {
  try {
    return !!window.electronAPI.checkAutoStart();
  } catch (error) {
    return false;
  }
}

function toggleSwitchState(id, enabled) {
  const el = document.getElementById(id);
  if (enabled) {
    el.classList.add('active');
  } else {
    el.classList.remove('active');
  }
}

function setupEventListeners() {
  window.electronAPI.onEEWHistory((data) => {
    allEEWData = data || [];
    if (currentPage !== 'settings' && currentPage !== 'detail') {
      renderEEWList(data);
    }
    if (mapPageInited) syncLatestEewMarker();
  });

  window.electronAPI.onEQHistory((data) => {
    allEQData = data || [];
    if (currentPage !== 'settings' && currentPage !== 'detail') {
      renderEQList(data);
    }
    if (mapPageInited) {
      refreshMapReports();
      renderMapSidebar();
    }
  });

  // 收到实时地震预警：驱动地图页圆圈标记与 P/S 波扩散
  if (window.electronAPI.onEEWAlert) {
    window.electronAPI.onEEWAlert((payload) => {
      handleLiveAlert(payload);
    });
  }

  // 手动关闭地图右上角预警信息卡（销毁波形）
  const wsCloseBtn = document.getElementById('wsClose');
  if (wsCloseBtn) wsCloseBtn.addEventListener('click', dismissLiveWarning);

  window.electronAPI.onPlaySound = (filePath) => {
    playSound(filePath);
  };

  if (window.electronAPI.onAutoLocated) {
    window.electronAPI.onAutoLocated((data) => {
      if (!data || isNaN(parseFloat(data.lat)) || isNaN(parseFloat(data.lon))) return;
      const lat = Number(data.lat);
      const lon = Number(data.lon);
      settings.userLatitude = lat;
      settings.userLongitude = lon;
      const latEl = document.getElementById('userLatitude');
      const lonEl = document.getElementById('userLongitude');
      if (latEl) latEl.value = lat.toFixed(4);
      if (lonEl) lonEl.value = lon.toFixed(4);
      const statusEl = document.getElementById('locateStatus');
      if (statusEl && data.label) {
        statusEl.textContent = data.label;
        statusEl.style.color = '#34d399';
      }
      updateMapSovereigntyNotice();
    });
  }
  
  window.addEventListener('message', (event) => {
    if (event.data.type === 'playSound') {
      playSound(event.data.filePath);
    }
  });
  
  document.addEventListener('focusin', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA') {
      const inModal = e.target.closest('.modal-overlay');
      window.isInputFocused = !inModal;
    }
  });

  document.addEventListener('focusout', (e) => {
    const next = e.relatedTarget;
    if (next && (next.tagName === 'INPUT' || next.tagName === 'SELECT' || next.tagName === 'TEXTAREA')) {
      const inModal = next.closest && next.closest('.modal-overlay');
      window.isInputFocused = !inModal;
    } else {
      window.isInputFocused = false;
    }
  });
  
  // 自动检查更新：主进程在启动时与每 3 天推送一次结果
  if (window.electronAPI.onUpdateAvailable) {
    window.electronAPI.onUpdateAvailable((result) => {
      if (!result || !result.hasUpdate) return;
      const modal = document.getElementById('updateModal');
      if (modal && modal.classList.contains('show')) return;
      showUpdateModal(result);
    });
  }

  // 更新弹窗：点击遮罩关闭；更新日志内的链接交给系统浏览器打开
  const updateModalEl = document.getElementById('updateModal');
  if (updateModalEl) {
    updateModalEl.addEventListener('click', (event) => {
      if (event.target === updateModalEl) closeUpdateModal();
    });
  }

  document.addEventListener('click', (e) => {
    const markdownLink = e.target.closest && e.target.closest('a.md-link');
    if (markdownLink) {
      e.preventDefault();
      const href = markdownLink.getAttribute('href');
      if (href) window.electronAPI.openExternal(href);
      return;
    }
    const sidebarItem = e.target.closest('.map-sidebar-item');
    if (sidebarItem) {
      const index = parseInt(sidebarItem.dataset.index);
      if (!isNaN(index) && allEQData[index]) {
        showDetail('eq', allEQData[index]);
      }
      return;
    }
    const listItem = e.target.closest('.list-item');
    if (listItem) {
      const type = listItem.dataset.type;
      const index = parseInt(listItem.dataset.index);
      if (type && !isNaN(index)) {
        const item = type === 'eew' ? allEEWData[index] : allEQData[index];
        if (item) {
          showDetail(type, item);
        }
      }
    }
  });

  // 所有设置项改为实时生效（输入防抖落盘，开关/下拉/单选即时落盘）
  bindLiveSettings();
}

// 悬浮底栏“流体”高亮：滑块跟随当前标签移动，切换时带果冻挤压回弹
const navBlobPos = { x: NaN, w: NaN };
function updateNavBlob(animate) {
  const bar = document.querySelector('.nav-bar');
  const blob = document.getElementById('navBlob');
  if (!bar || !blob) return;
  const item = bar.querySelector('.nav-item.active');
  if (!item) return;

  const barRect = bar.getBoundingClientRect();
  const itemRect = item.getBoundingClientRect();
  const x = itemRect.left - barRect.left - bar.clientLeft;
  const y = itemRect.top - barRect.top - bar.clientTop;
  const moved = Math.abs(x - navBlobPos.x) > 0.5 || Math.abs(itemRect.width - navBlobPos.w) > 0.5;

  if (!animate) blob.classList.add('no-anim');
  blob.style.width = itemRect.width + 'px';
  blob.style.height = itemRect.height + 'px';
  blob.style.translate = `${x}px ${y}px`;
  if (!animate) requestAnimationFrame(() => blob.classList.remove('no-anim'));

  navBlobPos.x = x;
  navBlobPos.w = itemRect.width;

  if (animate && moved) {
    blob.classList.remove('jelly');
    void blob.offsetWidth; // 强制重排以重启动画
    blob.classList.add('jelly');
  }
}

// 导航顺序：用于判断页面切换方向（索引变大=前进，变小=后退）
const PAGE_NAV_INDEX = {
  eew: 0, eq: 1, map: 2, push: 3, settings: 4,
  detail: 9, 'typhoon-detail': 9, 'weather-detail': 9
};

function animatePageIn(pageId, direction) {
  const page = document.getElementById(`page-${pageId}`);
  if (!page) return;
  page.classList.remove('page-enter-left', 'page-enter-right');
  void page.offsetWidth;
  page.classList.add(direction === 'left' ? 'page-enter-left' : 'page-enter-right');
  if (page._pageTransTimer) clearTimeout(page._pageTransTimer);
  page._pageTransTimer = setTimeout(() => {
    page.classList.remove('page-enter-left', 'page-enter-right');
    page._pageTransTimer = null;
  }, 300);
}

function animatePageSwitch(fromPage, toPage) {
  if (!toPage || fromPage === toPage) return;
  const fromOrder = PAGE_NAV_INDEX[fromPage];
  const toOrder = PAGE_NAV_INDEX[toPage];
  if (fromOrder === undefined || toOrder === undefined) return;
  animatePageIn(toPage, toOrder >= fromOrder ? 'right' : 'left');
}

function switchPage(pageId) {
  const fromPage = currentPage;
  previousPage = currentPage;
  currentPage = pageId;

  document.querySelectorAll('.page').forEach((page) => {
    page.classList.remove('active');
  });
  document.getElementById(`page-${pageId}`).classList.add('active');
  animatePageSwitch(fromPage, pageId);

  document.querySelectorAll('.nav-item').forEach((nav) => {
    nav.classList.remove('active');
  });
  
  const navItems = document.querySelectorAll('.nav-item');
  const navMap = { 'eew': 0, 'eq': 1, 'map': 2, 'push': 3, 'settings': 4 };
  if (navItems[navMap[pageId]]) {
    navItems[navMap[pageId]].classList.add('active');
  }
  updateNavBlob(document.body.classList.contains('floating-nav'));

  if (pageId === 'eew') {
    loadEEWHistory();
  } else if (pageId === 'eq') {
    loadEQHistory();
  } else if (pageId === 'map') {
    openMapPage();
  } else if (pageId === 'settings') {
    openSettingsMenu();
  }
}

function openSettingsMenu() {
  const menu = document.getElementById('settings-menu');
  const detail = document.getElementById('settings-detail');
  if (menu) menu.style.display = 'block';
  if (detail) detail.style.display = 'none';
}

function openSettingsGroup(group) {
  const menu = document.getElementById('settings-menu');
  const detail = document.getElementById('settings-detail');
  if (menu) menu.style.display = 'none';
  if (detail) detail.style.display = 'block';
  document.querySelectorAll('[data-settings-group]').forEach(section => {
    section.style.display = section.dataset.settingsGroup === group ? 'block' : 'none';
  });
  const container = document.querySelector('#page-settings .settings-container');
  if (container) container.scrollTop = 0;
}

async function loadEEWHistory() {
  try {
    const data = await window.electronAPI.getEEWHistory(10);
    console.log('EEW History loaded:', data);
    allEEWData = data || [];
    renderEEWList(data);
  } catch (error) {
    console.error('Failed to load EEW history:', error);
  }
}

async function loadEQHistory() {
  try {
    const data = await window.electronAPI.getEQHistory(20);
    allEQData = data || [];
    renderEQList(data);
  } catch (error) {
    console.error('Failed to load EQ history:', error);
  }
}

function parseIntensityValue(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return isNaN(value) ? null : value;
  const text = String(value).trim();
  const match = text.match(/\d+(\.\d+)?/);
  if (!match) return null;
  let num = parseFloat(match[0]);
  if (text.includes('弱') || text.includes('-')) num -= 0.25;
  else if (text.includes('強') || text.includes('强') || text.includes('+')) num += 0.25;
  return num;
}

function getEpicenterInfo(item) {
  if (item._intRegion === 'cn') {
    let num = item._epicenterIntensity === undefined || item._epicenterIntensity === null
      ? parseIntensityValue(item.MaxIntensity ?? item.max_intensity ?? item.intensity)
      : Number(item._epicenterIntensity);
    if (num === null || isNaN(num)) return { display: '—', value: 0 };
    num = Number(num);
    return { display: Number.isInteger(num) ? num : num.toFixed(1), value: num };
  }
  const raw = item.MaxIntensity ?? item.max_intensity ?? item.intensity ?? item.shindo;
  if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
    const value = parseIntensityValue(raw);
    return { display: raw, value: value === null ? 0 : value };
  }
  const estimated = item._epicenterIntensity;
  const num = estimated === undefined || estimated === null ? null : Number(estimated);
  if (num === null || isNaN(num)) return { display: '—', value: 0 };
  return { display: shindoLabel(num), value: num };
}

function getLocalIntensity(item) {
  // 未知烈度返回 null（展示为“—”），不能用 0 冒充“无感”
  const value = parseFloat(item._localIntensity);
  return isNaN(value) ? null : value;
}

function isJpItem(item) {
  return !!(item && item._intRegion === 'jp');
}

// JMA 震度阶级（5弱/5強/6弱/6強…）
function shindoLabel(value) {
  const v = Number(value);
  if (isNaN(v)) return '—';
  if (v < 0.5) return '0';
  if (v < 1.5) return '1';
  if (v < 2.5) return '2';
  if (v < 3.5) return '3';
  if (v < 4.5) return '4';
  if (v < 5.0) return '5弱';
  if (v < 5.5) return '5強';
  if (v < 6.0) return '6弱';
  if (v < 6.5) return '6強';
  return '7';
}

function formatIntensityByItem(item, value) {
  if (value === null || value === undefined || isNaN(value)) return '—';
  const num = Number(value);
  if (isJpItem(item)) return shindoLabel(num);
  return Number.isInteger(num) ? String(num) : num.toFixed(1);
}

// CSIS 与 JMA 震度的危险/警戒阈值不同
function getIntensityThresholds(item) {
  return isJpItem(item)
    ? { danger: 4.75, warning: 3.5 }
    : { danger: 5, warning: 3 };
}

function getLocalIntensityLabel(item) {
  return isJpItem(item) ? t('label.localShindo') : t('label.localIntensity');
}

function getEpicenterIntensityLabel(item) {
  return isJpItem(item) ? t('label.epicenterShindo') : t('label.epicenterIntensity');
}

function getIntensityDisplayColor(item, epicenter) {
  if (!epicenter || epicenter.display === '—') return '#64748b';
  if (window.SeismicMap) {
    return window.SeismicMap.intensityColor(epicenter.value, isJpItem(item));
  }
  return severityColor(epicenter.value);
}

function renderEEWList(data) {
  if (window.isInputFocused) return;
  
  const container = document.getElementById('eewList');
  
  if (!data || data.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5"/>
        </svg>
        <p>${t('eew.empty')}</p>
      </div>
    `;
    return;
  }

  console.log('renderEEWList called with:', data.length, 'items');

  container.innerHTML = data.map((item) => {
    const eventId = item.EventID || item.event_id || '';
    const magnitude = item.Magnitude || item.magnitude || item.Magunitude || '0';
    const localIntensity = getLocalIntensity(item);
    const epicenter = getEpicenterInfo(item);
    const reportNum = item.ReportNum || item.report_num || item.Serial || 0;
    const reportCount = item._reportCount || 1;
    const hypocenter = item.HypoCenter !== undefined && item.HypoCenter !== '' ? item.HypoCenter : (item.Hypocenter !== undefined && item.Hypocenter !== '' ? item.Hypocenter : (item.hypocenter !== undefined && item.hypocenter !== '' ? item.hypocenter : t('detail.unknownEpicenter')));
    const originTime = item.OriginTime || item.origin_time || '';
    const depth = item.Depth || item.depth || '';

    const thresholds = getIntensityThresholds(item);
    let severity = '';
    if (localIntensity !== null && localIntensity >= thresholds.danger) severity = 'danger';
    else if ((localIntensity !== null && localIntensity >= thresholds.warning) ||
      epicenter.value >= thresholds.danger) severity = 'warning';

    return `
      <div class="list-item ${severity}" data-type="eew" data-index="${data.indexOf(item)}">
        <div class="list-item-header">
          <span class="list-item-title">${hypocenter} ${reportCount > 1 ? t('eew.reportCount', reportCount) : ''}</span>
          <div class="list-item-timebox">
            <span class="list-item-time">${formatTime(originTime)}</span>
            <span class="list-item-intensity-label">${getEpicenterIntensityLabel(item)}</span>
            <span class="list-item-intensity" style="color:${getIntensityDisplayColor(item, epicenter)}">${epicenter.display}</span>
          </div>
        </div>
        <div class="list-item-info">
          <span>${t('label.magnitude')}: ${magnitude}</span>
          <span>${getLocalIntensityLabel(item)}: ${formatIntensityByItem(item, localIntensity)}</span>
          <span>${t('label.reportNum')}: ${reportNum}</span>
          ${depth !== undefined && depth !== null && depth !== '' ? `<span>${t('label.depth')}: ${depth}km</span>` : ''}
        </div>
      </div>
    `;
  }).join('');
}

function renderEQList(data) {
  if (window.isInputFocused) return;
  
  const container = document.getElementById('eqList');
  
  if (!data || data.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M18 20V10M8 20V4M3 20h18M3 4h18"/>
        </svg>
        <p>${t('eq.empty')}</p>
      </div>
    `;
    return;
  }

  container.innerHTML = data.map((item) => {
    const magnitude = item.magnitude || item.Magnitude || '0';
    const localIntensity = getLocalIntensity(item);
    const epicenter = getEpicenterInfo(item);
    const depth = item.depth || item.Depth || '';
    const location = item.location || item.placeName || item.place_name || item.Location || t('detail.unknown');
    const eqType = item.type || item.Type || '';
    const time = item.time || item.Time || '';

    const thresholds = getIntensityThresholds(item);
    let severity = '';
    if ((localIntensity !== null && localIntensity >= thresholds.danger) || epicenter.value >= thresholds.danger) severity = 'danger';
    else if ((localIntensity !== null && localIntensity >= thresholds.warning) || epicenter.value >= thresholds.warning) severity = 'warning';

    return `
      <div class="list-item ${severity}" data-type="eq" data-index="${data.indexOf(item)}">
        <div class="list-item-header">
          <span class="list-item-title">${location}</span>
          <div class="list-item-timebox">
            <span class="list-item-time">${formatTime(time)}</span>
            <span class="list-item-intensity-label">${getEpicenterIntensityLabel(item)}</span>
            <span class="list-item-intensity" style="color:${getIntensityDisplayColor(item, epicenter)}">${epicenter.display}</span>
          </div>
        </div>
        <div class="list-item-info">
          <span>${t('label.magnitude')}: ${magnitude}</span>
          <span>${getLocalIntensityLabel(item)}: ${formatIntensityByItem(item, localIntensity)}</span>
          ${depth ? `<span>${t('label.depth')}: ${depth}</span>` : ''}
          ${eqType ? `<span>${t('eq.type')}: ${eqType === 'automatic' || eqType === 'Automatic' ? t('eq.type.auto') : t('eq.type.formal')}</span>` : ''}
        </div>
      </div>
    `;
  }).join('');
}

function formatTime(timeStr) {
  if (!timeStr) return t('label.unknownTime');
  
  try {
    const date = new Date(timeStr);
    if (isNaN(date.getTime())) {
      return timeStr;
    }
    
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    const seconds = String(date.getSeconds()).padStart(2, '0');
    
    return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
  } catch (error) {
    return timeStr;
  }
}

function showDetail(type, item) {
  previousPage = currentPage;
  currentPage = 'detail';
  
  document.querySelectorAll('.page').forEach((page) => {
    page.classList.remove('active');
  });
  document.getElementById('page-detail').classList.add('active');
  animatePageIn('detail', 'right');
  
  document.querySelectorAll('.nav-item').forEach((nav) => {
    nav.classList.remove('active');
  });
  
  renderDetail(type, item);
}

function goBack() {
  currentPage = previousPage;
  
  document.querySelectorAll('.page').forEach((page) => {
    page.classList.remove('active');
  });
  const page = document.getElementById(`page-${currentPage}`);
  page.classList.add('active');
  animatePageIn(currentPage, 'left');
  
  const navItems = document.querySelectorAll('.nav-item');
  const navMap = { 'eew': 0, 'eq': 1, 'map': 2, 'push': 3, 'settings': 4 };
  if (navItems[navMap[currentPage]]) {
    navItems[navMap[currentPage]].classList.add('active');
  }
  updateNavBlob(document.body.classList.contains('floating-nav'));
  // 从二级页返回地图页时重算尺寸，并恢复台风 / 晨昏线 / 天气图层
  if (currentPage === 'map' && mapPageInited && mainMapCtrl) {
    updateTyphoonAvailability();
    applyMapOverlays();
    applyWeatherToMap();
    renderMapWeatherAlert();
    setTimeout(() => { if (mainMapCtrl) mainMapCtrl.invalidate(); }, 60);
  }
}

function getTimeInSeconds(timeStr) {
  if (!timeStr) return 0;
  try {
    const date = new Date(timeStr);
    if (isNaN(date.getTime())) {
      const match = timeStr.match(/(\d{2})(\d{2})(\d{2})(\d{2})/);
      if (match) {
        const day = parseInt(match[1]);
        const hour = parseInt(match[2]);
        const minute = parseInt(match[3]);
        const second = parseInt(match[4]);
        return day * 86400 + hour * 3600 + minute * 60 + second;
      }
      return 0;
    }
    return date.getTime() / 1000;
  } catch (error) {
    return 0;
  }
}

function findRelatedEvents(mainItem, mainType) {
  const mainTime = getTimeInSeconds(mainItem.OriginTime || mainItem.origin_time || mainItem.time || mainItem.Time || '');
  
  let relatedEEW = [];
  let relatedEQ = [];
  
  if (mainType === 'eew') {
    relatedEEW = allEEWData.filter(eew => {
      const eewTime = getTimeInSeconds(eew.OriginTime || eew.origin_time || '');
      const eventId = eew.EventID || eew.event_id || '';
      const mainEventId = mainItem.EventID || mainItem.event_id || '';
      return eventId === mainEventId || Math.abs(eewTime - mainTime) < 10;
    }).sort((a, b) => {
      const aNum = a.ReportNum || a.Serial || 0;
      const bNum = b.ReportNum || b.Serial || 0;
      return bNum - aNum;
    });
    
    relatedEQ = allEQData.filter(eq => {
      const eqTime = getTimeInSeconds(eq.time || eq.Time || '');
      return Math.abs(eqTime - mainTime) < 10;
    });
  } else {
    relatedEQ = allEQData.filter(eq => {
      const eqTime = getTimeInSeconds(eq.time || eq.Time || '');
      return Math.abs(eqTime - mainTime) < 10;
    });
    
    relatedEEW = allEEWData.filter(eew => {
      const eewTime = getTimeInSeconds(eew.OriginTime || eew.origin_time || '');
      return Math.abs(eewTime - mainTime) < 10;
    }).sort((a, b) => {
      const aNum = a.ReportNum || a.Serial || 0;
      const bNum = b.ReportNum || b.Serial || 0;
      return bNum - aNum;
    });
  }
  
  return { relatedEEW, relatedEQ };
}

function renderDetail(type, item) {
  const { relatedEEW, relatedEQ } = findRelatedEvents(item, type);
  
  const title = item.HypoCenter || item.Hypocenter || item.hypocenter || item.location || item.placeName || item.place_name || item.Location || t('detail.unknown');
  document.getElementById('detail-title').textContent = title;
  
  const mainData = relatedEEW.length > 0 ? relatedEEW[0] : (relatedEQ.length > 0 ? relatedEQ[0] : item);
  
  const overviewLocation = title;
  const overviewMagnitude = mainData.Magnitude || mainData.magnitude || mainData.Magunitude || '0';
  const overviewDistance = mainData._distance !== undefined ? mainData._distance.toFixed(1) : (mainData.distance || '0');
  const overviewLocalIntensity = getLocalIntensity(mainData);
  const overviewEpicenter = getEpicenterInfo(mainData);
  // 本地与震中烈度都未知时不展示 0
  const overviewIntensity = overviewLocalIntensity !== null && overviewLocalIntensity > 0
    ? overviewLocalIntensity
    : (overviewEpicenter.display === '—' ? null : overviewEpicenter.value);

  document.getElementById('overview-location').textContent = overviewLocation;
  document.getElementById('overview-magnitude').textContent = overviewMagnitude;
  document.getElementById('overview-distance').textContent = overviewDistance;
  document.getElementById('overview-intensity').textContent =
    formatIntensityByItem(mainData, overviewIntensity);
  
  const eewSection = document.getElementById('detail-eew-section');
  const eqSection = document.getElementById('detail-eq-section');
  
  if (relatedEEW.length > 0) {
    eewSection.style.display = 'block';
    document.getElementById('detail-eew-list').innerHTML = relatedEEW.map(eew => {
      const localIntensity = getLocalIntensity(eew);
      const epicenter = getEpicenterInfo(eew);
      const thresholds = getIntensityThresholds(eew);
      let severity = '';
      if (localIntensity !== null && localIntensity >= thresholds.danger) severity = 'danger';
      else if ((localIntensity !== null && localIntensity >= thresholds.warning) ||
        epicenter.value >= thresholds.danger) severity = 'warning';
      
      return `
        <div class="detail-item ${severity}">
          <div class="detail-item-title">${eew.HypoCenter || eew.Hypocenter || eew.hypocenter || t('detail.unknownEpicenter')} ${eew.ReportNum ? t('eew.reportCount', eew.ReportNum) : ''}</div>
          <div class="detail-item-time">${t('label.originTime')}: ${formatTime(eew.OriginTime || eew.origin_time || '')} | ${t('label.reportTime')}: ${formatTime(eew.ReportTime || eew.report_time || '')}</div>
          <div class="detail-info-grid">
            <div class="detail-info-item"><label>${t('label.magnitude')}:</label><value>${eew.Magnitude || eew.magnitude || eew.Magunitude || '0'}</value></div>
            <div class="detail-info-item"><label>${getEpicenterIntensityLabel(eew)}:</label><value>${epicenter.display}</value></div>
            <div class="detail-info-item"><label>${getLocalIntensityLabel(eew)}:</label><value>${formatIntensityByItem(eew, localIntensity)}</value></div>
            <div class="detail-info-item"><label>${t('label.depth')}:</label><value>${eew.Depth || eew.depth || t('label.unknown')}km</value></div>
            <div class="detail-info-item"><label>${t('label.latitude')}:</label><value>${eew.Latitude || eew.latitude || t('label.unknown')}</value></div>
            <div class="detail-info-item"><label>${t('label.longitude')}:</label><value>${eew.Longitude || eew.longitude || t('label.unknown')}</value></div>
            ${eew._distance ? `<div class="detail-info-item"><label>${t('label.distance')}:</label><value>${eew._distance.toFixed(1)}km</value></div>` : ''}
            ${eew._sWaveSeconds ? `<div class="detail-info-item"><label>${t('label.sWaveArrive')}:</label><value>${eew._sWaveSeconds.toFixed(1)}${t('label.second')}</value></div>` : ''}
          </div>
        </div>
      `;
    }).join('');
  } else {
    eewSection.style.display = 'none';
  }
  
  if (relatedEQ.length > 0) {
    eqSection.style.display = 'block';
    document.getElementById('detail-eq-list').innerHTML = relatedEQ.map(eq => {
      const localIntensity = getLocalIntensity(eq);
      const epicenter = getEpicenterInfo(eq);
      const thresholds = getIntensityThresholds(eq);
      let severity = '';
      if ((localIntensity !== null && localIntensity >= thresholds.danger) || epicenter.value >= thresholds.danger) severity = 'danger';
      else if ((localIntensity !== null && localIntensity >= thresholds.warning) || epicenter.value >= thresholds.warning) severity = 'warning';
      
      return `
        <div class="detail-item ${severity}">
          <div class="detail-item-title">${eq.location || eq.placeName || eq.place_name || eq.Location || t('detail.unknown')} ${eq.type === 'automatic' || eq.type === 'Automatic' ? '(' + t('eew.autoReport') + ')' : '(' + t('eew.formalReport') + ')'}</div>
          <div class="detail-item-time">${t('label.originTime')}: ${formatTime(eq.time || eq.Time || '')}</div>
          <div class="detail-info-grid">
            <div class="detail-info-item"><label>${t('label.magnitude')}:</label><value>${eq.magnitude || eq.Magnitude || '0'}</value></div>
            <div class="detail-info-item"><label>${getEpicenterIntensityLabel(eq)}:</label><value>${epicenter.display}</value></div>
            <div class="detail-info-item"><label>${getLocalIntensityLabel(eq)}:</label><value>${formatIntensityByItem(eq, localIntensity)}</value></div>
            <div class="detail-info-item"><label>${t('label.depth')}:</label><value>${eq.depth || eq.Depth || t('label.unknown')}km</value></div>
            <div class="detail-info-item"><label>${t('label.latitude')}:</label><value>${eq.latitude || eq.Latitude || t('label.unknown')}</value></div>
            <div class="detail-info-item"><label>${t('label.longitude')}:</label><value>${eq.longitude || eq.Longitude || t('label.unknown')}</value></div>
            ${eq.type ? `<div class="detail-info-item"><label>${t('eq.type')}:</label><value>${eq.type === 'automatic' || eq.type === 'Automatic' ? t('eew.auto') : t('eew.formal')}</value></div>` : ''}
          </div>
        </div>
      `;
    }).join('');
  } else {
    eqSection.style.display = 'none';
  }

  currentDetailMain = mainData;
  updateDetailMap(mainData, overviewLocation);
}

function searchEarthquake() {
  const location = document.getElementById('overview-location').textContent;
  const magnitude = document.getElementById('overview-magnitude').textContent;
  
  const originTimeEl = document.querySelector('#detail-eew-list .detail-item-time');
  const timeStr = originTimeEl ? originTimeEl.textContent.replace(t('label.originTime') + ': ', '').split(' | ')[0] : '';
  
  const keyword = `${timeStr} ${location} ${magnitude} info`;
  
  window.electronAPI.searchEarthquake(keyword);
}

function summarizeEarthquake() {
  const aiDomain = settings.aiDomain || '';
  const aiFullUrl = settings.aiFullUrl || false;
  const aiApiKey = settings.aiApiKey || '';
  const aiModel = settings.aiModel || '';
  
  if (!aiDomain || !aiApiKey || !aiModel) {
    showToast(t('alert.ai.config'), 'error', 3200);
    return;
  }
  
  let apiUrl = aiDomain;
  if (aiFullUrl) {
    apiUrl = aiDomain.replace(/\/$/, '') + '/chat/completions';
  }
  
  const location = document.getElementById('overview-location').textContent;
  const magnitude = document.getElementById('overview-magnitude').textContent;
  
  const originTimeEl = document.querySelector('#detail-eew-list .detail-item-time');
  const timeStr = originTimeEl ? originTimeEl.textContent.replace(t('label.originTime') + ': ', '').split(' | ')[0] : '';
  
  const prompt = `${timeStr} ${location} ${magnitude} info`;
  
  const container = document.getElementById('ai-summary-container');
  const content = document.getElementById('ai-summary-content');
  
  container.style.display = 'block';
  content.innerHTML = '<div class="ai-loading">' + t('detail.ai.thinking') + '</div>';
  
  window.electronAPI.summarizeEarthquake(prompt, apiUrl, aiApiKey, aiModel, (data) => {
    if (data.type === 'chunk') {
      content.innerHTML = data.content;
    } else if (data.type === 'error') {
      content.innerHTML = `<div style="color: #ef4444;">${data.content}</div>`;
    } else if (data.type === 'done') {
      content.innerHTML = data.content;
    }
  });
}

function persistSetting(partial) {
  try {
    window.electronAPI.saveSettings(partial);
  } catch (error) {
    console.error('Failed to persist setting:', error);
  }
}

function toggleSwitch(id) {
  const el = document.getElementById(id);
  const isActive = el.classList.toggle('active');

  // 开机自启：需同步系统注册表，失败时回滚开关状态
  if (id === 'autoStart') {
    let ok = false;
    try {
      ok = window.electronAPI.setAutoStart(isActive);
    } catch (error) {
      console.error('Failed to set auto start:', error);
    }
    if (!ok) {
      el.classList.remove('active');
      showToast(t('settings.autoStart.fail'), 'error');
    } else {
      settings.autoStart = isActive;
      persistSetting({ autoStart: isActive });
    }
    return;
  }
  // 自动定位：开启时立即发起定位（成功后由 locateNow 持久化坐标），关闭时直接持久化
  if (id === 'autoLocate') {
    if (isActive) {
      locateNow(true);
    } else {
      settings.autoLocate = false;
      persistSetting({ autoLocate: false });
    }
    return;
  }

  // 其余开关一律实时持久化（eewCWA / soundEnabled / enableLogging /
  // minimizeToTray / floatingNav / liquidGlass / aiFullUrl / mapPageNotice / 地图分级开关）
  settings[id] = isActive;
  persistSetting({ [id]: isActive });

  if (id === 'floatingNav') {
    updateNavLayout();
  } else if (id === 'liquidGlass') {
    applyAppearance();
  } else if (id === 'mapPageNotice') {
    updateMapSovereigntyNotice();
  } else if (id === 'typhoonEnabled' || id === 'terminatorEnabled') {
    updateTyphoonAvailability();
    applyMapOverlays();
  } else if (['weatherEnabled', 'weatherAlertEnabled', 'weatherTempEnabled', 'weatherConditionEnabled', 'weatherRainEnabled'].includes(id)) {
    updateWeatherAvailability();
    if (!isWeatherFeatureEnabled()) {
      if (mainMapCtrl && mainMapCtrl.clearWeather) mainMapCtrl.clearWeather();
      renderMapWeatherAlert();
    } else {
      applyWeatherToMap();
      renderMapWeatherAlert();
      if (weatherDetailId && currentPage === 'weather-detail') renderWeatherDetailPage();
      if (id === 'weatherEnabled') refreshWeatherData(true);
    }
  } else if (['mapEnabled', 'mapPageEnabled', 'mapDetailEnabled', 'mapAlertEnabled'].includes(id)) {
    updateMapToggleStates();
    updateTyphoonAvailability();
    applyMapFeatureToggles();
    applyWeatherToMap();
    renderMapWeatherAlert();
  }
}

/* ==================== 所有设置项实时生效（无需保存按钮） ==================== */

// 带取消的防抖：输入停顿后自动落盘，失焦(change)/步进时立即落盘
function createDebouncedCommit(commit, wait = 450) {
  let timer = null;
  const wrapped = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      commit();
    }, wait);
  };
  wrapped.flush = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    commit();
  };
  return wrapped;
}

// 数值型设置：id 元素ID / key 设置键 / parse 解析器 / scale 界面值→存储值倍数 / after 保存后联动
const LIVE_NUMBER_FIELDS = [
  { id: 'eewPollInterval', key: 'eewPollInterval', parse: parseInt, scale: 1000 },
  { id: 'eewCount', key: 'eewCount', parse: parseInt },
  { id: 'eqPollInterval', key: 'eqPollInterval', parse: parseInt, scale: 1000 },
  { id: 'eqCount', key: 'eqCount', parse: parseInt },
  { id: 'requestTimeout', key: 'requestTimeout', parse: parseInt, scale: 1000 },
  { id: 'minLocalIntensity', key: 'minLocalIntensity', parse: parseFloat },
  { id: 'minEpicenterIntensity', key: 'minEpicenterIntensity', parse: parseFloat },
  { id: 'minEQIntensity', key: 'minEQIntensity', parse: parseFloat },
  { id: 'strongShakeIntensity', key: 'strongShakeIntensity', parse: parseFloat },
  { id: 'criticalIntensity', key: 'criticalIntensity', parse: parseFloat },
  { id: 'userLatitude', key: 'userLatitude', parse: parseFloat, after: onUserGeoFieldChanged },
  { id: 'userLongitude', key: 'userLongitude', parse: parseFloat, after: onUserGeoFieldChanged }
];

// 文本型设置：trim=false 保留首尾空白（JSON 模板），长文本延长防抖
const LIVE_TEXT_FIELDS = [
  { id: 'aiDomain', key: 'aiDomain' },
  { id: 'aiApiKey', key: 'aiApiKey' },
  { id: 'aiModel', key: 'aiModel' },
  { id: 'barkUrl', key: 'barkUrl' },
  { id: 'barkDeviceKey', key: 'barkDeviceKey' },
  { id: 'pushUrl', key: 'pushUrl' },
  { id: 'pushJsonTemplate', key: 'pushJsonTemplate', trim: false, wait: 800 },
  { id: 'eqPushJsonTemplate', key: 'eqPushJsonTemplate', trim: false, wait: 800 },
  // 和风天气 JWT 凭据（私钥保留换行，长文本延迟保存）
  { id: 'qweatherApiHost', key: 'qweatherApiHost' },
  { id: 'qweatherKeyId', key: 'qweatherKeyId' },
  { id: 'qweatherDeveloperId', key: 'qweatherDeveloperId' },
  { id: 'qweatherProjectId', key: 'qweatherProjectId' },
  { id: 'qweatherPrivateKey', key: 'qweatherPrivateKey', trim: false, wait: 800 }
];

// 地图服务商密钥（嵌套对象 mapApiKeys，任一变动都整体提交）
const MAP_KEY_FIELDS = [
  { id: 'mapKeyBaidu', provider: 'baidu' },
  { id: 'mapKeyAmap', provider: 'amap' },
  { id: 'mapKeyMapbox', provider: 'mapbox' },
  { id: 'mapKeyGoogle', provider: 'google' }
];

// 手动修改经纬度后：刷新主权声明可见性，并移动地图上的所在地标记
function onUserGeoFieldChanged() {
  updateMapSovereigntyNotice();
  if (mainMapCtrl && mapPageInited) {
    mainMapCtrl.showUser(Number(settings.userLatitude), Number(settings.userLongitude), {
      onClick: () => openWeatherDetail('user')
    });
  }
  refreshWeatherData(true);
}

function bindSelectLive(id, key, after) {
  const el = document.getElementById(id);
  if (!el) return;
  el.addEventListener('change', () => {
    const value = el.value;
    if (settings[key] === value) return;
    settings[key] = value;
    persistSetting({ [key]: value });
    if (after) after(value);
  });
}

function bindRadioLive(name, key, after) {
  document.querySelectorAll(`input[name="${name}"]`).forEach((radio) => {
    radio.addEventListener('change', () => {
      if (!radio.checked) return;
      const value = radio.value;
      if (settings[key] === value) return;
      settings[key] = value;
      persistSetting({ [key]: value });
      if (after) after(value);
    });
  });
}

function bindEqSourceChecks() {
  const boxes = document.querySelectorAll('input[name="eqSources"]');
  if (!boxes.length) return;
  boxes.forEach((box) => {
    box.addEventListener('change', () => {
      let values = Array.from(boxes).filter((item) => item.checked).map((item) => item.value);
      if (values.length === 0) {
        // 至少保留一个速报数据源
        box.checked = true;
        values = [box.value];
      }
      settings.eqSources = values;
      persistSetting({ eqSources: values });
    });
  });
}

function bindLiveSettings() {
  // 数值输入：防抖实时保存；非法/空值在失焦时恢复为已保存值
  LIVE_NUMBER_FIELDS.forEach((field) => {
    const el = document.getElementById(field.id);
    if (!el) return;
    const restoreUI = () => {
      const saved = settings[field.key];
      el.value = field.scale ? Number(saved) / field.scale : saved;
    };
    const commit = () => {
      if (el.value === '' || isNaN(field.parse(el.value))) {
        restoreUI();
        return;
      }
      const value = field.scale ? field.parse(el.value) * field.scale : field.parse(el.value);
      if (Number(settings[field.key]) === Number(value)) return;
      settings[field.key] = value;
      persistSetting({ [field.key]: value });
      if (field.after) field.after();
    };
    const debounced = createDebouncedCommit(commit);
    el.addEventListener('input', debounced);
    el.addEventListener('change', debounced.flush);
  });

  // 文本输入（AI / Bark / 自定义推送 URL / JSON 模板）
  LIVE_TEXT_FIELDS.forEach((field) => {
    const el = document.getElementById(field.id);
    if (!el) return;
    const commit = () => {
      const value = field.trim === false ? el.value : el.value.trim();
      if (settings[field.key] === value) return;
      settings[field.key] = value;
      persistSetting({ [field.key]: value });
    };
    const debounced = createDebouncedCommit(commit, field.wait || 500);
    el.addEventListener('input', debounced);
    el.addEventListener('change', debounced.flush);
  });

  // 地图密钥：更新嵌套对象并整体持久化，随后热刷新地图图源
  MAP_KEY_FIELDS.forEach((field) => {
    const el = document.getElementById(field.id);
    if (!el) return;
    const commit = () => {
      const value = el.value.trim();
      const keys = settings.mapApiKeys || {};
      if ((keys[field.provider] || '') === value) return;
      settings.mapApiKeys = { ...keys, [field.provider]: value };
      persistSetting({ mapApiKeys: settings.mapApiKeys });
      applySettingsToMaps();
    };
    const debounced = createDebouncedCommit(commit, 600);
    el.addEventListener('input', debounced);
    el.addEventListener('change', debounced.flush);
  });

  // 下拉选择
  bindSelectLive('eewSource', 'eewSource');
  bindEqSourceChecks();
  bindSelectLive('typhoonSource', 'typhoonSource', () => {
    typhoonLoadStamp = 0;
    activeTyphoons = [];
    typhoonAutoFitted = false;
    refreshTyphoonData(true);
  });
  bindSelectLive('mapProvider', 'mapProvider', () => {
    onMapProviderChange();
    applySettingsToMaps();
  });
  bindSelectLive('weatherSource', 'weatherSource', () => {
    weatherLoadStamp = 0;
    weatherByLocation = {};
    refreshWeatherData(true);
  });

  // 单选组：标题栏样式（即时预览+持久化）
  bindRadioLive('titleBarStyle', 'titleBarStyle', () => applyAppearance());
}

let locating = false;
async function locateNow(fromSwitch = false) {
  if (locating || !window.electronAPI.autoLocate) return;
  locating = true;
  const statusEl = document.getElementById('locateStatus');
  if (statusEl) {
    statusEl.textContent = t('settings.autoLocate.locating');
    statusEl.style.color = '#94a3b8';
  }
  const finishFail = () => {
    if (fromSwitch) toggleSwitchState('autoLocate', false);
    if (statusEl) statusEl.textContent = '';
    showToast(t('settings.autoLocate.fail'), 'error');
  };
  try {
    const result = await window.electronAPI.autoLocate();
    if (result && result.ok && !isNaN(parseFloat(result.lat)) && !isNaN(parseFloat(result.lon))) {
      const lat = Number(result.lat);
      const lon = Number(result.lon);
      const latText = lat.toFixed(4);
      const lonText = lon.toFixed(4);
      document.getElementById('userLatitude').value = latText;
      document.getElementById('userLongitude').value = lonText;
      settings.userLatitude = lat;
      settings.userLongitude = lon;
      const label = result.label || '';
      if (statusEl) {
        statusEl.textContent = label;
        statusEl.style.color = '#34d399';
      }
      if (fromSwitch) {
        settings.autoLocate = true;
        persistSetting({ autoLocate: true, userLatitude: lat, userLongitude: lon });
      }
      updateMapSovereigntyNotice();
      if (mainMapCtrl && mapPageInited) {
        mainMapCtrl.showUser(lat, lon, { onClick: () => openWeatherDetail('user') });
      }
      refreshWeatherData(true);
      showToast(t('settings.autoLocate.success', label, latText, lonText), 'success');
    } else {
      finishFail();
    }
  } catch (error) {
    console.error('Failed to auto locate:', error);
    finishFail();
  } finally {
    locating = false;
  }
}

function setupAppearancePreview() {
  document.querySelectorAll('input[name="titleBarStyle"]').forEach(radio => {
    radio.addEventListener('change', () => {
      document.body.classList.toggle('titlebar-mac', radio.value === 'mac');
    });
  });
}

function testSound(soundName) {
  try {
    window.electronAPI.testSound(soundName);
  } catch (error) {
    console.error('Failed to test sound:', error);
  }
}

/* ==================== 地图功能 ==================== */
let mainMapCtrl = null;
let detailMapCtrl = null;
let currentDetailMain = null;
let mapPageInited = false;
let liveAlertPayload = null;
let mapStatusTimer = null;
let mapReportsSig = '';
let mapSidebarSig = '';
let mapStaticEewId = null;
let mapSidebarCollapsed = false;
// 台风数据与列表面板
let activeTyphoons = [];
let typhoonPanelOpen = false;
let typhoonLoadStamp = 0;
let typhoonRefreshTimer = null;
let typhoonHistoryYears = [];
let typhoonHistoryData = [];
let typhoonDetailCtrl = null;
let currentTyphoonDetail = null;
let typhoonDetailCode = null;
let typhoonAutoFitted = false;
let selectedHistoryTyphoon = null;

function escapeHtml(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function applyMapSidebarState() {
  const bar = document.querySelector('.map-sidebar');
  if (bar) bar.classList.toggle('collapsed', mapSidebarCollapsed);
  const btn = document.getElementById('mapSidebarToggle');
  if (btn) btn.classList.toggle('collapsed', mapSidebarCollapsed);
}

function toggleMapSidebar() {
  mapSidebarCollapsed = !mapSidebarCollapsed;
  applyMapSidebarState();
  // 台风列表仅在收起态提供展开键，展开侧栏时同步关闭面板
  if (!mapSidebarCollapsed) toggleTyphoonPanel(false);
  // 侧栏宽度动画结束后让 Leaflet 重新计算地图尺寸
  setTimeout(() => {
    if (mainMapCtrl) mainMapCtrl.invalidate();
  }, 240);
}

function getMapSettings() {
  try {
    return window.electronAPI.getSettings ? window.electronAPI.getSettings() : settings;
  } catch (error) {
    return settings;
  }
}

function onMapProviderChange() {
  const select = document.getElementById('mapProvider');
  if (!select) return;
  ['baidu', 'amap', 'mapbox', 'google'].forEach((provider) => {
    const row = document.getElementById('mapKeyRow-' + provider);
    if (row) row.classList.toggle('visible', select.value === provider);
  });
}

// 地图功能分级开关判定：总开关关闭时所有地图均不渲染
function isMapGlobalEnabled() {
  return settings.mapEnabled !== false;
}
function isMapPageEnabled() {
  return isMapGlobalEnabled() && settings.mapPageEnabled !== false;
}
function isMapDetailEnabled() {
  return isMapGlobalEnabled() && settings.mapDetailEnabled !== false;
}
function isMapAlertEnabled() {
  return isMapGlobalEnabled() && settings.mapAlertEnabled !== false;
}

// 地图设置页内开关联动：总开关关闭时三个子开关置灰
function updateMapToggleStates() {
  const globalOn = isMapGlobalEnabled();
  ['mapTogglePageRow', 'mapToggleDetailRow', 'mapToggleAlertRow'].forEach((rowId) => {
    const row = document.getElementById(rowId);
    if (row) row.classList.toggle('disabled-row', !globalOn);
  });
}

// 开关切换后实时联动当前可见页面（预警弹窗为独立窗口，每次收到预警时自行读取最新设置判定）
function applyMapFeatureToggles() {
  if (currentPage === 'map') {
    openMapPage();
  } else if (currentPage === 'detail' && currentDetailMain) {
    updateDetailMap(currentDetailMain);
  }
}

// 仅当用户经纬度位于中国大陆时，在地图设置、免责声明弹窗展示主权标注声明；
// 地图页额外受“地图页显示主权标注声明”开关控制
function updateMapSovereigntyNotice() {
  const lat = parseFloat(settings.userLatitude);
  const lon = parseFloat(settings.userLongitude);
  const inMainland = !!(window.SeismicMap && window.SeismicMap.isInMainlandChina(lat, lon));
  const mapPageVisible = inMainland && settings.mapPageNotice !== false;
  const elMapPage = document.getElementById('mapPageNoticeBar');
  if (elMapPage) elMapPage.style.display = mapPageVisible ? '' : 'none';
  ['mapDisclaimerRow', 'disclaimerMapItem', 'disclaimerMapTitle'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.style.display = inMainland ? '' : 'none';
  });
}

function severityColor(value) {
  if (value >= 5) return '#ef4444';
  if (value >= 3) return '#f59e0b';
  return '#3b82f6';
}

function getEventCoord(item) {
  if (!item) return { lat: NaN, lon: NaN };
  const lat = parseFloat(item.Latitude !== undefined ? item.Latitude : item.latitude);
  const lon = parseFloat(item.Longitude !== undefined ? item.Longitude : item.longitude);
  return { lat, lon };
}

function openMapPage() {
  // 地图页被关闭：显示占位、不初始化地图（右侧历史速报栏仍可用）
  if (!isMapPageEnabled()) {
    showMapPagePlaceholder(true);
    renderMapSidebar();
    applyMapSidebarState();
    updateTyphoonAvailability();
    toggleTyphoonPanel(false);
    return;
  }
  showMapPagePlaceholder(false);
  if (!window.SeismicMap) return;
  if (!mapPageInited) {
    initMapPage();
    mapPageInited = true;
  } else if (mainMapCtrl) {
    refreshMapReports();
    renderMapSidebar();
    applyMapSidebarState();
    updateTyphoonAvailability();
    applyMapOverlays();
    refreshTyphoonData();
    applyWeatherToMap();
    renderMapWeatherAlert();
    refreshWeatherData();
    // 从关闭态恢复时，若实时预警仍在波形窗口内则恢复 P/S 波渲染
    if (liveAlertPayload && isLiveAlertRecent(liveAlertPayload)) {
      renderLiveWarning(liveAlertPayload, false);
    } else {
      syncLatestEewMarker();
    }
    setTimeout(() => mainMapCtrl.invalidate(), 50);
  }
}

function showMapPagePlaceholder(show) {
  const ph = document.getElementById('mapPagePlaceholder');
  const mapEl = document.getElementById('mainSeismicMap');
  if (ph) ph.style.display = show ? 'flex' : 'none';
  if (mapEl) mapEl.style.visibility = show ? 'hidden' : '';
  const legend = document.querySelector('.map-main .map-legend');
  const status = document.getElementById('mapWaveStatus');
  const notice = document.getElementById('mapPageNoticeBar');
  if (legend) legend.style.display = show ? 'none' : '';
  if (status) status.classList.remove('active');
  if (show && notice) {
    notice.style.display = 'none';
  } else {
    updateMapSovereigntyNotice();
  }
}

function initMapPage() {
  const s = getMapSettings();
  mainMapCtrl = window.SeismicMap.create(document.getElementById('mainSeismicMap'), s);
  mainMapCtrl.showUser(Number(s.userLatitude), Number(s.userLongitude), {
    onClick: () => openWeatherDetail('user')
  });
  applyMapSidebarState();
  mapReportsSig = '';
  mapSidebarSig = '';
  mapStaticEewId = null;
  refreshMapReports();
  renderMapSidebar();
  updateTyphoonAvailability();
  applyMapOverlays();
  refreshTyphoonData();
  applyWeatherToMap();
  renderMapWeatherAlert();
  refreshWeatherData();
  if (liveAlertPayload && isLiveAlertRecent(liveAlertPayload)) {
    mapStaticEewId = '__live__';
    renderLiveWarning(liveAlertPayload, false);
  } else {
    syncLatestEewMarker();
    mainMapCtrl.fitMarkers({ maxZoom: 7 });
  }
  setTimeout(() => { if (mainMapCtrl) mainMapCtrl.invalidate(); }, 60);
  if (!mapStatusTimer) mapStatusTimer = setInterval(updateWaveStatus, 250);
  if (!typhoonRefreshTimer) {
    typhoonRefreshTimer = setInterval(() => {
      if (currentPage === 'map' && mapPageInited) refreshTyphoonData(true);
    }, 60 * 60 * 1000);
  }
  // 天气每 15 分钟自动更新（仅地图页激活时请求）
  if (!weatherRefreshTimer) {
    weatherRefreshTimer = setInterval(() => {
      if (currentPage === 'map' && mapPageInited) refreshWeatherData(true);
    }, 15 * 60 * 1000);
  }
}

function refreshMapReports() {
  if (!mainMapCtrl) return;
  const top = (allEQData || []).slice(0, 10);
  // 轮询每秒广播历史，签名不变则不重建标记（避免闪烁与提示被打断）
  const sig = top.map((item) => {
    const c = getEventCoord(item);
    return [item.EventID || item._id || '', c.lat, c.lon,
      item.magnitude || item.Magnitude || '',
      getEpicenterInfo(item).value].join(',');
  }).join(';');
  if (sig === mapReportsSig) return;
  mapReportsSig = sig;
  const reports = top.map((item, index) => {
    const coord = getEventCoord(item);
    if (isNaN(coord.lat) || isNaN(coord.lon)) return null;
    const location = item.location || item.placeName || item.place_name || item.Location || t('detail.unknown');
    const magnitude = item.magnitude || item.Magnitude || '0';
    const epicenter = getEpicenterInfo(item);
    return {
      id: String(index),
      lat: coord.lat,
      lng: coord.lon,
      color: severityColor(epicenter.value),
      title: `${location} · M${magnitude} · ${formatTime(item.time || item.Time || '')}`,
      onClick: () => showDetail('eq', item)
    };
  }).filter(Boolean);
  mainMapCtrl.setReports(reports);
}

function renderMapSidebar() {
  const el = document.getElementById('mapSidebarList');
  if (!el) return;
  if (!allEQData || allEQData.length === 0) {
    el.innerHTML = `<div class="empty-state" style="height:160px;"><p>${t('eq.empty')}</p></div>`;
    mapSidebarSig = '';
    return;
  }
  // 内容签名不变则跳过重建，保持滚动位置
  const first = allEQData[0] || {};
  const sig = allEQData.length + '|' + (first.EventID || '') + '|' + (first.time || first.Time || '');
  if (sig === mapSidebarSig) return;
  mapSidebarSig = sig;
  el.innerHTML = allEQData.map((item, index) => {
    const location = item.location || item.placeName || item.place_name || item.Location || t('detail.unknown');
    const magnitude = item.magnitude || item.Magnitude || '0';
    const epicenter = getEpicenterInfo(item);
    const color = getIntensityDisplayColor(item, epicenter);
    return `
      <div class="map-sidebar-item" data-index="${index}">
        <div class="msi-main">
          <div class="msi-title">${location}</div>
          <div class="msi-meta">
            <span>${formatTime(item.time || item.Time || '')}</span>
            <span>M${magnitude}</span>
          </div>
        </div>
        <div class="msi-intensity" style="color:${color};">${epicenter.display}</div>
      </div>
    `;
  }).join('');
}

/* ==================== 台风功能 ==================== */

// 台风显示受“地图功能总开关 + 地图页开关 + 台风显示开关”共同控制
function isTyphoonFeatureEnabled() {
  return settings.typhoonEnabled !== false && isMapGlobalEnabled() && isMapPageEnabled();
}

function updateTyphoonAvailability() {
  const btn = document.getElementById('mapTyphoonToggle');
  if (btn) btn.style.display = isTyphoonFeatureEnabled() ? '' : 'none';
  if (!isTyphoonFeatureEnabled()) toggleTyphoonPanel(false);
}

function toggleTyphoonPanel(force) {
  const panel = document.getElementById('mapTyphoonPanel');
  const btn = document.getElementById('mapTyphoonToggle');
  const next = typeof force === 'boolean' ? force : !typhoonPanelOpen;
  typhoonPanelOpen = next && isTyphoonFeatureEnabled();
  if (panel) panel.classList.toggle('open', typhoonPanelOpen);
  if (btn) btn.classList.toggle('active', typhoonPanelOpen);
  if (typhoonPanelOpen) {
    // 重新打开面板时回到活跃台风视图
    selectedHistoryTyphoon = null;
    loadTyphoonHistoryYears();
    refreshTyphoonData(true);
    renderTyphoonPanel();
    applyMapOverlays();
    if (mainMapCtrl) setTimeout(() => mainMapCtrl.invalidate(), 60);
  }
}

// 活跃台风数据缓存 5 分钟，避免频繁请求台风说 API
async function refreshTyphoonData(force) {
  if (!isTyphoonFeatureEnabled() || !window.electronAPI.getTyphoons) return;
  if ((settings.typhoonSource || 'taifengshuo') !== 'taifengshuo') return;
  const now = Date.now();
  if (!force && now - typhoonLoadStamp < 5 * 60 * 1000) return;
  typhoonLoadStamp = now;
  try {
    const list = await window.electronAPI.getTyphoons();
    if (Array.isArray(list)) activeTyphoons = list;
  } catch (error) {
    // 请求失败时保留上一次成功数据，避免地图图层突然清空
  }
  renderTyphoonPanel();
  applyMapOverlays();
  // 首次拿到活跃台风时定位到西北太平洋（有实时预警时不打断预警视图）
  if (!typhoonAutoFitted && activeTyphoons.length && currentPage === 'map' && mainMapCtrl &&
    !(liveAlertPayload && isLiveAlertRecent(liveAlertPayload))) {
    typhoonAutoFitted = true;
    mainMapCtrl.fitTyphoons(activeTyphoons);
  }
}

// 把台风 / 晨昏线设置应用到地图页
function applyMapOverlays() {
  if (!mainMapCtrl) return;
  mainMapCtrl.setTerminator(!!settings.terminatorEnabled);
  if (settings.typhoonEnabled !== false && mainMapCtrl.showTyphoons) {
    if (selectedHistoryTyphoon) {
      mainMapCtrl.showTyphoons(buildTyphoonDisplayList(), { detail: true });
    } else {
      mainMapCtrl.showTyphoons(activeTyphoons);
    }
  } else if (mainMapCtrl.clearTyphoons) {
    mainMapCtrl.clearTyphoons();
  }
}

function typhoonCategoryOf(point) {
  if (window.SeismicMap && window.SeismicMap.typhoonCategory) {
    return window.SeismicMap.typhoonCategory(point || {});
  }
  return { key: 'TS', label: '热带风暴', min: 17.2, max: 24.5 };
}

function typhoonColorOf(point) {
  if (window.SeismicMap && window.SeismicMap.typhoonColor) {
    return window.SeismicMap.typhoonColor(point || {});
  }
  return '#3aaa5b';
}

function formatTyphoonCode(code) {
  const text = String(code || '');
  if (/^\d{6}$/.test(text)) {
    const year = text.slice(0, 4);
    const seq = parseInt(text.slice(4), 10);
    return `${year} 年第 ${seq} 号`;
  }
  return text;
}

function typhoonActiveItemHtml(typhoon) {
  const points = Array.isArray(typhoon.points) ? typhoon.points : [];
  const current = points.length ? points[points.length - 1] : {};
  const cat = typhoonCategoryOf(current);
  const color = typhoonColorOf(current);
  const speed = Number(current.speed);
  const name = typhoon.name || typhoon.enname || typhoon.code || '';
  return `
    <div class="mtp-item" onclick="openTyphoonDetail('${escapeHtml(String(typhoon.code || ''))}')">
      <span class="mtp-dot" style="background:${color};"></span>
      <div class="mtp-main">
        <div class="mtp-name">${escapeHtml(name)}</div>
        <div class="mtp-meta">${escapeHtml(String(typhoon.code || ''))} · ${escapeHtml(cat.label)}${current.time ? ' · ' + escapeHtml(current.time) : ''}</div>
      </div>
      <div class="mtp-speed">${isFinite(speed) ? speed + ' m/s' : '--'}</div>
    </div>
  `;
}

function typhoonHistoryItemHtml(typhoon) {
  const cat = typhoonCategoryOf({ strong: typhoon.max_strong, speed: typhoon.max_speed });
  const color = typhoonColorOf({ strong: typhoon.max_strong, speed: typhoon.max_speed });
  const speed = Number(typhoon.max_speed);
  const name = typhoon.name || typhoon.enname || typhoon.code || '';
  const code = escapeHtml(String(typhoon.code || ''));
  return `
    <div class="mtp-item">
      <span class="mtp-dot" style="background:${color};"></span>
      <div class="mtp-main" onclick="showHistoryTyphoonOnMap('${code}')" style="cursor:pointer;">
        <div class="mtp-name">${escapeHtml(name)}</div>
        <div class="mtp-meta">${code} · ${escapeHtml(cat.label)}${typhoon.start_time ? ' · ' + escapeHtml(typhoon.start_time) : ''}</div>
      </div>
      <div class="mtp-speed">${isFinite(speed) ? speed + ' m/s' : '--'}</div>
      <button type="button" class="mtp-detail-btn" onclick="event.stopPropagation(); openTyphoonDetail('${code}', true)" data-i18n-attr="title" data-i18n="map.typhoon.detailTitle" title="详情">›</button>
    </div>
  `;
}

// 历史台风：在地图上展示该台风的完整轨迹，同时保留活跃台风
async function showHistoryTyphoonOnMap(code) {
  if (!code || !mainMapCtrl) return;
  let detail = null;
  try {
    detail = await window.electronAPI.getTyphoonDetail(code);
  } catch (error) {
    detail = null;
  }
  if (!detail) {
    showToast(t('map.typhoon.detailFail'), 'error');
    return;
  }
  selectedHistoryTyphoon = detail;
  mainMapCtrl.showTyphoons(buildTyphoonDisplayList(), { detail: true });
  mainMapCtrl.fitTyphoonTrack(detail);
  toggleTyphoonPanel(false);
  setTimeout(() => { if (mainMapCtrl) mainMapCtrl.invalidate(); }, 60);
}

// 地图上要绘制的台风列表：选中历史台风时与活跃台风合并，活跃台风始终保持展示
function buildTyphoonDisplayList() {
  if (!selectedHistoryTyphoon) return activeTyphoons;
  const code = String(selectedHistoryTyphoon.code || '');
  const activeList = activeTyphoons.filter((item) => String(item.code || '') !== code);
  return activeList.concat([selectedHistoryTyphoon]);
}

function renderTyphoonPanel() {
  const activeEl = document.getElementById('mapTyphoonActiveList');
  if (activeEl) {
    if (!activeTyphoons.length) {
      activeEl.innerHTML = `<div class="mtp-empty">${escapeHtml(t('map.typhoon.noActive'))}</div>`;
    } else {
      activeEl.innerHTML = activeTyphoons.map(typhoonActiveItemHtml).join('');
    }
  }
  renderTyphoonHistoryList();
}

function renderTyphoonHistoryList() {
  const el = document.getElementById('mapTyphoonHistoryList');
  if (!el) return;
  const year = document.getElementById('typhoonHistoryYear');
  if (!year || !year.value) {
    el.innerHTML = `<div class="mtp-empty">${escapeHtml(t('map.typhoon.historyHint'))}</div>`;
    return;
  }
  if (!typhoonHistoryData.length) {
    el.innerHTML = `<div class="mtp-empty">${escapeHtml(t('map.typhoon.noHistory'))}</div>`;
    return;
  }
  el.innerHTML = typhoonHistoryData.map(typhoonHistoryItemHtml).join('');
}

async function loadTyphoonHistoryYears() {
  const select = document.getElementById('typhoonHistoryYear');
  if (!select || typhoonHistoryYears.length || !window.electronAPI.getTyphoonHistoryYears) return;
  try {
    const list = await window.electronAPI.getTyphoonHistoryYears();
    typhoonHistoryYears = (Array.isArray(list) ? list : [])
      .map((item) => Number(item && item.year))
      .filter((year) => Number.isFinite(year))
      .sort((a, b) => b - a);
  } catch (error) {
    typhoonHistoryYears = [];
  }
  select.innerHTML = `<option value="">${escapeHtml(t('map.typhoon.chooseYear'))}</option>` +
    typhoonHistoryYears.map((year) => `<option value="${year}">${year}</option>`).join('');
}

async function onTyphoonHistoryYearChange(year) {
  const listEl = document.getElementById('mapTyphoonHistoryList');
  typhoonHistoryData = [];
  if (!year) {
    renderTyphoonHistoryList();
    return;
  }
  if (listEl) listEl.innerHTML = `<div class="mtp-empty">${escapeHtml(t('map.typhoon.loading'))}</div>`;
  try {
    typhoonHistoryData = await window.electronAPI.getTyphoonHistoryYear(year);
  } catch (error) {
    typhoonHistoryData = [];
  }
  renderTyphoonHistoryList();
}

async function openTyphoonDetail(code, keepHistory) {
  if (!code || !window.electronAPI.getTyphoonDetail) return;
  if (!keepHistory) {
    // 从活跃台风进入详情：地图页恢复显示全部活跃台风
    selectedHistoryTyphoon = null;
  }
  if (currentPage !== 'typhoon-detail') previousPage = currentPage;
  currentPage = 'typhoon-detail';
  document.querySelectorAll('.page').forEach((page) => page.classList.remove('active'));
  const page = document.getElementById('page-typhoon-detail');
  if (page) page.classList.add('active');
  animatePageIn('typhoon-detail', 'right');
  document.querySelectorAll('.nav-item').forEach((nav) => nav.classList.remove('active'));
  const navMap = document.getElementById('nav-map');
  if (navMap) navMap.classList.add('active');
  updateNavBlob(document.body.classList.contains('floating-nav'));

  typhoonDetailCode = code;
  currentTyphoonDetail = null;
  const nameEl = document.getElementById('typhoonDetailName');
  const enEl = document.getElementById('typhoonDetailEnname');
  const metaEl = document.getElementById('typhoonDetailMeta');
  const badgeEl = document.getElementById('typhoonDetailBadges');
  const timelineEl = document.getElementById('typhoonTimeline');
  if (nameEl) nameEl.textContent = t('map.typhoon.loading');
  if (enEl) enEl.textContent = '';
  if (metaEl) metaEl.textContent = '';
  if (badgeEl) badgeEl.innerHTML = '';
  if (timelineEl) timelineEl.innerHTML = `<div class="mtp-empty">${escapeHtml(t('map.typhoon.loading'))}</div>`;

  let detail = null;
  try {
    detail = await window.electronAPI.getTyphoonDetail(code);
  } catch (error) {
    detail = null;
  }
  if (typhoonDetailCode !== code) return;
  if (!detail) {
    showToast(t('map.typhoon.detailFail'), 'error');
    goBack();
    return;
  }
  currentTyphoonDetail = detail;
  renderTyphoonDetail(detail);
}

function renderTyphoonDetail(typhoon) {
  const points = Array.isArray(typhoon.points) ? typhoon.points : [];
  const current = points.length ? points[points.length - 1] : {};
  const cat = typhoonCategoryOf(current);
  const color = typhoonColorOf(current);
  const name = typhoon.name || typhoon.enname || typhoon.code || '--';

  const nameEl = document.getElementById('typhoonDetailName');
  const enEl = document.getElementById('typhoonDetailEnname');
  const metaEl = document.getElementById('typhoonDetailMeta');
  const badgeEl = document.getElementById('typhoonDetailBadges');
  if (nameEl) nameEl.textContent = name;
  if (enEl) enEl.textContent = typhoon.enname || '';
  if (metaEl) {
    const meta = [];
    meta.push(`<span>${escapeHtml(t('map.typhoon.number'))} ${escapeHtml(formatTyphoonCode(typhoon.code))}</span>`);
    const named = typhoon.startTime || (points.length ? points[0].time : '');
    meta.push(`<span>${escapeHtml(t('map.typhoon.named'))} ${escapeHtml(named || '--')}</span>`);
    if (Number.isFinite(Number(current.speed))) {
      meta.push(`<span>${escapeHtml(t('map.typhoon.wind'))} ${Number(current.speed)} m/s${current.power ? '（' + current.power + ' 级）' : ''}</span>`);
    }
    if (Number.isFinite(Number(current.pressure)) && Number(current.pressure) > 0) {
      meta.push(`<span>${escapeHtml(t('map.typhoon.pressure'))} ${Number(current.pressure)} hPa</span>`);
    }
    metaEl.innerHTML = meta.join('');
  }
  if (badgeEl) {
    badgeEl.innerHTML =
      `<span class="typhoon-badge" style="background:${color};">${escapeHtml(cat.label)}</span>` +
      (typhoon.active === false
        ? `<span class="typhoon-badge ghost">${escapeHtml(t('map.typhoon.archived'))}</span>`
        : `<span class="typhoon-badge ghost">${escapeHtml(t('map.typhoon.active'))}</span>`);
  }

  renderTyphoonTimeline(points, color);
  renderTyphoonDetailMap(typhoon);
}

function renderTyphoonTimeline(points, defaultColor) {
  const el = document.getElementById('typhoonTimeline');
  if (!el) return;
  if (!points.length) {
    el.innerHTML = `<div class="mtp-empty">${escapeHtml(t('map.typhoon.noTrack'))}</div>`;
    return;
  }
  el.innerHTML = points.map((point, index) => {
    const cat = typhoonCategoryOf(point);
    const color = typhoonColorOf(point) || defaultColor;
    const isCurrent = index === points.length - 1;
    const parts = [];
    if (Number.isFinite(Number(point.speed))) {
      parts.push(`${escapeHtml(t('map.typhoon.wind'))} ${Number(point.speed)} m/s${point.power ? '（' + point.power + ' 级）' : ''}`);
    }
    if (Number.isFinite(Number(point.pressure)) && Number(point.pressure) > 0) {
      parts.push(`${escapeHtml(t('map.typhoon.pressure'))} ${Number(point.pressure)} hPa`);
    }
    const coord = `${Number(point.lat).toFixed(1)}°${point.lat >= 0 ? 'N' : 'S'} ${Number(point.lng).toFixed(1)}°${point.lng >= 0 ? 'E' : 'W'}`;
    parts.push(coord);
    if (point.moveDir) parts.push(`${escapeHtml(t('map.typhoon.move'))} ${escapeHtml(point.moveDir)}`);
    return `
      <div class="typhoon-timeline-item${isCurrent ? ' current' : ''}">
        <span class="typhoon-timeline-dot" style="background:${color};"></span>
        <div class="typhoon-timeline-body">
          <div class="typhoon-timeline-time">${escapeHtml(point.time || '--')}<span class="typhoon-timeline-tag" style="background:${color};">${escapeHtml(cat.label)}</span></div>
          <div class="typhoon-timeline-desc">${parts.join(' · ')}</div>
        </div>
      </div>
    `;
  }).join('');
}

function renderTyphoonDetailMap(typhoon) {
  const card = document.querySelector('.typhoon-detail-map-card');
  const allowed = !!(window.SeismicMap && isMapGlobalEnabled());
  if (card) card.style.display = allowed ? '' : 'none';
  if (!allowed) return;
  const s = getMapSettings();
  if (!typhoonDetailCtrl) {
    typhoonDetailCtrl = window.SeismicMap.create(document.getElementById('typhoonDetailMap'), s);
  } else {
    typhoonDetailCtrl.applySettings(s);
  }
  typhoonDetailCtrl.setTerminator(!!settings.terminatorEnabled);
  typhoonDetailCtrl.showTyphoonDetail(typhoon);
  setTimeout(() => {
    if (!typhoonDetailCtrl) return;
    typhoonDetailCtrl.invalidate();
    typhoonDetailCtrl.fitTyphoonTrack(typhoon);
  }, 80);
}

/* ==================== 天气功能 ==================== */
let weatherByLocation = {};
let weatherAlertsByLocation = {};
let weatherLoadStamp = 0;
let weatherRefreshTimer = null;
let weatherDetailId = null;
let weatherCitySearchResults = [];

// 和风天气预警颜色 → 本地图标文件名中的中文色名 / 拼音色名
const WEATHER_ALERT_COLOR_ZH = {
  blue: '蓝', green: '蓝', gray: '蓝', yellow: '黄', amber: '黄',
  orange: '橙', red: '红', black: '红', purple: '红', white: '白'
};
const WEATHER_ALERT_COLOR_PY = {
  blue: 'lan', green: 'lan', gray: 'lan', yellow: 'huang', amber: 'huang',
  orange: 'cheng', red: 'hong', black: 'hong', purple: 'hong', white: 'bai'
};
const WEATHER_ALERT_SEVERITY = { extreme: 4, severe: 3, moderate: 2, minor: 1, unknown: 0 };

function isWeatherFeatureEnabled() {
  return settings.weatherEnabled !== false && isMapGlobalEnabled() && isMapPageEnabled();
}

function isWeatherAlertEnabled() {
  return settings.weatherAlertEnabled !== false;
}

function getFollowedCities() {
  const list = Array.isArray(settings.followedCities) ? settings.followedCities : [];
  return list
    .filter((city) => city && isFinite(Number(city.lat)) && isFinite(Number(city.lon)))
    .slice(0, 20);
}

function buildWeatherLocations() {
  const list = [];
  const lat = parseFloat(settings.userLatitude);
  const lon = parseFloat(settings.userLongitude);
  if (isFinite(lat) && isFinite(lon)) {
    list.push({ key: 'user', isUser: true, name: t('weather.currentLocation'), lat, lon });
  }
  getFollowedCities().forEach((city) => {
    list.push({
      key: 'city:' + String(city.id),
      id: String(city.id),
      isUser: false,
      name: city.name || String(city.id),
      admin1: city.admin1 || '',
      country: city.country || '',
      lat: Number(city.lat),
      lon: Number(city.lon)
    });
  });
  return list;
}

function weatherCategoryText(data) {
  if (!data) return '';
  const key = 'weather.cond.' + (data.category || 'cloudy');
  const label = t(key);
  return label && label !== key ? label : (data.text || '');
}

function weatherObsTimeText(time) {
  if (!time) return '--';
  const match = String(time).match(/(\d{2}):(\d{2})/);
  return match ? `${match[1]}:${match[2]}` : '--';
}

function windDirectionText(deg) {
  const value = Number(deg);
  if (!isFinite(value)) return '';
  const dirs = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
  return dirs[Math.round(((value % 360) + 360) % 360 / 45) % 8] + '风';
}

function formatWeatherCoord(lat, lon) {
  const la = Number(lat);
  const lo = Number(lon);
  if (!isFinite(la) || !isFinite(lo)) return '';
  return `${Math.abs(la).toFixed(2)}°${la >= 0 ? 'N' : 'S'} ${Math.abs(lo).toFixed(2)}°${lo >= 0 ? 'E' : 'W'}`;
}

// 和风天气预警类型 + 颜色 → Media/Weather warning 中的中国气象局预警图标
function weatherAlertIconPath(alert) {
  const type = String((alert && alert.typeName) || '');
  const color = String((alert && alert.color) || '').toLowerCase();
  const zh = WEATHER_ALERT_COLOR_ZH[color] || '蓝';
  const py = WEATHER_ALERT_COLOR_PY[color] || 'lan';
  const zhIcon = (base) => `Media/Weather warning/${base}_${zh}.svg`;
  const pyIcon = (prefix, suffix = '') => `Media/Weather warning/${prefix}${py}${suffix}.svg`;
  if (type.indexOf('台风') !== -1) return `Media/Weather warning/台风-${zh === '白' ? '白' : zh}.svg`;
  if (type.indexOf('雷雨大风') !== -1) return pyIcon('leiyudafeng', 'se');
  if (type.indexOf('大风') !== -1) return pyIcon('dafengyujing_');
  if (type.indexOf('道路结冰') !== -1) return pyIcon('daolujiebingyujing_');
  if (type.indexOf('大雾') !== -1) return pyIcon('dawuyujing_');
  if (type.indexOf('干旱') !== -1) return pyIcon('ganhanyujing_');
  if (type.indexOf('高温') !== -1) return pyIcon('gaowenyujing_');
  if (type.indexOf('寒潮') !== -1) return pyIcon('hanchaoyujing_');
  if (type.indexOf('霾') !== -1) return pyIcon('maiyujing_');
  if (type.indexOf('沙尘暴') !== -1) return pyIcon('shachenbaoyujing_');
  if (type.indexOf('暴雨') !== -1) return zhIcon('暴雨预警');
  if (type.indexOf('暴雪') !== -1) return zhIcon('暴雪预警');
  if (type.indexOf('冰雹') !== -1) return zhIcon('冰雹预警');
  if (type.indexOf('雷电') !== -1) return zhIcon('雷电预警');
  return pyIcon('qitayujing');
}

function weatherAlertSeverity(alert) {
  return WEATHER_ALERT_SEVERITY[String((alert && alert.severity) || 'unknown').toLowerCase()] || 0;
}

// 抓取所有天气位置（当前定位 + 关注城市），缓存 15 分钟
async function refreshWeatherData(force) {
  if (!isWeatherFeatureEnabled() || !window.electronAPI.getWeather) return;
  const now = Date.now();
  if (!force && now - weatherLoadStamp < 15 * 60 * 1000) return;
  weatherLoadStamp = now;
  const locations = buildWeatherLocations();
  const results = await Promise.all(locations.map(async (loc) => {
    try {
      const data = await window.electronAPI.getWeather({ lat: loc.lat, lon: loc.lon });
      if (data && data.ok) return { key: loc.key, data };
    } catch (error) {}
    return null;
  }));
  results.forEach((item) => {
    if (item) weatherByLocation[item.key] = { data: item.data, stamp: Date.now() };
  });
  await refreshUserWeatherAlerts();
  applyWeatherToMap();
  renderMapWeatherAlert();
  if (weatherDetailId && currentPage === 'weather-detail') renderWeatherDetailPage();
}

// 和风天气未配置 / 请求失败时，使用 Open-Meteo 数据本地粗估的预警兜底
function getEstimatedAlertsForLocation(key) {
  const entry = weatherByLocation[key];
  const list = entry && entry.data && Array.isArray(entry.data.estimatedAlerts)
    ? entry.data.estimatedAlerts
    : [];
  return list;
}

// 当前定位城市的天气预警（地图左上角图标数据源）；关注城市仅在详情页按需获取
async function refreshUserWeatherAlerts() {
  if (!isWeatherAlertEnabled()) {
    weatherAlertsByLocation.user = { alerts: [], ok: false, estimated: false, stamp: Date.now() };
    return;
  }
  const lat = parseFloat(settings.userLatitude);
  const lon = parseFloat(settings.userLongitude);
  if (!isFinite(lat) || !isFinite(lon)) return;
  let result = null;
  if (window.electronAPI.getWeatherAlerts) {
    try {
      const res = await window.electronAPI.getWeatherAlerts({ lat, lon });
      // 官方接口可用时以官方结果为准（返回空列表也表示当前无官方预警）
      if (res && res.ok) result = { alerts: res.alerts || [], ok: true, estimated: false };
    } catch (error) {}
  }
  if (!result) {
    result = { alerts: getEstimatedAlertsForLocation('user'), ok: true, estimated: true };
  }
  weatherAlertsByLocation.user = { ...result, stamp: Date.now() };
}

async function ensureWeatherForLocation(loc, force) {
  const entry = weatherByLocation[loc.key];
  if (!force && entry && Date.now() - entry.stamp < 15 * 60 * 1000) return entry.data;
  try {
    const data = await window.electronAPI.getWeather({ lat: loc.lat, lon: loc.lon });
    if (data && data.ok) {
      weatherByLocation[loc.key] = { data, stamp: Date.now() };
    }
  } catch (error) {}
  return weatherByLocation[loc.key] ? weatherByLocation[loc.key].data : null;
}

async function ensureWeatherAlertsForLocation(loc, force) {
  if (!isWeatherAlertEnabled()) return [];
  const cache = weatherAlertsByLocation[loc.key];
  if (!force && cache && Date.now() - cache.stamp < 5 * 60 * 1000) return cache.alerts || [];
  let result = null;
  if (window.electronAPI.getWeatherAlerts) {
    try {
      const res = await window.electronAPI.getWeatherAlerts({ lat: loc.lat, lon: loc.lon });
      if (res && res.ok) result = { alerts: res.alerts || [], ok: true, estimated: false };
    } catch (error) {}
  }
  if (!result) {
    result = { alerts: getEstimatedAlertsForLocation(loc.key), ok: true, estimated: true };
  }
  weatherAlertsByLocation[loc.key] = { ...result, stamp: Date.now() };
  return result.alerts;
}

// 把天气气泡应用到地图（仅显示已开启的气温 / 天气）；有活跃地震预警时自动隐藏
function applyWeatherToMap() {
  if (!mainMapCtrl || !mainMapCtrl.showWeather) return;
  if (!isWeatherFeatureEnabled()) {
    if (mainMapCtrl.clearWeather) mainMapCtrl.clearWeather();
    return;
  }
  // 活跃地震预警（P/S 波窗口内）展示期间收起天气气泡，预警结束后自动恢复
  if (liveAlertPayload && isLiveAlertRecent(liveAlertPayload)) {
    if (mainMapCtrl.clearWeather) mainMapCtrl.clearWeather();
    return;
  }
  const opts = {
    temp: settings.weatherTempEnabled !== false,
    condition: settings.weatherConditionEnabled !== false
  };
  const list = [];
  buildWeatherLocations().forEach((loc) => {
    const entry = weatherByLocation[loc.key];
    if (!entry || !entry.data || !entry.data.current) return;
    list.push({
      id: loc.key,
      name: loc.name,
      lat: loc.lat,
      lon: loc.lon,
      isUser: !!loc.isUser,
      temp: entry.data.current.temp,
      text: weatherCategoryText(entry.data.current),
      onClick: () => openWeatherDetail(loc.key)
    });
  });
  mainMapCtrl.showWeather(list, opts);
}

// 地图左上角天气预警图标：仅当前定位城市，关注城市只在详情页展示
function renderMapWeatherAlert() {
  const el = document.getElementById('mapWeatherAlert');
  if (!el) return;
  el.innerHTML = '';
  if (!isWeatherFeatureEnabled() || !isWeatherAlertEnabled()) return;
  const entry = weatherAlertsByLocation.user;
  const alerts = entry && Array.isArray(entry.alerts) ? entry.alerts : [];
  if (!alerts.length) return;
  const sorted = alerts.slice().sort((a, b) => weatherAlertSeverity(b) - weatherAlertSeverity(a));
  const first = sorted[0];
  const img = document.createElement('img');
  img.src = weatherAlertIconPath(first);
  img.alt = (first.typeName || '') + '预警';
  img.title = first.headline || ((first.typeName || '') + '预警');
  el.appendChild(img);
  if (alerts.length > 1) {
    const more = document.createElement('span');
    more.className = 'mwa-more';
    more.textContent = '+' + (alerts.length - 1);
    el.appendChild(more);
  }
  if (entry.estimated) {
    const tag = document.createElement('span');
    tag.className = 'mwa-estimated';
    tag.textContent = t('weather.estimated.badge');
    tag.title = t('weather.estimated.mapHint');
    el.appendChild(tag);
  }
}

function updateWeatherAvailability() {
  const enabled = settings.weatherEnabled !== false;
  ['weatherAlertRow', 'weatherTempRow', 'weatherConditionRow', 'weatherRainRow'].forEach((rowId) => {
    const row = document.getElementById(rowId);
    if (row) row.classList.toggle('disabled-row', !enabled);
  });
}

async function openWeatherDetail(key) {
  if (!isWeatherFeatureEnabled()) return;
  const loc = buildWeatherLocations().find((item) => item.key === key);
  if (!loc) return;
  if (currentPage !== 'weather-detail') previousPage = currentPage;
  currentPage = 'weather-detail';
  document.querySelectorAll('.page').forEach((page) => page.classList.remove('active'));
  const page = document.getElementById('page-weather-detail');
  if (page) page.classList.add('active');
  animatePageIn('weather-detail', 'right');
  document.querySelectorAll('.nav-item').forEach((nav) => nav.classList.remove('active'));
  const navMap = document.getElementById('nav-map');
  if (navMap) navMap.classList.add('active');
  updateNavBlob(document.body.classList.contains('floating-nav'));

  weatherDetailId = key;
  const tempEl = document.getElementById('weatherTemp');
  if (tempEl) tempEl.textContent = t('weather.loading');
  const data = await ensureWeatherForLocation(loc, true);
  await ensureWeatherAlertsForLocation(loc, true);
  if (weatherDetailId !== key) return;
  if (!data) {
    showToast(t('weather.loadFail'), 'error');
    goBack();
    return;
  }
  renderWeatherDetailPage();
}

function renderWeatherDetailPage() {
  if (!weatherDetailId) return;
  const loc = buildWeatherLocations().find((item) => item.key === weatherDetailId);
  const entry = weatherByLocation[weatherDetailId];
  if (!loc || !entry || !entry.data || !entry.data.current) return;
  const data = entry.data;
  const current = data.current;
  const today = Array.isArray(data.daily) && data.daily.length ? data.daily[0] : {};

  const hero = document.getElementById('weatherHero');
  if (hero) {
    const cat = current.category || 'cloudy';
    hero.className = 'weather-hero wbg-' + cat + (current.isDay === false ? ' weather-night' : '');
  }
  const tempEl = document.getElementById('weatherTemp');
  if (tempEl) {
    const temp = Number(current.temp);
    tempEl.innerHTML = (isFinite(temp) ? Math.round(temp) : '--') +
      '<span class="weather-unit">°</span>';
  }
  const cityEl = document.getElementById('weatherCity');
  if (cityEl) cityEl.textContent = loc.isUser ? t('weather.currentLocation') : (loc.name || '');
  const coordEl = document.getElementById('weatherCoord');
  if (coordEl) coordEl.textContent = formatWeatherCoord(loc.lat, loc.lon);
  const condEl = document.getElementById('weatherCond');
  if (condEl) {
    const label = weatherCategoryText(current);
    condEl.textContent = label ? label : '--';
    condEl.style.display = label ? '' : 'none';
  }

  renderWeatherAlertCards(loc);
  renderWeatherCards(loc, data, today);
  renderWeatherRain(loc, data);
}

function renderWeatherAlertCards(loc) {
  const el = document.getElementById('weatherAlertList');
  if (!el) return;
  el.innerHTML = '';
  if (!isWeatherAlertEnabled()) return;
  const entry = weatherAlertsByLocation[loc.key];
  const alerts = entry && Array.isArray(entry.alerts) ? entry.alerts : [];
  if (!alerts.length) return;
  const estimated = !!entry.estimated;
  const sorted = alerts.slice().sort((a, b) => weatherAlertSeverity(b) - weatherAlertSeverity(a));
  const notice = estimated
    ? `<div class="weather-alert-notice">${escapeHtml(t('weather.estimated.notice'))}</div>`
    : '';
  el.innerHTML = notice + sorted.map((alert) => {
    const meta = [];
    if (estimated) meta.push(t('weather.estimated.badge'));
    else if (alert.sender) meta.push(alert.sender);
    if (alert.issuedTime) meta.push(t('weather.alert.issued', alert.issuedTime));
    if (alert.expireTime) meta.push(t('weather.alert.expire', alert.expireTime));
    const text = alert.description || alert.instruction || '';
    return `
      <div class="weather-alert-card">
        <img src="${escapeHtml(weatherAlertIconPath(alert))}" alt="${escapeHtml((alert.typeName || '') + '预警')}">
        <div style="min-width:0;flex:1;">
          <div class="wac-title">${escapeHtml(alert.headline || ((alert.typeName || '') + '预警'))}</div>
          <div class="wac-meta">${escapeHtml(meta.join(' · '))}</div>
          <div class="wac-text">${escapeHtml(text)}</div>
        </div>
      </div>
    `;
  }).join('');
}

function renderWeatherCards(loc, data, today) {
  const el = document.getElementById('weatherCards');
  if (!el) return;
  const current = data.current || {};
  const isQWeather = data.source === 'qweather';
  const windUnit = isQWeather ? 'km/h' : 'm/s';
  const cards = [];
  const push = (label, value, extra) => {
    if (value === undefined || value === null || value === '' || value === '--') return;
    cards.push({ label, value, extra: extra || '' });
  };
  const num = (value, digits, unit) => {
    const n = Number(value);
    return isFinite(n) ? n.toFixed(digits) + unit : null;
  };
  push(t('weather.card.feelsLike'), num(current.feelsLike, 0, '°C'));
  push(t('weather.card.humidity'), num(current.humidity, 0, '%'));
  const windText = num(current.windSpeed, isQWeather ? 0 : 1, windUnit);
  const windDir = isQWeather ? (current.windDir || '') : windDirectionText(current.windDir);
  push(t('weather.card.wind'), windText, windDir);
  push(t('weather.card.pressure'), num(current.pressure, 0, ' hPa'));
  push(t('weather.card.visibility'), num(current.visibility, 1, ' km'));
  push(t('weather.card.precip'), num(current.precip, 1, ' mm'));
  if (isFinite(Number(today.tempMax)) || isFinite(Number(today.tempMin))) {
    const max = isFinite(Number(today.tempMax)) ? Math.round(Number(today.tempMax)) + '°' : '--';
    const min = isFinite(Number(today.tempMin)) ? Math.round(Number(today.tempMin)) + '°' : '--';
    push(t('weather.card.today'), max + ' / ' + min);
  }
  const sunrise = today.sunrise ? weatherObsTimeText(today.sunrise) : '';
  const sunset = today.sunset ? weatherObsTimeText(today.sunset) : '';
  if (sunrise || sunset) push(t('weather.card.sun'), (sunrise || '--') + ' / ' + (sunset || '--'));
  push(t('weather.card.uv'), num(today.uvIndex, 1, ''));
  push(t('weather.card.updated'), weatherObsTimeText(current.time));
  el.innerHTML = cards.map((card) => `
    <div class="weather-card">
      <div class="wc-label">${escapeHtml(card.label)}</div>
      <div class="wc-value">${escapeHtml(card.value)}</div>
      ${card.extra ? `<div class="wc-extra">${escapeHtml(card.extra)}</div>` : ''}
    </div>
  `).join('');
}

function renderWeatherRain(loc, data) {
  const section = document.getElementById('weatherRainSection');
  const el = document.getElementById('weatherRainList');
  if (!section || !el) return;
  const hourly = Array.isArray(data.hourly) ? data.hourly : [];
  if (settings.weatherRainEnabled === false || !hourly.length) {
    section.style.display = 'none';
    el.innerHTML = '';
    return;
  }
  section.style.display = '';
  el.innerHTML = hourly.map((hour) => {
    const prob = Number(hour.prob);
    const mm = Number(hour.precip);
    const percent = isFinite(prob) ? Math.max(0, Math.min(100, prob)) : 0;
    const timeText = hour.time ? String(hour.time).slice(11, 16) : '--';
    return `
      <div class="weather-rain-item">
        <div class="wri-time">${escapeHtml(timeText)}</div>
        <div class="wri-bar"><div class="wri-fill" style="height:${percent}%;"></div></div>
        <div class="wri-prob">${isFinite(prob) ? Math.round(prob) + '%' : '--'}</div>
        <div class="wri-mm">${isFinite(mm) ? mm.toFixed(1) + 'mm' : ''}</div>
      </div>
    `;
  }).join('');
}

/* ----- 关注城市管理 ----- */

function renderFollowedCities() {
  const el = document.getElementById('weatherCityList');
  if (!el) return;
  const list = getFollowedCities();
  if (!list.length) {
    el.innerHTML = `<div class="wcm-empty">${escapeHtml(t('weather.city.empty'))}</div>`;
    return;
  }
  el.innerHTML = list.map((city) => {
    const sub = [city.admin1, city.country].filter(Boolean).join(' · ');
    return `
      <div class="wcm-item">
        <span>${escapeHtml(city.name || '')}</span>
        ${sub ? `<span class="wcm-item-sub">${escapeHtml(sub)}</span>` : ''}
        <button type="button" class="wcm-remove" onclick="removeFollowedCity('${escapeHtml(String(city.id))}')"
          title="${escapeHtml(t('weather.city.remove'))}">×</button>
      </div>
    `;
  }).join('') + `<div class="wcm-empty">${escapeHtml(t('weather.city.count', list.length, 20))}</div>`;
}

function renderWeatherCityResults() {
  const el = document.getElementById('weatherCityResults');
  if (!el) return;
  if (!weatherCitySearchResults.length) {
    el.innerHTML = '';
    return;
  }
  el.innerHTML = weatherCitySearchResults.map((city, index) => {
    const sub = [city.admin1, city.country].filter(Boolean).join(' · ');
    return `
      <button type="button" class="wcm-result" onclick="addFollowedCity(${index})">
        <span>${escapeHtml(city.name || '')}</span>
        ${sub ? `<span class="wcm-result-sub">${escapeHtml(sub)}</span>` : ''}
      </button>
    `;
  }).join('');
}

async function searchWeatherCity() {
  const queryEl = document.getElementById('weatherCityQuery');
  const resultsEl = document.getElementById('weatherCityResults');
  const query = queryEl ? queryEl.value.trim() : '';
  if (!query || !window.electronAPI.searchWeatherCity) return;
  if (resultsEl) resultsEl.innerHTML = `<div class="wcm-empty">${escapeHtml(t('weather.city.searching'))}</div>`;
  try {
    const results = await window.electronAPI.searchWeatherCity(query);
    weatherCitySearchResults = Array.isArray(results) ? results : [];
  } catch (error) {
    weatherCitySearchResults = [];
  }
  renderWeatherCityResults();
  if (!weatherCitySearchResults.length && resultsEl) {
    resultsEl.innerHTML = `<div class="wcm-empty">${escapeHtml(t('weather.city.noResult'))}</div>`;
  }
}

function addFollowedCity(index) {
  const city = weatherCitySearchResults[index];
  if (!city) return;
  const list = getFollowedCities();
  if (list.length >= 20) {
    showToast(t('weather.city.max'), 'error');
    return;
  }
  if (list.some((item) => String(item.id) === String(city.id))) {
    showToast(t('weather.city.exists'), 'error');
    return;
  }
  const next = list.concat([{
    id: String(city.id),
    name: city.name,
    admin1: city.admin1,
    country: city.country,
    lat: Number(city.lat),
    lon: Number(city.lon),
    timezone: city.timezone || ''
  }]);
  settings.followedCities = next;
  persistSetting({ followedCities: next });
  renderFollowedCities();
  refreshWeatherData(true);
}

function removeFollowedCity(id) {
  const next = getFollowedCities().filter((item) => String(item.id) !== String(id));
  settings.followedCities = next;
  persistSetting({ followedCities: next });
  renderFollowedCities();
  refreshWeatherData(true);
}

async function testQweatherAlerts() {
  const statusEl = document.getElementById('qweatherTestStatus');
  const lat = parseFloat(settings.userLatitude);
  const lon = parseFloat(settings.userLongitude);
  if (!isFinite(lat) || !isFinite(lon)) {
    showToast(t('weather.testFail'), 'error');
    return;
  }
  if (statusEl) {
    statusEl.textContent = t('weather.testing');
    statusEl.style.color = '#94a3b8';
  }
  try {
    const res = await window.electronAPI.getWeatherAlerts({ lat, lon });
    if (!res || !res.ok) {
      const msg = res && res.reason === 'no-credentials' ? t('weather.noCredentials') : t('weather.testFail');
      if (statusEl) { statusEl.textContent = msg; statusEl.style.color = '#fca5a5'; }
      showToast(msg, 'error');
      return;
    }
    const count = Array.isArray(res.alerts) ? res.alerts.length : 0;
    if (statusEl) { statusEl.textContent = t('weather.testOk', count); statusEl.style.color = '#34d399'; }
    showToast(t('weather.testOk', count), 'success');
  } catch (error) {
    if (statusEl) { statusEl.textContent = t('weather.testFail'); statusEl.style.color = '#fca5a5'; }
    showToast(t('weather.testFail'), 'error');
  }
}

function showLatestEewMarker() {
  if (!mainMapCtrl) return;
  const eew = allEEWData && allEEWData[0];
  if (!eew) {
    mainMapCtrl.clearWarning();
    mainMapCtrl.clearCityIntensity();
    return;
  }
  const coord = getEventCoord(eew);
  if (isNaN(coord.lat) || isNaN(coord.lon)) {
    mainMapCtrl.clearWarning();
    mainMapCtrl.clearCityIntensity();
    return;
  }
  const hypocenter = eew.HypoCenter || eew.Hypocenter || eew.hypocenter || t('detail.unknownEpicenter');
  const magnitude = eew.Magnitude || eew.magnitude || eew.Magunitude || '0';
  mainMapCtrl.showWarning({
    lat: coord.lat,
    lng: coord.lon,
    title: `${hypocenter} · M${magnitude}`,
    color: '#f59e0b',
    waves: false
  });
  // 静态历史预警标记不常驻染色，仅在实时预警窗口内染色
  mainMapCtrl.clearCityIntensity();
}

// 仅在最新一条历史预警变化时重建圆圈标记，避免每秒轮询反复刷新
function syncLatestEewMarker() {
  if (!mainMapCtrl) return;
  if (liveAlertPayload && isLiveAlertRecent(liveAlertPayload)) {
    mapStaticEewId = '__live__';
    return;
  }
  const eew = allEEWData && allEEWData[0];
  const id = eew ? ((eew.EventID || '') + '#' + (eew.ReportNum || eew.Serial || 0)) : null;
  if (id === mapStaticEewId) return;
  mapStaticEewId = id;
  showLatestEewMarker();
}

function handleLiveAlert(payload) {
  if (!payload || !payload.eew) return;
  liveAlertPayload = payload;
  mapStaticEewId = '__live__';
  // 地图页关闭时不驱动隐藏地图（避免无意义的平移与瓦片请求）；恢复后由 openMapPage 补渲染
  if (mapPageInited && isMapPageEnabled()) renderLiveWarning(payload, true);
}

function getAlertOriginMs(payload) {
  if (Number.isFinite(payload.originMsLocal)) return payload.originMsLocal;
  return window.SeismicMap.getEventOriginMs(payload.eew);
}

// 实时波形阶段：发震后 300 秒内展示 P/S 波扩散，超时销毁
var LIVE_WAVE_WINDOW_MS = 300 * 1000;

function isLiveAlertRecent(payload) {
  if (!payload) return false;
  const originMs = getAlertOriginMs(payload);
  if (!Number.isFinite(originMs)) return false;
  return Date.now() - originMs < LIVE_WAVE_WINDOW_MS;
}

// 波形超过 300 秒自动结束：回到静态预警标记并隐藏状态卡
function handleLiveWavesExpired() {
  liveAlertPayload = null;
  const panel = document.getElementById('mapWaveStatus');
  if (panel) panel.classList.remove('active');
  if (mainMapCtrl) {
    mainMapCtrl.clearCityIntensity();
    syncLatestEewMarker();
    // 地震预警结束，恢复天气气泡
    applyWeatherToMap();
  }
}

// 手动关闭右上角预警信息卡：销毁波形、隐藏卡片、回到静态标记
// 同时通知主进程标记该事件：后续报只入库，不再推送与弹窗
function dismissLiveWarning() {
  const eventId = liveAlertPayload && liveAlertPayload.eew ? liveAlertPayload.eew.EventID : null;
  if (eventId && window.electronAPI.dismissEEWEvent) {
    try {
      window.electronAPI.dismissEEWEvent(eventId);
    } catch (error) {
      console.error('Failed to dismiss EEW event:', error);
    }
  }
  handleLiveWavesExpired();
}

function renderLiveWarning(payload, panToEvent) {
  if (!mainMapCtrl) return;
  const eew = payload.eew || {};
  const coord = getEventCoord(eew);
  if (isNaN(coord.lat) || isNaN(coord.lon)) return;
  const s = getMapSettings();
  const hypocenter = eew.HypoCenter || eew.Hypocenter || eew.hypocenter || t('detail.unknownEpicenter');
  const magnitude = eew.Magnitude || eew.magnitude || eew.Magunitude || '0';
  const reportNum = eew.ReportNum || eew.Serial || 0;
  const originMs = getAlertOriginMs(payload);
  const depth = Number(eew.Depth !== undefined ? eew.Depth : eew.depth);

  // 仅在发震后 300 秒窗口内渲染 P/S 波扩散，超时只保留静态圆圈标记
  const inWaveWindow = Number.isFinite(originMs) &&
    Date.now() - originMs >= 0 && Date.now() - originMs <= LIVE_WAVE_WINDOW_MS;

  mainMapCtrl.showWarning({
    lat: coord.lat,
    lng: coord.lon,
    title: `${hypocenter} · M${magnitude}${reportNum ? ' · ' + t('eew.report', reportNum) : ''}`,
    originMs: Number.isFinite(originMs) ? originMs : Date.now(),
    depth: isNaN(depth) ? 10 : depth,
    pSpeed: Number(s.pWaveSpeed) || 7,
    sSpeed: Number(s.sWaveSpeed) || 4,
    earthRadius: Number(s.earthRadius) || 6371,
    color: payload.isCritical ? '#ef4444' : '#f59e0b',
    waves: inWaveWindow,
    onWavesEnded: handleLiveWavesExpired
  });
  window.SeismicMap.applyCityIntensity(mainMapCtrl, eew, payload.region || eew._intRegion);

  if (panToEvent) mainMapCtrl.panTo(coord.lat, coord.lon, Math.max(mainMapCtrl.map ? mainMapCtrl.map.getZoom() : 5, 7));
  updateWaveStatus();
  // 地震预警展示期间收起天气气泡
  applyWeatherToMap();
}

function updateWaveStatus() {
  const panel = document.getElementById('mapWaveStatus');
  if (!panel) return;
  // 地图页被关闭时，预警状态卡不得浮在“功能已关闭”占位层之上
  if (!isMapPageEnabled()) {
    panel.classList.remove('active');
    return;
  }
  if (!isLiveAlertRecent(liveAlertPayload)) {
    // 预警窗口结束：清理波形/状态卡并恢复天气气泡
    if (liveAlertPayload) {
      handleLiveWavesExpired();
    } else {
      panel.classList.remove('active');
    }
    return;
  }
  const payload = liveAlertPayload;
  const eew = payload.eew || {};
  const s = settings || {};
  const originMs = getAlertOriginMs(payload);
  const elapsed = (Date.now() - originMs) / 1000;
  const depth = Number(eew.Depth !== undefined ? eew.Depth : eew.depth);
  const R = Number(s.earthRadius) || 6371;
  const pKm = window.SeismicMap.waveSurfaceRadiusKm(elapsed, Number(s.pWaveSpeed) || 7, isNaN(depth) ? 10 : depth, R);
  const sKm = window.SeismicMap.waveSurfaceRadiusKm(elapsed, Number(s.sWaveSpeed) || 4, isNaN(depth) ? 10 : depth, R);

  const hypocenter = eew.HypoCenter || eew.Hypocenter || eew.hypocenter || t('detail.unknownEpicenter');
  const magnitude = eew.Magnitude || eew.magnitude || eew.Magunitude || '0';
  document.getElementById('wsTitle').textContent =
    (payload.isCritical ? t('map.status.critical') : t('map.status.title')) + ' · ' + hypocenter;
  document.getElementById('wsMeta').textContent =
    `${t('label.magnitude')} M${magnitude} · ${t('label.depth')} ${isNaN(depth) ? '--' : depth}km · ${t('map.status.countdown')} ${waveCountdownText(payload)}`;
  document.getElementById('wsP').textContent =
    t('map.status.pRadius') + ' ' + (pKm === Infinity ? '∞' : pKm.toFixed(0)) + ' km';
  document.getElementById('wsS').textContent =
    t('map.status.sRadius') + ' ' + (sKm === Infinity ? '∞' : sKm.toFixed(0)) + ' km';
  panel.classList.add('active');
}

function waveCountdownText(payload) {
  if (Number.isFinite(payload.arrivalTimestamp)) {
    const remain = Math.max(0, Math.ceil((payload.arrivalTimestamp - Date.now()) / 1000));
    return remain > 0 ? remain + t('label.second') : t('map.status.arrived');
  }
  const sec = Number(payload.sWaveSeconds);
  return Number.isFinite(sec) && sec > 0 ? sec + t('label.second') : t('map.status.arrived');
}

function initDetailMapOnce() {
  if (detailMapCtrl || !window.SeismicMap) return;
  detailMapCtrl = window.SeismicMap.create(
    document.getElementById('detailSeismicMap'),
    getMapSettings()
  );
}

function showDetailMapPlaceholder(show) {
  const card = document.getElementById('detailMapCard');
  const ph = document.getElementById('detailMapPlaceholder');
  const mapEl = document.getElementById('detailSeismicMap');
  const label = document.getElementById('detailMapLabel');
  if (card) card.classList.toggle('map-disabled', show);
  if (ph) ph.style.display = show ? 'flex' : 'none';
  if (mapEl) mapEl.style.visibility = show ? 'hidden' : '';
  if (label) label.style.display = show ? 'none' : '';
}

function updateDetailMap(item) {
  // 详情页地图被关闭：卡片显示占位提示
  if (!isMapDetailEnabled() || !window.SeismicMap) {
    showDetailMapPlaceholder(true);
    return;
  }
  showDetailMapPlaceholder(false);
  const coord = getEventCoord(item);
  const labelEl = document.getElementById('detailMapLabel');
  if (labelEl) labelEl.textContent = t('detail.mapLabel');
  if (isNaN(coord.lat) || isNaN(coord.lon)) return;
  const s = getMapSettings();
  initDetailMapOnce();
  if (!detailMapCtrl) return;
  const title = item.HypoCenter || item.Hypocenter || item.hypocenter ||
    item.location || item.placeName || item.place_name || item.Location || t('detail.unknown');
  detailMapCtrl.showEpicenter({ lat: coord.lat, lng: coord.lon, title, color: '#ef4444' });
  detailMapCtrl.showUser(Number(s.userLatitude), Number(s.userLongitude));
  setTimeout(() => {
    detailMapCtrl.invalidate();
    detailMapCtrl.fitMarkers({ maxZoom: 9 });
  }, 60);
}

function applySettingsToMaps() {
  if (mainMapCtrl) {
    mainMapCtrl.applySettings(settings);
    mainMapCtrl.showUser(Number(settings.userLatitude), Number(settings.userLongitude), {
      onClick: () => openWeatherDetail('user')
    });
    setTimeout(() => mainMapCtrl.invalidate(), 50);
  }
  if (detailMapCtrl) {
    detailMapCtrl.applySettings(settings);
    setTimeout(() => detailMapCtrl.invalidate(), 50);
  }
  if (typhoonDetailCtrl) {
    typhoonDetailCtrl.applySettings(settings);
    setTimeout(() => typhoonDetailCtrl.invalidate(), 50);
  }
}

// 已导入的多报时序模拟配置；非 null 时“发送”按 forms 时序推送多报
let importedSimConfig = null;

function toDatetimeLocalValue(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function setTestImportStatus(message, isError) {
  const el = document.getElementById('eewTestImportStatus');
  if (!el) return;
  if (!message) {
    el.style.display = 'none';
    el.textContent = '';
    el.classList.remove('error');
    return;
  }
  el.textContent = message;
  el.classList.toggle('error', !!isError);
  el.style.display = 'block';
}

function isAutoMaxIntensity(value) {
  if (value === undefined || value === null || value === '') return true;
  const text = String(value).trim();
  return text === '自动' || /^auto$/i.test(text);
}

// 用模拟配置 forms 首报预填表单（仅用于预览；真正推送以完整配置时序为准）
function fillTestFormFromSimConfig(form) {
  const base = Date.now();
  const origin = new Date(base + (Number(form.originDelay) || 0) * 1000);
  const report = new Date(base + (Number(form.reportDelay) || 0) * 1000);
  document.getElementById('testReportTime').value = toDatetimeLocalValue(report);
  document.getElementById('testOriginTime').value = toDatetimeLocalValue(origin);
  document.getElementById('testReportNum').value = 1;
  document.getElementById('testHypoCenter').value = form.hypocenter || '';
  document.getElementById('testLatitude').value = form.lat ?? '';
  document.getElementById('testLongitude').value = form.lng ?? '';
  document.getElementById('testMagnitude').value = form.magnitude ?? '';
  document.getElementById('testDepth').value = form.depth ?? 10;
  document.getElementById('testMaxIntensity').value = isAutoMaxIntensity(form.maxIntensity) ? '' : form.maxIntensity;
}

// 兼容单条预警 JSON（wolfx API 风格 / 内部字段命名），取第一个可用值
function pickFirst(obj, keys) {
  for (const key of keys) {
    if (obj[key] !== undefined && obj[key] !== null && obj[key] !== '') return obj[key];
  }
  return '';
}

function normalizeTimeInput(value) {
  const text = String(value || '').trim().replace('T', ' ');
  // "YYYY-MM-DD HH:mm:ss" → datetime-local 需要的 "YYYY-MM-DDTHH:mm"
  return text.slice(0, 16).replace(' ', 'T');
}

function fillTestFormFromEEW(obj) {
  const setVal = (id, value) => {
    if (value !== '' && value !== null && value !== undefined) {
      document.getElementById(id).value = value;
    }
  };
  setVal('testReportTime', normalizeTimeInput(pickFirst(obj, ['ReportTime', 'report_time', 'AnnouncedTime'])));
  setVal('testOriginTime', normalizeTimeInput(pickFirst(obj, ['OriginTime', 'origin_time'])));
  setVal('testReportNum', pickFirst(obj, ['ReportNum', 'Serial']) || 1);
  setVal('testHypoCenter', pickFirst(obj, ['HypoCenter', 'Hypocenter', 'hypocenter', 'location']));
  setVal('testLatitude', pickFirst(obj, ['Latitude', 'latitude', 'lat']));
  setVal('testLongitude', pickFirst(obj, ['Longitude', 'longitude', 'lng', 'lon']));
  setVal('testMagnitude', pickFirst(obj, ['Magnitude', 'Magunitude', 'magnitude']));
  setVal('testDepth', pickFirst(obj, ['Depth', 'depth']));
  setVal('testMaxIntensity', pickFirst(obj, ['MaxIntensity', 'max_intensity', 'shindo', 'intensity']));
}

async function importTestEEWJson() {
  try {
    const res = await window.electronAPI.importTestEEWFile();
    if (!res || res.canceled) return;
    if (res.error) {
      setTestImportStatus(t('test.import.readFail') + res.error, true);
      showToast(t('test.import.readFail'), 'error');
      return;
    }
    let obj;
    try {
      obj = JSON.parse(res.content);
    } catch (error) {
      setTestImportStatus(t('test.import.invalid'), true);
      showToast(t('test.import.invalid'), 'error');
      return;
    }

    if (obj && typeof obj === 'object' && Array.isArray(obj.forms) && obj.forms.length > 0) {
      importedSimConfig = obj;
      fillTestFormFromSimConfig(obj.forms[0]);
      let message = t('test.import.loaded').replace('{n}', obj.forms.length);
      if (obj.id) message += ` ID: ${obj.id}`;
      if (obj.useShindo === true) message += `（${t('test.import.shindo')}）`;
      if (isAutoMaxIntensity(obj.forms[0].maxIntensity)) message += `（${t('test.import.autoNote')}）`;
      setTestImportStatus(message, false);
      showToast(t('test.import.ok'), 'success');
    } else if (
      obj && typeof obj === 'object' &&
      (pickFirst(obj, ['OriginTime', 'origin_time']) !== '' || pickFirst(obj, ['Latitude', 'latitude', 'lat']) !== '')
    ) {
      importedSimConfig = null;
      fillTestFormFromEEW(obj);
      setTestImportStatus(t('test.import.single'), false);
      showToast(t('test.import.ok'), 'success');
    } else {
      setTestImportStatus(t('test.import.invalid'), true);
      showToast(t('test.import.invalid'), 'error');
    }
  } catch (error) {
    console.error('Import test EEW JSON failed:', error);
    showToast(t('test.import.invalid'), 'error');
  }
}

// 按多报时序格式导出当前表单（单报，原点为发震时刻，报告延迟=报告时间-发震时间）
async function exportTestEEWJson() {
  const hypoCenter = document.getElementById('testHypoCenter').value.trim();
  const latitude = parseFloat(document.getElementById('testLatitude').value);
  const longitude = parseFloat(document.getElementById('testLongitude').value);
  const magnitude = parseFloat(document.getElementById('testMagnitude').value);
  const depth = parseInt(document.getElementById('testDepth').value, 10);
  const maxIntensity = parseInt(document.getElementById('testMaxIntensity').value, 10);

  const required = [
    ['testHypoCenter', hypoCenter],
    ['testLatitude', latitude],
    ['testLongitude', longitude],
    ['testMagnitude', magnitude],
    ['testDepth', depth],
    ['testMaxIntensity', maxIntensity]
  ];
  const invalid = required.find(([, value]) => value === '' || value === null || Number.isNaN(value));
  if (invalid) {
    showToast(t('alert.test.incomplete'), 'error');
    const el = document.getElementById(invalid[0]);
    if (el) { el.focus(); if (typeof el.select === 'function') el.select(); }
    return;
  }

  const rangeCheck = [
    ['testLatitude', latitude, -90, 90],
    ['testLongitude', longitude, -180, 180],
    ['testMagnitude', magnitude, 0, 12],
    ['testDepth', depth, 0, 1000],
    ['testMaxIntensity', maxIntensity, 0, 12]
  ];
  const outOfRange = rangeCheck.find(([, value, min, max]) => value < min || value > max);
  if (outOfRange) {
    showToast(t('alert.test.invalidRange'), 'error');
    const el = document.getElementById(outOfRange[0]);
    if (el) { el.focus(); if (typeof el.select === 'function') el.select(); }
    return;
  }

  let reportDelay = 0;
  const reportTimeVal = document.getElementById('testReportTime').value;
  const originTimeVal = document.getElementById('testOriginTime').value;
  if (reportTimeVal && originTimeVal) {
    const diff = (new Date(reportTimeVal).getTime() - new Date(originTimeVal).getTime()) / 1000;
    if (Number.isFinite(diff)) reportDelay = Math.max(0, Math.round(diff));
  }

  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const idSuffix = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}`;

  const config = {
    id: `LaQuake${idSuffix}`,
    title: 'LaQuake 模拟预警',
    useShindo: false,
    forms: [
      {
        originDelay: 0,
        reportDelay,
        isAssumption: false,
        isWarn: false,
        isCanceled: false,
        hypocenter: hypoCenter,
        lat: latitude,
        lng: longitude,
        depth,
        magnitude,
        maxIntensity
      }
    ]
  };

  try {
    const res = await window.electronAPI.exportTestEEWFile(`${config.id}.json`, JSON.stringify(config, null, 2));
    if (!res || res.canceled) return;
    if (res.error) {
      showToast(t('test.export.fail'), 'error');
      return;
    }
    showToast(t('test.export.ok'), 'success');
  } catch (error) {
    console.error('Export test EEW JSON failed:', error);
    showToast(t('test.export.fail'), 'error');
  }
}

function showEEWTestModal() {
  const modal = document.getElementById('eewTestModal');
  if (importedSimConfig && Array.isArray(importedSimConfig.forms) && importedSimConfig.forms.length > 0) {
    // 已加载模拟配置：预览首报的相对时刻（基准=此刻）
    fillTestFormFromSimConfig(importedSimConfig.forms[0]);
  } else {
    const now = new Date();
    const nowStr = toDatetimeLocalValue(now);
    document.getElementById('testReportTime').value = nowStr;
    document.getElementById('testOriginTime').value = nowStr;
  }
  modal.classList.add('show');
}

function closeEEWTestModal() {
  const modal = document.getElementById('eewTestModal');
  modal.classList.remove('show');
}

async function sendEEWTest() {
  // 已导入多报时序配置：按 forms 中各报的 reportDelay 自动推送，不走单报校验
  if (importedSimConfig) {
    try {
      const res = await window.electronAPI.sendTestEEWSequence(importedSimConfig);
      if (res && res.ok) {
        closeEEWTestModal();
        showToast(t('test.sequence.sent').replace('{n}', res.count), 'success');
      } else {
        showToast(t('test.sequence.fail'), 'error');
      }
    } catch (error) {
      console.error('Failed to run EEW simulation:', error);
      showToast(t('test.sequence.fail'), 'error');
    }
    return;
  }
  const fields = [
    { id: 'testReportTime', value: document.getElementById('testReportTime').value },
    { id: 'testReportNum', value: document.getElementById('testReportNum').value },
    { id: 'testOriginTime', value: document.getElementById('testOriginTime').value },
    { id: 'testHypoCenter', value: document.getElementById('testHypoCenter').value.trim() },
    { id: 'testLatitude', value: document.getElementById('testLatitude').value },
    { id: 'testLongitude', value: document.getElementById('testLongitude').value },
    { id: 'testMagnitude', value: document.getElementById('testMagnitude').value },
    { id: 'testDepth', value: document.getElementById('testDepth').value },
    { id: 'testMaxIntensity', value: document.getElementById('testMaxIntensity').value }
  ];

  const firstInvalid = fields.find(f => f.value === '' || f.value === null || f.value === undefined);
  if (firstInvalid) {
    showToast(t('alert.test.incomplete'), 'error');
    const el = document.getElementById(firstInvalid.id);
    if (el) {
      el.focus();
      if (typeof el.select === 'function') el.select();
    }
    return;
  }

  const reportTime = document.getElementById('testReportTime').value;
  const reportNum = parseInt(document.getElementById('testReportNum').value, 10);
  const originTime = document.getElementById('testOriginTime').value;
  const hypoCenter = document.getElementById('testHypoCenter').value.trim();
  const latitude = parseFloat(document.getElementById('testLatitude').value);
  const longitude = parseFloat(document.getElementById('testLongitude').value);
  const magnitude = parseFloat(document.getElementById('testMagnitude').value);
  const depth = parseInt(document.getElementById('testDepth').value, 10);
  const maxIntensity = parseInt(document.getElementById('testMaxIntensity').value, 10);

  const numericFields = [
    ['testLatitude', latitude, -90, 90],
    ['testLongitude', longitude, -180, 180],
    ['testMagnitude', magnitude, 0, 12],
    ['testDepth', depth, 0, 1000],
    ['testMaxIntensity', maxIntensity, 0, 12]
  ];
  const outOfRange = numericFields.find(([, val, min, max]) => isNaN(val) || val < min || val > max);
  if (outOfRange) {
    showToast(t('alert.test.invalidRange'), 'error');
    const el = document.getElementById(outOfRange[0]);
    if (el) {
      el.focus();
      el.select();
    }
    return;
  }

  const testData = {
    ReportTime: reportTime.replace('T', ' '),
    ReportNum: reportNum,
    OriginTime: originTime.replace('T', ' '),
    HypoCenter: hypoCenter,
    Latitude: latitude,
    Longitude: longitude,
    Magnitude: magnitude,
    Depth: depth,
    MaxIntensity: maxIntensity
  };

  try {
    window.electronAPI.sendTestEEW(testData);
    closeEEWTestModal();
    showToast(t('alert.test.sent'), 'success');
  } catch (error) {
    console.error('Failed to send test EEW:', error);
    showToast(t('alert.test.fail'), 'error');
  }
}

function playSound(filePath) {
  try {
    const audio = new Audio(`file:///${filePath.replace(/\\/g, '/')}`);
    audio.volume = 1.0;
    audio.play().catch((error) => {
      console.error('Failed to play sound:', error.message);
    });
  } catch (error) {
    console.error('Error playing sound:', error.message);
  }
}

function clearEEWHistory() {
  showConfirmDialog(t('alert.clearEEW.confirm'), (confirmed) => {
    if (!confirmed) return;
    try {
      window.electronAPI.clearEEWHistory();
      showToast(t('alert.clearEEW.success'), 'success');
    } catch (error) {
      console.error('Failed to clear EEW history:', error);
      showToast(t('alert.clearEEW.fail'), 'error');
    }
  });
}

function resetSettings() {
  showConfirmDialog(t('alert.reset.confirm'), (confirmed) => {
    if (!confirmed) return;
    try {
      window.electronAPI.resetSettings();
      loadSettings();
      applySettingsToMaps();
      showToast(t('alert.reset.success'), 'success');
    } catch (error) {
      console.error('Failed to reset settings:', error);
      showToast(t('alert.save.fail'), 'error');
    }
  });
}

/* ==================== 更新检查与更新日志 Markdown 渲染 ==================== */

let pendingUpdateResult = null;

function updateEscapeHtml(text) {
  return String(text === undefined || text === null ? '' : text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function updateSafeUrl(url) {
  const value = String(url || '').trim();
  if (!/^https?:\/\//i.test(value)) return '';
  return value.replace(/"/g, '%22').replace(/'/g, '%27');
}

// 行内 Markdown：图片、链接、粗体、斜体、行内代码、删除线
function renderMarkdownInline(text) {
  let value = updateEscapeHtml(text);
  value = value.replace(/`([^`]+)`/g, '<code>$1</code>');
  value = value.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, (match, alt, url) => {
    const safe = updateSafeUrl(url);
    return safe ? `<img src="${safe}" alt="${alt}" loading="lazy">` : alt;
  });
  value = value.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, (match, label, url) => {
    const safe = updateSafeUrl(url);
    return safe ? `<a href="${safe}" class="md-link">${label}</a>` : label;
  });
  value = value.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  value = value.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  value = value.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  value = value.replace(/(^|[^_])_([^_\n]+)_/g, '$1<em>$2</em>');
  value = value.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  return value;
}

function isMarkdownTableSeparator(line) {
  const text = String(line || '').trim();
  return text.includes('|') && /^[\s|:\-]+$/.test(text) && /-{3,}/.test(text);
}

function isMarkdownTableStart(lines, index) {
  return !!(lines[index] && lines[index].includes('|') &&
    lines[index + 1] && isMarkdownTableSeparator(lines[index + 1]));
}

function splitMarkdownTableRow(line) {
  return String(line || '')
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function isMarkdownBlockStart(lines, index) {
  const line = lines[index] || '';
  if (!line.trim()) return true;
  if (/^\s{0,3}#{1,6}\s+/.test(line)) return true;
  if (/^\s{0,3}([-*_])\s*(?:\1\s*){2,}$/.test(line)) return true;
  if (/^\s*>\s?/.test(line)) return true;
  if (/^\s*(?:[*+-]|\d+[.)])\s+/.test(line)) return true;
  if (isMarkdownTableStart(lines, index)) return true;
  return false;
}

function renderMarkdownListEntries(entries, start, indent, ordered) {
  let html = `<${ordered ? 'ol' : 'ul'}>`;
  let index = start;
  while (index < entries.length) {
    const entry = entries[index];
    if (entry.indent < indent || entry.indent > indent) break;
    let item = renderMarkdownInline(entry.text);
    index += 1;
    if (index < entries.length && entries[index].indent > entry.indent) {
      const child = renderMarkdownListEntries(
        entries, index, entries[index].indent, entries[index].ordered
      );
      item += child.html;
      index = child.next;
    }
    html += `<li>${item}</li>`;
  }
  return { html: `${html}</${ordered ? 'ol' : 'ul'}>`, next: index };
}

// 轻量 Markdown 渲染（标题、列表、表格、引用、代码、图片、链接等）
function renderMarkdown(markdown) {
  const raw = String(markdown || '').replace(/\r\n?/g, '\n');
  const imageTags = [];
  let text = raw.replace(/<img\b[^>]*>/gi, (tag) => {
    const srcMatch = tag.match(/src\s*=\s*["']([^"']+)["']/i);
    if (!srcMatch) return '';
    const url = updateSafeUrl(srcMatch[1]);
    if (!url) return '';
    const altMatch = tag.match(/alt\s*=\s*["']([^"']*)["']/i);
    const alt = altMatch ? updateEscapeHtml(altMatch[1]) : '';
    imageTags.push(`<img src="${url}" alt="${alt}" loading="lazy">`);
    return `\u0000IMG${imageTags.length - 1}\u0000`;
  });
  text = text.replace(/<br\s*\/?>/gi, '\n');

  const lines = text.split('\n');
  const html = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index += 1;
      continue;
    }

    const headingMatch = line.match(/^\s{0,3}(#{1,6})\s+(.*)$/);
    if (headingMatch) {
      const level = Math.min(headingMatch[1].length, 6);
      const content = headingMatch[2].replace(/\s+#+\s*$/, '');
      html.push(`<h${level}>${renderMarkdownInline(content)}</h${level}>`);
      index += 1;
      continue;
    }

    if (/^\s{0,3}([-*_])\s*(?:\1\s*){2,}$/.test(line)) {
      html.push('<hr>');
      index += 1;
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const quote = [];
      while (index < lines.length && /^\s*>\s?/.test(lines[index])) {
        quote.push(renderMarkdownInline(lines[index].replace(/^\s*>\s?/, '')));
        index += 1;
      }
      html.push(`<blockquote>${quote.join('<br>')}</blockquote>`);
      continue;
    }

    if (isMarkdownTableStart(lines, index)) {
      const headers = splitMarkdownTableRow(line);
      index += 2;
      const rows = [];
      while (index < lines.length && lines[index].includes('|') && lines[index].trim()) {
        const cells = splitMarkdownTableRow(lines[index]);
        rows.push('<tr>' + cells.map((cell) => `<td>${renderMarkdownInline(cell)}</td>`).join('') + '</tr>');
        index += 1;
      }
      html.push(
        '<div class="md-table-wrap"><table><thead><tr>' +
        headers.map((cell) => `<th>${renderMarkdownInline(cell)}</th>`).join('') +
        '</tr></thead><tbody>' + rows.join('') + '</tbody></table></div>'
      );
      continue;
    }

    const listLine = line.match(/^(\s*)([*+-]|\d+[.)])\s+(.*)$/);
    if (listLine) {
      const entries = [];
      while (index < lines.length) {
        const itemMatch = lines[index].match(/^(\s*)([*+-]|\d+[.)])\s+(.*)$/);
        if (!itemMatch) break;
        entries.push({
          indent: itemMatch[1].replace(/\t/g, '    ').length,
          ordered: /\d/.test(itemMatch[2]),
          text: itemMatch[3]
        });
        index += 1;
      }
      html.push(renderMarkdownListEntries(entries, 0, entries[0].indent, entries[0].ordered).html);
      continue;
    }

    // 普通段落：连续文本行合并，保留换行
    const paragraph = [];
    while (index < lines.length && !isMarkdownBlockStart(lines, index)) {
      paragraph.push(renderMarkdownInline(lines[index]));
      index += 1;
    }
    if (paragraph.length) html.push(`<p>${paragraph.join('<br>')}</p>`);
    else index += 1;
  }

  return html.join('\n').replace(/\u0000IMG(\d+)\u0000/g, (match, imageIndex) => {
    return imageTags[Number(imageIndex)] || '';
  });
}

function buildUpdateChangelogHtml(result) {
  const sections = [];
  if (result.addedMarkdown) {
    sections.push(
      `<div class="update-section"><div class="update-section-title added">${updateEscapeHtml(t('update.added'))}</div>` +
      renderMarkdown(result.addedMarkdown) + '</div>'
    );
  }
  if (result.fixedMarkdown) {
    sections.push(
      `<div class="update-section"><div class="update-section-title fixed">${updateEscapeHtml(t('update.fixed'))}</div>` +
      renderMarkdown(result.fixedMarkdown) + '</div>'
    );
  }
  if (result.otherMarkdown) {
    sections.push(
      `<div class="update-section"><div class="update-section-title">${updateEscapeHtml(t('update.other'))}</div>` +
      renderMarkdown(result.otherMarkdown) + '</div>'
    );
  }
  if (!sections.length) {
    sections.push(
      `<div class="update-section"><p>${updateEscapeHtml(t('update.noDetails'))}</p></div>`
    );
  }
  return sections.join('');
}

function showUpdateModal(result) {
  if (!result || !result.hasUpdate) return;
  pendingUpdateResult = result;
  const versionEl = document.getElementById('updateModalVersion');
  if (versionEl) versionEl.textContent = result.latestTag || `V${result.latestVersion || ''}`;
  const metaEl = document.getElementById('updateModalMeta');
  if (metaEl) {
    const current = result.currentVersion ? `V${result.currentVersion}` : '';
    const latest = result.latestTag || (result.latestVersion ? `V${result.latestVersion}` : '');
    const count = (result.releases || []).length;
    metaEl.innerHTML =
      `<span>${updateEscapeHtml(t('update.current'))} ${updateEscapeHtml(current)}</span>` +
      `<span class="update-arrow">→</span>` +
      `<span>${updateEscapeHtml(t('update.latest'))} ${updateEscapeHtml(latest)}</span>` +
      (count > 1 ? ` · ${updateEscapeHtml(t('update.releaseCount', count))}` : '');
  }
  const bodyEl = document.getElementById('updateModalBody');
  if (bodyEl) {
    bodyEl.innerHTML = buildUpdateChangelogHtml(result);
    bodyEl.scrollTop = 0;
  }
  const modal = document.getElementById('updateModal');
  if (modal) modal.classList.add('show');
}

function closeUpdateModal() {
  const modal = document.getElementById('updateModal');
  if (modal) modal.classList.remove('show');
  pendingUpdateResult = null;
}

function ignoreUpdateVersion() {
  const version = pendingUpdateResult && (pendingUpdateResult.latestTag || pendingUpdateResult.latestVersion);
  if (version) {
    settings.ignoredUpdateVersion = version;
    persistSetting({ ignoredUpdateVersion: version });
    showToast(t('update.ignored'), 'success');
  }
  const modal = document.getElementById('updateModal');
  if (modal) modal.classList.remove('show');
  pendingUpdateResult = null;
}

function openUpdatePage() {
  const url = (pendingUpdateResult && pendingUpdateResult.releaseUrl) ||
    'https://github.com/Latte0903/LaQuake/releases';
  try {
    window.electronAPI.openExternal(url);
  } catch (error) {
    console.error('Failed to open update page:', error);
  }
  closeUpdateModal();
}

async function checkForUpdatesManually() {
  const statusEl = document.getElementById('updateCheckStatus');
  if (statusEl) {
    statusEl.textContent = t('settings.checkUpdate.checking');
    statusEl.style.color = '#94a3b8';
  }
  let result = null;
  try {
    result = await window.electronAPI.checkForUpdate();
  } catch (error) {
    result = null;
  }
  if (!result || !result.ok) {
    if (statusEl) {
      statusEl.textContent = t('settings.checkUpdate.fail');
      statusEl.style.color = '#f87171';
    }
    showToast(t('settings.checkUpdate.fail'), 'error');
    return;
  }
  if (result.hasUpdate) {
    if (statusEl) statusEl.textContent = '';
    showUpdateModal(result);
  } else {
    if (statusEl) {
      statusEl.textContent = t('settings.checkUpdate.latest');
      statusEl.style.color = '#34d399';
    }
    showToast(t('settings.checkUpdate.latest'), 'success');
  }
}


const DEFAULT_PUSH_JSON = '{\n  "device_key": "你的Key「可在BarkAPP获取」",\n  "title": "LaQuake",\n  "body": "地震速报：{FZSK}{ZZMC}发生{ZHENJI}级地震，震中距您{ZZJ}km。",\n  "level": "timeSensitive",\n  "sound": "minuet",\n  "volume": 10\n}';
const DEFAULT_EQ_PUSH_JSON = '{\n  "device_key": "你的Key「可在BarkAPP获取」",\n  "title": "LaQuake",\n  "body": "地震速报：{FZSK}{ZZMC}发生{ZHENJI}级地震，震中距您{ZZJ}km。",\n  "level": "timeSensitive",\n  "sound": "minuet",\n  "volume": 10\n}';

function loadPushSettingsUI() {
  const mode = settings.pushMode || 'simple';
  const modeRadio = document.querySelector(`input[name="pushMode"][value="${mode}"]`);
  if (modeRadio) modeRadio.checked = true;
  document.getElementById('barkUrl').value = settings.barkUrl || 'https://api.day.app/push';
  document.getElementById('barkDeviceKey').value = settings.barkDeviceKey || '';
  document.getElementById('pushUrl').value = settings.pushUrl || '';
  const tpl = settings.pushJsonTemplate;
  document.getElementById('pushJsonTemplate').value =
    tpl === undefined || tpl === null || String(tpl).trim() === '' ? DEFAULT_PUSH_JSON : tpl;
  const eqTpl = settings.eqPushJsonTemplate;
  document.getElementById('eqPushJsonTemplate').value =
    eqTpl === undefined || eqTpl === null || String(eqTpl).trim() === '' ? DEFAULT_EQ_PUSH_JSON : eqTpl;
  // 记录最后聚焦的模板编辑框，供变量插入按钮选择目标
  ['pushJsonTemplate', 'eqPushJsonTemplate'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('focus', () => { lastFocusedPushTextarea = el; });
  });
  switchPushMode(mode);
}

function switchPushMode(mode) {
  const simplePanel = document.getElementById('pushSimplePanel');
  const proPanel = document.getElementById('pushProPanel');
  if (mode === 'pro') {
    simplePanel.style.display = 'none';
    proPanel.style.display = 'block';
  } else {
    simplePanel.style.display = 'block';
    proPanel.style.display = 'none';
  }
  // 初始化回填 UI 时设置值未变化，不触发落盘；仅用户手动切换时持久化
  if (settings.pushMode !== mode) {
    settings.pushMode = mode;
    persistSetting({ pushMode: mode });
  }
}

// 记录最后聚焦的模板编辑框，变量插入按钮据此选择目标
let lastFocusedPushTextarea = null;

function insertPushVar(token) {
  const textarea = lastFocusedPushTextarea || document.getElementById('pushJsonTemplate');
  const start = textarea.selectionStart !== null ? textarea.selectionStart : textarea.value.length;
  const end = textarea.selectionEnd !== null ? textarea.selectionEnd : textarea.value.length;
  textarea.value = textarea.value.slice(0, start) + token + textarea.value.slice(end);
  textarea.focus();
  textarea.selectionStart = textarea.selectionEnd = start + token.length;
  // 程序化赋值不会触发 input 事件，手动派发以走实时保存
  textarea.dispatchEvent(new Event('input'));
}

function collectPushSettings() {
  const modeRadio = document.querySelector('input[name="pushMode"]:checked');
  return {
    ...settings,
    pushMode: modeRadio ? modeRadio.value : 'simple',
    barkUrl: document.getElementById('barkUrl').value.trim() || 'https://api.day.app/push',
    barkDeviceKey: document.getElementById('barkDeviceKey').value.trim(),
    pushUrl: document.getElementById('pushUrl').value.trim(),
    pushJsonTemplate: document.getElementById('pushJsonTemplate').value,
    eqPushJsonTemplate: document.getElementById('eqPushJsonTemplate').value
  };
}

async function testPushSettings() {
  const updated = collectPushSettings();
  if (updated.pushMode === 'pro') {
    for (const id of ['pushJsonTemplate', 'eqPushJsonTemplate']) {
      try {
        JSON.parse(updated[id === 'pushJsonTemplate' ? 'pushJsonTemplate' : 'eqPushJsonTemplate']);
      } catch (error) {
        showToast(t('push.jsonInvalid'), 'error', 3200);
        document.getElementById(id).focus();
        return;
      }
    }
  } else if (!updated.barkDeviceKey) {
    showToast(t('push.deviceKey.required'), 'error');
    document.getElementById('barkDeviceKey').focus();
    return;
  }
  window.electronAPI.saveSettings(updated);
  settings = updated;
  try {
    const result = await window.electronAPI.testPush();
    if (result && result.ok) {
      showToast(t('push.test.success'), 'success', 3200);
    } else {
      showToast(t('push.test.fail') + (result && result.error ? '：' + result.error : ''), 'error', 4000);
    }
  } catch (error) {
    console.error('Failed to test push:', error);
    showToast(t('push.test.fail'), 'error');
  }
}

function showAbout() {
  document.getElementById('about-modal').classList.add('active');
}

function closeAbout() {
  document.getElementById('about-modal').classList.remove('active');
}

function showDisclaimer() {
  document.getElementById('disclaimer-modal').classList.add('active');
}

function closeDisclaimer() {
  document.getElementById('disclaimer-modal').classList.remove('active');
}

/* ==================== 首次运行交互式引导 ==================== */

let obActive = false;
let obPaused = false;
let obIndex = -1;
let obTimer = null;
let obLastHadTarget = null;
let obEnterTs = 0;
let obBoundClick = null;

// 元素真实可见性（兼容 fixed 定位元素）
function obVisible(el) {
  if (!el) return false;
  if (el.getClientRects().length === 0) return false;
  const cs = getComputedStyle(el);
  return cs.display !== 'none' && cs.visibility !== 'hidden';
}

function obEl(selector) {
  const el = selector ? document.querySelector(selector) : null;
  return obVisible(el) ? el : null;
}

// 两个导航/菜单项之间需要等待数据或视图渲染完成，target 暂时解析不到时使用 waitKey 文案
const OB_STEPS = [
  {
    centered: true,
    titleKey: 'onboarding.intro.title',
    bodyKey: 'onboarding.intro.body',
    advance: 'manual',
    nextKey: 'onboarding.start'
  },
  {
    target: '#nav-eq',
    titleKey: 'onboarding.s1.title',
    bodyKey: 'onboarding.s1.body',
    advance: 'click'
  },
  {
    target: '#eqList .list-item',
    titleKey: 'onboarding.s2.title',
    bodyKey: 'onboarding.s2.body',
    waitKey: 'onboarding.waitEq',
    advance: 'click'
  },
  {
    target: '.detail-back-button',
    titleKey: 'onboarding.s3.title',
    bodyKey: 'onboarding.s3.body',
    advance: 'click'
  },
  {
    target: '#nav-map',
    titleKey: 'onboarding.s4.title',
    bodyKey: 'onboarding.s4.body',
    advance: 'click'
  },
  {
    target: '#nav-settings',
    titleKey: 'onboarding.s5.title',
    bodyKey: 'onboarding.s5.body',
    advance: 'click'
  },
  {
    target: '#settingsMenuMap',
    titleKey: 'onboarding.s6.title',
    bodyKey: 'onboarding.s6.body',
    waitKey: 'onboarding.waitSettings',
    advance: 'click'
  },
  {
    target: '#mapPageNotice',
    titleKey: 'onboarding.s7.title',
    bodyKey: 'onboarding.s7.body',
    advance: 'check',
    minDwell: 2200,
    check: () => {
      const el = document.getElementById('mapPageNotice');
      return !!el && !el.classList.contains('active');
    }
  },
  {
    target: '#nav-map',
    titleKey: 'onboarding.s8.title',
    bodyKey: 'onboarding.s8.body',
    advance: 'click'
  },
  {
    centered: true,
    titleKey: 'onboarding.sim.title',
    bodyKey: 'onboarding.sim.body',
    advance: 'choice'
  },
  {
    target: '#wsClose',
    titleKey: 'onboarding.s9.title',
    bodyKey: 'onboarding.s9.body',
    waitKey: 'onboarding.waitAlert',
    advance: 'click'
  },
  {
    centered: true,
    titleKey: 'onboarding.finish.title',
    bodyKey: 'onboarding.finish.body',
    advance: 'manual',
    nextKey: 'onboarding.done'
  }
];

function obResolveTarget(step) {
  if (!step || step.centered || !step.target) return null;
  return obEl(step.target);
}

function obSetTipDisplay(show) {
  const tip = document.getElementById('obTip');
  if (tip) tip.style.display = show ? 'block' : 'none';
}

function obRenderActions(step) {
  const box = document.getElementById('obTipActions');
  box.innerHTML = '';
  const addBtn = (labelKey, cls, onClick) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ob-btn' + (cls ? ' ' + cls : '');
    b.textContent = t(labelKey);
    b.addEventListener('click', onClick);
    box.appendChild(b);
    return b;
  };
  if (step.advance === 'manual') {
    if (step.nextKey !== 'onboarding.done') addBtn('onboarding.skip', 'ghost', () => obEnd(true));
    addBtn(step.nextKey || 'onboarding.next', 'primary', () => obNext());
  } else if (step.advance === 'choice') {
    addBtn('onboarding.sim.no', 'ghost', () => obEnd(true));
    addBtn('onboarding.sim.yes', 'primary', () => obChooseSim());
  } else {
    addBtn('onboarding.skip', 'ghost', () => obEnd(true));
  }
}

function obRender(step) {
  const stepEl = document.getElementById('obTipStep');
  const titleEl = document.getElementById('obTipTitle');
  const bodyEl = document.getElementById('obTipBody');
  const tip = document.getElementById('obTip');
  const hasTarget = step.centered ? true : !!obResolveTarget(step);
  stepEl.textContent = step.centered ? '' : t('onboarding.progress', obIndex + 1, OB_STEPS.length);
  titleEl.textContent = t(step.titleKey);
  bodyEl.textContent = (!step.centered && !hasTarget && step.waitKey) ? t(step.waitKey) : t(step.bodyKey);
  obLastHadTarget = hasTarget;
  tip.classList.toggle('centered', !!step.centered);
  obRenderActions(step);
  obPosition();
}

function obPosition() {
  const step = OB_STEPS[obIndex];
  if (!step) return;
  const sp = document.getElementById('obSpotlight');
  const tip = document.getElementById('obTip');
  const layer = document.getElementById('onboardingLayer');
  const target = step.centered ? null : obResolveTarget(step);

  if (!target) {
    // 居中步骤：隐藏聚光灯，改为整层压暗
    sp.style.display = 'none';
    if (layer) layer.style.background = 'rgba(3, 8, 20, 0.55)';
    tip.style.left = '';
    tip.style.top = '';
    tip.classList.add('centered');
    return;
  }

  if (layer) layer.style.background = '';
  tip.classList.remove('centered');
  const pad = 6;
  const r = target.getBoundingClientRect();
  sp.style.display = 'block';
  sp.style.left = (r.left - pad) + 'px';
  sp.style.top = (r.top - pad) + 'px';
  sp.style.width = (r.width + pad * 2) + 'px';
  sp.style.height = (r.height + pad * 2) + 'px';

  const tw = 344;
  const th = tip.offsetHeight || 180;
  const gap = 14;
  let left = r.left + r.width / 2 - tw / 2;
  left = Math.max(12, Math.min(left, window.innerWidth - tw - 12));
  let top;
  if (r.top > window.innerHeight / 2) {
    top = r.top - th - gap;
    if (top < 12) top = r.bottom + gap;
  } else {
    top = r.bottom + gap;
    if (top + th > window.innerHeight - 12) top = r.top - th - gap;
  }
  top = Math.max(12, Math.min(top, window.innerHeight - th - 12));
  tip.style.left = left + 'px';
  tip.style.top = top + 'px';
}

function obTick() {
  if (!obActive || obPaused) return;
  const step = OB_STEPS[obIndex];
  if (!step) return;

  // 目标出现状态变化时刷新正文（例如地震速报数据异步加载完成）
  const hasTarget = step.centered ? true : !!obResolveTarget(step);
  if (hasTarget !== obLastHadTarget) {
    const bodyEl = document.getElementById('obTipBody');
    bodyEl.textContent = (!step.centered && !hasTarget && step.waitKey) ? t(step.waitKey) : t(step.bodyKey);
    obLastHadTarget = hasTarget;
  }

  obPosition();

  if (step.advance === 'check' && typeof step.check === 'function') {
    if ((Date.now() - obEnterTs) >= (step.minDwell || 0) && step.check()) {
      obNext();
    }
  }
}

// 捕获阶段监听：不拦截真实点击，仅在用户点中当前高亮目标时推进
function obHandleDocClick(e) {
  if (!obActive || obPaused) return;
  const step = OB_STEPS[obIndex];
  if (!step || step.advance !== 'click') return;
  const target = obResolveTarget(step);
  if (target && (target === e.target || target.contains(e.target))) {
    setTimeout(() => { if (obActive && !obPaused) obNext(); }, 40);
  }
}

function obGoto(i) {
  obIndex = i;
  obEnterTs = Date.now();
  obPaused = false;
  obSetTipDisplay(true);
  obRender(OB_STEPS[obIndex]);
}

function obNext() {
  if (!obActive) return;
  if (obIndex >= OB_STEPS.length - 1) {
    obEnd(true);
    return;
  }
  obGoto(obIndex + 1);
}

function obChooseSim() {
  obPaused = true;
  obSetTipDisplay(false);
  const sp = document.getElementById('obSpotlight');
  if (sp) sp.style.display = 'none';
  const consent = document.getElementById('obSimConsentModal');
  if (consent) consent.classList.add('active');
}

function obSimConsent(agree) {
  const consent = document.getElementById('obSimConsentModal');
  if (consent) consent.classList.remove('active');
  if (!agree) {
    obEnd(true);
    return;
  }
  runExampleEewSim().then((ok) => {
    if (!obActive) return;
    // 示例启动成功 → 等待地图右上角预警信息卡出现；失败则直接进入结束步骤
    obGoto(ok ? 10 : 11);
  });
}

function obStart() {
  if (obActive) return;
  obActive = true;
  obPaused = false;
  obBoundClick = obHandleDocClick;
  document.addEventListener('click', obBoundClick, true);
  document.getElementById('onboardingLayer').style.display = 'block';
  obLastHadTarget = null;
  obGoto(0);
  if (obTimer) clearInterval(obTimer);
  obTimer = setInterval(obTick, 250);
}

function obEnd(markDone) {
  if (!obActive) return;
  obActive = false;
  obPaused = false;
  obIndex = -1;
  if (obTimer) { clearInterval(obTimer); obTimer = null; }
  if (obBoundClick) { document.removeEventListener('click', obBoundClick, true); obBoundClick = null; }
  const layer = document.getElementById('onboardingLayer');
  const tip = document.getElementById('obTip');
  const sp = document.getElementById('obSpotlight');
  const consent = document.getElementById('obSimConsentModal');
  if (layer) layer.style.display = 'none';
  if (layer) layer.style.background = '';
  if (tip) tip.style.display = 'none';
  if (sp) sp.style.display = 'none';
  if (consent) consent.classList.remove('active');
  if (markDone) {
    settings.onboardingDone = true;
    persistSetting({ onboardingDone: true });
  }
}

// 使用内置示例文件（Media/Testjson/New_Test.json）新建一次多报时序模拟预警
async function runExampleEewSim() {
  try {
    const res = await window.electronAPI.getExampleEewSim();
    if (!res || !res.ok || !res.config) {
      showToast(t('onboarding.sim.sampleFail'), 'error');
      return false;
    }
    const r = await window.electronAPI.sendTestEEWSequence(res.config);
    if (r && r.ok) {
      showToast(t('onboarding.sim.started', r.count), 'success');
      return true;
    }
    showToast(t('onboarding.sim.fail'), 'error');
    return false;
  } catch (error) {
    console.error('runExampleEewSim failed:', error);
    showToast(t('onboarding.sim.fail'), 'error');
    return false;
  }
}

// 首次安装完成打开运行时：网络正常且未完成过引导才展示
async function maybeStartOnboarding() {
  try {
    if (settings.onboardingDone) return;
  } catch (error) {
    return;
  }
  // 稍作等待，让首屏与地震速报数据先加载
  await new Promise((resolve) => setTimeout(resolve, 800));
  let net = false;
  try {
    const r = await window.electronAPI.runHealthCheck();
    net = !!(r && r.net);
  } catch (error) {
    net = false;
  }
  // 网络不正常则不展示引导（不标记完成，下次启动再尝试）
  if (!net) return;
  obStart();
}

document.addEventListener('DOMContentLoaded', init);
