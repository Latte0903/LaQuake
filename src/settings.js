const fs = require('fs');
const path = require('path');

class SettingsManager {
  constructor(dataPath = null) {
    this.settings = {};
    this.settingsPath = dataPath || path.join(process.cwd(), 'data', 'settings.json');
    this.defaultSettings = {
      language: 'zh-CN',
      eewSource: 'cenc',
      eewCWA: false,
      eqSource: 'cenc',
      eewPollInterval: 1000,
      eewCount: 10,
      eqPollInterval: 5000,
      eqCount: 20,
      requestTimeout: 30000,
      pushMode: 'simple',
      barkUrl: 'https://api.day.app/push',
      barkDeviceKey: '',
      pushUrl: '',
      pushJsonTemplate: '{\n  "device_key": "你的Key「可在BarkAPP获取」",\n  "title": "LaQuake",\n  "body": "地震速报：{FZSK}{ZZMC}发生{ZHENJI}级地震，震中距您{ZZJ}km。",\n  "level": "timeSensitive",\n  "sound": "minuet",\n  "volume": 10\n}',
      // 速报推送默认模板（与预警默认一致的精简文案）
      eqPushJsonTemplate: '{\n  "device_key": "你的Key「可在BarkAPP获取」",\n  "title": "LaQuake",\n  "body": "地震速报：{FZSK}{ZZMC}发生{ZHENJI}级地震，震中距您{ZZJ}km。",\n  "level": "timeSensitive",\n  "sound": "minuet",\n  "volume": 10\n}',
      eewPostUrl: '',
      eqPostUrl: '',
      minLocalIntensity: 0,
      minEpicenterIntensity: 0,
      minEQIntensity: 0,
      strongShakeIntensity: 5,
      criticalIntensity: 1,
      userLatitude: 30.67,
      userLongitude: 104.07,
      autoLocate: false,
      soundAlert: 'Media/eewalert.wav',
      soundCritical: 'Media/eewcritical.wav',
      soundUpdate: 'Media/eewupdate.wav',
      soundSWave: 'Media/swavearrive.wav',
      soundNewRecord: 'Media/newrecord.wav',
      soundWeakShake: 'Media/weakshake.wav',
      soundMidShake: 'Media/midshake.wav',
      soundStrongShake: 'Media/strongshake.wav',
      autoStart: false,
      soundEnabled: true,
      enableLogging: false,
      minimizeToTray: true,
      // 默认窗口按钮样式跟随平台：macOS 红绿灯，Windows/Linux 窗口按钮
      titleBarStyle: process.platform === 'darwin' ? 'mac' : 'windows',
      floatingNav: false,
      // 界面皮肤：blue 经典蓝（默认）/ black 暗夜黑 / white 极光白
      skin: 'blue',
      // 液态玻璃 UI（Beta）：开启后所有界面材质与悬浮底栏一致
      liquidGlass: false,
      // 首次安装完成后的交互式引导是否已完成（false 时下次启动若网络正常会再次引导）
      onboardingDone: false,
      // 地图功能分级开关：总开关关闭则全部地图都不渲染；三个子开关分别控制地图页/事件详情页/预警弹窗
      mapEnabled: true,
      mapPageEnabled: true,
      mapDetailEnabled: true,
      mapAlertEnabled: true,
      // 地图图源：默认 OpenStreetMap（无需密钥）；切换百度/高德/Mapbox/Google 需填入自有 Key/Token
      mapProvider: 'osm',
      mapApiKeys: {
        baidu: '',
        amap: '',
        mapbox: '',
        google: ''
      },
      // 地图页右下角主权标注声明开关（仅大陆坐标时可能展示，关闭后地图页不显示）
      mapPageNotice: true,
      // 台风功能：显示开关、晨昏线开关与数据源（默认台风说 taifengshuo）
      typhoonEnabled: true,
      terminatorEnabled: false,
      typhoonSource: 'taifengshuo',
      // 天气信息：主开关 + 子开关（预警/气温/天气/降雨预报），天气数据默认 Open-Meteo
      weatherEnabled: true,
      weatherAlertEnabled: true,
      weatherTempEnabled: true,
      weatherConditionEnabled: true,
      weatherRainEnabled: true,
      weatherSource: 'open-meteo',
      // 关注的城市（最多 20 个）：{ id, name, admin1, country, lat, lon, timezone }
      followedCities: [],
      // 和风天气（天气预警）JWT 凭据：API Host / 凭据ID(kid) / 开发者ID(iss) / 项目ID(sub) / Ed25519 私钥
      qweatherApiHost: '',
      qweatherKeyId: '',
      qweatherDeveloperId: '',
      qweatherProjectId: '',
      qweatherPrivateKey: '',
      // 更新检查：用户选择“该版本不再提醒”时记录版本号；lastUpdateCheck 记录最近检查时间
      ignoredUpdateVersion: '',
      lastUpdateCheck: 0,
      windowSize: { width: 800, height: 600 }
    };
  }

  load() {
    try {
      if (fs.existsSync(this.settingsPath)) {
        const data = fs.readFileSync(this.settingsPath, 'utf-8');
        const savedSettings = JSON.parse(data);
        this.settings = { ...this.defaultSettings, ...savedSettings };
        if ((!this.settings.pushUrl || !String(this.settings.pushUrl).trim()) &&
            this.settings.eewPostUrl && String(this.settings.eewPostUrl).trim()) {
          this.settings.pushUrl = this.settings.eewPostUrl;
          this.settings.pushMode = 'pro';
        }
        const oldBarkUrl = String(this.settings.barkUrl || '').trim();
        if (oldBarkUrl && !oldBarkUrl.endsWith('/push')) {
          try {
            const parsed = new URL(oldBarkUrl);
            const segments = parsed.pathname.split('/').filter(Boolean);
            const keyIndex = segments.findIndex(seg => /^[A-Za-z0-9_-]{8,}$/.test(seg));
            if (keyIndex !== -1) {
              if (!this.settings.barkDeviceKey) {
                this.settings.barkDeviceKey = segments[keyIndex];
              }
              this.settings.barkUrl = `${parsed.protocol}//${parsed.host}/push`;
            }
          } catch (parseError) {}
        }
        if (!this.settings.barkUrl) this.settings.barkUrl = 'https://api.day.app/push';
        const OLD_DEFAULT_TEMPLATE = '{\n  "title": "{TITLE}",\n  "body": "{BODY}"\n}';
        if (this.settings.pushJsonTemplate === OLD_DEFAULT_TEMPLATE) {
          this.settings.pushJsonTemplate = this.defaultSettings.pushJsonTemplate;
        }
        // 旧版出厂默认（长文案预警/速报模板）统一迁移到当前精简默认；用户自定义模板不受影响
        const LEGACY_DEFAULT_PUSH_TEMPLATE = '{\n  "device_key": "你的Key「可在BarkAPP获取」",\n  "title": "【LaQuake】",\n  "body": "紧急地震预警！{FZSK}{ZZMC}发生{ZHENJI}级地震。预估本地烈度{YGLD}度，横波将于{TIME}秒后到达。预估有{YHCD}，请遵循{BXJY}.来自中国地震预警网。",\n  "level": "critical",\n  "sound": "alarm",\n  "volume": 10\n}';
        const LEGACY_DEFAULT_EQ_TEMPLATE = '{\n  "device_key": "你的Key「可在BarkAPP获取」",\n  "title": "【LaQuake】",\n  "body": "地震速报：{FZSK}{ZZMC}发生{ZHENJI}级地震，预估本地烈度{YGLD}度，震中距{ZZJ}km。预估有{YHCD}，请遵循{BXJY}。来自中国地震预警网。",\n  "level": "timeSensitive",\n  "sound": "minuet",\n  "volume": 10\n}';
        if (this.settings.pushJsonTemplate === LEGACY_DEFAULT_PUSH_TEMPLATE) {
          this.settings.pushJsonTemplate = this.defaultSettings.pushJsonTemplate;
        }
        if (this.settings.eqPushJsonTemplate === LEGACY_DEFAULT_EQ_TEMPLATE) {
          this.settings.eqPushJsonTemplate = this.defaultSettings.eqPushJsonTemplate;
        }
      } else {
        this.settings = { ...this.defaultSettings };
        this.save();
      }
    } catch (error) {
      console.error('Failed to load settings:', error.message);
      this.settings = { ...this.defaultSettings };
    }
    return this.settings;
  }

  save(newSettings = null) {
    if (newSettings) {
      this.settings = { ...this.settings, ...newSettings };
    }

    try {
      const dir = path.dirname(this.settingsPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(this.settingsPath, JSON.stringify(this.settings, null, 2), 'utf-8');
      return true;
    } catch (error) {
      console.error('Failed to save settings:', error.message);
      return false;
    }
  }

  get(key, defaultValue = null) {
    return this.settings[key] !== undefined ? this.settings[key] : defaultValue;
  }

  set(key, value) {
    this.settings[key] = value;
    this.save();
  }

  getAll() {
    return { ...this.settings };
  }

  reset() {
    this.settings = { ...this.defaultSettings };
    this.save();
  }

  getEEWSourceOptions() {
    return [
      { value: 'cenc', label: '中国地震台网' },
      { value: 'sc', label: '四川省地震局' },
      { value: 'cwa', label: '中央气象署' }
    ];
  }

  getEQSourceOptions() {
    return [
      { value: 'cenc', label: '中国地震台网' },
      { value: 'jma', label: '日本气象厅' }
    ];
  }
}

module.exports = { SettingsManager };
