const EARTH_RADIUS_KM = 6371.0088;

const CN_SOURCES = ['cenc', 'sc', 'fj', 'cq'];
const JP_SOURCES = ['jma', 'cwa'];

const REGION_CN = 'cn';
const REGION_JP = 'jp';
const REGION_OTHER = 'other';

const isCnSource = source => CN_SOURCES.includes(source);
const isJpSource = source => JP_SOURCES.includes(source);

const isValidCoord = value => value !== null && value !== undefined && value !== '' && !isNaN(Number(value));

const inBox = (lat, lon, minLat, maxLat, minLon, maxLon) =>
  lat >= minLat && lat <= maxLat && lon >= minLon && lon <= maxLon;

const inBoxes = (lat, lon, boxes) =>
  boxes.some(box => inBox(lat, lon, box[0], box[1], box[2], box[3]));

// 中国大陆主体分块近似：刻意按区域拆成多个小框，避免旧版“一个超大矩形减几个框”
// 把日本、朝鲜半岛、蒙古、俄罗斯远东等一并算进中国。
// 纬度下限/上限、经度下限/上限：minLat, maxLat, minLon, maxLon
const CN_MAINLAND_BOXES = [
  [18.0, 20.5, 108.0, 111.5], // 海南
  [20.0, 27.5, 97.0, 120.5], // 华南（含福建沿海）
  [27.5, 35.0, 98.0, 123.0], // 华中、华东
  [35.0, 42.5, 103.0, 125.0], // 华北、东北南部
  [42.5, 48.5, 115.0, 135.0], // 东北
  [35.0, 49.5, 73.0, 103.0], // 新疆
  [27.5, 35.0, 78.0, 98.0] // 西藏
];

// 台湾本岛（含近岸）：使用气象厅震度体系（CWA），不并入大陆 CSIS 判定。
// 纬度上界 25.35 是为了让平潭（25.5N/119.78E）留在福建一侧。
const TAIWAN_BOXES = [[21.8, 25.35, 119.9, 122.1]];

// 日本列岛及琉球：使用气象厅震度体系。
// 主框覆盖九州—四国—本州（含广岛 34.4N/132.5E），与朝鲜半岛（<129E）分离。
const JAPAN_BOXES = [
  [30.8, 41.6, 129.0, 142.0], // 九州、四国、本州
  [41.6, 45.6, 139.5, 145.9], // 北海道
  [24.0, 30.8, 122.0, 131.0] // 琉球列岛
];

const isMainlandChina = (lat, lon) => {
  lat = Number(lat);
  lon = Number(lon);
  if (isNaN(lat) || isNaN(lon)) return false;
  if (!inBoxes(lat, lon, CN_MAINLAND_BOXES)) return false;
  // 台湾本岛按震度体系处理；日本框与大陆框本无重叠，保留判断以防未来调整框体
  if (inBoxes(lat, lon, TAIWAN_BOXES) || inBoxes(lat, lon, JAPAN_BOXES)) return false;
  return true;
};

const isJapanRegion = (lat, lon) => {
  lat = Number(lat);
  lon = Number(lon);
  if (isNaN(lat) || isNaN(lon)) return false;
  return inBoxes(lat, lon, JAPAN_BOXES) || inBoxes(lat, lon, TAIWAN_BOXES);
};

// 烈度体系由“发布机构”决定：同一坐标由不同机构发布，其 MaxIntensity/震度字段
// 的量纲也不同（CENC/SC/FJ/CQ 为中国烈度，JMA/CWA 为计测震度）。
// 因此数据源优先，地理多边形只在数据源未知时作为兜底。
const classifyRegion = (source, lat, lon) => {
  if (isCnSource(source)) return REGION_CN;
  if (isJpSource(source)) return REGION_JP;
  if (isValidCoord(lat) && isValidCoord(lon)) {
    if (isMainlandChina(lat, lon)) return REGION_CN;
    if (isJapanRegion(lat, lon)) return REGION_JP;
  }
  return REGION_OTHER;
};

const calcLineDistance = (depth, surfaceDistance) => {
  const r = EARTH_RADIUS_KM;
  const theta = surfaceDistance / r;
  const a = r - depth;
  return Math.sqrt(a * a + r * r - 2 * a * r * Math.cos(theta));
};

const calcCeaCsis = (m, dis = 0) =>
  1.297 * m - 4.368 * Math.log10(dis + 15) + 5.363;

const calcCsis = (m, depth = 10, dis = 0) => {
  m = Number(m);
  depth = Number(depth);
  dis = Number(dis);
  if (isNaN(m) || isNaN(dis)) return 0;
  if (dis > 10000) return 0;
  if (isNaN(depth) || depth === null || depth < 10) depth = 10;
  const lineDis = calcLineDistance(depth, dis);
  const faultLength = 10 ** ((m - 3.821) / 1.86);
  const hypoDis = Math.max(
    lineDis - 10 - faultLength,
    dis - faultLength,
    0.2 * (lineDis - 10),
    0
  );
  const ceaCsis1 = calcCeaCsis(m, dis);
  const ceaCsis2 = calcCeaCsis(m, hypoDis);
  return (ceaCsis1 + ceaCsis2) / 2;
};

const calcCsisLevel = (m, depth = 10, dis = 0) => {
  const csis = calcCsis(m, depth, dis);
  return Math.min(Math.max(Math.round(csis), 0), 12);
};

const calcJmaShindo = (mj, depth, surfaceDistance, arv = 1) => {
  mj = Number(mj);
  depth = Number(depth);
  surfaceDistance = Number(surfaceDistance);
  if (isNaN(mj) || isNaN(surfaceDistance)) return null;
  if (isNaN(depth) || depth === null || depth < 0) depth = 0;
  const mw = mj - 0.171;
  const faultLength = 10 ** (0.5 * mw - 1.85) / 2;
  const lineDis = calcLineDistance(depth, surfaceDistance);
  const hypoDist = lineDis - faultLength;
  const x = Math.max(hypoDist, 3);
  const pgv600 =
    10 **
    (0.58 * mw +
      0.0038 * depth -
      1.29 -
      Math.log10(x + 0.0028 * 10 ** (0.5 * mw)) -
      0.002 * x);
  const pgv400 = pgv600 * 1.307;
  const pgv = pgv400 * arv;
  return 2.68 + 1.72 * Math.log10(pgv);
};

const getShindoFromInstShindo = (instShindo, useSymbol = true) => {
  if (instShindo === null || isNaN(instShindo) || instShindo < -3.0) return '?';
  else if (instShindo < 0.5) return '0';
  else if (instShindo < 1.5) return '1';
  else if (instShindo < 2.5) return '2';
  else if (instShindo < 3.5) return '3';
  else if (instShindo < 4.5) return '4';
  else if (instShindo < 5.0) return useSymbol ? '5-' : '5弱';
  else if (instShindo < 5.5) return useSymbol ? '5+' : '5強';
  else if (instShindo < 6.0) return useSymbol ? '6-' : '6弱';
  else if (instShindo < 6.5) return useSymbol ? '6+' : '6強';
  else return '7';
};

const SHINDO_VALUE_MAP = {
  '0': 0,
  '1': 1,
  '2': 2,
  '3': 3,
  '4': 4,
  '5-': 4.75,
  '5弱': 4.75,
  '5+': 5.25,
  '5強': 5.25,
  '5强': 5.25,
  '6-': 5.75,
  '6弱': 5.75,
  '6+': 6.25,
  '6強': 6.25,
  '6强': 6.25,
  '7': 6.75
};

const parseShindo = value => {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return value;
  const text = String(value).trim();
  if (text in SHINDO_VALUE_MAP) return SHINDO_VALUE_MAP[text];
  const normalized = text
    .replace('強', '+')
    .replace('强', '+')
    .replace('弱', '-')
    .replace('級', '')
    .replace('级', '');
  if (normalized in SHINDO_VALUE_MAP) return SHINDO_VALUE_MAP[normalized];
  const num = parseFloat(normalized);
  return isNaN(num) ? null : num;
};

const round1 = value => Math.round(value * 10) / 10;

// 两套烈度体系的量纲和数值范围完全不同（CSIS 0–12 / JMA 震度 0–7），
// 下游的阈值、文案、单位必须按 region 分流，不能直接共用一套数字。
const getIntensityScaleInfo = region =>
  region === REGION_JP
    ? { label: '震度', unit: '' }
    : { label: '烈度', unit: '度' };

// 数值展示：JMA 显示震度阶级（5弱/5強/6弱…），CSIS 显示一位小数
const formatIntensityValue = (region, value) => {
  if (!isKnownIntensity(value)) return '未知';
  const num = Number(value);
  if (region === REGION_JP) return getShindoFromInstShindo(num, false);
  return Number.isInteger(num) ? String(num) : num.toFixed(1);
};

// 红色紧急窗口阈值：CSIS 6 以上；JMA 6弱（5.75）以上
const isCriticalIntensity = (region, value) => {
  if (!isKnownIntensity(value)) return false;
  return region === REGION_JP ? Number(value) >= 5.75 : Number(value) >= 6;
};

const getEventMagnitude = event => {
  const value = event.Magnitude ?? event.Magunitude ?? event.magnitude;
  const num = parseFloat(value);
  return isNaN(num) ? null : num;
};

const getEventDepth = (event, defaultDepth = 10) => {
  const raw = event.Depth ?? event.depth;
  const num = parseFloat(raw);
  if (isNaN(num) || num === null) return defaultDepth;
  return num;
};

const getEventLatLon = event => {
  const lat = event.Latitude ?? event.latitude;
  const lon = event.Longitude ?? event.longitude;
  if (!isValidCoord(lat) || !isValidCoord(lon)) return { lat: null, lon: null };
  return { lat: Number(lat), lon: Number(lon) };
};

const getOfficialCnIntensity = event => {
  const raw = event.MaxIntensity ?? event.max_intensity ?? event.intensity;
  if (raw === null || raw === undefined || raw === '') return null;
  const text = String(raw).trim();
  if (!/^-?\d+(\.\d+)?$/.test(text)) return null;
  const num = parseFloat(text);
  return isNaN(num) || num <= 0 ? null : num;
};

// 官方震度优先：先取事件级最大震度，其次取 WarnArea 中各地区 Shindo1 的最大值。
// 日本气象厅 EEW 常有 MaxIntensity 缺失、仅在 WarnArea 内逐地区给出震度的情况。
const getWarnAreaShindo = event => {
  const areas = event.WarnArea ?? event.warnArea ?? event.warn_area;
  if (!Array.isArray(areas) || areas.length === 0) return null;
  let max = null;
  for (const area of areas) {
    if (!area) continue;
    const value = parseShindo(area.Shindo1 ?? area.shindo1 ?? area.Shindo2 ?? area.shindo2);
    if (value === null) continue;
    if (max === null || value > max) max = value;
  }
  return max;
};

const getOfficialJpIntensity = event => {
  const direct = parseShindo(event.MaxIntensity ?? event.max_intensity ?? event.shindo);
  if (direct !== null) return direct;
  return getWarnAreaShindo(event);
};

const isKnownIntensity = value =>
  value !== null && value !== undefined && value !== '' && !isNaN(Number(value));

// 本地烈度：null 表示“无法判定”（数据源体系未知/坐标或震级缺失），
// 与“确定无感”（数值 0）区分。调用方必须把 null 排除在预警阈值之外。
const estimateLocalIntensity = (region, magnitude, depth, distance) => {
  if (!isKnownIntensity(magnitude) || !isKnownIntensity(distance)) return null;
  if (region !== REGION_JP && region !== REGION_CN) return null;
  let value;
  if (region === REGION_JP) {
    const shindo = calcJmaShindo(magnitude, depth, distance, 1);
    if (shindo === null || isNaN(shindo)) return null;
    value = Math.max(shindo, 0);
  } else {
    value = Math.max(calcCsis(magnitude, depth, distance), 0);
  }
  return isNaN(value) ? null : round1(value);
};

const estimateEpicenterIntensity = (region, magnitude, depth) => {
  if (magnitude === null || magnitude === undefined || isNaN(magnitude)) return null;
  if (region === REGION_JP) {
    const shindo = calcJmaShindo(magnitude, depth, 0, 1);
    if (shindo === null || shindo < 0.5) return null;
    return round1(shindo);
  }
  if (region === REGION_CN) {
    return calcCsisLevel(magnitude, depth, 0);
  }
  return null;
};

const getShakeDegree = (intensity, region = REGION_CN) => {
  if (!isKnownIntensity(intensity)) return '本地烈度暂无法评估';
  const value = Number(intensity);
  if (region === REGION_JP) {
    // JMA 震度：0–2 有感 / 3–4 明显摇晃 / 5弱–5強 强烈 / 6弱–6強 破坏性 / 7 严重破坏
    if (value < 2.5) return '可能有感 请勿惊慌';
    if (value < 4.75) return '可能有明显摇晃 请勿惊慌';
    if (value < 5.75) return '可能有强烈摇晃 请立即避险';
    if (value < 6.5) return '可能有破坏性 请立即避险';
    return '严重破坏性地震动 请立即避险';
  }
  // CSIS：0–2.9 有感 / 3–4.5 明显摇晃 / 4.6–5.9 强烈 / 6–7.9 破坏性 / 8–12 严重破坏
  if (value < 3) return '可能有感 请勿惊慌';
  if (value < 4.6) return '可能有明显摇晃 请勿惊慌';
  if (value < 6) return '可能有强烈摇晃 请立即避险';
  if (value < 8) return '可能有破坏性 请立即避险';
  return '严重破坏性地震动 请立即避险';
};

const getAvoidanceAdvice = (intensity, region = REGION_CN) => {
  if (!isKnownIntensity(intensity)) return '关注后续官方信息';
  const value = Number(intensity);
  if (region === REGION_JP) {
    return value >= 4.75 ? '伏地，遮挡，手抓牢' : '无需避险';
  }
  if (value >= 4.6) return '伏地，遮挡，手抓牢';
  if (value < 3) return '无需避险';
  return '';
};

module.exports = {
  EARTH_RADIUS_KM,
  REGION_CN,
  REGION_JP,
  REGION_OTHER,
  isCnSource,
  isJpSource,
  isMainlandChina,
  isJapanRegion,
  classifyRegion,
  isValidCoord,
  isKnownIntensity,
  calcLineDistance,
  calcCsis,
  calcCsisLevel,
  calcJmaShindo,
  getShindoFromInstShindo,
  parseShindo,
  getEventMagnitude,
  getEventDepth,
  getEventLatLon,
  getOfficialCnIntensity,
  getOfficialJpIntensity,
  getWarnAreaShindo,
  estimateLocalIntensity,
  estimateEpicenterIntensity,
  getIntensityScaleInfo,
  formatIntensityValue,
  isCriticalIntensity,
  getShakeDegree,
  getAvoidanceAdvice
};
