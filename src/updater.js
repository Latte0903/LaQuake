const axios = require('axios');

const OWNER_REPO = 'Latte0903/LaQuake';
const RELEASES_API = `https://api.github.com/repos/${OWNER_REPO}/releases?per_page=50`;
const RELEASES_PAGE = `https://github.com/${OWNER_REPO}/releases`;

/* ---------------- 版本解析与比较 ---------------- */

// 兼容 V27.0.3 / v27.0.3 / Alpha-V1.3.0 / LaQuake V1.2.0 等写法
function parseVersion(value) {
  if (!value) return null;
  const match = String(value).match(/\d+(?:\.\d+)*/);
  if (!match) return null;
  return match[0].split('.').map((part) => parseInt(part, 10));
}

function compareVersions(a, b) {
  const va = Array.isArray(a) ? a : parseVersion(a);
  const vb = Array.isArray(b) ? b : parseVersion(b);
  if (!va && !vb) return 0;
  if (!va) return -1;
  if (!vb) return 1;
  const len = Math.max(va.length, vb.length);
  for (let i = 0; i < len; i += 1) {
    const x = va[i] || 0;
    const y = vb[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

/* ---------------- 更新日志解析：新增 / 修复 / 其他 ---------------- */

function cleanHeading(raw) {
  let text = String(raw || '').trim();
  text = text.replace(/^\*\*/g, '').replace(/^#+\s*/g, '');
  text = text.replace(/\*\*\s*$/g, '').replace(/#+\s*$/g, '');
  return text.trim();
}

function headingFromLine(line) {
  const text = String(line || '').trim();
  if (!text) return null;
  // ## 标题 / ### 新增 / **## 标题** / **标题**
  const atx = text.match(/^(?:\*\*)?(#{1,6})\s+(.*)$/);
  if (atx) {
    const cleaned = cleanHeading(text);
    // 一、二级标题一律作为分块边界；三级及以下仅在命中「新增/修复」时作为边界，
    // 其余（如 ### 地图说明）保留在所属分类正文中
    if (atx[1].length <= 2 || classifyHeading(cleaned) !== 'other') return cleaned;
    return null;
  }
  if (/^\*\*[^*\n]+\*\*\s*$/.test(text)) return cleanHeading(text);
  return null;
}

function classifyHeading(text) {
  const value = String(text || '').toLowerCase();
  const isAdded = /新增|新功能|新特性|功能更新|添加|增加|feature|features|added|additions?/.test(value);
  const isFixed = /修复|修正|bug ?fix|bugfix|fixed|fixes|fix|改进|优化|解决/.test(value);
  if (isAdded && isFixed) return 'mixed';
  if (isAdded) return 'added';
  if (isFixed) return 'fixed';
  return 'other';
}

function splitBlocks(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let current = { headingLine: '', headingText: '', category: null, lines: [] };

  const flush = () => {
    if (current.headingLine || current.lines.some((line) => line.trim())) {
      blocks.push(current);
    }
  };

  lines.forEach((line) => {
    const heading = headingFromLine(line);
    if (heading) {
      flush();
      current = {
        headingLine: line,
        headingText: heading,
        category: classifyHeading(heading),
        lines: []
      };
    } else {
      current.lines.push(line);
    }
  });
  flush();
  return blocks;
}

function trimContent(lines) {
  const text = (lines || []).join('\n');
  return text.replace(/^\s*\n/, '').replace(/\s+$/, '');
}

// 更新弹窗不展示下载说明与杀软误报声明等发布页辅助内容
function shouldSkipOtherHeading(text) {
  return /下载|注意事项|杀软|误报/.test(String(text || ''));
}

function splitMixedContent(lines) {
  const added = [];
  const fixed = [];
  const other = [];
  (lines || []).forEach((line) => {
    const bullet = line.match(/^\s*[-*+]\s+(.*)$/) || line.match(/^\s*\d+\.\s+(.*)$/);
    if (!bullet) {
      if (line.trim()) other.push(line);
      return;
    }
    const body = bullet[1];
    if (/修复|修正|bug ?fix|fixed|fix|解决/i.test(body)) fixed.push(line);
    else if (/新增|添加|增加|feature|added|add/i.test(body)) added.push(line);
    else other.push(line);
  });
  return {
    added: added.join('\n'),
    fixed: fixed.join('\n'),
    other: other.join('\n')
  };
}

function classifyWholeBody(text) {
  const lead = text.slice(0, 200);
  if (/修复|修正|bug ?fix|bugfix|fixed|fixes|fix|解决|改进/.test(lead)) return 'fixed';
  if (/新增|新功能|新特性|添加|增加|feature|features|added|additions?/.test(lead)) return 'added';
  return 'other';
}

/**
 * 将单个 Release 的 Markdown 正文拆成「新增 / 修复 / 其他」三部分。
 * 其他部分保留原文 Markdown（含标题、表格、图片等）。
 */
function parseReleaseBody(body) {
  const text = String(body || '').replace(/\r\n?/g, '\n');
  const blocks = splitBlocks(text);
  const hasCategorized = blocks.some(
    (block) => block.category && block.category !== 'other'
  );

  if (!hasCategorized) {
    // 即使没有可解析的分类标题，也要剔除下载说明与杀软误报声明
    const raw = blocks
      .filter((block) => !(block.headingText && shouldSkipOtherHeading(block.headingText)))
      .map((block) => [block.headingLine, trimContent(block.lines)].filter(Boolean).join('\n'))
      .join('\n\n')
      .trim();
    if (!raw) return { added: '', fixed: '', other: '' };
    const category = classifyWholeBody(raw);
    if (category === 'added') return { added: raw, fixed: '', other: '' };
    if (category === 'fixed') return { added: '', fixed: raw, other: '' };
    return { added: '', fixed: '', other: raw };
  }

  const added = [];
  const fixed = [];
  const other = [];

  blocks.forEach((block) => {
    const content = trimContent(block.lines);
    if (block.category === 'added') {
      if (content) added.push(content);
    } else if (block.category === 'fixed') {
      if (content) fixed.push(content);
    } else if (block.category === 'mixed') {
      const mixed = splitMixedContent(block.lines);
      if (mixed.added) added.push(mixed.added);
      if (mixed.fixed) fixed.push(mixed.fixed);
      if (mixed.other) other.push(mixed.other);
    } else {
      if (block.headingText && shouldSkipOtherHeading(block.headingText)) return;
      const raw = [block.headingLine, content].filter(Boolean).join('\n');
      if (raw) other.push(raw);
    }
  });

  return {
    added: added.join('\n\n'),
    fixed: fixed.join('\n\n'),
    other: other.join('\n\n')
  };
}

/* ---------------- GitHub Releases 拉取与聚合 ---------------- */

async function fetchReleases() {
  const response = await axios.get(RELEASES_API, {
    timeout: 20000,
    headers: {
      'User-Agent': 'LaQuake-UpdateChecker',
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    }
  });
  return Array.isArray(response.data) ? response.data : [];
}

function buildChangelog(releases) {
  let added = '';
  let fixed = '';
  let other = '';
  // releases 已按新到旧排序
  releases.forEach((item) => {
    const parsed = parseReleaseBody(item.release.body);
    const tag = item.release.tag_name || `V${item.version.join('.')}`;
    if (parsed.added) added += `#### ${tag}\n\n${parsed.added}\n\n`;
    if (parsed.fixed) fixed += `#### ${tag}\n\n${parsed.fixed}\n\n`;
    if (parsed.other) other += `#### ${tag}\n\n${parsed.other}\n\n`;
  });
  return {
    added: added.trim(),
    fixed: fixed.trim(),
    other: other.trim()
  };
}

/**
 * 检查 GitHub Releases 是否有高于当前版本的新版本。
 * 只聚合“当前版本之后、最新版本及以前”的所有非草稿 Release。
 */
async function checkForUpdate(currentVersion) {
  const current = parseVersion(currentVersion) || [0];
  try {
    const rawReleases = await fetchReleases();
    const candidates = rawReleases
      .filter((release) => release && !release.draft)
      .map((release) => ({
        release,
        version: parseVersion(release.tag_name) || parseVersion(release.name)
      }))
      .filter((item) => item.version && compareVersions(item.version, current) > 0)
      .sort((a, b) => compareVersions(b.version, a.version));

    // 同一版本可能同时存在 Alpha-V1.3.0 与 V1.3.0，只保留发布时间最新的一条
    const seen = new Set();
    const newer = [];
    candidates.forEach((item) => {
      const key = item.version.join('.');
      if (seen.has(key)) return;
      seen.add(key);
      newer.push(item);
    });

    if (!newer.length) {
      return {
        ok: true,
        hasUpdate: false,
        currentVersion: String(currentVersion || ''),
        latestVersion: null,
        latestTag: null,
        releases: [],
        addedMarkdown: '',
        fixedMarkdown: '',
        otherMarkdown: '',
        releaseUrl: RELEASES_PAGE,
        checkedAt: Date.now()
      };
    }

    const latest = newer[0];
    const changelog = buildChangelog(newer);
    return {
      ok: true,
      hasUpdate: true,
      currentVersion: String(currentVersion || ''),
      latestVersion: latest.version.join('.'),
      latestTag: latest.release.tag_name || `V${latest.version.join('.')}`,
      releases: newer.map((item) => ({
        tag: item.release.tag_name,
        name: item.release.name,
        version: item.version.join('.'),
        publishedAt: item.release.published_at,
        url: item.release.html_url,
        body: item.release.body || ''
      })),
      addedMarkdown: changelog.added,
      fixedMarkdown: changelog.fixed,
      otherMarkdown: changelog.other,
      releaseUrl: latest.release.html_url || RELEASES_PAGE,
      checkedAt: Date.now()
    };
  } catch (error) {
    console.error('Update check failed:', error.message);
    return {
      ok: false,
      hasUpdate: false,
      currentVersion: String(currentVersion || ''),
      error: error.message,
      releaseUrl: RELEASES_PAGE,
      checkedAt: Date.now()
    };
  }
}

module.exports = {
  checkForUpdate,
  parseVersion,
  compareVersions,
  parseReleaseBody
};
