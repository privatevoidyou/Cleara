(function () {
  const cfg = window.CLEARA_CONFIG || {};
  const repo = cfg.githubRepo || 'privatevoidyou/Cleara';
  const fallbackVer = cfg.fallbackVersion || '0.7.0';
  const r2Base = (cfg.r2BaseUrl || '').replace(/\/+$/, '');
  const isHttpOrigin = /^https?:$/i.test(window.location.protocol);
  const useSameOrigin = cfg.preferSameOrigin !== false && isHttpOrigin && !r2Base;
  const ghBase = `https://github.com/${repo}`;
  const ghReleases = `${ghBase}/releases`;

  const $ = (id) => document.getElementById(id);

  function fmtMB(bytes) {
    if (!bytes || bytes <= 0) return '';
    return `${(bytes / 1048576).toFixed(1)} MB`;
  }

  let currentSha = '';

  function applyVersion(info, sourceMode) {
    const tag = info.tag || `v${fallbackVer}`;
    const portableFile = info.portable?.file || `Cleara-${tag}-windows-x64-portable.exe`;
    const ghPortableUrl = `${ghReleases}/download/${tag}/${portableFile}`;

    if ($('nav-ver')) $('nav-ver').textContent = tag;
    if ($('dl-title')) $('dl-title').textContent = `下载 Cleara ${tag} 绿色便携版（Windows 10/11 64 位）`;
    if ($('portable-ver-pill')) $('portable-ver-pill').textContent = `${tag} · x64`;
    if ($('link-gh-portable')) $('link-gh-portable').href = ghPortableUrl;

    if (sourceMode === 'r2' && r2Base) {
      $('btn-portable').href = `${r2Base}/releases/latest/Cleara-windows-x64-portable.exe`;
      $('link-sha').href = `${r2Base}/releases/latest/SHA256SUMS.txt`;
      $('dl-source-hint').textContent = 'Cloudflare R2 国内高速镜像直下 · 免安装双击即用 · 内置双源自动更新';
      $('dl-mirror-badge').textContent = '国内极速直连';
    } else if (sourceMode === 'same-origin') {
      $('btn-portable').href = './releases/latest/Cleara-windows-x64-portable.exe';
      $('link-sha').href = './releases/latest/SHA256SUMS.txt';
      $('dl-source-hint').textContent = 'Cloudflare 全球边缘节点同域直下 · 免安装双击即用 · 内置双源自动更新';
      $('dl-mirror-badge').textContent = '同域极速直下';
    } else {
      $('btn-portable').href = ghPortableUrl;
      $('link-sha').href = `${ghReleases}/download/${tag}/SHA256SUMS.txt`;
      $('dl-source-hint').textContent = '通过 GitHub Releases 官方免费直下 · 开源云端自动构建';
      $('dl-mirror-badge').textContent = 'GitHub Releases';
    }

    const sizeTxt = fmtMB(info.portable?.bytes);
    if ($('portable-meta')) {
      $('portable-meta').textContent = sizeTxt
        ? `${sizeTxt} · 单文件免安装双击即开 · 零 UAC 弹窗 · 支持软件内一键原地热更新`
        : '单文件免安装双击即开 · 零 UAC 弹窗 · 支持软件内一键原地热更新';
    }

    const sha = (info.portable?.sha256 || '').trim().toLowerCase();
    const shaBar = $('sha-bar');
    const shaCode = $('sha-code');
    if (shaBar && shaCode) {
      if (/^[0-9a-f]{64}$/.test(sha)) {
        currentSha = sha;
        shaCode.textContent = sha;
        shaBar.hidden = false;
      } else {
        currentSha = '';
        shaBar.hidden = true;
      }
    }
  }

  if ($('nav-github')) $('nav-github').href = ghBase;
  if ($('link-releases')) $('link-releases').href = ghReleases;

  // SmartScreen 提示折叠切换
  const tipBtn = $('btn-toggle-smartscreen');
  const tipBox = $('smartscreen-tip');
  if (tipBtn && tipBox) {
    tipBtn.addEventListener('click', () => {
      tipBox.hidden = !tipBox.hidden;
    });
  }

  // 一键复制 SHA-256 校验码
  const copyBtn = $('btn-copy-sha');
  if (copyBtn) {
    copyBtn.addEventListener('click', () => {
      if (!currentSha || !navigator.clipboard) return;
      navigator.clipboard
        .writeText(currentSha)
        .then(() => {
          const prev = copyBtn.textContent;
          copyBtn.textContent = '已复制 ✓';
          setTimeout(() => {
            copyBtn.textContent = prev;
          }, 1800);
        })
        .catch(() => {});
    });
  }

  // 渲染开源与作者卡片
  const creator = cfg.creator || {};
  if (creator.badge && $('creator-badge')) $('creator-badge').textContent = creator.badge;
  if (creator.name && $('creator-name')) $('creator-name').textContent = creator.name;
  if (creator.tagline && $('creator-tagline')) $('creator-tagline').textContent = creator.tagline;
  const grid = $('social-grid');
  if (grid && Array.isArray(creator.socials)) {
    grid.innerHTML = '';
    creator.socials
      .filter((s) => s && typeof s.url === 'string' && s.url.trim().length > 0)
      .forEach((s) => {
        const a = document.createElement('a');
        a.className = 'social-item';
        a.href = s.url.trim();
        a.target = '_blank';
        a.rel = 'noreferrer';
        const top = document.createElement('div');
        top.className = 'social-top';
        const b = document.createElement('b');
        b.textContent = s.label || '';
        const em = document.createElement('em');
        em.textContent = s.tag || '';
        top.append(b, em);
        const desc = document.createElement('span');
        desc.textContent = s.desc || '';
        a.append(top, desc);
        grid.appendChild(a);
      });
  }

  const initialMode = r2Base ? 'r2' : useSameOrigin ? 'same-origin' : 'github';
  applyVersion({ tag: `v${fallbackVer}`, version: fallbackVer }, initialMode);

  function fetchGithubFallback() {
    return fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json' },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((rel) => {
        if (!rel || !rel.tag_name) return;
        const assets = Array.isArray(rel.assets) ? rel.assets : [];
        const p = assets.find((a) => /portable\.exe$/i.test(a.name));
        applyVersion(
          {
            tag: rel.tag_name,
            version: rel.tag_name.replace(/^v/i, ''),
            portable: p ? { file: p.name, bytes: p.size } : undefined,
          },
          'github',
        );
      })
      .catch(() => {});
  }

  if (r2Base) {
    fetch(`${r2Base}/releases/latest/latest.json`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('r2 missing'))))
      .then((data) => {
        if (data && data.tag) applyVersion(data, 'r2');
      })
      .catch(() => fetchGithubFallback());
  } else if (useSameOrigin) {
    fetch('./releases/latest/latest.json', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('same-origin missing'))))
      .then((data) => {
        if (data && data.tag) applyVersion(data, 'same-origin');
      })
      .catch(() => fetchGithubFallback());
  } else {
    fetchGithubFallback();
  }
})();
