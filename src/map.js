/*
 * 地震地图模块（经典脚本，同时供主窗口 index.html 与预警弹窗 alert.html 使用）
 *
 * 能力：
 *  - 多图源切换：OpenStreetMap / 百度 / 高德 / Mapbox / Google
 *  - WGS84 -> GCJ02 / BD09 坐标纠偏，保证国内图源震中位置准确
 *  - 自绘 SVG 标记：速报用 X、预警用圆圈、所在地用蓝点（不使用 Emoji）
 *  - 收预警时以发震时刻为零点，按纵/横波速度实时扩散波前圆圈
 */
(function (global) {
  'use strict';

  var L = global.L;
  if (!L) {
    console.error('SeismicMap: Leaflet 未加载');
    return;
  }

  /* ---------------- 常量 ---------------- */

  var PROVIDERS = {
    osm: {
      label: 'OpenStreetMap',
      crs: 'mercator',
      coord: 'wgs84',
      needsKey: false,
      maxZoom: 19,
      url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      options: { subdomains: 'abc', attribution: '&copy; OpenStreetMap contributors' },
      // 暗夜黑皮肤：使用 CARTO Dark Matter 深色底图
      dark: {
        url: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
        options: {
          subdomains: 'abcd',
          maxZoom: 20,
          attribution: '&copy; OpenStreetMap contributors &copy; CARTO'
        }
      }
    },
    amap: {
      label: '高德地图',
      crs: 'mercator',
      coord: 'gcj02',
      needsKey: true,
      maxZoom: 18,
      url: 'https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}',
      options: { subdomains: ['1', '2', '3', '4'], attribution: '&copy; 高德地图' }
    },
    mapbox: {
      label: 'Mapbox',
      crs: 'mercator',
      coord: 'wgs84',
      needsKey: true,
      maxZoom: 20,
      url: 'https://api.mapbox.com/styles/v1/mapbox/streets-v12/tiles/256/{z}/{x}/{y}@2x?access_token={accessToken}',
      options: { attribution: '&copy; Mapbox &copy; OpenStreetMap contributors', tileSize: 256, zoomOffset: 0 },
      // 暗夜黑皮肤：Mapbox 官方深色样式
      dark: {
        url: 'https://api.mapbox.com/styles/v1/mapbox/dark-v11/tiles/256/{z}/{x}/{y}@2x?access_token={accessToken}',
        options: { attribution: '&copy; Mapbox &copy; OpenStreetMap contributors', tileSize: 256, zoomOffset: 0 }
      }
    },
    google: {
      label: 'Google 地图',
      crs: 'mercator',
      coord: 'wgs84',
      needsKey: true,
      maxZoom: 20,
      url: 'https://mt{s}.google.com/vt/lyrs=m&hl=zh-CN&gl=cn&x={x}&y={y}&z={z}',
      options: { subdomains: ['0', '1', '2', '3'], attribution: '&copy; Google' }
    },
    baidu: {
      label: '百度地图',
      crs: 'baidu',
      coord: 'bd09',
      needsKey: true,
      maxZoom: 19,
      url: 'https://maponline{s}.bdimg.com/tile/?x={x}&y={y}&z={z}&qt=vtile&styles=pl&showtext=1&scaler=1&v=083',
      options: { subdomains: ['0', '1', '2', '3'], minNativeZoom: 3, maxNativeZoom: 18, attribution: '&copy; 百度地图' }
    }
  };

  // 波形动画约束
  var WAVE_TICK_MS = 250;
  var WAVE_LIFETIME_MS = 300 * 1000; // 发震后 300 秒停止扩散并销毁波前圆圈
  var P_WAVE_MAX_KM = 2000;
  var S_WAVE_MAX_KM = 3000;

  var DEFAULT_CENTER = [33.5, 104.5];
  var DEFAULT_ZOOM = 4;

  // 烈度配色（参考 kanameishi）：CSIS 按整数等级分档，JMA 震度按阶级分档
  var INTENSITY_COLORS = {
    'dark-gray': '#9f9f9f',
    gray: '#cfcfcf',
    'sky-blue': '#5fcfff',
    blue: '#3fafff',
    green: '#5fdf8f',
    yellow: '#f7e757',
    orange: '#ff8f00',
    'dark-orange': '#ff4f00',
    red: '#df0f0f',
    'dark-red': '#af0000',
    purple: '#7f007f'
  };

  function intensityColor(value, useShindo) {
    var v = Number(value);
    if (!isFinite(v) || v < 0) return INTENSITY_COLORS['dark-gray'];
    if (useShindo) {
      if (v < 0.5) return INTENSITY_COLORS['dark-gray']; // 震度 0
      if (v < 1.5) return INTENSITY_COLORS.gray; // 震度 1
      if (v < 2.5) return INTENSITY_COLORS.blue; // 震度 2
      if (v < 3.5) return INTENSITY_COLORS.green; // 震度 3
      if (v < 4.5) return INTENSITY_COLORS.yellow; // 震度 4
      if (v < 5.0) return INTENSITY_COLORS.orange; // 震度 5弱
      if (v < 5.5) return INTENSITY_COLORS['dark-orange']; // 震度 5強
      if (v < 6.0) return INTENSITY_COLORS.red; // 震度 6弱
      if (v < 6.5) return INTENSITY_COLORS['dark-red']; // 震度 6強
      return INTENSITY_COLORS.purple; // 震度 7
    }
    var level = Math.round(v);
    if (level <= 1) return INTENSITY_COLORS['dark-gray'];
    if (level === 2) return INTENSITY_COLORS.gray;
    if (level === 3) return INTENSITY_COLORS['sky-blue'];
    if (level === 4) return INTENSITY_COLORS.blue;
    if (level === 5) return INTENSITY_COLORS.green;
    if (level === 6) return INTENSITY_COLORS.yellow;
    if (level === 7) return INTENSITY_COLORS.orange;
    if (level === 8) return INTENSITY_COLORS['dark-orange'];
    if (level === 9) return INTENSITY_COLORS.red;
    return INTENSITY_COLORS.purple;
  }

  /* ---------------- 台风配色与分类（中国气象局台风等级规范） ---------------- */

  // 热带低压 → 超强台风：蓝 / 绿 / 黄 / 橙 / 红 / 紫红
  var TYPHOON_COLORS = {
    TD: '#4a90d9',
    TS: '#3aaa5b',
    STS: '#e8c320',
    TY: '#f08a24',
    STY: '#e53935',
    SuperTY: '#ad1457'
  };

  var TYPHOON_LEVELS = [
    { key: 'TD', label: '热带低压', min: 0, max: 17.2 },
    { key: 'TS', label: '热带风暴', min: 17.2, max: 24.5 },
    { key: 'STS', label: '强热带风暴', min: 24.5, max: 32.7 },
    { key: 'TY', label: '台风', min: 32.7, max: 41.5 },
    { key: 'STY', label: '强台风', min: 41.5, max: 51.0 },
    { key: 'SuperTY', label: '超强台风', min: 51.0, max: Infinity }
  ];

  function typhoonCategory(point) {
    var strong = point && point.strong ? String(point.strong) : '';
    // 从最强等级倒序匹配：避免“强热带风暴”被“热带风暴”、“强台风”被“台风”误命中
    for (var i = TYPHOON_LEVELS.length - 1; i >= 0; i -= 1) {
      if (strong && strong.indexOf(TYPHOON_LEVELS[i].label) !== -1) {
        return TYPHOON_LEVELS[i];
      }
    }
    var speed = Number(point && (point.speed !== undefined ? point.speed : point.max_speed));
    if (!isFinite(speed)) return TYPHOON_LEVELS[0];
    for (var j = TYPHOON_LEVELS.length - 1; j >= 0; j -= 1) {
      if (speed >= TYPHOON_LEVELS[j].min) return TYPHOON_LEVELS[j];
    }
    return TYPHOON_LEVELS[0];
  }

  function typhoonColor(point) {
    return TYPHOON_COLORS[typhoonCategory(point).key];
  }

  // 风圈颜色：7 级蓝、10 级黄、12 级红
  var WIND_CIRCLE_COLORS = { 7: '#4aa3ff', 10: '#ffd34d', 12: '#ff5a5a' };

  var tkeyCache = {};

  function tkey(key, fallback) {
    if (Object.prototype.hasOwnProperty.call(tkeyCache, key)) return tkeyCache[key];
    var result = fallback;
    try {
      var api = global.electronAPI;
      if (api && typeof api.t === 'function') {
        var value = api.t(key);
        if (value && value !== key) result = value;
      }
    } catch (error) {}
    tkeyCache[key] = result;
    return result;
  }

  function formatPointCoord(point) {
    var lat = Number(point && point.lat);
    var lng = Number(point && point.lng);
    if (!isFinite(lat) || !isFinite(lng)) return '--';
    return Math.abs(lat).toFixed(1) + '°' + (lat >= 0 ? 'N' : 'S') + ' ' +
      Math.abs(lng).toFixed(1) + '°' + (lng >= 0 ? 'E' : 'W');
  }

  function typhoonTooltip(point, typhoon, extra) {
    var cat = typhoonCategory(point);
    var speed = Number(point && point.speed);
    var power = Number(point && point.power);
    var pressure = Number(point && point.pressure);
    var lines = [];
    var head = tkey('map.typhoon.tooltip.head', '台风实况');
    if (typhoon && typhoon.name) head = typhoon.name + (typhoon.code ? '（' + typhoon.code + '）' : '');
    lines.push('<div style="font-weight:700;margin-bottom:3px;color:' + typhoonColor(point) + ';">' +
      head + ' · ' + cat.label + '</div>');
    var speedText = isFinite(speed) ? speed + ' m/s' : '--';
    if (isFinite(power) && power > 0) speedText += '（' + power + ' 级）';
    lines.push('<div>' + tkey('map.typhoon.wind', '风速') + ' ' + speedText + '</div>');
    if (isFinite(pressure) && pressure > 0) {
      lines.push('<div>' + tkey('map.typhoon.pressure', '气压') + ' ' + pressure + ' hPa</div>');
    }
    lines.push('<div>' + tkey('map.typhoon.time', '更新时间') + ' ' + (point && point.time ? point.time : '--') + '</div>');
    lines.push('<div>' + tkey('map.typhoon.coord', '经纬度') + ' ' + formatPointCoord(point) + '</div>');
    if (extra) lines.push('<div style="color:#94a3b8;">' + extra + '</div>');
    if (point && point.moveDir) {
      var move = point.moveDir;
      if (isFinite(Number(point.moveSpeed))) move += ' ' + Number(point.moveSpeed) + ' km/h';
      lines.push('<div>' + tkey('map.typhoon.move', '移动') + ' ' + move + '</div>');
    }
    return lines.join('');
  }

  // 台风当前位置图标：使用 Media/Weather warning/台风.svg
  function typhoonCurrentIcon(color) {
    var size = 38;
    var html = '<div class="typhoon-current-icon" style="--tc:' + hexToRgba(color, 0.5) + ';">' +
      '<span class="typhoon-ping"></span>' +
      '<img src="Media/Weather warning/台风.svg" alt="" />' +
      '</div>';
    return svgIcon(html, size, size / 2);
  }

  function ringContains(lng, lat, ring) {
    var inside = false;
    for (var i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
      var xi = ring[i][0], yi = ring[i][1];
      var xj = ring[j][0], yj = ring[j][1];
      if (((yi > lat) !== (yj > lat)) && (lng < (xj - xi) * (lat - yi) / ((yj - yi) || 1e-12) + xi)) {
        inside = !inside;
      }
    }
    return inside;
  }

  function polygonContains(lng, lat, rings) {
    if (!rings || !rings.length || !ringContains(lng, lat, rings[0])) return false;
    for (var i = 1; i < rings.length; i += 1) {
      if (ringContains(lng, lat, rings[i])) return false;
    }
    return true;
  }

  function featureContains(lng, lat, geom) {
    if (!geom) return false;
    if (geom.type === 'Polygon') return polygonContains(lng, lat, geom.coordinates);
    if (geom.type === 'MultiPolygon') {
      for (var i = 0; i < geom.coordinates.length; i += 1) {
        if (polygonContains(lng, lat, geom.coordinates[i])) return true;
      }
    }
    return false;
  }

  function collectVertices(coords, out) {
    if (!coords || !coords.length) return;
    if (typeof coords[0][0] === 'number') {
      for (var i = 0; i < coords.length; i += 1) {
        out.push([coords[i][0], coords[i][1]]);
      }
      return;
    }
    for (var j = 0; j < coords.length; j += 1) collectVertices(coords[j], out);
  }

  // 近似等距投影，足够用于市级染色距离
  function approxDistanceKm(lat, lng, vertex) {
    var vLat = vertex[1];
    var vLng = vertex[0];
    var dLat = vLat - lat;
    var dLng = (vLng - lng) * Math.cos(lat * Math.PI / 180);
    return Math.sqrt(dLat * dLat + dLng * dLng) * 111.32;
  }

  var cityVertexCache = {};

  function cityDistanceKm(feature, lat, lng) {
    var geom = feature && feature.geometry;
    if (!geom) return null;
    if (featureContains(lng, lat, geom)) return 0;
    var adcode = feature.properties ? String(feature.properties.adcode || '') : '';
    var vertices = cityVertexCache[adcode];
    if (!vertices) {
      vertices = [];
      collectVertices(geom.coordinates, vertices);
      cityVertexCache[adcode] = vertices;
    }
    var min = Infinity;
    for (var i = 0; i < vertices.length; i += 1) {
      var d = approxDistanceKm(lat, lng, vertices[i]);
      if (d < min) min = d;
    }
    return isFinite(min) ? min : null;
  }

  /* ---------------- 坐标转换（WGS84 / GCJ02 / BD09） ---------------- */

  var GCJ_A = 6378245.0;
  var GCJ_EE = 0.00669342162296594323;
  var BD_XPI = Math.PI * 3000.0 / 180.0;

  function outOfChina(lat, lon) {
    return lon < 72.004 || lon > 137.8347 || lat < 0.8293 || lat > 55.8271;
  }

  // 用户所在地是否位于中国大陆（含海南岛）粗略范围，用于地图主权标注免责声明的展示判断
  // 边界取中国大陆四至附近：经度 73°E–135°E，纬度 18°N–54°N
  function isInMainlandChina(lat, lon) {
    const la = Number(lat), lo = Number(lon);
    return Number.isFinite(la) && Number.isFinite(lo) &&
      la >= 18 && la <= 54 && lo >= 73 && lo <= 135;
  }

  function transformLat(x, y) {
    var ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    ret += (20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0 / 3.0;
    ret += (20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin(y / 3.0 * Math.PI)) * 2.0 / 3.0;
    ret += (160.0 * Math.sin(y / 12.0 * Math.PI) + 320 * Math.sin(y * Math.PI / 30.0)) * 2.0 / 3.0;
    return ret;
  }

  function transformLon(x, y) {
    var ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    ret += (20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0 / 3.0;
    ret += (20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin(x / 3.0 * Math.PI)) * 2.0 / 3.0;
    ret += (150.0 * Math.sin(x / 12.0 * Math.PI) + 300.0 * Math.sin(x / 30.0 * Math.PI)) * 2.0 / 3.0;
    return ret;
  }

  function wgs84ToGcj02(lat, lon) {
    if (outOfChina(lat, lon)) return [lat, lon];
    var dLat = transformLat(lon - 105.0, lat - 35.0);
    var dLon = transformLon(lon - 105.0, lat - 35.0);
    var radLat = lat / 180.0 * Math.PI;
    var magic = Math.sin(radLat);
    magic = 1 - GCJ_EE * magic * magic;
    var sqrtMagic = Math.sqrt(magic);
    dLat = (dLat * 180.0) / ((GCJ_A * (1 - GCJ_EE)) / (magic * sqrtMagic) * Math.PI);
    dLon = (dLon * 180.0) / (GCJ_A / sqrtMagic * Math.cos(radLat) * Math.PI);
    return [lat + dLat, lon + dLon];
  }

  function gcj02ToBd09(lat, lon) {
    var z = Math.sqrt(lon * lon + lat * lat) + 0.00002 * Math.sin(lat * BD_XPI);
    var theta = Math.atan2(lat, lon) + 0.000003 * Math.cos(lon * BD_XPI);
    return [z * Math.sin(theta) + 0.006, z * Math.cos(theta) + 0.0065];
  }

  function wgs84ToBd09(lat, lon) {
    var gcj = wgs84ToGcj02(lat, lon);
    return gcj02ToBd09(gcj[0], gcj[1]);
  }

  /* ---------------- 时间解析（与主进程 GeoCalculator.parseSourceTime 同构） ---------------- */

  var SOURCE_UTC_OFFSET = { cenc: 8, sc: 8, fj: 8, cq: 8, cwa: 8, jma: 9 };

  function parseSourceTime(value, utcOffsetHours) {
    if (value === null || value === undefined || value === '') return NaN;
    if (typeof value === 'number') return value > 0 && value < 1e12 ? value * 1000 : value;
    var m = String(value).trim()
      .match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{1,2}):(\d{1,2})(?:\.(\d{1,3})\d*)?/);
    if (!m) {
      var t = new Date(value).getTime();
      return isNaN(t) ? NaN : t;
    }
    var ms = m[7] ? Number(m[7].padEnd(3, '0')) : 0;
    return Date.UTC(
      Number(m[1]), Number(m[2]) - 1, Number(m[3]),
      Number(m[4]), Number(m[5]), Number(m[6]), ms
    ) - Number(utcOffsetHours || 8) * 3600000;
  }

  function getEventOriginMs(eew, fallbackOffset) {
    var offset = SOURCE_UTC_OFFSET[eew && eew._source];
    if (offset === undefined) offset = (fallbackOffset === undefined || fallbackOffset === null) ? 8 : fallbackOffset;
    var raw = eew ? (eew.OriginTime !== undefined ? eew.OriginTime : eew.origin_time) : '';
    return parseSourceTime(raw, offset);
  }

  /* ---------------- 百度专用 CRS 与瓦片图层（墨卡托投影 BD09 坐标） ---------------- */

  var baiduReady = false;
  function setupBaidu() {
    if (baiduReady) return;
    L.Projection.BaiduMercator = L.Util.extend({}, L.Projection.Mercator);
    L.CRS.Baidu = L.Util.extend({}, L.CRS.Earth, {
      code: 'Baidu',
      projection: L.Projection.BaiduMercator,
      // 百度瓦片 z 级比通用墨卡托偏移 1 级，且瓦片 y 轴自中心向上
      transformation: new L.Transformation(1, 0.5, -1, 0.5),
      scale: function (zoom) { return 1 / Math.pow(2, 18 - zoom); },
      zoom: function (scale) { return 18 - Math.log(1 / scale) / Math.LN2; },
      wrapLng: undefined,
      infinite: true
    });
    // 重写取片地址：把 Leaflet 瓦片坐标换算为百度 x/y（y 翻转）
    L.TileLayer.Baidu = L.TileLayer.extend({
      getTileUrl: function (coords) {
        var data = {
          s: this._getSubdomain(coords),
          x: coords.x,
          y: -1 - coords.y,
          z: this._getZoomForUrl(),
          r: ''
        };
        return L.Util.template(this._url, L.Util.extend(data, this.options));
      }
    });
    baiduReady = true;
  }

  /* ---------------- 样式注入（标记动画、暗色 tooltip） ---------------- */

  var styleInjected = false;
  function injectStyle() {
    if (styleInjected) return;
    styleInjected = true;
    var css = '' +
      '.seismic-marker{background:transparent;border:none;}' +
      '.seismic-maker-svg{display:block;}' +
      '@keyframes seismicWarnPing{0%{transform:scale(.7);opacity:.9;}70%{transform:scale(1.9);opacity:0;}100%{transform:scale(1.9);opacity:0;}}' +
      '.seismic-warn-icon{position:relative;width:30px;height:30px;}' +
      '.seismic-warn-icon .warn-ping{position:absolute;inset:0;border-radius:50%;background:rgba(245,158,11,.45);animation:seismicWarnPing 1.6s cubic-bezier(0,0,.2,1) infinite;}' +
      '.seismic-warn-icon svg{position:relative;display:block;}' +
      '.seismic-map-tooltip{background:rgba(15,23,42,.92)!important;border:1px solid rgba(255,255,255,.18)!important;border-radius:10px!important;color:#f1f5f9!important;font-size:12px!important;box-shadow:0 6px 18px rgba(0,0,0,.4)!important;padding:6px 10px!important;line-height:1.55!important;}' +
      '.seismic-map-tooltip:before{border-top-color:rgba(15,23,42,.92)!important;}' +
      '@keyframes typhoonPing{0%{transform:scale(.7);opacity:.5;}100%{transform:scale(2.1);opacity:0;}}' +
      '.typhoon-current-icon{position:relative;width:38px;height:38px;}' +
      '.typhoon-current-icon .typhoon-ping{position:absolute;left:0;top:0;width:38px;height:38px;border-radius:50%;background:var(--tc,rgba(173,20,87,.5));animation:typhoonPing 2.2s ease-out infinite;}' +
      '.typhoon-current-icon img{position:relative;display:block;width:38px;height:38px;object-fit:contain;filter:brightness(0) invert(1) drop-shadow(0 2px 6px rgba(0,0,0,.55));}' +
      '.weather-bubble{position:absolute;left:0;bottom:26px;transform:translateX(-50%);padding:5px 9px;border-radius:12px;background:rgba(15,23,42,.9);border:1px solid rgba(148,197,255,.38);box-shadow:0 6px 18px rgba(0,0,0,.42);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);color:#e2e8f0;text-align:center;white-space:nowrap;cursor:pointer;pointer-events:auto;}' +
      '.weather-bubble.wb-city{bottom:8px;background:rgba(15,23,42,.8);border-color:rgba(255,255,255,.22);}' +
      '.weather-bubble.wb-user{border-color:rgba(96,165,250,.62);}' +
      '.weather-bubble .wb-temp{font-size:15px;font-weight:800;line-height:1.15;color:#f8fafc;}' +
      '.weather-bubble .wb-text{font-size:11px;line-height:1.3;color:#cbd5e1;margin-top:1px;}' +
      '.weather-bubble:after{content:"";position:absolute;left:50%;bottom:-5px;width:8px;height:8px;transform:translateX(-50%) rotate(45deg);background:rgba(15,23,42,.9);border-right:1px solid rgba(148,197,255,.38);border-bottom:1px solid rgba(148,197,255,.38);}' +
      '.seismic-key-notice{position:absolute;left:12px;right:12px;top:12px;z-index:600;background:rgba(15,23,42,.88);border:1px solid rgba(251,191,36,.55);color:#fde68a;font-size:13px;line-height:1.6;padding:10px 14px;border-radius:12px;backdrop-filter:blur(12px);pointer-events:none;text-align:center;}' +
      '.seismic-map-loading{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#94a3b8;font-size:13px;background:rgba(15,23,42,.55);z-index:550;}' +
      '.leaflet-container{background:#0b1220;font-family:inherit;}' +
      // 暗夜黑皮肤下，不支持深色瓦片的图源统一对瓦片图层做反色处理（不影响标记与覆盖层）
      '.seismic-dark-tiles .leaflet-tile-pane{filter:invert(1) hue-rotate(180deg) brightness(.85) contrast(.92) saturate(.75);}' +
      // 限制地图只显示一份世界副本，避免横向无限拖动出现空白副本
      '.leaflet-container.leaflet-container{overflow:hidden;}' +
      '.leaflet-bar a{background:rgba(15,23,42,.9);color:#e2e8f0;border-color:rgba(255,255,255,.12);}' +
      '.leaflet-bar a:hover{background:#1e293b;}' +
      '.leaflet-control-attribution{background:rgba(15,23,42,.65)!important;color:#94a3b8!important;}' +
      '.leaflet-control-attribution a{color:#93c5fd!important;}' +
      '.seismic-eq-marker{cursor:pointer;}';
    var style = document.createElement('style');
    style.setAttribute('data-seismic-map', '1');
    style.textContent = css;
    document.head.appendChild(style);
  }

  /* ---------------- 自绘 SVG 标记 ---------------- */

  function svgIcon(html, size, anchor) {
    return L.divIcon({
      className: 'seismic-marker',
      html: html,
      iconSize: [size, size],
      iconAnchor: [anchor, anchor],
      tooltipAnchor: [0, -size / 2 + 2]
    });
  }

  // 速报：圆形底 + 白色 X
  function reportIcon(color) {
    var html =
      '<svg class="seismic-maker-svg" width="28" height="28" viewBox="0 0 28 28">' +
      '<circle cx="14" cy="14" r="10.5" fill="' + color + '" stroke="#ffffff" stroke-width="2.2"/>' +
      '<path d="M10.2 10.2 L17.8 17.8 M17.8 10.2 L10.2 17.8" stroke="#ffffff" stroke-width="2.6" stroke-linecap="round"/>' +
      '</svg>';
    return svgIcon(html, 28, 14);
  }

  // 预警：双层圆圈 + 中心点 + 扩散光环
  function warningIcon(color) {
    var c = color || '#f59e0b';
    var html =
      '<div class="seismic-warn-icon">' +
      '<span class="warn-ping" style="background:' + hexToRgba(c, 0.45) + '"></span>' +
      '<svg width="30" height="30" viewBox="0 0 30 30">' +
      '<circle cx="15" cy="15" r="9.5" fill="' + hexToRgba(c, 0.22) + '" stroke="' + c + '" stroke-width="2.6"/>' +
      '<circle cx="15" cy="15" r="3" fill="' + c + '"/>' +
      '</svg></div>';
    return svgIcon(html, 30, 15);
  }

  // 震中（详情页/弹窗静态展示）：与预警同款圆圈，无动画光环
  function epicenterIcon(color) {
    var c = color || '#ef4444';
    var html =
      '<svg width="30" height="30" viewBox="0 0 30 30">' +
      '<circle cx="15" cy="15" r="9.5" fill="' + hexToRgba(c, 0.22) + '" stroke="' + c + '" stroke-width="2.6"/>' +
      '<circle cx="15" cy="15" r="3.2" fill="' + c + '"/>' +
      '</svg>';
    return svgIcon(html, 30, 15);
  }

  // 所在地：蓝色定位点
  function userIcon() {
    var html =
      '<svg width="24" height="24" viewBox="0 0 24 24">' +
      '<path d="M12 22s7-6.1 7-12a7 7 0 1 0-14 0c0 5.9 7 12 7 12z" fill="#3b82f6" stroke="#ffffff" stroke-width="2"/>' +
      '<circle cx="12" cy="10" r="2.6" fill="#ffffff"/>' +
      '</svg>';
    return L.divIcon({
      className: 'seismic-marker',
      html: html,
      iconSize: [24, 24],
      iconAnchor: [12, 22],
      tooltipAnchor: [0, -20]
    });
  }

  function hexToRgba(hex, alpha) {
    var h = String(hex).replace('#', '');
    if (h.length === 3) h = h.split('').map(function (ch) { return ch + ch; }).join('');
    var n = parseInt(h, 16);
    if (isNaN(n)) return hex;
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + alpha + ')';
  }

  function escapeHtml(value) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /* ---------------- 天气气泡 ---------------- */

  function weatherBubbleHtml(item, opts) {
    var options = opts || {};
    var showTemp = options.temp !== false;
    var showText = options.condition !== false;
    var parts = [];
    var temp = Number(item && item.temp);
    if (showTemp && isFinite(temp)) {
      parts.push('<div class="wb-temp">' + Math.round(temp) + '°</div>');
    }
    if (showText && item && item.text) {
      parts.push('<div class="wb-text">' + escapeHtml(item.text) + '</div>');
    }
    if (!parts.length) return '';
    var cls = item && item.isUser ? ' wb-user' : ' wb-city';
    return '<div class="weather-bubble' + cls + '" title="' + escapeHtml(item && item.name) + '">' +
      '<div class="wb-body">' + parts.join('') + '</div>' +
      '</div>';
  }

  function weatherBubbleIcon(item, opts) {
    return L.divIcon({
      className: 'seismic-marker weather-marker',
      html: weatherBubbleHtml(item, opts),
      iconSize: [0, 0],
      iconAnchor: [0, 0],
      tooltipAnchor: [0, 0]
    });
  }

  /* ---------------- 波前半径：由走时反算震中距（与倒计时同一震源距模型） ---------------- */

  function waveSurfaceRadiusKm(elapsedSec, speedKmS, depthKm, earthRadiusKm) {
    if (!(elapsedSec > 0)) return 0;
    var R = earthRadiusKm || 6371;
    var d = Math.max(0, depthKm || 0);
    var hypo = speedKmS * elapsedSec; // 震源到波前的直线传播距离
    if (hypo <= d) return 0; // 波前尚未到达震中正下方地表
    var a = R - d;
    var cosTheta = (a * a + R * R - hypo * hypo) / (2 * a * R);
    if (cosTheta <= -1) return Infinity; // 越过对跖点
    if (cosTheta > 1) cosTheta = 1;
    return R * Math.acos(cosTheta);
  }

  /* ---------------- 晨昏线（夜半球） ---------------- */

  function solarPosition(date) {
    var start = Date.UTC(date.getUTCFullYear(), 0, 1);
    var dayOfYear = Math.floor((date.getTime() - start) / 86400000) + 1;
    var decl = -23.44 * Math.cos((2 * Math.PI / 365) * (dayOfYear + 10)) * Math.PI / 180;
    var utcHours = date.getUTCHours() + date.getUTCMinutes() / 60 + date.getUTCSeconds() / 3600;
    var subsolarLon = -15 * (utcHours - 12);
    while (subsolarLon > 180) subsolarLon -= 360;
    while (subsolarLon < -180) subsolarLon += 360;
    return { decl: decl, subsolarLon: subsolarLon };
  }

  // 太阳天顶角 90° 的等值线围成的夜半球多边形（近似）
  function computeNightPolygon(date) {
    var pos = solarPosition(date || new Date());
    var sinDecl = Math.sin(pos.decl);
    if (Math.abs(sinDecl) < 1e-5) sinDecl = sinDecl < 0 ? -1e-5 : 1e-5;
    var cosDecl = Math.cos(pos.decl);
    var pts = [];
    for (var lon = -180; lon <= 180; lon += 2) {
      var dlon = (lon - pos.subsolarLon) * Math.PI / 180;
      var lat = Math.atan2(-cosDecl * Math.cos(dlon), sinDecl) * 180 / Math.PI;
      // 反正切值域为 ±180°，需要折叠回 ±90° 才是晨昏线纬度
      if (lat > 90) lat -= 180;
      if (lat < -90) lat += 180;
      if (lat > 89.5) lat = 89.5;
      if (lat < -89.5) lat = -89.5;
      pts.push([lat, lon]);
    }
    // 极夜一侧补极点收口：北半球夏半年夜半球在南极方向
    // Mercator 在 ±90° 会趋于无穷，收口点取 ±89.5° 避免坐标溢出
    if (pos.decl >= 0) {
      pts.push([-89.5, 180]);
      pts.push([-89.5, -180]);
    } else {
      pts.push([89.5, 180]);
      pts.push([89.5, -180]);
    }
    return pts;
  }

  /* ---------------- 波形动画器 ---------------- */

  function WaveAnimator(map, latlng, opts) {
    this.map = map;
    this.latlng = latlng;
    this.originMs = opts.originMs;
    this.pSpeed = Number(opts.pSpeed) || 7;
    this.sSpeed = Number(opts.sSpeed) || 4;
    this.depth = Number(opts.depth) || 0;
    this.R = Number(opts.earthRadius) || 6371;
    this.onTick = typeof opts.onTick === 'function' ? opts.onTick : null;
    this.onWavesEnded = typeof opts.onWavesEnded === 'function' ? opts.onWavesEnded : null;
    this.endNotified = false;
    this.ended = false;

    this.pCircle = L.circle(latlng, {
      radius: 10, color: '#67e8f9', weight: 2, opacity: 0.95,
      fill: false, interactive: false, pane: 'wavePane'
    });
    this.sCircle = L.circle(latlng, {
      radius: 10, color: '#f97316', weight: 2.6, opacity: 0.95,
      fillColor: '#f97316', fillOpacity: 0.12, interactive: false, pane: 'wavePane'
    });
    this.sCircle.addTo(map);
    this.pCircle.addTo(map);
    this.tick();
    this.timer = setInterval(this.tick.bind(this), WAVE_TICK_MS);
  }

  WaveAnimator.prototype.tick = function () {
    if (this.ended) return;
    var elapsed = (Date.now() - this.originMs) / 1000;
    if (Date.now() - this.originMs > WAVE_LIFETIME_MS) {
      if (!this.endNotified) {
        this.endNotified = true;
        if (this.onWavesEnded) { try { this.onWavesEnded(); } catch (cbError) {} }
      }
      this.destroy();
      return;
    }
    var pKm = waveSurfaceRadiusKm(elapsed, this.pSpeed, this.depth, this.R);
    var sKm = waveSurfaceRadiusKm(elapsed, this.sSpeed, this.depth, this.R);

    if (pKm > 0 && pKm <= P_WAVE_MAX_KM) {
      this.pCircle.setRadius(pKm * 1000);
      this.pCircle.setStyle({ opacity: 0.35 + 0.6 * (1 - pKm / P_WAVE_MAX_KM) });
      if (!this.map.hasLayer(this.pCircle)) this.pCircle.addTo(this.map);
    } else if (this.map.hasLayer(this.pCircle)) {
      this.map.removeLayer(this.pCircle);
    }

    if (sKm > 0 && sKm <= S_WAVE_MAX_KM) {
      this.sCircle.setRadius(sKm * 1000);
      this.sCircle.setStyle({ opacity: 0.35 + 0.6 * (1 - sKm / S_WAVE_MAX_KM) });
      if (!this.map.hasLayer(this.sCircle)) this.sCircle.addTo(this.map);
    } else if (this.map.hasLayer(this.sCircle)) {
      this.map.removeLayer(this.sCircle);
    }

    if (this.onTick) {
      try { this.onTick({ elapsed: elapsed, pKm: pKm, sKm: sKm }); } catch (cbError) {}
    }
  };

  WaveAnimator.prototype.destroy = function () {
    this.ended = true;
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    [this.pCircle, this.sCircle].forEach(function (c) {
      if (c && this.map.hasLayer(c)) this.map.removeLayer(c);
    }, this);
    this.pCircle = null;
    this.sCircle = null;
  };

  /* ---------------- 地图控制器 ---------------- */

  function Controller(container, settings) {
    this.container = container;
    this.settings = settings || {};
    this.map = null;
    this.tileLayer = null;
    this.noticeEl = null;
    this.reportLayer = null;
    this.userMarker = null;
    this.warningMarker = null;
    this.cityLayer = null;
    this.waveAnimator = null;
    this.typhoonLayer = null;
    this.typhoonMarkerLayer = null;
    this.weatherLayer = null;
    this.terminatorLayer = null;
    this.terminatorTimer = null;
    this.state = {
      reports: [], warning: null, user: null, cityIntensity: null,
      typhoons: [], typhoonDetail: false, terminator: false,
      weather: [], weatherOpts: null
    };
    this._build();
  }

  Controller.prototype._providerKey = function () {
    var provider = this.settings.mapProvider || 'osm';
    var keys = this.settings.mapApiKeys || {};
    return { name: provider, def: PROVIDERS[provider] || PROVIDERS.osm, key: keys[provider] || '' };
  };

  Controller.prototype._toLatLng = function (lat, lng) {
    var info = this._providerKey();
    if (info.def.coord === 'gcj02') {
      var gcj = wgs84ToGcj02(lat, lng);
      return L.latLng(gcj[0], gcj[1]);
    }
    if (info.def.coord === 'bd09') {
      var bd = wgs84ToBd09(lat, lng);
      return L.latLng(bd[0], bd[1]);
    }
    return L.latLng(lat, lng);
  };

  Controller.prototype._build = function () {
    injectStyle();
    setupBaidu();
    var info = this._providerKey();
    var crs = info.def.crs === 'baidu' ? L.CRS.Baidu : L.CRS.EPSG3857;
    // 最小缩放限制在 3 级，避免世界副本小于窗口导致边界留白
    var minZoom = 3;

    this.map = L.map(this.container, {
      crs: crs,
      center: DEFAULT_CENTER,
      zoom: DEFAULT_ZOOM,
      minZoom: minZoom,
      maxZoom: info.def.maxZoom,
      zoomControl: true,
      attributionControl: false,
      // 限制为单一世界副本：防止横向无限拖动、避免标记/晨昏线只在初始副本可见
      worldCopyJump: true,
      maxBounds: [[-85, -180], [85, 180]],
      maxBoundsViscosity: 1.0,
      zoomAnimation: true,
      preferCanvas: false
    });
    L.control.attribution({ position: 'bottomleft', prefix: false }).addTo(this.map);
    this.map.createPane('terminatorPane');
    this.map.getPane('terminatorPane').style.zIndex = 250;
    this.map.getPane('terminatorPane').style.pointerEvents = 'none';
    this.map.createPane('cityPane');
    this.map.getPane('cityPane').style.zIndex = 350;
    this.map.getPane('cityPane').style.pointerEvents = 'none';
    this.map.createPane('typhoonPane');
    this.map.getPane('typhoonPane').style.zIndex = 400;
    this.map.getPane('typhoonPane').style.pointerEvents = 'none';
    this.map.createPane('typhoonMarkerPane');
    this.map.getPane('typhoonMarkerPane').style.zIndex = 420;
    this.map.createPane('weatherPane');
    this.map.getPane('weatherPane').style.zIndex = 470;
    this.map.createPane('wavePane');
    this.map.getPane('wavePane').style.zIndex = 450;
    this.reportLayer = L.layerGroup().addTo(this.map);
    this.typhoonLayer = L.layerGroup().addTo(this.map);
    this.typhoonMarkerLayer = L.layerGroup().addTo(this.map);
    this.weatherLayer = L.layerGroup().addTo(this.map);

    this._loadTiles(info);
    this._restoreState();
  };

  Controller.prototype._isDarkSkin = function () {
    return (this.settings && this.settings.skin) === 'black';
  };

  // 无原生深色瓦片的图源：仅对瓦片层做反色，标记/覆盖层不受影响
  Controller.prototype._applyDarkTileFilter = function (enabled) {
    if (!this.container) return;
    this.container.classList.toggle('seismic-dark-tiles', !!enabled);
  };

  Controller.prototype._loadTiles = function (info) {
    this._clearNotice();
    this._darkTileFallback = false;
    if (this.tileLayer) {
      this.map.removeLayer(this.tileLayer);
      this.tileLayer = null;
    }
    var dark = this._isDarkSkin();
    var hasNativeDark = !!(info.def.dark);
    var tileDef = (dark && hasNativeDark) ? info.def.dark : info.def;
    this._applyDarkTileFilter(dark && !hasNativeDark);
    if (info.def.needsKey && !info.key) {
      this._showNotice(info.def.label);
      return;
    }
    var opts = L.Util.extend({}, tileDef.options);
    // 仅单一世界副本：瓦片不再横向重复（百度自定义 CRS 保持原行为）
    if (info.def.crs !== 'baidu' && opts.noWrap === undefined) opts.noWrap = true;
    if (info.name === 'mapbox') opts.accessToken = info.key;
    if (info.name === 'baidu') {
      this.tileLayer = new L.TileLayer.Baidu(tileDef.url, opts);
    } else {
      this.tileLayer = L.tileLayer(tileDef.url, opts);
    }
    this.tileLayer.on('tileerror', this._onTileError.bind(this, info));
    this.tileLayer.addTo(this.map);
  };

  Controller.prototype._onTileError = function (info) {
    // 深色底图瓦片不可用时，回退到「普通瓦片 + 反色」方案，避免整张地图空白
    if (this._isDarkSkin() && info.def.dark && !this._darkTileFallback && this.map) {
      this._darkTileFallback = true;
      this._clearNotice();
      if (this.tileLayer) {
        this.map.removeLayer(this.tileLayer);
        this.tileLayer = null;
      }
      this._applyDarkTileFilter(true);
      var fallbackOpts = L.Util.extend({}, info.def.options);
      if (info.def.crs !== 'baidu' && fallbackOpts.noWrap === undefined) fallbackOpts.noWrap = true;
      if (info.name === 'mapbox') fallbackOpts.accessToken = info.key;
      this.tileLayer = L.tileLayer(info.def.url, fallbackOpts);
      this.tileLayer.on('tileerror', this._onTileError.bind(this, info));
      this.tileLayer.addTo(this.map);
      return;
    }
    // 瓦片连续失败时提示（Key 无效或网络问题），避免只提示一次
    if (this._tileErrorShown) return;
    this._tileErrorShown = true;
    this._showNotice(info.def.label, true);
  };

  Controller.prototype._showNotice = function (label, isError) {
    this._clearNotice();
    var el = document.createElement('div');
    el.className = 'seismic-key-notice';
    var msg = isError
      ? ('「' + label + '」瓦片加载失败，请检查网络或密钥（Key/Token）是否有效')
      : ('当前图源「' + label + '」需要先在设置中填写自己的 Key / Token');
    el.textContent = msg;
    this.container.appendChild(el);
    this.noticeEl = el;
  };

  Controller.prototype._clearNotice = function () {
    if (this.noticeEl && this.noticeEl.parentNode) {
      this.noticeEl.parentNode.removeChild(this.noticeEl);
    }
    this.noticeEl = null;
    this._tileErrorShown = false;
  };

  Controller.prototype._restoreState = function () {
    var self = this;
    this.state.reports.forEach(function (r) { self._addReportMarker(r); });
    if (this.state.user) this._renderUser();
    if (this.state.warning) this._renderWarning();
    if (this.state.cityIntensity) this.showCityIntensity(this.state.cityIntensity);
    if (this.state.typhoons && this.state.typhoons.length) this.showTyphoons(this.state.typhoons);
    if (this.state.weather && this.state.weather.length) this.showWeather(this.state.weather, this.state.weatherOpts);
    if (this.state.terminator) this.setTerminator(true);
  };

  /* 市级烈度染色：values = { adcode: number } */
  Controller.prototype._ensureCityLayer = function () {
    if (this.cityLayer) return true;
    var geo = global.CHINA_CITIES_GEOJSON;
    if (!geo || !this.map) return false;
    var self = this;
    this.cityLayer = L.geoJSON(geo, {
      pane: 'cityPane',
      interactive: false,
      renderer: L.canvas({ pane: 'cityPane', padding: 0.5 }),
      coordsToLatLng: function (coords) { return self._toLatLng(coords[1], coords[0]); },
      style: function () { return { stroke: false, fill: true, fillOpacity: 0 }; }
    });
    this.cityLayer.addTo(this.map);
    return true;
  };

  Controller.prototype._cityStyle = function (feature) {
    var values = this.state.cityIntensity;
    var adcode = feature && feature.properties ? String(feature.properties.adcode) : '';
    var raw = values ? values[adcode] : NaN;
    var value = Number(raw);
    // 低于 1 度的区域不染色
    if (!isFinite(value) || value < 1) {
      return { stroke: false, fill: true, fillOpacity: 0 };
    }
    return {
      stroke: true,
      color: 'rgba(255,255,255,0.28)',
      weight: 1,
      opacity: 0.55,
      fill: true,
      fillColor: intensityColor(value, false),
      fillOpacity: 0.7
    };
  };

  Controller.prototype.showCityIntensity = function (values) {
    if (!values) {
      this.clearCityIntensity();
      return;
    }
    this.state.cityIntensity = values;
    if (!this._ensureCityLayer()) return;
    var self = this;
    this.cityLayer.eachLayer(function (layer) {
      layer.setStyle(self._cityStyle(layer.feature));
    });
  };

  Controller.prototype.clearCityIntensity = function () {
    this.state.cityIntensity = null;
    if (!this.cityLayer) return;
    this.cityLayer.eachLayer(function (layer) {
      layer.setStyle({ stroke: false, fill: true, fillOpacity: 0 });
    });
  };

  /* ---------------- 台风图层 ---------------- */

  function pickForecast(typhoon) {
    var forecasts = typhoon && typhoon.forecasts;
    if (!forecasts || typeof forecasts !== 'object') return null;
    var preferred = ['中国', '中国台湾', '中国香港', '日本', '美国'];
    for (var i = 0; i < preferred.length; i += 1) {
      var key = preferred[i];
      if (Array.isArray(forecasts[key]) && forecasts[key].length) {
        return { source: key, points: forecasts[key] };
      }
    }
    for (var name in forecasts) {
      if (Object.prototype.hasOwnProperty.call(forecasts, name) &&
        Array.isArray(forecasts[name]) && forecasts[name].length) {
        return { source: name, points: forecasts[name] };
      }
    }
    return null;
  }

  function validPoints(list) {
    return (Array.isArray(list) ? list : []).filter(function (p) {
      return p && isFinite(Number(p.lat)) && isFinite(Number(p.lng));
    });
  }

  Controller.prototype.showTyphoons = function (list, opts) {
    this.state.typhoons = Array.isArray(list) ? list : [];
    this.state.typhoonDetail = !!(opts && opts.detail);
    this._renderTyphoons();
  };

  Controller.prototype.showTyphoonDetail = function (typhoon) {
    this.showTyphoons(typhoon ? [typhoon] : [], { detail: true });
    if (typhoon) this.fitTyphoonTrack(typhoon);
  };

  Controller.prototype.clearTyphoons = function () {
    this.state.typhoons = [];
    this.state.typhoonDetail = false;
    if (this.typhoonLayer) this.typhoonLayer.clearLayers();
    if (this.typhoonMarkerLayer) this.typhoonMarkerLayer.clearLayers();
  };

  Controller.prototype._renderTyphoons = function () {
    if (!this.map || !this.typhoonLayer || !this.typhoonMarkerLayer) return;
    var self = this;
    this.typhoonLayer.clearLayers();
    this.typhoonMarkerLayer.clearLayers();

    this.state.typhoons.forEach(function (typhoon) {
      var points = validPoints(typhoon.points);
      var current = points.length ? points[points.length - 1] : null;
      if (!current) return;
      var color = typhoonColor(current);

      // 历史轨迹线
      if (points.length > 1) {
        var path = points.map(function (p) { return self._toLatLng(Number(p.lat), Number(p.lng)); });
        L.polyline(path, {
          pane: 'typhoonPane', color: color, weight: 2.6, opacity: 0.92, interactive: false
        }).addTo(self.typhoonLayer);
      }

      // 历史轨迹点：悬停显示风速 / 时间 / 经纬度
      points.forEach(function (p, index) {
        if (index === points.length - 1) return;
        var marker = L.circleMarker(self._toLatLng(Number(p.lat), Number(p.lng)), {
          pane: 'typhoonMarkerPane',
          radius: 5.2,
          color: typhoonColor(p),
          weight: 1.4,
          opacity: 0.95,
          fillColor: typhoonColor(p),
          fillOpacity: 0.9,
          interactive: true
        });
        marker.bindTooltip(typhoonTooltip(p, typhoon), {
          direction: 'top', opacity: 1, className: 'seismic-map-tooltip'
        });
        marker.addTo(self.typhoonMarkerLayer);
      });

      // 预测路径（优先中国气象局，其次台湾/香港/日本/美国）
      var forecast = pickForecast(typhoon);
      if (forecast) {
        var forecastPoints = validPoints(forecast.points);
        if (forecastPoints.length) {
          var line = [self._toLatLng(Number(current.lat), Number(current.lng))].concat(
            forecastPoints.map(function (p) { return self._toLatLng(Number(p.lat), Number(p.lng)); })
          );
          L.polyline(line, {
            pane: 'typhoonPane', color: '#f8fafc', weight: 2, opacity: 0.9,
            dashArray: '7 6', interactive: false
          }).addTo(self.typhoonLayer);

          var meta = typhoon.forecastMeta || {};
          forecastPoints.forEach(function (p) {
            var marker = L.circleMarker(self._toLatLng(Number(p.lat), Number(p.lng)), {
              pane: 'typhoonMarkerPane',
              radius: 4.6,
              color: typhoonColor(p),
              weight: 1.4,
              opacity: 0.9,
              fillColor: typhoonColor(p),
              fillOpacity: 0.25,
              interactive: true
            });
            var extra = tkey('map.typhoon.forecast', '预测路径') + ' · ' + forecast.source +
              (meta[forecast.source] ? ' · ' + meta[forecast.source] : '');
            marker.bindTooltip(typhoonTooltip(p, typhoon, extra), {
              direction: 'top', opacity: 1, className: 'seismic-map-tooltip'
            });
            marker.addTo(self.typhoonMarkerLayer);
          });
        }
      }

      // 当前风圈：7 / 10 / 12 级风圈取四象限最大值
      [7, 10, 12].forEach(function (level) {
        var radius = current['radius' + level];
        if (!Array.isArray(radius) || !radius.length) return;
        var maxKm = 0;
        radius.forEach(function (value) {
          var v = Number(value);
          if (isFinite(v) && v > maxKm) maxKm = v;
        });
        if (!(maxKm > 0)) return;
        L.circle(self._toLatLng(Number(current.lat), Number(current.lng)), {
          pane: 'typhoonPane',
          radius: maxKm * 1000,
          color: WIND_CIRCLE_COLORS[level],
          weight: 1.3,
          opacity: 0.8,
          fillColor: WIND_CIRCLE_COLORS[level],
          fillOpacity: level === 12 ? 0.14 : (level === 10 ? 0.11 : 0.08),
          interactive: false
        }).addTo(self.typhoonLayer);
      });

      // 当前位置图标（大号、带扩散光环）
      var currentMarker = L.marker(self._toLatLng(Number(current.lat), Number(current.lng)), {
        icon: typhoonCurrentIcon(color),
        pane: 'typhoonMarkerPane',
        zIndexOffset: 900,
        keyboard: false
      });
      currentMarker.bindTooltip(typhoonTooltip(current, typhoon, tkey('map.typhoon.current', '现在位置')), {
        direction: 'top', opacity: 1, className: 'seismic-map-tooltip'
      });
      currentMarker.addTo(self.typhoonMarkerLayer);
    });
  };

  Controller.prototype.fitTyphoonTrack = function (typhoon) {
    if (!this.map || !typhoon) return;
    var self = this;
    var pts = validPoints(typhoon.points).map(function (p) {
      return self._toLatLng(Number(p.lat), Number(p.lng));
    });
    var forecast = pickForecast(typhoon);
    if (forecast) {
      validPoints(forecast.points).forEach(function (p) {
        pts.push(self._toLatLng(Number(p.lat), Number(p.lng)));
      });
    }
    if (!pts.length) return;
    if (pts.length === 1) {
      this.map.setView(pts[0], 6);
      return;
    }
    this.map.fitBounds(L.latLngBounds(pts), {
      padding: [28, 28], maxZoom: 6, animate: false
    });
  };

  // 适配活跃台风与地图上的速报点，避免只定位到台风而看不到历史震中
  Controller.prototype.fitTyphoons = function (list) {
    if (!this.map) return;
    var self = this;
    var pts = [];
    this.state.reports.forEach(function (r) {
      if (isFinite(r.lat) && isFinite(r.lng)) pts.push(self._toLatLng(r.lat, r.lng));
    });
    (Array.isArray(list) ? list : this.state.typhoons).forEach(function (typhoon) {
      validPoints(typhoon.points).forEach(function (p) {
        pts.push(self._toLatLng(Number(p.lat), Number(p.lng)));
      });
      var forecast = pickForecast(typhoon);
      if (forecast) {
        validPoints(forecast.points).forEach(function (p) {
          pts.push(self._toLatLng(Number(p.lat), Number(p.lng)));
        });
      }
    });
    if (!pts.length) return;
    if (pts.length === 1) {
      this.map.setView(pts[0], 6);
      return;
    }
    this.map.fitBounds(L.latLngBounds(pts), {
      padding: [40, 40], maxZoom: 6, animate: false
    });
  };

  /* ---------------- 天气气泡图层 ---------------- */

  // list: [{ id, name, lat, lon, temp, text, isUser, onClick }]
  // opts: { temp: boolean, condition: boolean }
  Controller.prototype.showWeather = function (list, opts) {
    this.state.weather = Array.isArray(list) ? list : [];
    this.state.weatherOpts = opts || {};
    this._renderWeather();
  };

  Controller.prototype.clearWeather = function () {
    this.state.weather = [];
    this.state.weatherOpts = null;
    if (this.weatherLayer) this.weatherLayer.clearLayers();
  };

  Controller.prototype._renderWeather = function () {
    if (!this.map || !this.weatherLayer) return;
    var self = this;
    this.weatherLayer.clearLayers();
    var opts = this.state.weatherOpts || {};
    this.state.weather.forEach(function (item) {
      var lat = Number(item && item.lat);
      var lon = Number(item && item.lon);
      if (!isFinite(lat) || !isFinite(lon)) return;
      var html = weatherBubbleHtml(item, opts);
      if (!html) return;
      var marker = L.marker(self._toLatLng(lat, lon), {
        icon: weatherBubbleIcon(item, opts),
        pane: 'weatherPane',
        keyboard: false,
        zIndexOffset: item.isUser ? 900 : 800
      });
      marker.on('click', function () {
        if (typeof item.onClick === 'function') item.onClick();
      });
      marker.addTo(self.weatherLayer);
    });
  };

  /* ---------------- 晨昏线 ---------------- */

  Controller.prototype.setTerminator = function (enabled) {
    this.state.terminator = !!enabled;
    if (!this.map) return;
    if (!enabled) {
      if (this.terminatorTimer) {
        clearInterval(this.terminatorTimer);
        this.terminatorTimer = null;
      }
      if (this.terminatorLayer) {
        if (this.map.hasLayer(this.terminatorLayer)) this.map.removeLayer(this.terminatorLayer);
        this.terminatorLayer = null;
      }
      return;
    }
    if (!this.terminatorLayer) {
      this.terminatorLayer = L.polygon(computeNightPolygon(), {
        pane: 'terminatorPane',
        stroke: false,
        fillColor: '#020617',
        fillOpacity: 0.38,
        interactive: false
      });
    }
    if (!this.map.hasLayer(this.terminatorLayer)) this.terminatorLayer.addTo(this.map);
    this.terminatorLayer.setLatLngs(computeNightPolygon());
    if (!this.terminatorTimer) {
      var self = this;
      this.terminatorTimer = setInterval(function () {
        if (!self.map || !self.terminatorLayer) return;
        self.terminatorLayer.setLatLngs(computeNightPolygon());
      }, 60000);
    }
  };

  /* 速报标记（X）。data: {id,lat,lng,color,title,time,onClick} */
  Controller.prototype.setReports = function (list) {
    this.state.reports = (list || []).filter(function (r) {
      return isFinite(r.lat) && isFinite(r.lng);
    });
    this.reportLayer.clearLayers();
    var self = this;
    this.state.reports.forEach(function (r) { self._addReportMarker(r); });
  };

  Controller.prototype._addReportMarker = function (r) {
    var marker = L.marker(this._toLatLng(r.lat, r.lng), {
      icon: reportIcon(r.color || '#3b82f6'),
      keyboard: false
    });
    if (r.title) marker.bindTooltip(r.title, { direction: 'top', opacity: 1, className: 'seismic-map-tooltip' });
    if (typeof r.onClick === 'function') marker.on('click', r.onClick);
    marker.addTo(this.reportLayer);
  };

  Controller.prototype.focusReport = function (id) {
    var found = null;
    this.state.reports.forEach(function (r) { if (String(r.id) === String(id)) found = r; });
    if (found) this.map.flyTo(this._toLatLng(found.lat, found.lng), Math.max(this.map.getZoom(), 8), { duration: 0.5 });
  };

  /* 预警事件（圆圈 + P/S 波）。data: {lat,lng,title,originMs,depth,pSpeed,sSpeed,earthRadius,color,waves} */
  Controller.prototype.showWarning = function (data) {
    this.clearWarning();
    this.state.warning = data;
    this._renderWarning();
  };

  Controller.prototype._renderWarning = function () {
    var w = this.state.warning;
    if (!w || !isFinite(w.lat) || !isFinite(w.lng)) return;
    var latlng = this._toLatLng(w.lat, w.lng);
    this.warningMarker = L.marker(latlng, { icon: warningIcon(w.color || '#f59e0b'), keyboard: false, zIndexOffset: 500 });
    if (w.title) this.warningMarker.bindTooltip(w.title, { direction: 'top', opacity: 1, className: 'seismic-map-tooltip', permanent: false });
    this.warningMarker.addTo(this.map);
    if (w.waves !== false && isFinite(w.originMs)) {
      this.waveAnimator = new WaveAnimator(this.map, latlng, w);
    }
  };

  Controller.prototype.clearWarning = function () {
    this.state.warning = null;
    if (this.waveAnimator) { this.waveAnimator.destroy(); this.waveAnimator = null; }
    if (this.warningMarker) {
      if (this.map.hasLayer(this.warningMarker)) this.map.removeLayer(this.warningMarker);
      this.warningMarker = null;
    }
  };

  /* 无动画的震中标记（详情页使用） */
  Controller.prototype.showEpicenter = function (data) {
    this.clearWarning();
    this.state.warning = {
      lat: data.lat, lng: data.lng, title: data.title,
      color: data.color || '#ef4444', waves: false
    };
    this._renderWarning();
  };

  Controller.prototype.showUser = function (lat, lng, opts) {
    this.state.user = {
      lat: lat,
      lng: lng,
      onClick: (opts && typeof opts.onClick === 'function') ? opts.onClick : null
    };
    this._renderUser();
  };

  Controller.prototype._renderUser = function () {
    if (this.userMarker) {
      if (this.map.hasLayer(this.userMarker)) this.map.removeLayer(this.userMarker);
      this.userMarker = null;
    }
    var u = this.state.user;
    if (!u || !isFinite(u.lat) || !isFinite(u.lng)) return;
    this.userMarker = L.marker(this._toLatLng(u.lat, u.lng), { icon: userIcon(), keyboard: false, zIndexOffset: 300 });
    if (typeof u.onClick === 'function') {
      this.userMarker.on('click', function () { u.onClick(); });
    }
    this.userMarker.addTo(this.map);
  };

  Controller.prototype.panTo = function (lat, lng, zoom) {
    if (!isFinite(lat) || !isFinite(lng)) return;
    this.map.flyTo(this._toLatLng(lat, lng), zoom || Math.max(this.map.getZoom(), 8), { duration: 0.4 });
  };

  // 适配当前所有标记（震中/所在地/速报）
  Controller.prototype.fitMarkers = function (opts) {
    var pts = [];
    if (this.state.warning && isFinite(this.state.warning.lat)) {
      pts.push(this._toLatLng(this.state.warning.lat, this.state.warning.lng));
    }
    if (this.state.user && isFinite(this.state.user.lat)) {
      pts.push(this._toLatLng(this.state.user.lat, this.state.user.lng));
    }
    this.state.reports.forEach(function (r) { pts.push(this._toLatLng(r.lat, r.lng)); }, this);
    if (pts.length === 0) return;
    if (pts.length === 1) {
      this.map.setView(pts[0], (opts && opts.singleZoom) || 8);
      return;
    }
    var bounds = L.latLngBounds(pts);
    this.map.flyToBounds(bounds, {
      paddingTopLeft: [50, 50],
      paddingBottomRight: [50, 50],
      maxZoom: (opts && opts.maxZoom) || 10,
      duration: 0.5
    });
  };

  Controller.prototype.invalidate = function () {
    if (this.map) this.map.invalidateSize();
  };

  Controller.prototype.applySettings = function (settings) {
    var oldProvider = this.settings.mapProvider || 'osm';
    this.settings = settings || this.settings;
    var newProvider = this.settings.mapProvider || 'osm';
    var oldCrs = (PROVIDERS[oldProvider] || PROVIDERS.osm).crs;
    var newCrs = (PROVIDERS[newProvider] || PROVIDERS.osm).crs;
    if (oldCrs !== newCrs) {
      // CRS 无法就地切换：销毁后以新投影重建，并恢复标记/波形/染色
      this._teardownMap();
      this._build();
    } else {
      this.map.options.maxZoom = (PROVIDERS[newProvider] || PROVIDERS.osm).maxZoom;
      // 同一投影但坐标纠偏方式变化（如 OSM → 高德）时，染色层坐标需重建
      if (oldProvider !== newProvider) {
        if (this.cityLayer && this.map) {
          this.map.removeLayer(this.cityLayer);
        }
        this.cityLayer = null;
        if (this.state.cityIntensity) this.showCityIntensity(this.state.cityIntensity);
        // 台风与晨昏线同样依赖坐标纠偏方式，重建后再绘制
        if (this.typhoonLayer) this.typhoonLayer.clearLayers();
        if (this.typhoonMarkerLayer) this.typhoonMarkerLayer.clearLayers();
        if (this.state.typhoons && this.state.typhoons.length) this.showTyphoons(this.state.typhoons);
        if (this.weatherLayer) this.weatherLayer.clearLayers();
        if (this.state.weather && this.state.weather.length) this.showWeather(this.state.weather, this.state.weatherOpts);
        if (this.state.terminator) {
          if (this.terminatorLayer) {
            this.map.removeLayer(this.terminatorLayer);
            this.terminatorLayer = null;
          }
          this.setTerminator(true);
        }
      }
      this._loadTiles(this._providerKey());
    }
  };

  Controller.prototype._teardownMap = function () {
    if (this.waveAnimator) { this.waveAnimator.destroy(); this.waveAnimator = null; }
    if (this.terminatorTimer) { clearInterval(this.terminatorTimer); this.terminatorTimer = null; }
    this.warningMarker = null;
    this.userMarker = null;
    this.cityLayer = null;
    this.typhoonLayer = null;
    this.typhoonMarkerLayer = null;
    this.weatherLayer = null;
    this.terminatorLayer = null;
    this._clearNotice();
    if (this.map) {
      this.map.remove();
      this.map = null;
    }
    this.tileLayer = null;
    this.reportLayer = null;
  };

  Controller.prototype.destroy = function () {
    this._teardownMap();
    this.state = {
      reports: [], warning: null, user: null, cityIntensity: null,
      typhoons: [], typhoonDetail: false, terminator: false
    };
  };

  /* ---------------- 导出 ---------------- */

  /* 按事件给大陆市级行政区染色；JMA/CWA 或非 CN 区域不染色 */
  function applyCityIntensity(controller, event, region) {
    if (!controller) return;
    var geo = global.CHINA_CITIES_GEOJSON;
    var api = global.electronAPI;
    if (!geo || !event || !api || typeof api.computeCityIntensities !== 'function') {
      controller.clearCityIntensity();
      return;
    }
    var r = region || event._intRegion || '';
    if (r !== 'cn') {
      controller.clearCityIntensity();
      return;
    }
    var m = parseFloat(event.Magnitude != null ? event.Magnitude
      : (event.Magunitude != null ? event.Magunitude : event.magnitude));
    var d = parseFloat(event.Depth != null ? event.Depth : event.depth);
    if (!isFinite(d) || d < 0) d = 10;
    var lat = parseFloat(event.Latitude != null ? event.Latitude : event.latitude);
    var lon = parseFloat(event.Longitude != null ? event.Longitude : event.longitude);
    if (!isFinite(m) || !isFinite(lat) || !isFinite(lon)) {
      controller.clearCityIntensity();
      return;
    }
    var cities = [];
    for (var i = 0; i < geo.features.length; i += 1) {
      var f = geo.features[i];
      var p = f.properties || {};
      var distance = cityDistanceKm(f, lat, lon);
      if (distance === null) continue;
      cities.push({ adcode: String(p.adcode || ''), distance: distance });
    }
    var values = null;
    try {
      values = api.computeCityIntensities({ magnitude: m, depth: d, lat: lat, lon: lon, cities: cities });
    } catch (error) {
      values = null;
    }
    if (values && typeof values === 'object') controller.showCityIntensity(values);
    else controller.clearCityIntensity();
  }

  global.SeismicMap = {
    VERSION: '1.0.0',
    PROVIDERS: PROVIDERS,
    create: function (container, settings) {
      return new Controller(container, settings);
    },
    wgs84ToGcj02: wgs84ToGcj02,
    wgs84ToBd09: wgs84ToBd09,
    isInMainlandChina: isInMainlandChina,
    parseSourceTime: parseSourceTime,
    getEventOriginMs: getEventOriginMs,
    waveSurfaceRadiusKm: waveSurfaceRadiusKm,
    computeNightPolygon: computeNightPolygon,
    intensityColor: intensityColor,
    applyCityIntensity: applyCityIntensity,
    typhoonCategory: typhoonCategory,
    typhoonColor: typhoonColor,
    TYPHOON_COLORS: TYPHOON_COLORS,
    clearI18nCache: function () { tkeyCache = {}; },
    icons: {
      report: reportIcon,
      warning: warningIcon,
      epicenter: epicenterIcon,
      user: userIcon
    }
  };
})(window);
