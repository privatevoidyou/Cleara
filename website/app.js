(function () {
  const cfg = window.CLEARA_CONFIG || {};
  const repo = cfg.githubRepo || 'privatevoidyou/Cleara';
  const cnbRepo = (cfg.cnbRepo || '').replace(/^\/+|\/+$/g, '');
  const fallbackVer = cfg.fallbackVersion || '0.7.2';
  const r2Base = (cfg.r2BaseUrl || '').replace(/\/+$/, '');
  const isHttpOrigin = /^https?:$/i.test(window.location.protocol);
  const useSameOrigin = cfg.preferSameOrigin !== false && isHttpOrigin && !r2Base;
  const preferCnb = cfg.preferCnbDownload === true && Boolean(cnbRepo);
  const ghBase = `https://github.com/${repo}`;
  const ghReleases = `${ghBase}/releases`;
  const ghIssues = `${ghBase}/issues`;
  const cnbBase = cnbRepo ? `https://cnb.cool/${cnbRepo}` : '';

  const $ = (id) => document.getElementById(id);

  function fmtMB(bytes) {
    if (!bytes || bytes <= 0) return '';
    return `${(bytes / 1048576).toFixed(1)} MB`;
  }

  let currentSha = '';

  function setHref(id, url) {
    const el = $(id);
    if (el) el.href = url;
  }

  function applyVersion(info, sourceMode) {
    const tag = info.tag || `v${fallbackVer}`;
    const portableFile = info.portable?.file || `Cleara-${tag}-windows-x64-portable.exe`;
    const ghPortableUrl = `${ghReleases}/download/${tag}/${portableFile}`;
    const cfPortableUrl = './releases/latest/Cleara-windows-x64-portable.exe';
    const cnbUrlFromManifest =
      typeof info.portable?.cnbUrl === 'string' && /^https:\/\/cnb\.cool\//i.test(info.portable.cnbUrl)
        ? info.portable.cnbUrl.trim()
        : '';
    const cnbPortableUrl =
      cnbUrlFromManifest || (cnbBase ? `${cnbBase}/-/releases/download/${tag}/${portableFile}` : '');

    let downloadUrl = ghPortableUrl;
    let shaUrl = `${ghReleases}/download/${tag}/SHA256SUMS.txt`;

    if (sourceMode === 'r2' && r2Base) {
      downloadUrl = `${r2Base}/releases/latest/Cleara-windows-x64-portable.exe`;
      shaUrl = `${r2Base}/releases/latest/SHA256SUMS.txt`;
    } else if (sourceMode === 'same-origin') {
      downloadUrl = cfPortableUrl;
      shaUrl = './releases/latest/SHA256SUMS.txt';
    }

    if ((Boolean(cnbUrlFromManifest) || preferCnb) && cnbPortableUrl) {
      downloadUrl = cnbPortableUrl;
    }

    setHref('btn-portable', downloadUrl);
    setHref('btn-portable-bottom', downloadUrl);
    setHref('nav-download', downloadUrl);
    setHref('link-sha', shaUrl);
    setHref('link-gh-portable', ghPortableUrl);
    setHref('link-modal-gh', ghPortableUrl);
    setHref('link-cf-portable', cfPortableUrl);
    const cfBackupEl = $('link-cf-portable');
    if (cfBackupEl) {
      cfBackupEl.hidden = downloadUrl === cfPortableUrl;
    }

    if ($('portable-ver-pill')) $('portable-ver-pill').textContent = tag;

    const sizeTxt = fmtMB(info.portable?.bytes);
    if ($('portable-meta')) {
      $('portable-meta').textContent = sizeTxt
        ? `${sizeTxt} · Windows 10/11 单文件免安装 · 零广告`
        : 'Windows 10/11 单文件免安装 · 零广告';
    }
    if (sizeTxt && $('metric-size')) {
      $('metric-size').textContent = sizeTxt;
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

  setHref('nav-github', ghBase);
  setHref('btn-github', ghBase);
  setHref('link-gh-bottom', ghBase);
  setHref('link-releases', ghReleases);
  setHref('link-issues', ghIssues);

  // Sticky nav border
  const nav = $('nav');
  if (nav) {
    const syncNav = () => nav.classList.toggle('is-scrolled', window.scrollY > 8);
    syncNav();
    window.addEventListener('scroll', syncNav, { passive: true });
  }

  // Subtle pointer tilt on 16:10 Stage
  const stageFrame = $('stage-frame');
  if (stageFrame && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    stageFrame.addEventListener('pointermove', (e) => {
      const r = stageFrame.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      const nx = ((e.clientX - r.left) / r.width) * 2 - 1;
      const ny = ((e.clientY - r.top) / r.height) * 2 - 1;
      stageFrame.style.setProperty('--rx', `${(-ny * 1.3).toFixed(2)}deg`);
      stageFrame.style.setProperty('--ry', `${(nx * 1.3).toFixed(2)}deg`);
    });
    stageFrame.addEventListener('pointerleave', () => {
      stageFrame.style.setProperty('--rx', '0deg');
      stageFrame.style.setProperty('--ry', '0deg');
    });
  }

  // Stage Tabs
  const stageStatus = $('stage-status');
  const winPill = $('win-pill');
  const statusCopy = {
    agent: '收到 3 条 AI 清理建议（默认未勾选）· 点击核对',
    deep: '深度清理就绪 · 跨 3 块磁盘发现 8.22 GB',
    booster: '内存加速就绪 · 不关闭正在使用的软件',
  };
  const navTabs = Array.from(document.querySelectorAll('[data-stage-tab]'));
  const panels = Array.from(document.querySelectorAll('[data-stage-panel]'));

  navTabs.forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-stage-tab');
      navTabs.forEach((b) => b.classList.toggle('is-active', b === btn));
      panels.forEach((p) =>
        p.classList.toggle('is-active', p.getAttribute('data-stage-panel') === target),
      );
      if (stageStatus && target && statusCopy[target]) {
        stageStatus.textContent = statusCopy[target];
      }
      if (winPill) winPill.classList.remove('is-busy');
    });
  });

  // Live Interactive AI Injection Demo inside Stage
  const injectBtn = $('btn-demo-inject');
  const aiList = $('ai-injected-list');
  const aiBadge = $('nav-ai-badge');
  const aiToolChip = $('ai-tool-chip');
  const aiToolText = $('ai-tool-text');
  const aiInjectPill = $('ai-inject-pill');
  const aiInjectPillTxt = $('ai-inject-pill-txt');
  const extraRow = aiList ? aiList.querySelector('[data-ai-row="3"]') : null;
  let injectBusy = false;
  let injectedExtra = false;

  if (injectBtn && aiList && extraRow) {
    aiList.querySelectorAll('.s-row.is-injected').forEach((row) => {
      row.style.cursor = 'pointer';
      row.addEventListener('click', () => {
        const cb = row.querySelector('.s-cb');
        if (cb) cb.classList.toggle('checked');
      });
    });

    injectBtn.addEventListener('click', () => {
      if (injectBusy) return;
      if (injectedExtra) {
        injectedExtra = false;
        extraRow.hidden = true;
        extraRow.classList.remove('just-injected');
        if (aiBadge) aiBadge.textContent = '3';
        if (aiToolText) aiToolText.textContent = '已读取全盘只读快照';
        if (aiInjectPillTxt) aiInjectPillTxt.textContent = '已注入左侧「AI 推荐」';
        if (stageStatus) stageStatus.textContent = statusCopy.agent;
        injectBtn.classList.remove('is-done');
        injectBtn.textContent = '模拟 AI 注入建议';
        return;
      }

      injectBusy = true;
      injectBtn.disabled = true;
      injectBtn.textContent = 'AI 正在诊断…';
      if (winPill) winPill.classList.add('is-busy');
      if (aiToolChip) aiToolChip.classList.add('busy');
      if (aiToolText) aiToolText.textContent = '正在扫描隐藏更新缓存…';
      if (stageStatus) stageStatus.textContent = 'AI 正在只读分析目录占用…';

      setTimeout(() => {
        if (aiInjectPill) aiInjectPill.classList.add('pulse');
        if (aiInjectPillTxt) aiInjectPillTxt.textContent = '← 正在注入新建议 (+860 MB)';
      }, 520);

      setTimeout(() => {
        extraRow.hidden = false;
        extraRow.classList.add('just-injected');
        if (aiBadge) {
          aiBadge.textContent = '4';
          aiBadge.classList.add('pop');
          setTimeout(() => aiBadge.classList.remove('pop'), 360);
        }
        if (winPill) winPill.classList.remove('is-busy');
        if (aiToolChip) aiToolChip.classList.remove('busy');
        if (aiToolText) aiToolText.textContent = '已发现 1 项可安全清理缓存';
        if (aiInjectPill) aiInjectPill.classList.remove('pulse');
        if (aiInjectPillTxt) aiInjectPillTxt.textContent = '已注入 4 条建议至左侧';
        if (stageStatus) stageStatus.textContent = '已注入 1 条新 AI 建议（+860 MB，待你核对）';
        injectBtn.disabled = false;
        injectBtn.classList.add('is-done');
        injectBtn.textContent = '已注入 +1 · 重演';
        injectBusy = false;
        injectedExtra = true;
      }, 1050);
    });
  }

  // Stage Memory Booster Demo
  const demoBtn = $('btn-demo-boost');
  const demoMeter = $('demo-meter');
  const demoFill = $('demo-meter-fill');
  const demoPct = $('demo-meter-pct');
  const demoLabel = $('demo-meter-label');
  const demoBadge = $('stage-ram-badge');
  const sideRam = $('stage-side-ram');
  const dockRamPct = $('dock-ram-pct');
  const dockRamBar = $('dock-ram-bar');
  const boosterList = $('booster-demo-list');
  let demoBusy = false;
  let demoCleaned = false;

  function setStageRam(pct) {
    if (demoFill) demoFill.style.width = `${pct}%`;
    if (demoPct) demoPct.textContent = `${pct}%`;
    if (demoBadge) demoBadge.textContent = `当前已用 ${pct}%`;
    if (sideRam) sideRam.textContent = `${pct}%`;
    if (dockRamPct) dockRamPct.textContent = `${pct}%`;
    if (dockRamBar) dockRamBar.style.width = `${pct}%`;
  }

  if (demoBtn && demoMeter && demoLabel) {
    demoBtn.addEventListener('click', () => {
      if (demoBusy) return;
      if (demoCleaned) {
        demoCleaned = false;
        setStageRam(78);
        demoLabel.textContent = '实时内存占用';
        demoMeter.classList.remove('is-done');
        demoBtn.classList.remove('is-done');
        demoBtn.textContent = '一键整理内存';
        if ($('demo-row-3')) $('demo-row-3').textContent = '492 MB';
        if ($('demo-row-tag')) $('demo-row-tag').textContent = '可瘦身';
        if (stageStatus) stageStatus.textContent = statusCopy.booster;
        return;
      }

      demoBusy = true;
      demoBtn.disabled = true;
      demoBtn.textContent = '检测闲置进程…';
      demoLabel.textContent = '正在扫描后台空闲缓存页…';
      demoMeter.classList.add('is-sweeping');
      if (boosterList) boosterList.classList.add('is-scanning');
      if (winPill) winPill.classList.add('is-busy');

      setTimeout(() => {
        demoBtn.textContent = '安全回收内存…';
        setStageRam(60);
      }, 480);

      setTimeout(() => {
        demoMeter.classList.remove('is-sweeping');
        demoMeter.classList.add('is-done');
        if (boosterList) boosterList.classList.remove('is-scanning');
        if (winPill) winPill.classList.remove('is-busy');
        setStageRam(54);
        demoLabel.textContent = '整理完成 · 已回收 2.1 GB（零软件被关闭）';
        if ($('demo-row-3')) $('demo-row-3').textContent = '118 MB';
        if ($('demo-row-tag')) $('demo-row-tag').textContent = '已整理';
        if (stageStatus) stageStatus.textContent = '整理完成 · 内存 78% → 54%';
        demoBtn.disabled = false;
        demoBtn.classList.add('is-done');
        demoBtn.textContent = '已完成 · 重演';
        demoBusy = false;
        demoCleaned = true;
      }, 1200);
    });
  }

  // Bento 1: AI Injection Pipeline Stepper Animation
  const bentoInjectBtn = $('btn-bento-inject');
  const flowNodes = Array.from(document.querySelectorAll('#inject-flow .flow-node'));
  const flowDestTxt = $('flow-dest-txt');
  let flowBusy = false;

  function runFlowDemo() {
    if (flowBusy || flowNodes.length < 3) return;
    flowBusy = true;
    flowNodes.forEach((n) => n.classList.remove('is-lit'));
    flowNodes[0].classList.add('is-lit');
    setTimeout(() => flowNodes[1].classList.add('is-lit'), 340);
    setTimeout(() => {
      flowNodes[2].classList.add('is-lit');
      if (flowDestTxt) flowDestTxt.textContent = '已注入 2 条建议 (+3.2 GB) · 等待你确认';
      flowBusy = false;
    }, 760);
  }

  if (bentoInjectBtn) {
    bentoInjectBtn.addEventListener('click', runFlowDemo);
    setTimeout(runFlowDemo, 900);
  }

  // Bento 3: Interactive Mini Tray Ring
  const mtWidget = $('mini-tray-widget');
  const mtArc = $('mt-arc');
  const mtBtn = $('btn-mt-boost');
  const mtVal = $('mt-center-val');
  const mtSub = $('mt-center-sub');
  const CIRC = 289.0;
  let mtCleaned = false;
  let mtBusy = false;

  function setRing(pct) {
    if (mtArc) mtArc.style.strokeDashoffset = `${(CIRC * (1 - pct / 100)).toFixed(1)}`;
    if (mtVal) mtVal.textContent = `${pct}%`;
  }

  if (mtBtn && mtWidget) {
    setRing(82);
    mtBtn.addEventListener('click', () => {
      if (mtBusy) return;
      if (mtCleaned) {
        mtCleaned = false;
        mtWidget.classList.remove('is-done');
        setRing(82);
        if (mtSub) mtSub.textContent = '内存占用';
        mtBtn.textContent = '整理内存';
        return;
      }
      mtBusy = true;
      mtBtn.textContent = '整理中…';
      setRing(64);
      setTimeout(() => {
        mtWidget.classList.add('is-done');
        setRing(56);
        if (mtSub) mtSub.textContent = '已回收 1.8 GB';
        mtBtn.textContent = '重新演示';
        mtBusy = false;
        mtCleaned = true;
      }, 880);
    });
  }

  // Verify Modal
  const modal = $('verify-modal');
  const openModal = () => {
    if (!modal) return;
    modal.hidden = false;
    document.body.style.overflow = 'hidden';
  };
  const closeModal = () => {
    if (!modal) return;
    modal.hidden = true;
    document.body.style.overflow = '';
  };

  if ($('btn-open-verify')) $('btn-open-verify').addEventListener('click', openModal);
  if ($('btn-footer-verify')) $('btn-footer-verify').addEventListener('click', openModal);
  if ($('btn-close-verify')) $('btn-close-verify').addEventListener('click', closeModal);
  if (modal) {
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeModal();
    });
  }
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modal && !modal.hidden) closeModal();
  });

  const copyBtn = $('btn-copy-sha');
  if (copyBtn) {
    copyBtn.addEventListener('click', () => {
      if (!currentSha || !navigator.clipboard) return;
      navigator.clipboard
        .writeText(currentSha)
        .then(() => {
          copyBtn.textContent = '已复制';
          setTimeout(() => {
            copyBtn.textContent = '复制';
          }, 1600);
        })
        .catch(() => {});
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
