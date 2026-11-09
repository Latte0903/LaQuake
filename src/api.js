const axios = require('axios');
const crypto = require('crypto');

class SeismicAPI {
  constructor() {
    this.baseURL = 'https://api.wolfx.jp';
    this.typhoonBaseURL = 'https://taifengshuo.com';
    this.weatherBaseURL = 'https://api.open-meteo.com';
    this.geocodeBaseURL = 'https://geocoding-api.open-meteo.com';
    this.timeout = 30000;
    // 和风天气 JWT 缓存：同一组凭据复用 token 直到临近过期
    this._qweatherJwt = null;
  }

  async getEEW(source) {
    const urls = {
      cenc: `${this.baseURL}/cenc_eew.json`,
      sc: `${this.baseURL}/sc_eew.json`,
      cwa: `${this.baseURL}/cwa_eew.json`,
      fj: `${this.baseURL}/fj_eew.json`,
      cq: `${this.baseURL}/cq_eew.json`,
      jma: `${this.baseURL}/jma_eew.json`
    };

    const url = urls[source] || urls.cenc;

    try {
      const response = await axios.get(url, { timeout: this.timeout });
      return response.data;
    } catch (error) {
      console.error(`Failed to fetch EEW from ${source}:`, error.message);
      return null;
    }
  }

  async getEQList(source) {
    const urls = {
      cenc: `${this.baseURL}/cenc_eqlist.json`,
      jma: `${this.baseURL}/jma_eqlist.json`
    };

    const url = urls[source] || urls.cenc;

    try {
      const response = await axios.get(url, { timeout: this.timeout });
      const data = response.data;
      
      if (data && typeof data === 'object') {
        const result = [];
        for (const key of Object.keys(data)) {
          if (key.startsWith('No') && !isNaN(parseInt(key.replace('No', '')))) {
            result.push(data[key]);
          }
        }
        return result.sort((a, b) => {
          const timeA = new Date(a.time || a.Time || '').getTime();
          const timeB = new Date(b.time || b.Time || '').getTime();
          if (isNaN(timeA) || isNaN(timeB)) {
            const numA = parseInt(a.EventID?.match(/\d+/)?.[0] || '0');
            const numB = parseInt(b.EventID?.match(/\d+/)?.[0] || '0');
            return numB - numA;
          }
          return timeB - timeA;
        });
      }
      
      return [];
    } catch (error) {
      console.error(`Failed to fetch EQ list from ${source}:`, error.message);
      return [];
    }
  }

  async getServerTime() {
    try {
      const response = await axios.get(`${this.baseURL}/ntp.json`, { timeout: this.timeout });
      return response.data;
    } catch (error) {
      console.error('Failed to fetch server time:', error.message);
      return null;
    }
  }

  async getGeoIP(ip = null) {
    try {
      const url = ip ? `${this.baseURL}/geoip.php?ip=${ip}` : `${this.baseURL}/geoip.php`;
      const response = await axios.get(url, { timeout: this.timeout });
      return response.data;
    } catch (error) {
      console.error('Failed to fetch geoIP:', error.message);
      return null;
    }
  }

  async getWeatherRank() {
    try {
      const response = await axios.get(`${this.baseURL}/weather_rank.json`, { timeout: this.timeout });
      return response.data;
    } catch (error) {
      console.error('Failed to fetch weather rank:', error.message);
      return null;
    }
  }

  async getPublicIP() {
    try {
      const response = await axios.get(`${this.baseURL}/ip.php`, { timeout: this.timeout });
      return response.data;
    } catch (error) {
      console.error('Failed to fetch public IP:', error.message);
      return null;
    }
  }

  async getRandomImage(format = 'img') {
    try {
      const response = await axios.get(`${this.baseURL}/img.php?return=${format}`, { timeout: this.timeout });
      return response.data;
    } catch (error) {
      console.error('Failed to fetch random image:', error.message);
      return null;
    }
  }

  /* ---------------- 台风数据（台风说 taifengshuo.com 公开只读 API） ---------------- */

  // 当前活跃台风（含路径点、四象限风圈、多机构预报）
  async getTyphoons() {
    try {
      const response = await axios.get(`${this.typhoonBaseURL}/api/typhoons`, { timeout: this.timeout });
      const data = response.data || {};
      return Array.isArray(data.typhoons) ? data.typhoons : [];
    } catch (error) {
      console.error('Failed to fetch typhoons:', error.message);
      return [];
    }
  }

  // 单台风详情：活跃 → 归档 → 上游实时 三级回退由服务端完成
  async getTyphoonDetail(code) {
    if (!code) return null;
    try {
      const response = await axios.get(
        `${this.typhoonBaseURL}/api/typhoons/${encodeURIComponent(code)}`,
        { timeout: this.timeout }
      );
      return response.data && response.data.typhoon ? response.data.typhoon : null;
    } catch (error) {
      console.error(`Failed to fetch typhoon ${code}:`, error.message);
      return null;
    }
  }

  // 已归档年份统计（用于历史台风选择）
  async getTyphoonHistoryYears() {
    try {
      const response = await axios.get(`${this.typhoonBaseURL}/api/history/years`, { timeout: this.timeout });
      const data = response.data || {};
      return Array.isArray(data.years) ? data.years : [];
    } catch (error) {
      console.error('Failed to fetch typhoon history years:', error.message);
      return [];
    }
  }

  // 某年台风概要列表
  async getTyphoonHistoryYear(year) {
    const y = parseInt(year, 10);
    if (!Number.isFinite(y)) return [];
    try {
      const response = await axios.get(`${this.typhoonBaseURL}/api/history/${y}`, { timeout: this.timeout });
      const data = response.data || {};
      return Array.isArray(data.typhoons) ? data.typhoons : [];
    } catch (error) {
      console.error(`Failed to fetch typhoon history ${year}:`, error.message);
      return [];
    }
  }

  /* ---------------- 天气数据（Open-Meteo 默认 / 和风天气可选，预警仅和风天气） ---------------- */

  // WMO 天气代码 → 中文描述 + 动效分类
  _wmoInfo(code) {
    const c = Number(code);
    if (c === 0) return { text: '晴', cat: 'sunny' };
    if (c === 1) return { text: '大部晴朗', cat: 'sunny' };
    if (c === 2) return { text: '多云', cat: 'partly' };
    if (c === 3) return { text: '阴', cat: 'overcast' };
    if (c === 45 || c === 48) return { text: '雾', cat: 'fog' };
    if (c >= 51 && c <= 57) return { text: '毛毛雨', cat: 'rain' };
    if (c >= 61 && c <= 67) return { text: '雨', cat: 'rain' };
    if (c >= 71 && c <= 77) return { text: '雪', cat: 'snow' };
    if (c >= 80 && c <= 82) return { text: '阵雨', cat: 'rain' };
    if (c === 85 || c === 86) return { text: '阵雪', cat: 'snow' };
    if (c >= 95) return { text: '雷阵雨', cat: 'thunder' };
    return { text: '未知', cat: 'cloudy' };
  }

  _num(value, fallback = null) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }

  // Open-Meteo 实况 + 逐小时 + 逐日
  async _getOpenMeteo(lat, lon) {
    const params = {
      latitude: lat,
      longitude: lon,
      current: 'temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,weather_code,wind_speed_10m,wind_gusts_10m,wind_direction_10m,pressure_msl,visibility',
      hourly: 'temperature_2m,precipitation_probability,precipitation,weather_code',
      daily: 'weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,precipitation_probability_max,precipitation_sum,wind_speed_10m_max,uv_index_max',
      timezone: 'auto',
      forecast_days: 3,
      wind_speed_unit: 'ms'
    };
    const response = await axios.get(`${this.weatherBaseURL}/v1/forecast`, {
      params,
      timeout: 15000
    });
    const data = response.data || {};
    const cur = data.current || {};
    const info = this._wmoInfo(cur.weather_code);
    const hourly = data.hourly || {};
    const times = Array.isArray(hourly.time) ? hourly.time : [];
    const currentHour = String(cur.time || '').slice(0, 13) + ':00';
    let startIndex = times.findIndex((t) => t >= currentHour);
    if (startIndex < 0) startIndex = 0;
    const hourlyList = [];
    for (let i = startIndex; i < Math.min(times.length, startIndex + 12); i += 1) {
      const hInfo = this._wmoInfo(hourly.weather_code ? hourly.weather_code[i] : 0);
      hourlyList.push({
        time: times[i],
        temp: this._num(hourly.temperature_2m ? hourly.temperature_2m[i] : null),
        prob: this._num(hourly.precipitation_probability ? hourly.precipitation_probability[i] : null),
        precip: this._num(hourly.precipitation ? hourly.precipitation[i] : null),
        code: this._num(hourly.weather_code ? hourly.weather_code[i] : null),
        text: hInfo.text,
        category: hInfo.cat
      });
    }
    const daily = data.daily || {};
    const dailyList = [];
    const dTimes = Array.isArray(daily.time) ? daily.time : [];
    for (let i = 0; i < Math.min(dTimes.length, 3); i += 1) {
      const dInfo = this._wmoInfo(daily.weather_code ? daily.weather_code[i] : 0);
      dailyList.push({
        date: dTimes[i],
        text: dInfo.text,
        category: dInfo.cat,
        code: this._num(daily.weather_code ? daily.weather_code[i] : null),
        tempMax: this._num(daily.temperature_2m_max ? daily.temperature_2m_max[i] : null),
        tempMin: this._num(daily.temperature_2m_min ? daily.temperature_2m_min[i] : null),
        prob: this._num(daily.precipitation_probability_max ? daily.precipitation_probability_max[i] : null),
        precip: this._num(daily.precipitation_sum ? daily.precipitation_sum[i] : null),
        sunrise: daily.sunrise ? daily.sunrise[i] : '',
        sunset: daily.sunset ? daily.sunset[i] : '',
        uvIndex: this._num(daily.uv_index_max ? daily.uv_index_max[i] : null),
        windMax: this._num(daily.wind_speed_10m_max ? daily.wind_speed_10m_max[i] : null)
      });
    }
    return {
      ok: true,
      source: 'open-meteo',
      lat,
      lon,
      timezone: data.timezone || '',
      current: {
        temp: this._num(cur.temperature_2m),
        feelsLike: this._num(cur.apparent_temperature),
        humidity: this._num(cur.relative_humidity_2m),
        windSpeed: this._num(cur.wind_speed_10m),
        windGust: this._num(cur.wind_gusts_10m),
        windDir: this._num(cur.wind_direction_10m),
        windScale: null,
        pressure: this._num(cur.pressure_msl),
        precip: this._num(cur.precipitation),
        visibility: this._num(cur.visibility) === null ? null : this._num(cur.visibility) / 1000,
        code: this._num(cur.weather_code),
        text: info.text,
        category: info.cat,
        isDay: cur.is_day === 1,
        time: cur.time || ''
      },
      hourly: hourlyList,
      daily: dailyList,
      estimatedAlerts: this._estimateAlerts(
        {
          temp: this._num(cur.temperature_2m),
          precip: this._num(cur.precipitation),
          windSpeed: this._num(cur.wind_speed_10m),
          windGust: this._num(cur.wind_gusts_10m),
          visibility: this._num(cur.visibility) === null ? null : this._num(cur.visibility) / 1000,
          code: this._num(cur.weather_code),
          time: cur.time || ''
        },
        hourlyList,
        dailyList
      ),
      updatedAt: Date.now()
    };
  }

  // 依据 Open-Meteo 实况/逐小时/逐日数据粗略估算气象预警（软件估算，非官方发布）
  _estimateAlerts(current, hourly, daily) {
    const alerts = [];
    const add = (typeName, color, severity, headline, description) => {
      alerts.push({
        id: 'om-' + typeName,
        typeName,
        color,
        severity,
        sender: 'Open-Meteo（软件估算）',
        headline,
        description,
        instruction: '',
        issuedTime: current.time || '',
        expireTime: '',
        estimated: true
      });
    };
    // 取“达到阈值的最严重档位”
    const pick = (value, steps) => {
      let hit = null;
      steps.forEach((step) => {
        if (Number(value) >= step[0]) hit = step;
      });
      return hit;
    };
    const future = (hourly || []).slice(0, 6);
    const precipValues = [current.precip].concat(future.map((h) => h.precip)).map(Number).filter(Number.isFinite);
    const maxPrecip = precipValues.length ? Math.max.apply(null, precipValues) : 0;
    const codes = [current.code].concat(future.map((h) => h.code)).map(Number).filter(Number.isFinite);
    const hasRain = codes.some((c) => (c >= 51 && c <= 67) || (c >= 80 && c <= 82));
    const hasSnow = codes.some((c) => (c >= 71 && c <= 77) || c === 85 || c === 86);
    const hasThunder = codes.some((c) => c >= 95);
    const hasHail = codes.some((c) => c === 96 || c === 99);
    const hasFog = codes.some((c) => c === 45 || c === 48);

    if (hasThunder) {
      add('雷电', 'yellow', 'moderate', '软件估算：可能有雷电天气',
        '软件根据 Open-Meteo 雷暴天气代码估算，局地可能出现雷电活动，请避免在空旷地带停留。本提示不代表官方气象预警。');
    }
    if (hasHail) {
      add('冰雹', 'orange', 'severe', '软件估算：雷暴可能伴冰雹',
        '软件根据 Open-Meteo 雷暴伴冰雹天气代码估算，户外请注意及时躲避。本提示不代表官方气象预警。');
    }
    if (hasRain) {
      const rainStep = pick(maxPrecip, [[10, ['blue', 'minor']], [20, ['yellow', 'moderate']], [30, ['orange', 'severe']], [50, ['red', 'extreme']]]);
      if (rainStep) {
        add('暴雨', rainStep[1][0], rainStep[1][1], '软件估算：短时降雨较强',
          '软件根据 Open-Meteo 逐小时降水量估算，未来数小时最大约 ' + maxPrecip.toFixed(1) +
          ' mm/h，低洼路段注意积水。本提示不代表官方气象预警。');
      }
    }
    if (hasSnow) {
      const snowStep = pick(maxPrecip, [[3, ['blue', 'minor']], [5, ['yellow', 'moderate']], [8, ['orange', 'severe']], [12, ['red', 'extreme']]]);
      if (snowStep) {
        add('暴雪', snowStep[1][0], snowStep[1][1], '软件估算：降雪较强',
          '软件根据 Open-Meteo 逐小时降水量与天气代码估算，未来数小时降雪最大约 ' + maxPrecip.toFixed(1) +
          ' mm/h，注意道路湿滑。本提示不代表官方气象预警。');
      }
    }
    const visibility = Number(current.visibility);
    if (hasFog && Number.isFinite(visibility) && visibility < 1) {
      let color = 'yellow';
      let severity = 'moderate';
      if (visibility < 0.2) { color = 'red'; severity = 'extreme'; }
      else if (visibility < 0.5) { color = 'orange'; severity = 'severe'; }
      add('大雾', color, severity, '软件估算：能见度较低',
        '软件根据 Open-Meteo 能见度数据估算，当前能见度约 ' + visibility.toFixed(1) +
        ' km，出行请注意交通安全。本提示不代表官方气象预警。');
    }
    const wind = Math.max(Number(current.windSpeed) || 0, Number(current.windGust) || 0);
    const windStep = pick(wind, [[10.8, ['blue', 'minor']], [13.9, ['yellow', 'moderate']], [17.2, ['orange', 'severe']], [20.8, ['red', 'extreme']]]);
    if (windStep) {
      add('大风', windStep[1][0], windStep[1][1], '软件估算：风力较强',
        '软件根据 Open-Meteo 风速/阵风数据估算，当前风速约 ' + wind.toFixed(1) +
        ' m/s，请留意高空坠物。本提示不代表官方气象预警。');
    }
    const today = (daily && daily[0]) || {};
    const tomorrow = (daily && daily[1]) || {};
    const curTemp = Number(current.temp);
    const dayMax = Number(today.tempMax);
    const highTemp = Math.max(Number.isFinite(curTemp) ? curTemp : -999, Number.isFinite(dayMax) ? dayMax : -999);
    const heatStep = pick(highTemp, [[35, ['yellow', 'moderate']], [37, ['orange', 'severe']], [40, ['red', 'extreme']]]);
    if (heatStep) {
      add('高温', heatStep[1][0], heatStep[1][1], '软件估算：气温较高',
        '软件根据 Open-Meteo 气温数据估算，最高气温约 ' + highTemp.toFixed(0) +
        ' °C，请注意防暑补水。本提示不代表官方气象预警。');
    }
    const dayMin = Number(today.tempMin);
    const nextMin = Number(tomorrow.tempMin);
    const drop = Number.isFinite(dayMin) && Number.isFinite(nextMin) ? dayMin - nextMin : NaN;
    const coldStep = pick(drop, [[8, ['blue', 'minor']], [10, ['yellow', 'moderate']], [12, ['orange', 'severe']], [14, ['red', 'extreme']]]);
    if (coldStep) {
      add('寒潮', coldStep[1][0], coldStep[1][1], '软件估算：未来降温明显',
        '软件根据 Open-Meteo 逐日最低气温估算，未来 24 小时降温约 ' + drop.toFixed(0) +
        ' °C，请注意添衣保暖。本提示不代表官方气象预警。');
    }
    const minTemp = Math.min(
      Number.isFinite(dayMin) ? dayMin : 999,
      Number.isFinite(curTemp) ? curTemp : 999
    );
    if (minTemp <= 0 && maxPrecip > 0) {
      add('道路结冰', minTemp <= -5 ? 'yellow' : 'blue', 'minor', '软件估算：路面可能结冰',
        '软件根据 Open-Meteo 低温与降水数据估算，路面可能出现结冰，出行请注意防滑。本提示不代表官方气象预警。');
    }
    const rank = { extreme: 4, severe: 3, moderate: 2, minor: 1 };
    const seen = new Set();
    return alerts
      .filter((item) => {
        if (seen.has(item.typeName)) return false;
        seen.add(item.typeName);
        return true;
      })
      .sort((a, b) => (rank[b.severity] || 0) - (rank[a.severity] || 0))
      .slice(0, 4);
  }

  // 和风天气文本 → 动效分类
  _qweatherCategory(text) {
    const t = String(text || '');
    if (/雷/.test(t)) return 'thunder';
    if (/雪|霰|冰粒|冻雨/.test(t)) return 'snow';
    if (/雨|毛毛/.test(t)) return 'rain';
    if (/雾|霾|沙|尘/.test(t)) return 'fog';
    if (/阴/.test(t)) return 'overcast';
    if (/多云|少云|晴间/.test(t)) return 'partly';
    return 'sunny';
  }

  _normalizePem(pem) {
    let text = String(pem || '').trim();
    if (!text) return '';
    text = text.replace(/\\n/g, '\n');
    if (text.indexOf('BEGIN') !== -1) return text;
    const body = text.replace(/\s+/g, '');
    const lines = body.match(/.{1,64}/g) || [];
    return `-----BEGIN PRIVATE KEY-----\n${lines.join('\n')}\n-----END PRIVATE KEY-----`;
  }

  // 和风天气 JWT（Ed25519 / EdDSA），签名后缓存到临近过期
  _qweatherToken(creds) {
    const keyId = String(creds.keyId || '').trim();
    const devId = String(creds.developerId || '').trim();
    const projectId = String(creds.projectId || '').trim();
    const pem = this._normalizePem(creds.privateKey);
    if (!keyId || !devId || !projectId || !pem) return '';
    const cacheKey = [keyId, devId, projectId, pem].join('|');
    const nowSec = Math.floor(Date.now() / 1000);
    if (this._qweatherJwt && this._qweatherJwt.key === cacheKey && this._qweatherJwt.exp - 60 > nowSec) {
      return this._qweatherJwt.token;
    }
    try {
      const header = { alg: 'EdDSA', kid: keyId };
      const iat = nowSec - 30;
      const exp = iat + 900;
      const payload = { iss: devId, sub: projectId, iat, exp };
      const b64url = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
      const data = `${b64url(header)}.${b64url(payload)}`;
      const signature = crypto.sign(null, Buffer.from(data), crypto.createPrivateKey(pem));
      const token = `${data}.${signature.toString('base64url')}`;
      this._qweatherJwt = { key: cacheKey, token, exp };
      return token;
    } catch (error) {
      console.error('Failed to sign QWeather JWT:', error.message);
      return '';
    }
  }

  _qweatherBase(host) {
    let h = String(host || '').trim();
    if (!h) return '';
    if (!/^https?:\/\//i.test(h)) h = `https://${h}`;
    return h.replace(/\/+$/, '');
  }

  // 和风天气实况 + 24h + 3d
  async _getQWeather(lat, lon, creds, lang) {
    const base = this._qweatherBase(creds.host);
    const token = this._qweatherToken(creds);
    if (!base || !token) throw new Error('和风天气凭据未配置');
    const headers = { Authorization: `Bearer ${token}` };
    const loc = `${Number(lon).toFixed(2)},${Number(lat).toFixed(2)}`;
    const common = { params: { location: loc, lang: lang === 'en' ? 'en' : 'zh' }, headers, timeout: 15000 };
    const nowResp = await axios.get(`${base}/v7/weather/now`, common);
    if (!nowResp.data || nowResp.data.code !== '200') throw new Error(`和风天气实况返回 ${nowResp.data && nowResp.data.code}`);
    let hourlyRaw = [];
    let dailyRaw = [];
    try {
      const hResp = await axios.get(`${base}/v7/weather/24h`, common);
      hourlyRaw = (hResp.data && hResp.data.code === '200' && Array.isArray(hResp.data.hourly)) ? hResp.data.hourly : [];
    } catch (error) {}
    try {
      const dResp = await axios.get(`${base}/v7/weather/3d`, common);
      dailyRaw = (dResp.data && dResp.data.code === '200' && Array.isArray(dResp.data.daily)) ? dResp.data.daily : [];
    } catch (error) {}
    const now = nowResp.data.now || {};
    const category = this._qweatherCategory(now.text);
    const icon = Number(now.icon);
    return {
      ok: true,
      source: 'qweather',
      lat,
      lon,
      timezone: '',
      current: {
        temp: this._num(now.temp),
        feelsLike: this._num(now.feelsLike),
        humidity: this._num(now.humidity),
        windSpeed: this._num(now.windSpeed),
        windDir: now.windDir || '',
        windScale: now.windScale ? String(now.windScale) : '',
        pressure: this._num(now.pressure),
        precip: this._num(now.precip),
        visibility: this._num(now.vis),
        text: now.text || '',
        category,
        isDay: !(icon >= 150 && icon < 200),
        time: now.obsTime || ''
      },
      hourly: hourlyRaw.slice(0, 12).map((h) => ({
        time: h.fxTime || '',
        temp: this._num(h.temp),
        prob: this._num(h.pop),
        precip: this._num(h.precip),
        code: null,
        text: h.text || '',
        category: this._qweatherCategory(h.text)
      })),
      daily: dailyRaw.slice(0, 3).map((d) => ({
        date: d.fxDate || '',
        text: d.textDay || '',
        category: this._qweatherCategory(d.textDay),
        tempMax: this._num(d.tempMax),
        tempMin: this._num(d.tempMin),
        prob: null,
        precip: this._num(d.precip),
        sunrise: d.sunrise || '',
        sunset: d.sunset || '',
        uvIndex: this._num(d.uvIndex),
        windMax: null
      })),
      updatedAt: Date.now()
    };
  }

  // 统一天气入口：provider = open-meteo | qweather，和风天气失败时回退 Open-Meteo
  async getWeather(lat, lon, opts = {}) {
    const latitude = Number(lat);
    const longitude = Number(lon);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      return { ok: false, error: '坐标无效' };
    }
    if (opts.provider === 'qweather') {
      try {
        return await this._getQWeather(latitude, longitude, opts.qweather || {}, opts.lang);
      } catch (error) {
        console.error('Failed to fetch QWeather weather:', error.message);
      }
    }
    try {
      return await this._getOpenMeteo(latitude, longitude);
    } catch (error) {
      console.error('Failed to fetch Open-Meteo weather:', error.message);
      return { ok: false, error: error.message };
    }
  }

  // 和风天气实时预警（新 v1 接口，替代已弃用的 /v7/warning/now）
  async getWeatherAlerts(lat, lon, creds = {}, lang = 'zh') {
    const latitude = Number(lat);
    const longitude = Number(lon);
    const base = this._qweatherBase(creds.host);
    const token = this._qweatherToken(creds);
    if (!base || !token) return { ok: false, reason: 'no-credentials', alerts: [] };
    try {
      const response = await axios.get(
        `${base}/weatheralert/v1/current/${latitude.toFixed(2)}/${longitude.toFixed(2)}`,
        {
          params: { localTime: 'true', lang: lang === 'en' ? 'en' : 'zh' },
          headers: { Authorization: `Bearer ${token}` },
          timeout: 15000
        }
      );
      const list = response.data && Array.isArray(response.data.alerts) ? response.data.alerts : [];
      return {
        ok: true,
        alerts: list.map((a) => ({
          id: a.id || '',
          typeName: (a.eventType && a.eventType.name) || '',
          color: (a.color && a.color.code) || '',
          severity: a.severity || '',
          sender: a.senderName || '',
          headline: a.headline || '',
          description: a.description || '',
          instruction: a.instruction || '',
          issuedTime: a.issuedTime || '',
          expireTime: a.expireTime || '',
          estimated: false
        }))
      };
    } catch (error) {
      console.error('Failed to fetch weather alerts:', error.message);
      return { ok: false, reason: 'request-failed', alerts: [] };
    }
  }

  // 城市搜索（Open-Meteo Geocoding，无需密钥）
  async searchCity(query, lang = 'zh-CN') {
    const name = String(query || '').trim();
    if (!name) return [];
    try {
      const response = await axios.get(`${this.geocodeBaseURL}/v1/search`, {
        params: { name, count: 8, language: lang === 'en' ? 'en' : 'zh', format: 'json' },
        timeout: 15000
      });
      const results = response.data && Array.isArray(response.data.results) ? response.data.results : [];
      return results.map((r) => ({
        id: String(r.id),
        name: r.name || '',
        admin1: r.admin1 || '',
        country: r.country || '',
        lat: this._num(r.latitude, 0),
        lon: this._num(r.longitude, 0),
        timezone: r.timezone || ''
      }));
    } catch (error) {
      console.error('Failed to search city:', error.message);
      return [];
    }
  }
}

module.exports = { SeismicAPI };
