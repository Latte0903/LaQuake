const { app, BrowserWindow, ipcMain, dialog, shell, nativeImage, Tray, Menu } = require('electron');
// 真实预警由后台轮询触发，渲染进程没有用户手势，默认自动播放策略会拦截
// new Audio().play()（表现为：设置页测试能响、真实/测试预警不响）
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const axios = require('axios');
const { SeismicAPI } = require('./src/api');
const { DataStore } = require('./src/store');
const { GeoCalculator } = require('./src/geo');
const intensityLib = require('./src/intensity');
const { SoundManager } = require('./src/sound');
const { SettingsManager } = require('./src/settings');
const updater = require('./src/updater');
const { loadLanguage, t, getCurrentLang, getTranslations } = require('./src/i18n');

const isMac = process.platform === 'darwin';
const isWindows = process.platform === 'win32';
const APP_ICON_ICO = path.join(__dirname, 'Media', 'LaQuake.ico');
const APP_ICON_PNG = path.join(__dirname, 'Media', 'LaQuake.png');

// Windows 任务栏与通知需要 AppUserModelID 才能正确归组到应用
if (isWindows) app.setAppUserModelId('com.laquake.app');

// 卸载器是 Windows 专用组件（注册表/快捷方式清理），macOS 不进入该分支
const UNINSTALL_MODE = isWindows && process.argv.includes('--uninstall');
if (UNINSTALL_MODE) {
  require('./uninstaller/uninstall-main').run();
}

ipcMain.on('app-version', (event) => {
  event.returnValue = app.getVersion();
});

ipcMain.on('i18n-t', (event, payload) => {
  event.returnValue = t(payload.key, ...(payload.args || []));
});
ipcMain.on('i18n-lang', (event) => {
  event.returnValue = getCurrentLang();
});
ipcMain.on('i18n-translations', (event) => {
  event.returnValue = getTranslations();
});
ipcMain.on('i18n-set-lang', (event, lang) => {
  loadLanguage(lang);
  event.returnValue = getCurrentLang();
});

ipcMain.on('win-minimize', () => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
});

ipcMain.on('win-toggle-maximize', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMaximized()) {
    mainWindow.unmaximize();
  } else {
    mainWindow.maximize();
  }
});

ipcMain.on('win-close', () => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
});

ipcMain.on('win-is-maximized', (event) => {
  event.returnValue = mainWindow && !mainWindow.isDestroyed() ? mainWindow.isMaximized() : false;
});

if (!UNINSTALL_MODE) {
  const gotTheLock = app.requestSingleInstanceLock();

  if (!gotTheLock) {
    app.quit();
  } else {
    app.on('second-instance', () => {
      if (mainWindow) {
        try {
          // macOS 下窗口可能被隐藏，需先激活应用再聚焦窗口
          if (isMac) app.focus({ steal: true });
          if (mainWindow.isMinimized()) mainWindow.restore();
          if (!mainWindow.isVisible()) mainWindow.show();
          mainWindow.setAlwaysOnTop(true);
          mainWindow.focus();
          mainWindow.moveTop();
          setTimeout(() => {
            if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setAlwaysOnTop(false);
          }, 800);
          // 再次启动实例时也检查一次更新（单实例锁下由现有进程接收）
          setTimeout(() => { autoCheckForUpdates(); }, 1500);
        } catch (error) {
          try {
            fs.appendFileSync(errorLogPath, `${new Date().toISOString()} second-instance error: ${error.stack}\n`);
          } catch (logError) {}
        }
      }
    });
  }
}

let mainWindow = null;
let alertWindow = null;
let tray = null;
let isQuitting = false;

const userDataPath = app.getPath('userData');
const appPath = app.getPath('exe');
const appDir = path.dirname(appPath);
const documentsPath = app.getPath('documents');
const laDirPath = path.join(documentsPath, 'LaQuake');
const laFilePath = path.join(laDirPath, 'LaQuakeBackUp.La');

const api = new SeismicAPI();
const store = new DataStore(userDataPath);
store.setLAFilePath(laFilePath);
const geo = new GeoCalculator();
const sound = new SoundManager();
const settings = new SettingsManager(path.join(userDataPath, 'settings.json'));

let eewPollingTimer = null;
let eqPollingTimer = null;
let currentEEW = null;
let sWaveTimer = null;
let sWaveArrived = false;
let isFirstLoad = true;
// 速报首屏标志：久未打开后首次拉取会有积压记录，首轮只通知最新一条
let isEQFirstLoad = true;
let processedEEW = {};
let alertExpireTime = 7200000;

// 用户已关闭（弹窗关闭 / 地图预警卡关闭）的地震事件：
// 其后所有报仍照常入库记录报数与信息，但不再向用户推送与弹窗
const dismissedEEWEvents = new Set();

function isEEWDismissed(eventId) {
  return !!eventId && dismissedEEWEvents.has(eventId);
}

// 各数据源发震时间的 UTC 偏移：JMA 为 UTC+9，CENC/SC/FJ/CQ/CWA 均为 UTC+8
const SOURCE_UTC_OFFSET = { cenc: 8, sc: 8, fj: 8, cq: 8, cwa: 8, jma: 9 };
// 服务器时间 - 本机时间（ms）。客户端时钟可能有偏差，倒计时必须与真实时间轴对齐，
// 用 ntp.json 周期性校准；校时失败时保持 0（退化为用本机时钟）
let serverClockOffset = 0;
let lastNtpSync = 0;
let ntpSyncTimer = null;

const getCorrectedNow = () => Date.now() + serverClockOffset;

async function syncServerTime() {
  const start = Date.now();
  try {
    const data = await api.getServerTime();
    const end = Date.now();
    if (!data || data.timestamp === null || data.timestamp === undefined) return;
    let serverMs = Number(data.timestamp);
    if (!Number.isFinite(serverMs)) return;
    if (serverMs > 0 && serverMs < 1e12) serverMs *= 1000; // 秒级时间戳兜底
    // 合理性校验：2000-01-01 ~ 2100-01-01，异常值不采信
    if (serverMs < 946684800000 || serverMs > 4102444800000) return;
    // 网络往返过大时中点估算不可信，放弃本次校准
    if (end - start > 5000) return;
    // 时间戳对应请求往返中点时刻
    serverClockOffset = serverMs - (start + end) / 2;
    lastNtpSync = end;
    console.log('Server clock offset synced:', Math.round(serverClockOffset), 'ms, rtt:', end - start, 'ms');
  } catch (error) {
    console.error('Failed to sync server time:', error.message);
  }
}

// 横波到达的唯一权威算法：
//   发震时刻（数据源时区，绝对时间戳）+ 震源距 / 横波速度 = 横波理论到达时刻
//   倒计时 = 到达时刻 - 当前时刻（经服务器校时）
// 而不是从“预警发出/收到”才开始计时——预警发出前横波已经在传播
function computeSWaveArrival(eew, distance, source) {
  const sWaveSpeed = Number(settings.get('sWaveSpeed', 4)) || 4;
  const offsetHours = SOURCE_UTC_OFFSET[source] ?? 8;
  const originMs = geo.parseSourceTime(eew.OriginTime ?? eew.origin_time, offsetHours);
  const depth = intensityLib.getEventDepth(eew);
  const surfaceDistance = Number(distance) || 0;
  const hypoDistance = geo.calcHypocentralDistance(depth, surfaceDistance);
  const travelSeconds = hypoDistance / sWaveSpeed;
  const originValid = !Number.isNaN(originMs);
  const arrivalMs = originValid ? originMs + travelSeconds * 1000 : NaN;
  const remainingMs = originValid ? Math.max(0, arrivalMs - getCorrectedNow()) : 0;
  return {
    originMs,
    depth,
    hypoDistance,
    travelSeconds,
    arrivalMs,
    remainingMs,
    sWaveSeconds: Math.max(0, Math.ceil(remainingMs / 1000))
  };
}

[process.stdout, process.stderr].forEach(stream => {
  if (stream && typeof stream.on === 'function') {
    stream.on('error', () => {});
  }
});

const errorLogPath = path.join(userDataPath, 'laquake-error.log');
process.on('uncaughtException', (error) => {
  try {
    fs.appendFileSync(errorLogPath, `${new Date().toISOString()} uncaughtException: ${error && error.stack ? error.stack : error}\n`);
  } catch (logError) {}
});
process.on('unhandledRejection', (reason) => {
  try {
    fs.appendFileSync(errorLogPath, `${new Date().toISOString()} unhandledRejection: ${reason}\n`);
  } catch (logError) {}
});

function restoreFromLAFile() {
  if (!fs.existsSync(laFilePath)) return;
  try {
    const content = fs.readFileSync(laFilePath, 'utf-8');
    const lines = content.split('\n');

    if (lines.length >= 2 && lines[0] === 'LAQUAKE_DATA_V1') {
      const jsonData = JSON.parse(lines.slice(1).join('\n'));
      if (jsonData.isActivated && jsonData.settings) {
        settings.save(jsonData.settings);

        const userLat = parseFloat(jsonData.settings.userLatitude) || 30.67;
        const userLon = parseFloat(jsonData.settings.userLongitude) || 104.07;
        store.loadFromLAFile(userLat, userLon);
      }
    }
  } catch (error) {
    console.error('Failed to restore from LA file:', error.message);
  }
}

function getWindowIcon() {
  // Windows 用 .ico 保留多尺寸；macOS/Linux 用 PNG，.ico 在非 Windows 下渲染效果差
  return isWindows ? APP_ICON_ICO : APP_ICON_PNG;
}

function getTrayIcon() {
  const icon = nativeImage.createFromPath(isWindows ? APP_ICON_ICO : APP_ICON_PNG);
  if (isMac && !icon.isEmpty()) {
    // macOS 菜单栏图标以 18px 渲染，直接使用大图会被裁切或模糊
    return icon.resize({ width: 18, height: 18 });
  }
  return icon;
}

function setupApplicationMenu() {
  if (!isMac) {
    Menu.setApplicationMenu(null);
    return;
  }
  // macOS 必须保留应用菜单，否则 Cmd+Q / Cmd+C / Cmd+V 等系统快捷键全部失效
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' },
    { role: 'editMenu' },
    { role: 'windowMenu' }
  ]));
}

/* ---------------- 更新检查（GitHub Releases） ---------------- */

let updateCheckStarted = false;
let updateCheckInterval = null;

function isUpdateIgnored(latestTag) {
  const ignored = String(settings.get('ignoredUpdateVersion', '') || '').trim();
  if (!ignored || !latestTag) return false;
  // 只有“最新版本不高于已忽略版本”时才跳过；出现更高版本仍会提醒
  return updater.compareVersions(updater.parseVersion(latestTag), updater.parseVersion(ignored)) <= 0;
}

async function autoCheckForUpdates() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const result = await updater.checkForUpdate(app.getVersion());
  if (result && result.ok) {
    settings.set('lastUpdateCheck', Date.now());
    if (result.hasUpdate && !isUpdateIgnored(result.latestTag)) {
      try {
        mainWindow.webContents.send('updateAvailable', result);
      } catch (error) {
        console.error('Failed to send updateAvailable:', error.message);
      }
    }
  }
}

// 每次启动检查一次；运行期间每 3 天再检查一次
function setupUpdateChecker() {
  if (updateCheckStarted) return;
  updateCheckStarted = true;
  setTimeout(autoCheckForUpdates, 6000);
  updateCheckInterval = setInterval(autoCheckForUpdates, 3 * 24 * 60 * 60 * 1000);
}

function createWindow() {
  const { width, height } = settings.get('windowSize', { width: 800, height: 600 });
  
  mainWindow = new BrowserWindow({
    width: width,
    height: height,
    minWidth: 600,
    minHeight: 460,
    icon: getWindowIcon(),
    frame: false,
    title: 'LaQuake',
    show: false,
    backgroundColor: '#0f172a',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      enableRemoteModule: false,
      backgroundThrottling: false
    }
  });

  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
    }
  });

  const notifyMaximize = () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('maximize-change', mainWindow.isMaximized());
    }
  };
  mainWindow.on('maximize', notifyMaximize);
  mainWindow.on('unmaximize', notifyMaximize);

  mainWindow.webContents.on('render-process-gone', (event, details) => {
    try {
      fs.appendFileSync(errorLogPath, `${new Date().toISOString()} render-process-gone: ${JSON.stringify(details)}\n`);
    } catch (logError) {}
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.reload();
        mainWindow.show();
      }
    }, 1000);
  });

  mainWindow.on('unresponsive', () => {
    try {
      fs.appendFileSync(errorLogPath, `${new Date().toISOString()} window unresponsive\n`);
    } catch (logError) {}
  });

  mainWindow.loadFile('index.html');

  mainWindow.webContents.on('before-input-event', (event, input) => {
    // macOS 习惯 Cmd+Option+I；Windows/Linux 用 Ctrl+Shift+I 或 F12
    const devToolsCombo = isMac
      ? (input.meta && input.alt && input.key.toLowerCase() === 'i')
      : (input.control && input.shift && input.key.toLowerCase() === 'i');
    if (devToolsCombo) {
      event.preventDefault();
      mainWindow.webContents.toggleDevTools();
    }
    if (!isMac && input.key === 'F12') {
      event.preventDefault();
      mainWindow.webContents.toggleDevTools();
    }
  });

  mainWindow.webContents.on('did-finish-load', () => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      mainWindow.show();
      mainWindow.focus();
    }
    setupUpdateChecker();
  });

  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription) => {
    try {
      fs.appendFileSync(errorLogPath, `${new Date().toISOString()} did-fail-load: ${errorCode} ${errorDescription}\n`);
    } catch (logError) {}
    if (errorCode !== -3) {
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.loadFile('index.html');
      }, 1500);
    }
  });

  mainWindow.on('close', (event) => {
    if (isQuitting) return;
    // macOS 关闭窗口即隐藏到菜单栏，应用保留在 Dock，Cmd+Q 才真正退出
    if (isMac) {
      event.preventDefault();
      mainWindow.hide();
      return;
    }
    if (settings.get('minimizeToTray', true)) {
      event.preventDefault();
      mainWindow.hide();
      if (tray && isWindows) {
        tray.displayBalloon({
          title: 'LaQuake',
          content: t('app.tray.minimized')
        });
      }
    } else {
      cleanup();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  createTray();
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  // macOS 下窗口显示后还需激活应用，否则可能停留在后台
  if (isMac) app.focus({ steal: true });
  mainWindow.show();
  mainWindow.focus();
}

function createTray() {
  tray = new Tray(getTrayIcon());
  
  const contextMenu = Menu.buildFromTemplate([
    {
      label: t('app.tray.show'),
      click: showMainWindow
    },
    {
      label: t('app.tray.quit'),
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);

  tray.setToolTip(t('app.tray'));
  tray.setContextMenu(contextMenu);
  
  // macOS 点击菜单栏图标会直接弹出菜单，避免同时抢焦点显示主窗口
  if (!isMac) tray.on('click', showMainWindow);
}

function cleanup() {
  if (eewPollingTimer) clearInterval(eewPollingTimer);
  if (eqPollingTimer) clearInterval(eqPollingTimer);
  if (sWaveTimer) clearInterval(sWaveTimer);
  if (ntpSyncTimer) clearInterval(ntpSyncTimer);
  testSimTimers.forEach(timer => clearTimeout(timer));
  testSimTimers.clear();
  if (alertWindow && !alertWindow.isDestroyed()) alertWindow.destroy();

  if (fs.existsSync(laFilePath)) {
    const currentSettings = settings.load();
    store.saveToLAFileSync(currentSettings);
  }
  
  store.close();
}

function clearPollingTimers() {
  if (eewPollingTimer) {
    clearInterval(eewPollingTimer);
    eewPollingTimer = null;
  }
  if (eqPollingTimer) {
    clearInterval(eqPollingTimer);
    eqPollingTimer = null;
  }
}

// 仅按当前设置重建轮询定时器（不立即拉取），供设置实时保存后热更新间隔
function setupPollingTimers() {
  const eewInterval = settings.get('eewPollInterval', 1000);
  const eqInterval = settings.get('eqPollInterval', 5000);

  eewPollingTimer = setInterval(async () => {
    try {
      await fetchEEWData();
    } catch (error) {
      console.error('EEW polling error:', error);
    }
  }, eewInterval);

  eqPollingTimer = setInterval(async () => {
    try {
      await fetchEQData();
    } catch (error) {
      console.error('EQ polling error:', error);
    }
  }, eqInterval);
}

async function startPolling() {
  clearPollingTimers();
  setupPollingTimers();

  await fetchEEWData();
  await fetchEQData();
}

const PING_TARGETS = [
  { name: 'Google', url: 'https://www.google.com/generate_204' },
  { name: 'Baidu', url: 'https://www.baidu.com/' }
];

async function measureLatency(url) {
  const start = Date.now();
  await axios.get(url, {
    timeout: 5000,
    maxRedirects: 0,
    validateStatus: status => status >= 200 && status < 400
  });
  return Date.now() - start;
}

async function runHealthCheck() {
  const result = { api: false, net: false, pingTarget: null, pingMs: null };
  try {
    await measureLatency(`${api.baseURL}/ntp.json`);
    result.api = true;
  } catch (error) {
    result.api = false;
  }
  for (const target of PING_TARGETS) {
    try {
      result.pingMs = await measureLatency(target.url);
      result.net = true;
      result.pingTarget = target.name;
      break;
    } catch (error) {
      // try next target
    }
  }
  return result;
}

ipcMain.handle('runHealthCheck', async () => {
  try {
    return await runHealthCheck();
  } catch (error) {
    return { api: false, net: false, pingTarget: null, pingMs: null };
  }
});

// 手动检查更新：忽略“该版本不再提醒”限制，用户主动点击时始终展示结果
ipcMain.handle('checkForUpdate', async () => {
  const result = await updater.checkForUpdate(app.getVersion());
  if (result && result.ok) settings.set('lastUpdateCheck', Date.now());
  return result;
});

// 批量计算市级行政区烈度：城市代表点取行政区中心点（WGS84）
ipcMain.on('computeCityIntensities', (event, payload = {}) => {
  try {
    const magnitude = Number(payload.magnitude);
    const depth = Number.isFinite(Number(payload.depth)) ? Number(payload.depth) : 10;
    const lat = Number(payload.lat);
    const lon = Number(payload.lon);
    const cities = Array.isArray(payload.cities) ? payload.cities : [];
    if (!isFinite(magnitude) || !isFinite(lat) || !isFinite(lon)) {
      event.returnValue = null;
      return;
    }
    const values = {};
    for (const city of cities) {
      let distance = Number(city && city.distance);
      if (!isFinite(distance) || distance < 0) {
        const clat = Number(city && city.lat);
        const clon = Number(city && city.lon);
        if (!isFinite(clat) || !isFinite(clon)) continue;
        distance = geo.calculateDistance(lat, lon, clat, clon);
      }
      const raw = Math.max(intensityLib.calcCsis(magnitude, depth, distance), 0);
      values[String(city.adcode || '')] = Math.round(raw * 10) / 10;
    }
    event.returnValue = values;
  } catch (error) {
    console.error('computeCityIntensities failed:', error.message);
    event.returnValue = null;
  }
});

// 台风数据（台风说 API）：网络请求统一走主进程，渲染进程只拿结果
ipcMain.handle('getTyphoons', async () => {
  try {
    return await api.getTyphoons();
  } catch (error) {
    console.error('getTyphoons failed:', error.message);
    return [];
  }
});

ipcMain.handle('getTyphoonDetail', async (event, code) => {
  try {
    return await api.getTyphoonDetail(code);
  } catch (error) {
    console.error('getTyphoonDetail failed:', error.message);
    return null;
  }
});

ipcMain.handle('getTyphoonHistoryYears', async () => {
  try {
    return await api.getTyphoonHistoryYears();
  } catch (error) {
    console.error('getTyphoonHistoryYears failed:', error.message);
    return [];
  }
});

ipcMain.handle('getTyphoonHistoryYear', async (event, year) => {
  try {
    return await api.getTyphoonHistoryYear(year);
  } catch (error) {
    console.error('getTyphoonHistoryYear failed:', error.message);
    return [];
  }
});

// 天气数据：天气请求统一走主进程（Open-Meteo 默认，和风天气可选）
function getWeatherContext() {
  const all = settings.getAll();
  return {
    provider: all.weatherSource || 'open-meteo',
    lang: all.language || 'zh-CN',
    qweather: {
      host: all.qweatherApiHost || '',
      keyId: all.qweatherKeyId || '',
      developerId: all.qweatherDeveloperId || '',
      projectId: all.qweatherProjectId || '',
      privateKey: all.qweatherPrivateKey || ''
    }
  };
}

ipcMain.handle('weather:get', async (event, payload) => {
  try {
    const opts = getWeatherContext();
    return await api.getWeather(payload && payload.lat, payload && payload.lon, opts);
  } catch (error) {
    console.error('weather:get failed:', error.message);
    return { ok: false, error: error.message };
  }
});

ipcMain.handle('weather:alerts', async (event, payload) => {
  try {
    const opts = getWeatherContext();
    return await api.getWeatherAlerts(payload && payload.lat, payload && payload.lon, opts.qweather, opts.lang);
  } catch (error) {
    console.error('weather:alerts failed:', error.message);
    return { ok: false, alerts: [] };
  }
});

ipcMain.handle('weather:searchCity', async (event, query) => {
  try {
    return await api.searchCity(query, settings.get('language', 'zh-CN'));
  } catch (error) {
    console.error('weather:searchCity failed:', error.message);
    return [];
  }
});

async function fetchEEWData() {
  const source = settings.get('eewSource', 'cenc');
  const eewCWA = settings.get('eewCWA', false);
  const count = settings.get('eewCount', 10);
  
  const sources = [source];
  if (eewCWA && source !== 'cwa') {
    sources.push('cwa');
  }
  
  // 首轮积压场景下各源达阈值的候选，整轮结束后仅补发最新一条
  const firstLoadCandidates = [];
  for (const src of sources) {
    const candidate = await fetchEEWFromSource(src, count);
    if (candidate) firstLoadCandidates.push(candidate);
  }

  const history = await store.getEEWHistory(count);
  if (mainWindow) {
    mainWindow.webContents.send('eewHistory', history);
  }

  if (isFirstLoad) {
    if (firstLoadCandidates.length > 0) {
      // 跨源按发震时刻取最新；同一时刻多报时取报告号更大者
      firstLoadCandidates.sort((a, b) => {
        if (b.originMs !== a.originMs) return b.originMs - a.originMs;
        return (b.eew.ReportNum || b.eew.Serial || 0) - (a.eew.ReportNum || a.eew.Serial || 0);
      });
      const latest = firstLoadCandidates[0];
      const ageMs = Date.now() - latest.originMs;
      let dispatchedLatest = false;
      try {
        // 过期预警（默认超过 2 小时）首轮不弹窗、不推送，避免久未打开后被旧警报惊吓
        if (Number.isFinite(ageMs) && ageMs <= alertExpireTime) {
          console.log(`EEW: First load — ${firstLoadCandidates.length} candidate(s), pushing only the latest (age ${Math.round(ageMs / 1000)}s)`);
          handleEEWAlert(latest.eew, latest.localIntensity, latest.source);
          dispatchedLatest = true;
        } else {
          console.log(`EEW: First load complete — latest report too old (${Math.round(ageMs / 1000)}s), no alert`);
        }
      } finally {
        // 首轮候选统一在派发/判定之后消费：未被选中的旧事件不应在下一轮再次弹窗，
        // 同时记录基线烈度，避免同一报在后续轮询中被误判为“升级”
        for (const candidate of firstLoadCandidates) {
          const state = processedEEW[candidate.eew.EventID];
          if (!state) continue;
          state.maxSerial = Math.max(state.maxSerial, candidate.serial || 0);
          state.lastLocalIntensity = candidate.localIntensity;
          state.lastEpicenterIntensity = candidate.epicenterIntensity;
          state.lastMagnitude = candidate.magnitude;
          if (dispatchedLatest && candidate === latest) {
            state.lastAlertTime = Date.now();
          }
        }
      }
    } else {
      console.log('EEW: First load complete (no report above threshold)');
    }
    isFirstLoad = false;
  }
}

async function fetchEEWFromSource(source, count) {
  try {
    const data = await api.getEEW(source);
    
    console.log(`EEW [${source}] API Response:`, JSON.stringify(data));
    
    if (!data || typeof data !== 'object' || !data.EventID) {
      console.log(`EEW [${source}]: No valid data or missing EventID`);
      return;
    }
    
    const eew = data;
    eew._source = source;
    const eventId = eew.EventID;
    const serial = eew.Serial || eew.ReportNum || 0;
    const now = Date.now();
    
    const originTime = geo.parseSourceTime(eew.OriginTime, SOURCE_UTC_OFFSET[source] ?? 8);
    if (Number.isNaN(originTime)) {
      console.log(`EEW [${source}]: Invalid OriginTime:`, eew.OriginTime);
      return;
    }
    
    const timeSinceOrigin = now - originTime;
    console.log(`EEW [${source}]: Time since origin:`, timeSinceOrigin / 1000, 'seconds, source:', source);

    const { localIntensity, epicenterIntensity, region } = evaluateEewIntensity(eew, source);
    eew._epicenterIntensity = epicenterIntensity;
    eew._intRegion = region;
    console.log(`EEW [${source}]: Local intensity:`, localIntensity, 'Epicenter intensity:', epicenterIntensity, 'Region:', region);

    const userLat = settings.get('userLatitude', 30.67);
    const userLon = settings.get('userLongitude', 104.07);
    const isNew = await store.addEEW(eew, localIntensity, userLat, userLon);
    console.log(`EEW [${source}]: Added to store:`, isNew, 'EventID:', eventId, 'Serial/ReportNum:', serial);
    
    if (!processedEEW[eventId]) {
      processedEEW[eventId] = {
        maxSerial: 0,
        lastAlertTime: 0,
        lastLocalIntensity: null,
        lastEpicenterIntensity: null,
        lastMagnitude: null
      };
    }
    const eventState = processedEEW[eventId];
    const magnitude = intensityLib.getEventMagnitude(eew);

    const isNewSerial = serial > eventState.maxSerial;
    // 同一事件即使序号未变/回落，只要烈度或震级更高，也必须按“升级”处理，
    // 不能被冷却时间窗直接丢弃（低估型漏报）
    const isEscalation = isIntensityEscalation(
      eventState.lastLocalIntensity, localIntensity,
      eventState.lastEpicenterIntensity, epicenterIntensity,
      eventState.lastMagnitude, magnitude
    );

    if (!isNewSerial && !isEscalation) return;

    console.log(`EEW [${source}]: ${isEscalation ? 'Escalation' : 'New report'} detected, serial:`,
      serial, 'prev max:', eventState.maxSerial);

    // 该事件已被用户关闭：仅入库（上方已 addEEW），不再推送与弹窗
    if (isEEWDismissed(eventId)) {
      eventState.maxSerial = Math.max(eventState.maxSerial, serial);
      return;
    }

    // 本地烈度无法判定（null）时不参与阈值判断：既不弹窗也不推送
    const meetsThreshold = intensityLib.isKnownIntensity(localIntensity) &&
      localIntensity >= settings.get('minLocalIntensity', 0);
    if (!meetsThreshold) {
      eventState.maxSerial = Math.max(eventState.maxSerial, serial);
      return;
    }

    if (isFirstLoad) {
      // 启动首轮（久未打开的积压场景）：先收集候选，整轮结束后仅补发最新且仍在有效期内的一条
      return {
        eew, localIntensity, epicenterIntensity, magnitude, source,
        originMs: originTime, serial
      };
    }

    const nowTime = Date.now();
    const alertCooldown = 10000;
    const windowShowingThisEvent = !!(alertWindow && !alertWindow.isDestroyed() &&
      alertWindow.isVisible() && currentEEW && currentEEW.EventID === eventId);
    const inCooldown = nowTime - eventState.lastAlertTime <= alertCooldown;

    // 同一事件的任何新报都原地刷新窗口；只有“升级报”或冷却期已过才重复推送/响铃。
    // 冷却不再决定窗口是否更新，避免窗口停留在旧的低估值；升级报也永远能穿透冷却。
    const shouldNotify = isEscalation || !windowShowingThisEvent || !inCooldown;

    eventState.lastLocalIntensity = localIntensity;
    eventState.lastEpicenterIntensity = epicenterIntensity;
    eventState.lastMagnitude = magnitude;
    if (shouldNotify) {
      eventState.lastAlertTime = nowTime;
    }

    handleEEWAlert(eew, localIntensity, source, { notify: shouldNotify });
    // 派发完成后才推进序号：派发异常时下一轮仍可重试，不会被序号提前消费
    eventState.maxSerial = Math.max(eventState.maxSerial, serial);
  } catch (error) {
    console.error(`Fetch EEW data error [${source}]:`, error);
  }
}

function getConfiguredEqSources() {
  const raw = settings.get('eqSources', null);
  const list = Array.isArray(raw) && raw.length ? raw : [settings.get('eqSource', 'cenc')];
  const valid = ['cenc', 'jma'];
  const sources = [...new Set(list.filter((source) => valid.includes(source)))];
  return sources.length ? sources : ['cenc'];
}

async function fetchEQData() {
  const sources = getConfiguredEqSources();
  const count = settings.get('eqCount', 20);
  
  try {
    const lists = await Promise.all(sources.map(async (source) => ({
      source,
      list: await api.getEQList(source)
    })));
    const items = [];
    for (const entry of lists) {
      for (const eq of entry.list || []) {
        items.push({ eq, source: entry.source });
      }
    }
    const userLat = settings.get('userLatitude', 30.67);
    const userLon = settings.get('userLongitude', 104.07);
    
    if (!items.length) return;

    // 多源合并后按发震时刻倒序
    items.sort((a, b) => {
      const timeA = new Date(a.eq.time || a.eq.Time || '').getTime();
      const timeB = new Date(b.eq.time || b.eq.Time || '').getTime();
      if (!isNaN(timeA) && !isNaN(timeB) && timeB !== timeA) return timeB - timeA;
      const numA = parseInt((a.eq.EventID || '').match(/\d+/)?.[0] || '0');
      const numB = parseInt((b.eq.EventID || '').match(/\d+/)?.[0] || '0');
      return numB - numA;
    });

    // 首轮积压场景下达阈值的新速报：全部照常入库，但只通知最新一条
    const firstLoadPushes = [];

    for (const { eq, source } of items) {
      const { localIntensity, epicenterIntensity, region, distance } = evaluateEqIntensity(eq, source, userLat, userLon);
      eq._source = source;
      eq._epicenterIntensity = epicenterIntensity;
      eq._intRegion = region;
      eq._localIntensity = localIntensity;
      eq._distance = distance;
      const isNew = await store.addEQ(eq, userLat, userLon, localIntensity, epicenterIntensity, region);

      if (isNew) {
        // 只取已知烈度参与判定；两者都未知则静默入库、不通知
        const knownIntensities = [localIntensity, epicenterIntensity]
          .filter(value => intensityLib.isKnownIntensity(value));
        const notifyIntensity = knownIntensities.length > 0 ? Math.max(...knownIntensities) : null;
        if (intensityLib.isKnownIntensity(notifyIntensity) &&
            notifyIntensity >= settings.get('minEQIntensity', 0)) {
          if (isEQFirstLoad) {
            firstLoadPushes.push({ eq, localIntensity, distance });
          } else {
            playNamedSound('newrecord');
            await sendEQPost(eq, localIntensity, distance);
          }
        }
      }
    }

    if (isEQFirstLoad) {
      if (firstLoadPushes.length > 0) {
        // 按发震时刻取最新一条（API 通常已倒序，这里再排序兜底）
        firstLoadPushes.sort((a, b) => {
          const ta = new Date(a.eq.time || a.eq.Time || 0).getTime();
          const tb = new Date(b.eq.time || b.eq.Time || 0).getTime();
          return tb - ta;
        });
        const latest = firstLoadPushes[0];
        console.log(`EQ: First load — ${firstLoadPushes.length} backed-up new report(s), notifying only the latest:`,
          latest.eq.EventID, latest.eq.time || latest.eq.Time);
        playNamedSound('newrecord');
        await sendEQPost(latest.eq, latest.localIntensity, latest.distance);
      } else {
        console.log('EQ: First load complete (no new report above threshold)');
      }
      isEQFirstLoad = false;
    }

    const history = await store.getEQHistory(count);
    mainWindow?.webContents.send('eqHistory', history);
  } catch (error) {
    console.error('Fetch EQ data error:', error);
  }
}

const PUSH_TITLE = '【LaQuake】';
const DEFAULT_BARK_ENDPOINT = 'https://api.day.app/push';
const DEFAULT_PUSH_JSON = '{\n  "device_key": "你的Key「可在BarkAPP获取」",\n  "title": "LaQuake",\n  "body": "地震速报：{FZSK}{ZZMC}发生{ZHENJI}级地震，震中距您{ZZJ}km。",\n  "level": "timeSensitive",\n  "sound": "minuet",\n  "volume": 10\n}';
// 速报默认模板（与预警默认一致的精简文案）
const DEFAULT_EQ_PUSH_JSON = '{\n  "device_key": "你的Key「可在BarkAPP获取」",\n  "title": "LaQuake",\n  "body": "地震速报：{FZSK}{ZZMC}发生{ZHENJI}级地震，震中距您{ZZJ}km。",\n  "level": "timeSensitive",\n  "sound": "minuet",\n  "volume": 10\n}';
const PUSH_VAR_KEYS = ['TITLE', 'BODY', 'FZSK', 'ZZMC', 'ZHENJI', 'LIEDU', 'YGLD', 'ZZJ', 'TIME', 'YHCD', 'BXJY', 'LY'];

const PUSH_SOURCE_NAMES = {
  jma: '日本气象厅',
  cwa: '台湾中央气象署',
  cenc: '中国地震预警网',
  sc: '四川省地震局',
  fj: '福建省地震局',
  cq: '重庆市地震局'
};

function getPushSourceName(source, region) {
  if (PUSH_SOURCE_NAMES[source]) return PUSH_SOURCE_NAMES[source];
  return region === intensityLib.REGION_JP ? '日本气象厅' : '中国地震预警网';
}

function buildSimpleBarkPayload(vars) {
  return applyVarsToObject({
    device_key: settings.get('barkDeviceKey', ''),
    title: vars.TITLE,
    body: vars.BODY,
    level: 'critical',
    sound: 'alarm',
    volume: 10
  }, vars);
}

function buildEewPushVars(eew, localIntensity, distance) {
  // 推送中的“横波将于 X 秒后到达”同样要扣除发震至今已经过去的时间
  const wave = computeSWaveArrival(eew, distance, eew._source || 'cenc');
  const time = Number.isFinite(wave.arrivalMs)
    ? wave.sWaveSeconds
    : Math.max(0, Math.floor(distance / settings.get('sWaveSpeed', 4)));

  // 烈度体系由数据源/区域决定：CSIS 与 JMA 震度的单位、格式、阈值都不同
  const region = eew._intRegion || (intensityLib.isJpSource(eew._source) ? intensityLib.REGION_JP : intensityLib.REGION_CN);
  const scale = intensityLib.getIntensityScaleInfo(region);
  const ly = getPushSourceName(eew._source, region);

  const fzsk = eew.OriginTime || '';
  const zzmc = eew.HypoCenter || eew.Hypocenter || eew.hypocenter || t('label.unknown');
  const zhenji = eew.Magnitude || eew.Magunitude || eew.magnitude || '0';
  const liedu = intensityLib.formatIntensityValue(region, eew._epicenterIntensity);
  const hasLocal = intensityLib.isKnownIntensity(localIntensity);
  const ygld = hasLocal ? intensityLib.formatIntensityValue(region, localIntensity) : '未知';
  const zzj = distance.toFixed(1);
  const yhcd = intensityLib.getShakeDegree(localIntensity, region);
  const bxjy = intensityLib.getAvoidanceAdvice(localIntensity, region);
  const adviceText = bxjy ? `${yhcd}，${bxjy}` : yhcd;
  // 本地烈度未知时不能写成“烈度 0 度/无感”，改为说明暂无法评估
  const localPart = hasLocal
    ? `预估本地${scale.label}${ygld}${scale.unit}，横波将于${time}秒后到达。${adviceText}。`
    : `本地${scale.label}暂无法评估，横波将于${time}秒后到达，请关注官方后续信息。`;
  const body = `紧急地震预警！${fzsk}${zzmc}发生${zhenji}级地震。${localPart}来自${ly}。`;

  return { TITLE: PUSH_TITLE, BODY: body, FZSK: fzsk, ZZMC: zzm, ZHENJI: zhenji, LIEDU: liedu, YGLD: ygld, ZZJ: zzj, TIME: String(time), YHCD: yhcd, BXJY: bxjy, LY: ly };
}

function buildEqPushVars(eq, localIntensity, distance) {
  const region = eq._intRegion || (intensityLib.isJpSource(eq._source) ? intensityLib.REGION_JP : intensityLib.REGION_CN);
  const scale = intensityLib.getIntensityScaleInfo(region);
  const ly = getPushSourceName(eq._source, region);

  const fzsk = eq.time || eq.Time || '';
  const zzmc = eq.location || eq.placeName || eq.place_name || eq.Location || t('label.unknown');
  const zhenji = eq.magnitude || eq.Magnitude || '0';
  const liedu = intensityLib.formatIntensityValue(region, eq._epicenterIntensity);
  const hasLocal = intensityLib.isKnownIntensity(localIntensity);
  const ygld = hasLocal ? intensityLib.formatIntensityValue(region, localIntensity) : '未知';
  const zzj = distance.toFixed(1);
  const time = Math.max(0, Math.floor(distance / settings.get('sWaveSpeed', 4)));
  const yhcd = intensityLib.getShakeDegree(localIntensity, region);
  const bxjy = intensityLib.getAvoidanceAdvice(localIntensity, region);
  const adviceText = bxjy ? `${yhcd}，${bxjy}` : yhcd;
  const localPart = hasLocal
    ? `预估本地${scale.label}${ygld}${scale.unit}，震中距${zzj}km。${adviceText}。`
    : `震中距${zzj}km，本地${scale.label}暂无法评估，请关注官方后续信息。`;
  const body = `地震速报：${fzsk}${zzmc}发生${zhenji}级地震，${localPart}来自${ly}。`;

  return { TITLE: PUSH_TITLE, BODY: body, FZSK: fzsk, ZZMC: zzmc, ZHENJI: zhenji, LIEDU: liedu, YGLD: ygld, ZZJ: zzj, TIME: String(time), YHCD: yhcd, BXJY: bxjy, LY: ly };
}

function applyVarsToText(text, vars) {
  let result = String(text ?? '');
  for (const key of PUSH_VAR_KEYS) {
    const value = vars[key] === undefined || vars[key] === null ? '' : String(vars[key]);
    result = result.split(`{${key}}`).join(value);
  }
  return result;
}

function applyVarsToObject(obj, vars) {
  if (typeof obj === 'string') return applyVarsToText(obj, vars);
  if (Array.isArray(obj)) return obj.map(item => applyVarsToObject(item, vars));
  if (obj !== null && typeof obj === 'object') {
    const result = {};
    for (const [key, value] of Object.entries(obj)) {
      result[key] = applyVarsToObject(value, vars);
    }
    return result;
  }
  return obj;
}

async function sendPushNotification(vars, type = 'eew') {
  const mode = settings.get('pushMode', 'simple') === 'pro' ? 'pro' : 'simple';
  let url = '';
  let payload;

  if (mode === 'pro') {
    url = (settings.get('pushUrl', '') || '').trim().replace(/\/+$/, '');
    if (!url) return;
    // 预警与速报使用各自独立的模板键（默认内容一致，用户仍可分别自定义）
    const isEq = type === 'eq';
    const defaultTpl = isEq ? DEFAULT_EQ_PUSH_JSON : DEFAULT_PUSH_JSON;
    const settingKey = isEq ? 'eqPushJsonTemplate' : 'pushJsonTemplate';
    let template;
    try {
      template = JSON.parse(settings.get(settingKey, defaultTpl) || defaultTpl);
    } catch (error) {
      template = JSON.parse(defaultTpl);
    }
    payload = applyVarsToObject(template, vars);
  } else {
    url = (settings.get('barkUrl', '') || '').trim().replace(/\/+$/, '') || DEFAULT_BARK_ENDPOINT;
    const deviceKey = (settings.get('barkDeviceKey', '') || '').trim();
    if (!deviceKey) return;
    payload = buildSimpleBarkPayload(vars);
  }

  const response = await axios.post(url, payload, {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    timeout: 15000
  });
  return response.data;
}

async function sendEEWPost(eew, localIntensity) {
  try {
    const userLat = settings.get('userLatitude', 30.67);
    const userLon = settings.get('userLongitude', 104.07);
    const distance = geo.calculateDistance(userLat, userLon, eew.Latitude, eew.Longitude);
    const vars = buildEewPushVars(eew, localIntensity, distance);
    await sendPushNotification(vars, 'eew');
    console.log('EEW push sent successfully');
  } catch (error) {
    console.error('Failed to send EEW push:', error.message);
  }
}

async function sendEQPost(eq, localIntensityValue, distanceValue) {
  try {
    const distance = Number(distanceValue !== undefined ? distanceValue : eq._distance) || 0;
    // 保留 null：未知本地烈度不能被转成 0
    const rawIntensity = localIntensityValue !== undefined ? localIntensityValue : eq._localIntensity;
    const localIntensity = intensityLib.isKnownIntensity(rawIntensity) ? Number(rawIntensity) : null;
    const vars = buildEqPushVars(eq, localIntensity, distance);
    await sendPushNotification(vars, 'eq');
    console.log('EQ push sent successfully');
  } catch (error) {
    console.error('Failed to send EQ push:', error.message);
  }
}

function isValidLatLon(lat, lon) {
  return lat !== undefined && lat !== null && !isNaN(lat) &&
         lon !== undefined && lon !== null && !isNaN(lon);
}

function evaluateEewIntensity(eew, source = 'cenc') {
  const magnitude = intensityLib.getEventMagnitude(eew);
  const depth = intensityLib.getEventDepth(eew);
  const { lat: epicenterLat, lon: epicenterLon } = intensityLib.getEventLatLon(eew);
  const region = intensityLib.classifyRegion(source, epicenterLat, epicenterLon);

  let epicenterIntensity = null;
  if (region === intensityLib.REGION_JP) {
    epicenterIntensity = intensityLib.getOfficialJpIntensity(eew);
    if (epicenterIntensity === null) {
      epicenterIntensity = intensityLib.estimateEpicenterIntensity(region, magnitude, depth);
    }
  } else if (region === intensityLib.REGION_CN) {
    epicenterIntensity = intensityLib.getOfficialCnIntensity(eew);
    if (epicenterIntensity === null) {
      epicenterIntensity = intensityLib.estimateEpicenterIntensity(region, magnitude, depth);
    }
  }

  const userLat = settings.get('userLatitude', 30.67);
  const userLon = settings.get('userLongitude', 104.07);

  // null = 本地烈度无法判定；不再用 0 冒充“无感”，避免误触发预警
  let localIntensity = null;
  if (isValidLatLon(epicenterLat, epicenterLon)) {
    const distance = geo.calculateDistance(userLat, userLon, epicenterLat, epicenterLon);
    localIntensity = intensityLib.estimateLocalIntensity(region, magnitude, depth, distance);
  }

  return { localIntensity, epicenterIntensity, region };
}

function evaluateEqIntensity(eq, source, userLat, userLon) {
  const magnitude = intensityLib.getEventMagnitude(eq);
  const depth = intensityLib.getEventDepth(eq);
  const { lat: eqLat, lon: eqLon } = intensityLib.getEventLatLon(eq);
  const region = intensityLib.classifyRegion(source, eqLat, eqLon);

  let epicenterIntensity = null;
  if (region === intensityLib.REGION_JP) {
    epicenterIntensity = intensityLib.getOfficialJpIntensity(eq);
    if (epicenterIntensity === null) {
      epicenterIntensity = intensityLib.estimateEpicenterIntensity(region, magnitude, depth);
    }
  } else if (region === intensityLib.REGION_CN) {
    epicenterIntensity = intensityLib.getOfficialCnIntensity(eq);
    if (epicenterIntensity === null) {
      epicenterIntensity = intensityLib.estimateEpicenterIntensity(region, magnitude, depth);
    }
  }

  let localIntensity = null;
  let distance = 0;
  if (isValidLatLon(eqLat, eqLon) && magnitude !== null) {
    distance = geo.calculateDistance(userLat, userLon, eqLat, eqLon);
    localIntensity = intensityLib.estimateLocalIntensity(region, magnitude, depth, distance);
  }

  return { localIntensity, epicenterIntensity, region, distance };
}

function createAlertWindow() {
  if (alertWindow && !alertWindow.isDestroyed()) return alertWindow;

  alertWindow = new BrowserWindow({
    width: 420,
    height: 740,
    minWidth: 380,
    minHeight: 680,
    frame: false,
    resizable: true,
    show: false,
    alwaysOnTop: true,
    skipTaskbar: false,
    backgroundColor: '#7f1d1d',
    title: '地震预警',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  });

  alertWindow.setAlwaysOnTop(true, 'screen-saver');
  // macOS 全屏/多桌面场景下也要弹出预警窗口
  if (isMac) {
    alertWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  }
  alertWindow.loadFile('alert.html');

  alertWindow.once('ready-to-show', () => {
    if (alertWindow && !alertWindow.isDestroyed()) alertWindow.show();
  });

  alertWindow.on('closed', () => {
    alertWindow = null;
    if (currentEEW && currentEEW.EventID) dismissedEEWEvents.add(currentEEW.EventID);
    if (sWaveTimer) {
      clearInterval(sWaveTimer);
      sWaveTimer = null;
    }
    sWaveArrived = false;
  });

  return alertWindow;
}

function showAlertWindow(payload) {
  const win = createAlertWindow();
  const send = () => {
    if (win && !win.isDestroyed()) win.webContents.send('alertData', payload);
  };
  if (win.webContents.isLoading()) {
    win.webContents.once('did-finish-load', send);
  } else {
    send();
  }
  if (!win.isVisible()) win.show();
  win.focus();
}

function handleEEWAlert(eew, localIntensity, source, options = {}) {
  // 用户已关闭该事件：不再推送与弹窗（历史记录仍由入库逻辑保留）
  if (isEEWDismissed(eew.EventID)) return;
  // 本地烈度无法判定：不弹窗、不推送、不响铃
  if (!intensityLib.isKnownIntensity(localIntensity)) {
    console.log('EEW alert skipped: local intensity unavailable');
    return;
  }
  // 窗口刷新始终执行；推送与响铃可被冷却抑制（升级报不受冷却影响）
  const notify = options.notify !== false;

  const epicenterIntensity = eew._epicenterIntensity !== undefined && eew._epicenterIntensity !== null
    ? Number(eew._epicenterIntensity)
    : (intensityLib.parseShindo(eew.MaxIntensity ?? eew.max_intensity) ?? 0);

  const waveSource = source || eew._source || 'cenc';
  const region = eew._intRegion ||
    (intensityLib.isJpSource(waveSource) ? intensityLib.REGION_JP : intensityLib.REGION_CN);
  eew._intRegion = region;

  if (notify) {
    sendEEWPost(eew, localIntensity);
  }

  const userLat = settings.get('userLatitude', 30.67);
  const userLon = settings.get('userLongitude', 104.07);
  const epicenterLat = eew.Latitude ?? eew.latitude;
  const epicenterLon = eew.Longitude ?? eew.longitude;

  let distance = 0;
  if (isValidLatLon(epicenterLat, epicenterLon)) {
    distance = geo.calculateDistance(userLat, userLon, epicenterLat, epicenterLon);
  }

  // 发震时刻 + 震源距/横波速度 = 理论到达时刻；展示前已过去的时间自然被扣掉
  const wave = computeSWaveArrival(eew, distance, waveSource);
  if (Number.isNaN(wave.originMs)) {
    console.log('EEW alert: invalid origin time, countdown forced to 0:', eew.OriginTime);
  } else {
    console.log(`EEW alert [${waveSource}]: hypocenter distance ${wave.hypoDistance.toFixed(1)}km,`,
      'travel', wave.travelSeconds.toFixed(1) + 's,',
      'elapsed', ((getCorrectedNow() - wave.originMs) / 1000).toFixed(1) + 's,',
      'remaining', wave.sWaveSeconds + 's');
  }

  // 红色紧急窗口按体系判定：CSIS ≥6；JMA 震度 6弱（5.75）以上
  const isCritical = intensityLib.isCriticalIntensity(region, epicenterIntensity);

  triggerAlertWindow(eew, localIntensity, distance, wave.sWaveSeconds, wave.arrivalMs, isCritical, wave.originMs);
  if (notify) {
    playNamedSound(isCritical ? 'critical' : 'alert');
  }
}

function playSoundInWindow(win, filePath) {
  if (!win || win.isDestroyed() || !filePath) return;
  let fileUrl;
  try {
    fileUrl = pathToFileURL(filePath).href;
  } catch (error) {
    return;
  }
  // 自包含代码片段，不依赖渲染层的全局函数；JSON.stringify 保证路径安全内嵌
  const snippet =
    '(function(){try{' +
    'var a=new Audio(' + JSON.stringify(fileUrl) + ');' +
    'a.volume=1;' +
    'a.play().catch(function(e){console.error("Failed to play sound:",e&&e.message);});' +
    '}catch(e){console.error("Error playing sound:",e&&e.message);}})();void 0;';
  win.webContents.executeJavaScript(snippet).catch(() => {});
}

// 所有真实事件音效的统一入口（预警、横波到达、摇晃提示、新速报）
function playNamedSound(soundName, options) {
  const force = !!(options && options.force);
  if (!force && settings.get('soundEnabled', true) === false) return;
  const filePath = sound.getSoundFilePath(soundName);
  if (!filePath || !fs.existsSync(filePath)) return;
  playSoundInWindow(mainWindow, filePath);
}

function isHigherIntensity(prev, next) {
  return intensityLib.isKnownIntensity(next) &&
    (!intensityLib.isKnownIntensity(prev) || Number(next) > Number(prev));
}

// 同一事件的“升级报”判定：本地烈度、震中烈度或震级任一更高即视为升级
function isIntensityEscalation(prevLocal, nextLocal, prevEpicenter, nextEpicenter, prevMagnitude, nextMagnitude) {
  return isHigherIntensity(prevLocal, nextLocal) ||
    isHigherIntensity(prevEpicenter, nextEpicenter) ||
    isHigherIntensity(prevMagnitude, nextMagnitude);
}

function triggerAlertWindow(eew, localIntensity, distance, sWaveSeconds, arrivalMs, isCritical, originMs) {
  const newSerial = eew.Serial || eew.ReportNum || 0;
  const sameEvent = !!(currentEEW && currentEEW.EventID === eew.EventID);
  const windowVisible = !!(alertWindow && !alertWindow.isDestroyed() && alertWindow.isVisible());

  // 同一事件的旧报/降级报不再刷新窗口；但升级报（震级或烈度更高）即使序号未增，
  // 也要原地更新，避免窗口停留在旧的低估结果
  if (sameEvent && windowVisible) {
    const prevSerial = currentEEW.Serial || currentEEW.ReportNum || 0;
    const isStale = newSerial <= prevSerial && !isIntensityEscalation(
      currentEEW._localIntensity, localIntensity,
      currentEEW._epicenterIntensity, eew._epicenterIntensity,
      intensityLib.getEventMagnitude(currentEEW), intensityLib.getEventMagnitude(eew)
    );
    if (isStale) return;
  }

  currentEEW = eew;
  eew._localIntensity = localIntensity;
  sWaveArrived = false;

  // 给渲染层的到达时刻换算到本机时钟轴（渲染层直接用 Date.now() 与之比较），
  // 使客户端时钟偏差的修正在两端保持一致
  const arrivalTimestamp = Number.isFinite(arrivalMs) ? arrivalMs - serverClockOffset : null;
  // 发震时刻同样换算到本机时钟轴，供地图 P/S 波扩散与倒计时共用同一时间基准
  const originMsLocal = Number.isFinite(originMs) ? originMs - serverClockOffset : null;

  const region = eew._intRegion ||
    (intensityLib.isJpSource(eew._source) ? intensityLib.REGION_JP : intensityLib.REGION_CN);
  const scale = intensityLib.getIntensityScaleInfo(region);

  const alertPayload = {
    eew,
    region,
    localIntensity,
    localIntensityText: intensityLib.formatIntensityValue(region, localIntensity),
    intensityLabel: scale.label,
    intensityUnit: scale.unit,
    distance,
    sWaveSeconds,
    arrivalTimestamp,
    originMsLocal,
    isCritical,
    yhcd: intensityLib.getShakeDegree(localIntensity, region),
    bxjy: intensityLib.getAvoidanceAdvice(localIntensity, region)
  };

  showAlertWindow(alertPayload);

  // 同步推送给主窗口，地图页据此绘制实时横波/纵波扩散
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('eewAlert', alertPayload);
  }

  if (sWaveTimer) clearInterval(sWaveTimer);
  sWaveTimer = null;

  // 展示时横波尚未到达才需要定时器：到“理论到达时刻”那一刻触发到达音效与提示
  if (Number.isFinite(arrivalMs) && sWaveSeconds > 0) {
    sWaveTimer = setInterval(() => {
      if (sWaveArrived) return;
      if (getCorrectedNow() >= arrivalMs) {
        sWaveArrived = true;
        clearInterval(sWaveTimer);
        sWaveTimer = null;
        playNamedSound('swave');

        setTimeout(() => {
          const intensityLevel = getIntensityLevel(localIntensity, region);
          if (intensityLevel) playNamedSound(intensityLevel);
        }, 2000);

        if (alertWindow && !alertWindow.isDestroyed()) {
          alertWindow.webContents.send('alertWaveArrived');
        }
      }
    }, 500);
  }
}

function getIntensityLevel(intensity, region = intensityLib.REGION_CN) {
  if (!intensityLib.isKnownIntensity(intensity)) return null;
  const value = Number(intensity);
  if (region === intensityLib.REGION_JP) {
    // JMA 震度：4 → 中等摇晃；5弱（4.75）及以上 → 强摇
    if (value >= 4.75) return 'strongshake';
    if (value >= 3.5) return 'midshake';
    if (value >= 2.5) return 'weakshake';
    return null;
  }
  // CSIS：3 度仅为少数人有感，不再触发 midshake
  if (value >= 6) return 'strongshake';
  if (value >= 4) return 'midshake';
  if (value >= 2) return 'weakshake';
  return null;
}

ipcMain.on('getSettings', (event) => {
  event.returnValue = settings.getAll();
});

ipcMain.on('saveSettings', (event, newSettings) => {
  try {
    const oldSettings = settings.getAll();
    settings.save(newSettings);
    // 设置已改为实时保存，渲染进程可能只传单个字段，备份与音效同步必须使用合并后的完整设置
    const mergedSettings = settings.getAll();

    if (fs.existsSync(laFilePath)) {
      store.saveToLAFileSync(mergedSettings);
    }

    sound.updateFromSettings(mergedSettings);

    // 查询超时实时生效（SeismicAPI 每次请求时读取 this.timeout）
    const timeoutMs = Number(mergedSettings.requestTimeout);
    if (!isNaN(timeoutMs) && timeoutMs > 0) {
      api.timeout = timeoutMs;
    }

    // 轮询间隔实时生效：间隔变化时按新间隔重建定时器（不立即额外拉取）
    const eewIntervalChanged = newSettings.eewPollInterval !== undefined &&
      Number(newSettings.eewPollInterval) !== Number(oldSettings.eewPollInterval);
    const eqIntervalChanged = newSettings.eqPollInterval !== undefined &&
      Number(newSettings.eqPollInterval) !== Number(oldSettings.eqPollInterval);
    if (eewIntervalChanged || eqIntervalChanged) {
      clearPollingTimers();
      setupPollingTimers();
    }

    // Reload language if it changed
    if (newSettings.language && newSettings.language !== oldSettings.language) {
      loadLanguage(newSettings.language);
      // Rebuild tray menu with new language
      if (tray) {
        const contextMenu = Menu.buildFromTemplate([
          {
            label: t('app.tray.show'),
            click: showMainWindow
          },
          {
            label: t('app.tray.quit'),
            click: () => {
              isQuitting = true;
              app.quit();
            }
          }
        ]);
        tray.setToolTip(t('app.tray'));
        tray.setContextMenu(contextMenu);
      }
      // Update window title
      if (mainWindow) {
        mainWindow.setTitle(t('app.title'));
      }
    }
    
    event.returnValue = true;
  } catch (error) {
    console.error('Failed to save settings:', error);
    event.returnValue = false;
  }
});

ipcMain.on('resetSettings', (event) => {
  try {
    settings.save({});
    const defaultSettings = settings.load();
    
    if (fs.existsSync(laFilePath)) {
      store.saveToLAFileSync(defaultSettings);
    }
    
    sound.updateFromSettings(defaultSettings);
    
    // Reset language to default
    loadLanguage(defaultSettings.language || 'zh-CN');
    if (tray) {
      const contextMenu = Menu.buildFromTemplate([
        {
          label: t('app.tray.show'),
          click: () => {
            if (mainWindow) {
              mainWindow.show();
            }
          }
        },
        {
          label: t('app.tray.quit'),
          click: () => {
            isQuitting = true;
            app.quit();
          }
        }
      ]);
      tray.setToolTip(t('app.tray'));
      tray.setContextMenu(contextMenu);
    }
    if (mainWindow) {
      mainWindow.setTitle(t('app.title'));
    }
    
    clearPollingTimers();

    processedEEW = {};
    
    startPolling();
    
    fetchEEWData();
    fetchEQData();
    
    event.returnValue = true;
  } catch (error) {
    console.error('Failed to reset settings:', error);
    event.returnValue = false;
  }
});

ipcMain.on('openExternal', (event, url) => {
  shell.openExternal(url);
});

ipcMain.on('getEEWHistory', async (event, count) => {
  console.log('getEEWHistory called with count:', count);
  try {
    const history = await store.getEEWHistory(count || 10);
    console.log('getEEWHistory: returning', history.length, 'items');
    event.sender.send('eewHistory', history);
  } catch (error) {
    console.error('Failed to get EEW history:', error);
    event.sender.send('eewHistory', []);
  }
});

ipcMain.on('sendTestEEW', async (event, testData) => {
  console.log('Received test EEW:', JSON.stringify(testData));
  
  const eew = {
    ...testData,
    EventID: `TEST-${Date.now()}`,
    Serial: testData.ReportNum,
    _source: 'cenc'
  };
  
  const now = Date.now();
  
  const originTime = geo.parseSourceTime(eew.OriginTime, SOURCE_UTC_OFFSET.cenc);
  if (Number.isNaN(originTime)) {
    console.log('Test EEW: Invalid OriginTime:', eew.OriginTime);
    return;
  }
  
  const timeSinceOrigin = now - originTime;
  console.log('Test EEW: Time since origin:', timeSinceOrigin / 1000, 'seconds');
  
  const expireTime = 5 * 60 * 1000;
  
  const { localIntensity, epicenterIntensity, region } = evaluateEewIntensity(eew, 'cenc');
  eew._epicenterIntensity = epicenterIntensity;
  eew._intRegion = region;
  console.log('Test EEW: Local intensity:', localIntensity, 'Epicenter intensity:', epicenterIntensity);

  const eventId = eew.EventID;
  const serial = eew.Serial || eew.ReportNum || 0;
  
  if (!processedEEW[eventId]) {
    processedEEW[eventId] = { maxSerial: 0, lastAlertTime: 0 };
  }
  
  if (serial > processedEEW[eventId].maxSerial) {
    processedEEW[eventId].maxSerial = serial;
    
    // 该事件已被用户关闭：不再推送与弹窗
    if (isEEWDismissed(eventId)) return;

    if (timeSinceOrigin <= expireTime) {
      // 本地烈度未知（null）时不弹窗、不推送
      if (intensityLib.isKnownIntensity(localIntensity) &&
          localIntensity >= settings.get('minLocalIntensity', 0)) {
        const nowTime = Date.now();
        const alertCooldown = 10000;
        
        if (nowTime - processedEEW[eventId].lastAlertTime > alertCooldown) {
          processedEEW[eventId].lastAlertTime = nowTime;
          
          await sendEEWPost(eew, localIntensity);
          console.log('Test EEW: push sent');
          
          handleEEWAlert(eew, localIntensity, 'cenc');
        }
      }
    }
  }
});

// ===== 模拟预警 JSON 导入导出 / 多报时序模拟 =====
const testSimTimers = new Set();

// 按数据源 UTC 偏移生成对应的“墙上时间”字符串（不依赖本机时区），
// 与 geo.parseSourceTime 的解析严格互逆
function formatSourceWallTime(timestamp, utcOffsetHours) {
  const d = new Date(timestamp + Number(utcOffsetHours) * 3600000);
  const p = n => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ` +
    `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

function isAutoIntensityValue(value) {
  if (value === null || value === undefined || value === '') return true;
  const text = String(value).trim();
  return text === '自动' || /^auto$/i.test(text);
}

// 把多报时序 forms 中的一报构造成内部 EEW 对象
function buildSimEEW(form, index, eventId, source, originStr, reportStr) {
  const eew = {
    EventID: eventId,
    Serial: index + 1,
    ReportNum: index + 1,
    OriginTime: originStr,
    ReportTime: reportStr,
    Depth: form.depth === null || form.depth === undefined || form.depth === '' ? 10 : Number(form.depth),
    isWarn: !!form.isWarn,
    isAssumption: !!form.isAssumption,
    _source: source
  };

  const magnitude = parseFloat(form.magnitude);
  const lat = Number(form.lat);
  const lng = Number(form.lng);
  const intensityAuto = isAutoIntensityValue(form.maxIntensity);

  if (source === 'jma') {
    eew.Hypocenter = String(form.hypocenter || '');
    eew.Magunitude = magnitude;
    if (!intensityAuto) eew.MaxIntensity = form.maxIntensity; // 如 5弱/5強/3
  } else {
    eew.HypoCenter = String(form.hypocenter || '');
    eew.Magnitude = magnitude;
    if (!intensityAuto) {
      eew.MaxIntensity = isNaN(Number(form.maxIntensity)) ? form.maxIntensity : Number(form.maxIntensity);
    }
  }
  if (isValidLatLon(lat, lng)) {
    eew.Latitude = lat;
    eew.Longitude = lng;
  }
  return eew;
}

async function dispatchSimulatedReport(eew, source) {
  if (isEEWDismissed(eew.EventID)) {
    console.log('Simulated report skipped: event dismissed');
    return false;
  }
  const { localIntensity, epicenterIntensity, region } = evaluateEewIntensity(eew, source);
  eew._epicenterIntensity = epicenterIntensity;
  eew._intRegion = region;
  if (!intensityLib.isKnownIntensity(localIntensity) ||
      localIntensity < settings.get('minLocalIntensity', 0)) {
    console.log('Simulated report skipped: local intensity unavailable/below threshold:', localIntensity);
    return false;
  }
  await sendEEWPost(eew, localIntensity);
  handleEEWAlert(eew, localIntensity, source);
  return true;
}

ipcMain.handle('sendTestEEWSequence', async (event, config) => {
  try {
    if (!config || !Array.isArray(config.forms) || config.forms.length === 0) {
      return { ok: false, error: 'invalid forms' };
    }
    const source = config.useShindo === true ? 'jma' : 'cenc';
    const tzOffset = SOURCE_UTC_OFFSET[source];

    const rawId = String(config.id || 'sim').replace(/[^\w-]/g, '').slice(0, 40) || 'sim';
    // 同一配置允许重复运行：每次运行独立 EventID，避免被同报序号去重逻辑拦截
    const eventId = `TEST-${rawId}-${Date.now()}`;

    const forms = config.forms
      .map(f => f || {})
      .filter(f => f.isCanceled !== true)
      .filter(f => isFinite(parseFloat(f.magnitude)))
      .sort((a, b) => (Number(a.reportDelay) || 0) - (Number(b.reportDelay) || 0));

    if (forms.length === 0) return { ok: false, error: 'no valid forms' };

    const base = Date.now();
    let scheduled = 0;
    forms.forEach((form, index) => {
      const originMs = base + (Number(form.originDelay) || 0) * 1000;
      const reportMs = base + (Number(form.reportDelay) || 0) * 1000;
      const eew = buildSimEEW(
        form, index, eventId, source,
        formatSourceWallTime(originMs, tzOffset),
        formatSourceWallTime(reportMs, tzOffset)
      );
      const delay = Math.max(0, reportMs - base);
      const timer = setTimeout(async () => {
        testSimTimers.delete(timer);
        try {
          await dispatchSimulatedReport(eew, source);
        } catch (error) {
          console.error('Simulated report dispatch error:', error);
        }
      }, delay);
      testSimTimers.add(timer);
      scheduled += 1;
    });

    console.log(`EEW simulation [${source}] scheduled ${scheduled} reports, event:`, eventId);
    return { ok: true, count: scheduled };
  } catch (error) {
    console.error('sendTestEEWSequence error:', error);
    return { ok: false, error: error.message };
  }
});

ipcMain.handle('testEewImportFile', async () => {
  try {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '导入模拟预警 JSON',
      filters: [
        { name: 'JSON 文件', extensions: ['json'] },
        { name: '所有文件', extensions: ['*'] }
      ],
      properties: ['openFile']
    });
    if (result.canceled || result.filePaths.length === 0) return { canceled: true };
    const filePath = result.filePaths[0];
    const content = await fs.promises.readFile(filePath, 'utf8');
    return { canceled: false, content, fileName: path.basename(filePath) };
  } catch (error) {
    return { canceled: false, error: error.message };
  }
});

ipcMain.handle('testEewExportFile', async (event, payload) => {
  try {
    const data = payload || {};
    const result = await dialog.showSaveDialog(mainWindow, {
      title: '导出模拟预警 JSON',
      defaultPath: data.suggestedName || '模拟预警.json',
      filters: [{ name: 'JSON 文件', extensions: ['json'] }]
    });
    if (result.canceled || !result.filePath) return { canceled: true };
    await fs.promises.writeFile(result.filePath, data.content || '', 'utf8');
    return { canceled: false, filePath: result.filePath };
  } catch (error) {
    return { canceled: false, error: error.message };
  }
});

// 读取内置的模拟预警示例配置（供“再入示例”按钮与首次引导使用）
ipcMain.handle('getExampleEewSim', async () => {
  try {
    const filePath = path.join(__dirname, 'Media', 'Testjson', 'New_Test.json');
    const content = await fs.promises.readFile(filePath, 'utf8');
    return { ok: true, config: JSON.parse(content) };
  } catch (error) {
    console.error('getExampleEewSim error:', error);
    return { ok: false, error: error.message };
  }
});

ipcMain.on('getEQHistory', async (event, count) => {
  console.log('getEQHistory called with count:', count);
  try {
    const history = await store.getEQHistory(count || 20);
    console.log('getEQHistory: returning', history.length, 'items');
    event.sender.send('eqHistory', history);
  } catch (error) {
    console.error('Failed to get EQ history:', error);
    event.sender.send('eqHistory', []);
  }
});

ipcMain.on('playSound', (event, soundName) => {
  playNamedSound(soundName);
});

ipcMain.on('testSound', (event, soundName) => {
  // 显式测试：即使总开关关闭也播放，方便用户验证音效文件
  playNamedSound(soundName, { force: true });
});

ipcMain.on('getSoundFilePath', (event, soundName) => {
  event.returnValue = sound.getSoundFilePath(soundName);
});

// 地图页手动关闭预警卡：标记该事件不再推送与弹窗（历史记录仍照常保留）
ipcMain.on('dismissEEWEvent', (event, eventId) => {
  if (eventId) dismissedEEWEvents.add(eventId);
});

ipcMain.on('closeAlert', () => {
  if (currentEEW && currentEEW.EventID) dismissedEEWEvents.add(currentEEW.EventID);
  if (sWaveTimer) {
    clearInterval(sWaveTimer);
    sWaveTimer = null;
  }
  sWaveArrived = false;

  if (alertWindow && !alertWindow.isDestroyed()) {
    alertWindow.close();
  }
  alertWindow = null;
});

ipcMain.on('clearEEWHistory', () => {
  store.clearEEWHistory();
  console.log('EEW history cleared');
});

ipcMain.handle('sendTestPush', async () => {
  try {
    const isPro = settings.get('pushMode', 'simple') === 'pro';
    if (!isPro && !(settings.get('barkDeviceKey', '') || '').trim()) {
      return { ok: false, error: '请先填写 Bark device_key' };
    }
    if (isPro && !(settings.get('pushUrl', '') || '').trim()) {
      return { ok: false, error: '请先填写专业模式推送链接' };
    }
    const vars = {
      TITLE: PUSH_TITLE,
      FZSK: '2026-09-17 10:00:00',
      ZZMC: '四川阿坝州',
      ZHENJI: '6.1',
      LIEDU: '8',
      YGLD: '4.7',
      ZZJ: '87.3',
      TIME: '21',
      YHCD: intensityLib.getShakeDegree(4.7),
      BXJY: intensityLib.getAvoidanceAdvice(4.7),
      LY: '中国地震预警网'
    };
    const testAdvice = vars.BXJY ? `${vars.YHCD}，${vars.BXJY}` : vars.YHCD;
    vars.BODY = `紧急地震预警！${vars.FZSK}${vars.ZZMC}发生${vars.ZHENJI}级地震。预估本地烈度${vars.YGLD}度，横波将于${vars.TIME}秒后到达。${testAdvice}。来自${vars.LY}。（测试消息）`;
    const data = await sendPushNotification(vars);
    console.log('Test push response:', JSON.stringify(data));
    const barkCode = data && (data.code ?? data.Code);
    if (barkCode !== undefined && barkCode !== 200) {
      return { ok: false, error: `服务器返回 code=${barkCode}：${data.message || data.Message || '请检查 device_key / 推送链接'}` };
    }
    return { ok: true, detail: data ? JSON.stringify(data) : '' };
  } catch (error) {
    console.error('Failed to send test push:', error.message);
    return { ok: false, error: error.message };
  }
});

ipcMain.on('searchEarthquake', (event, keyword) => {
  const { execFile } = require('child_process');
  // Windows 与 macOS/Linux 的 ping 参数不同：仅用于连通性判断，不解析输出
  const pingArgs = isWindows
    ? ['-n', '1', 'twitter.com']
    : ['-c', '1', 'twitter.com'];

  execFile('ping', pingArgs, { timeout: 6000, windowsHide: true }, (error) => {
    let url;
    if (!error) {
      url = `https://www.google.com/search?q=${encodeURIComponent(keyword)}`;
    } else {
      url = `https://www.bing.com/search?q=${encodeURIComponent(keyword)}`;
    }
    shell.openExternal(url);
  });
});

ipcMain.on('summarizeEarthquake', async (event, { prompt, domain, apiKey, model }) => {
  const webContents = event.sender;
  try {
    const url = new URL(domain);
    const httpModule = url.protocol === 'https:' ? require('https') : require('http');
    
    const body = JSON.stringify({
      model: model,
      messages: [{ role: 'user', content: prompt }],
      stream: true,
      temperature: 0.7
    });
    
    let responseContent = '';
    let isStreamMode = true;
    let rawResponse = '';
    
    const req = httpModule.request({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + (url.search || ''),
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
        'Content-Length': Buffer.byteLength(body)
      }
    }, (res) => {
      res.setEncoding('utf8');
      
      res.on('data', (chunk) => {
        rawResponse += chunk;
        
        if (isStreamMode) {
          const lines = chunk.toString().split('\n');
          let hasStreamData = false;
          
          for (const line of lines) {
            if (line.startsWith('data: ')) {
              hasStreamData = true;
              const data = line.slice(6);
              if (data === '[DONE]') {
                continue;
              }
              try {
                const parsed = JSON.parse(data);
                
                if (parsed.error) {
                  const errorMsg = parsed.error.message || t('api.error.unknown');
                  let friendlyMsg = t('api.error.general') + ': ' + errorMsg;
                  if (errorMsg.toLowerCase().includes('insufficient balance') || errorMsg.toLowerCase().includes('余额')) {
                    friendlyMsg = t('api.error.balance');
                  } else if (errorMsg.toLowerCase().includes('invalid api key') || errorMsg.toLowerCase().includes('api key')) {
                    friendlyMsg = t('api.error.key');
                  } else if (errorMsg.toLowerCase().includes('model') && errorMsg.toLowerCase().includes('not found')) {
                    friendlyMsg = t('api.error.model');
                  } else if (errorMsg.toLowerCase().includes('rate limit')) {
                    friendlyMsg = t('api.error.rate');
                  }
                  webContents.send('summarizeEarthquakeResponse', {
                    type: 'error',
                    content: friendlyMsg
                  });
                  isStreamMode = false;
                  return;
                }
                
                if (parsed.choices && parsed.choices[0]) {
                  const delta = parsed.choices[0].delta;
                  const message = parsed.choices[0].message;
                  
                  let content = '';
                  if (delta && delta.content !== undefined) {
                    content = delta.content;
                  } else if (message && message.content !== undefined) {
                    content = message.content;
                    isStreamMode = false;
                  } else if (parsed.choices[0].text !== undefined) {
                    content = parsed.choices[0].text;
                    isStreamMode = false;
                  }
                  
                  if (content) {
                    responseContent += content;
                    webContents.send('summarizeEarthquakeResponse', {
                      type: 'chunk',
                      content: responseContent
                    });
                  }
                }
              } catch (e) {
                console.error('Error parsing stream line:', e);
              }
            }
          }
          
          if (!hasStreamData && chunk.toString().trim().length > 0 && !rawResponse.startsWith('data: ')) {
            isStreamMode = false;
          }
        }
      });
      
      res.on('end', () => {
        if (!isStreamMode && !responseContent && rawResponse) {
          try {
            const parsed = JSON.parse(rawResponse);
            
            if (parsed.error) {
              const errorMsg = parsed.error.message || t('api.error.unknown');
              let friendlyMsg = t('api.error.general') + ': ' + errorMsg;
              if (errorMsg.toLowerCase().includes('insufficient balance') || errorMsg.toLowerCase().includes('余额')) {
                friendlyMsg = t('api.error.balance');
              } else if (errorMsg.toLowerCase().includes('invalid api key') || errorMsg.toLowerCase().includes('api key')) {
                friendlyMsg = t('api.error.key');
              } else if (errorMsg.toLowerCase().includes('model') && errorMsg.toLowerCase().includes('not found')) {
                friendlyMsg = t('api.error.model');
              } else if (errorMsg.toLowerCase().includes('rate limit')) {
                friendlyMsg = t('api.error.rate');
              }
              webContents.send('summarizeEarthquakeResponse', {
                type: 'error',
                content: friendlyMsg
              });
              return;
            }
            
            if (parsed.choices && parsed.choices[0]) {
              const message = parsed.choices[0].message;
              let content = '';
              
              if (message && message.content !== undefined) {
                content = message.content;
              } else if (parsed.choices[0].text !== undefined) {
                content = parsed.choices[0].text;
              } else if (parsed.text !== undefined) {
                content = parsed.text;
              }
              
              if (content) {
                responseContent = content;
                webContents.send('summarizeEarthquakeResponse', {
                  type: 'chunk',
                  content: responseContent
                });
              }
            }
          } catch (e) {
            console.error('Error parsing non-stream response:', e);
            webContents.send('summarizeEarthquakeResponse', {
              type: 'error',
              content: t('api.error.parse') + ': ' + rawResponse.substring(0, 200) + '...'
            });
            return;
          }
        }
        
        webContents.send('summarizeEarthquakeResponse', {
          type: 'done',
          content: responseContent
        });
      });
      
      res.on('error', (err) => {
        webContents.send('summarizeEarthquakeResponse', {
          type: 'error',
          content: t('api.error.request') + ': ' + err.message
        });
      });
    });
    
    req.on('error', (err) => {
      webContents.send('summarizeEarthquakeResponse', {
        type: 'error',
        content: t('api.error.request') + ': ' + err.message
      });
    });
    
    req.write(body);
    req.end();
  } catch (error) {
    webContents.send('summarizeEarthquakeResponse', {
      type: 'error',
      content: t('api.error.msg') + ': ' + error.message
    });
  }
});

const AUTO_START_REG_PATH = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const AUTO_START_REG_KEY = 'LaQuake';

function getStartupExecutablePath() {
  return app.getPath('exe');
}

function isAutoStartEnabled() {
  // macOS 使用系统“登录项”，状态由系统维护（可能需要用户在系统设置中批准）
  if (isMac) {
    try {
      const info = app.getLoginItemSettings();
      return info.openAtLogin === true || info.status === 'enabled' || info.status === 'requires-approval';
    } catch (error) {
      return false;
    }
  }
  if (!isWindows) return false;
  try {
    const { execFileSync } = require('child_process');
    const output = execFileSync('reg', ['query', AUTO_START_REG_PATH, '/v', AUTO_START_REG_KEY], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true
    });
    return output.includes(AUTO_START_REG_KEY);
  } catch (error) {
    return false;
  }
}

function setAutoStartEnabled(enable) {
  if (isMac) {
    try {
      app.setLoginItemSettings({ openAtLogin: !!enable, openAsHidden: false });
      return isAutoStartEnabled();
    } catch (error) {
      try {
        fs.appendFileSync(errorLogPath, `${new Date().toISOString()} setAutoStart (macOS) error: ${error.stack}\n`);
      } catch (logError) {}
      return false;
    }
  }
  if (!isWindows) return false;
  const { execFileSync } = require('child_process');
  try {
    if (enable) {
      execFileSync('reg', ['add', AUTO_START_REG_PATH, '/v', AUTO_START_REG_KEY, '/t', 'REG_SZ', '/d', getStartupExecutablePath(), '/f'], {
        stdio: 'ignore',
        windowsHide: true
      });
      return isAutoStartEnabled();
    } else {
      if (!isAutoStartEnabled()) return true;
      execFileSync('reg', ['delete', AUTO_START_REG_PATH, '/v', AUTO_START_REG_KEY, '/f'], {
        stdio: 'ignore',
        windowsHide: true
      });
      return !isAutoStartEnabled();
    }
  } catch (error) {
    try {
      fs.appendFileSync(errorLogPath, `${new Date().toISOString()} setAutoStart error: ${error.stack}\n`);
    } catch (logError) {}
    return false;
  }
}

// 启动时按设置同步自启项：修正旧版本写入的临时路径，并清理失效的自启项
function syncAutoStart(enabled) {
  try {
    if (enabled) {
      setAutoStartEnabled(true);
    } else if (isAutoStartEnabled()) {
      setAutoStartEnabled(false);
    }
  } catch (error) {
    try {
      fs.appendFileSync(errorLogPath, `${new Date().toISOString()} syncAutoStart error: ${error.stack}\n`);
    } catch (logError) {}
  }
}

ipcMain.on('setAutoStart', (event, enable) => {
  event.returnValue = setAutoStartEnabled(!!enable);
});

ipcMain.on('checkAutoStart', (event) => {
  event.returnValue = isAutoStartEnabled();
});

const GEO_PROVIDERS = [
  {
    name: 'ip-api',
    async locate() {
      const { data } = await axios.get('http://ip-api.com/json/', {
        params: { lang: 'zh-CN', fields: 'status,message,country,regionName,city,lat,lon' },
        timeout: 8000
      });
      if (!data || data.status !== 'success' || !isValidLatLon(data.lat, data.lon)) {
        throw new Error(data && data.message ? data.message : 'ip-api locate failed');
      }
      return {
        lat: Number(data.lat),
        lon: Number(data.lon),
        label: [data.country, data.regionName, data.city].filter(Boolean).join(' ')
      };
    }
  },
  {
    name: 'ipsb',
    async locate() {
      const { data } = await axios.get('https://api.ip.sb/geoip', { timeout: 8000 });
      if (!data || !isValidLatLon(data.latitude, data.longitude)) {
        throw new Error('ip.sb locate failed');
      }
      return {
        lat: Number(data.latitude),
        lon: Number(data.longitude),
        label: [data.country, data.region, data.city].filter(Boolean).join(' ')
      };
    }
  },
  {
    name: 'ipinfo',
    async locate() {
      const { data } = await axios.get('https://ipinfo.io/json', { timeout: 8000 });
      const parts = String((data && data.loc) || '').split(',');
      const lat = parseFloat(parts[0]);
      const lon = parseFloat(parts[1]);
      if (!isValidLatLon(lat, lon)) {
        throw new Error(data && data.error ? data.error.message : 'ipinfo locate failed');
      }
      return {
        lat,
        lon,
        label: [data.country, data.region, data.city].filter(Boolean).join(' ')
      };
    }
  },
  {
    name: 'ipapi',
    async locate() {
      const { data } = await axios.get('https://ipapi.co/json/', { timeout: 8000 });
      if (!data || !isValidLatLon(data.latitude, data.longitude)) {
        throw new Error(data && data.reason ? data.reason : 'ipapi locate failed');
      }
      return {
        lat: Number(data.latitude),
        lon: Number(data.longitude),
        label: [data.country_name, data.region, data.city].filter(Boolean).join(' ')
      };
    }
  }
];

async function fetchGeolocation() {
  let lastError = null;
  for (const provider of GEO_PROVIDERS) {
    try {
      const location = await provider.locate();
      console.log(`Geolocation via ${provider.name}:`, location.lat, location.lon, location.label);
      return location;
    } catch (error) {
      console.error(`Geolocation provider ${provider.name} failed:`, error.message);
      lastError = error;
    }
  }
  throw lastError || new Error('All geolocation providers failed');
}

ipcMain.handle('autoLocate', async () => {
  try {
    const location = await fetchGeolocation();
    return { ok: true, lat: location.lat, lon: location.lon, label: location.label };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});

async function applyAutoLocateOnStartup() {
  try {
    const location = await fetchGeolocation();
    settings.save({ userLatitude: location.lat, userLongitude: location.lon });
    if (fs.existsSync(laFilePath)) {
      store.saveToLAFileSync(settings.getAll());
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('autoLocated', {
        lat: location.lat,
        lon: location.lon,
        label: location.label
      });
    }
  } catch (error) {
    console.error('Startup auto locate failed:', error.message);
  }
}

app.whenReady().then(() => {
  if (UNINSTALL_MODE) return;
  setupApplicationMenu();
  // 开发模式下 Dock 图标默认是 Electron，macOS 需手动换成应用图标（打包后由 icns 接管）
  if (isMac && app.dock && !app.isPackaged) {
    try {
      app.dock.setIcon(APP_ICON_PNG);
    } catch (error) {}
  }
  try {
    store.init();
    const currentSettings = settings.load();

    // Load language from settings
    const lang = currentSettings.language || 'zh-CN';
    loadLanguage(lang);

    sound.init();
    // init 只注册默认音效，用户在设置中自定义的路径必须在启动时同步进来，
    // 否则真实预警经 SoundManager 取路径会拿到空字符串（设置页测试按钮直接读
    // settings，所以不受影响——这正是“测试能响、预警不响”的原因之一）
    sound.updateFromSettings(currentSettings);

    // 按设置同步开机自启注册表，并清理失效的自启项
    syncAutoStart(currentSettings.autoStart === true);

    restoreFromLAFile();

    createWindow();
    startPolling();
    // 并行校准服务器时钟：首屏加载不弹预警，正常情况下第二次轮询前即可校准完成；
    // 校时失败也不影响预警获取（offset 保持 0，退化为本机时钟）
    syncServerTime();
    ntpSyncTimer = setInterval(syncServerTime, 5 * 60 * 1000);

    // 开启自动定位时，后台获取经纬度并更新设置（失败则保留原坐标）
    if (currentSettings.autoLocate === true) {
      applyAutoLocateOnStartup();
    }

    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
        mainWindow.show();
        mainWindow.focus();
      }
    }, 8000);
  } catch (error) {
    try {
      fs.appendFileSync(errorLogPath, `${new Date().toISOString()} startup error: ${error.stack}\n`);
    } catch (logError) {}
    if (!mainWindow) createWindow();
  }

  app.on('activate', () => {
    // macOS 点击 Dock 图标：窗口还在但被隐藏时直接显示，而不是新建窗口
    if (!mainWindow || mainWindow.isDestroyed()) {
      createWindow();
    } else {
      showMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  if (UNINSTALL_MODE) return;
  isQuitting = true;
  cleanup();
});
