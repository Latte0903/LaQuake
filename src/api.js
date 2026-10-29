const axios = require('axios');

class SeismicAPI {
  constructor() {
    this.baseURL = 'https://api.wolfx.jp';
    this.typhoonBaseURL = 'https://taifengshuo.com';
    this.timeout = 30000;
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
}

module.exports = { SeismicAPI };
