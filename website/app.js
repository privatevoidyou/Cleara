(function () {
  const cfg = window.CLEARA_CONFIG || {};
  const repo = cfg.githubRepo || 'privatevoidyou/Cleara';
  const fallbackVer = cfg.fallbackVersion || '0.7.9';
  const r2Base = (cfg.r2BaseUrl || '').replace(/\/+$/, '');
  const isHttpOrigin = /^https?:$/i.test(window.location.protocol);
  const useSameOrigin = cfg.preferSameOrigin !== false && isHttpOrigin && !r2Base;
  const ghBase = `https://github.com/${repo}`;
  const ghReleases = `${ghBase}/releases`;
  const ghIssues = `${ghBase}/issues`;

  const $ = (id) => document.getElementById(id);

  // ==================== Bilingual i18n ====================
  const I18N_STORAGE_KEY = 'cleara.webLang';
  const EN_COPY = {
    nav_preview: 'AI Demo',
    nav_craft: 'Features',
    nav_sponsor: 'Sponsor',
    nav_open: 'Open Source',
    nav_download: 'Download',
    hero_kicker: 'Read-Only AI Advisor · Uses Your Local Models · Free & Open Source',
    hero_title: 'Understand first. Clean with confidence.',
    hero_lead:
      'Auto-connects to the AI already on your PC, diagnoses disk bloat, and queues plain-English cleanup picks — never deletes a single file behind your back.',
    hero_dl: 'Download Cleara',
    hero_verify: 'SHA-256 & SmartScreen',
    side_clean: 'Disk Cleanup',
    side_ai: 'AI Picks',
    side_deep: 'Deep Clean',
    side_opt: 'System Tools',
    side_boost: 'Memory Booster',
    dock_c: 'Local Disk (C:)',
    dock_c_free: '74.8 GB free',
    dock_ram: 'Memory',
    p1_title: 'AI Recommended Queue',
    p1_pill: 'Injected by AI · Unchecked by default',
    tag_ai: 'AI Pick',
    tag_just: 'Just Added',
    risk_safe: 'Safe',
    risk_suggest: 'Suggest',
    risk_keep: 'Keep',
    p1_r1_t: 'Legacy Build Artifacts',
    p1_r1_d: 'Plain English: Old compiler temp output — rebuilt automatically on next build',
    p1_r2_t: 'Old Downloaded Installers',
    p1_r2_d: 'Plain English: .exe setups in Downloads older than 6 months after install',
    p1_r3_t: 'Video Editor Render Proxy Cache',
    p1_r3_d: 'Plain English: Clears preview cache only — source footage & drafts untouched',
    p1_r4_t: 'Idle Browser Update Backup',
    p1_r4_d: 'Plain English: Leftover old browser version — bookmarks & passwords untouched',
    p1_lock_t: 'Windows Core & Account Credentials',
    p1_lock_d: 'Hard-locked in the Rust engine — can never enter the delete queue',
    p1_lock_sz: 'Hard Locked',
    p1_lock_tag: 'Untouchable',
    p2_badge: '4-Tier Folding · No Admin',
    p2_total: '3 Drives · 8.22 GB',
    p2_all: 'All Drives',
    p2_3d: '3 drives',
    p2_c: 'Drive C:',
    p2_c_free: '74 GB free',
    p2_d: 'Drive D:',
    p2_d_free: '118 GB free',
    p2_r1_t: 'Safe & Recommended Caches',
    p2_r1_d: 'User temp · Browser caches · GPU shader caches',
    p2_r1_tag: 'Safe Clean',
    p2_r2_t: 'Chat Photos, Videos & Received Files',
    p2_r2_d: 'Filter by age: 90 / 180 / 365+ days',
    p2_r2_tag: 'Optional',
    p2_r3_t: 'Chat Databases, AI Memory & Game Assets',
    p2_r3_d: 'Never auto-checked · Red warning explains impact before unlocking',
    p2_r3_sz: 'Unchecked',
    p2_r3_tag: 'Caution',
    p3_r1_t: 'Browser Workspace',
    p3_r1_d: 'Grouped web processes · Active',
    p3_r1_tag: 'Kept',
    p3_r2_t: 'Messaging Client',
    p3_r2_d: 'Auto-skips active window & voice calls',
    p3_r2_tag: 'Tray',
    p3_r3_t: 'Idle Background Service',
    p3_r3_d: 'Safely trims idle working set',
    ai_name: 'AI Advisor',
    ai_role: 'Read-Only',
    ai_local: 'Local',
    ai_model: 'Auto Local Model',
    ai_eff: 'Max',
    ai_q: 'My C: drive is almost full — what is safe to delete?',
    ai_verdict: 'Sorted by safety tier and pushed to your queue:',
    ai_rec1: 'Build & browser caches',
    ai_rec2: 'Installers older than 6 months',
    ai_rec3: 'OS files & high-impact data (protected)',
    ai_foot: 'Zero auto-deletes · You review every item',
    b1_k: 'CORE FEATURE · AI QUEUE INJECTION',
    b1_t: 'Not sure if a folder is safe? Ask AI — picks flow right into your queue.',
    b1_d: 'Read-only AI explains unfamiliar folders in plain language and queues safe targets for your final review.',
    b1_btn: 'Replay Flow',
    b1_s1_t: 'Ask or Paste Path',
    b1_s1_d: 'Mystery folder / Screenshot / App name',
    b1_s2_t: 'Read-Only Diagnosis',
    b1_s2_d: 'Classifies Safe / Suggest / Keep',
    b1_s3_t: 'Queued in "AI Picks"',
    b2_k: 'ZERO-CONFIG AI',
    b2_t: 'Reuse the AI already on your machine.',
    b2_d: 'No subscription, no paid token markup — auto-detects local tools, gateways & cloud APIs.',
    b2_cn: 'Doubao / Qwen',
    b2_oai: 'OpenAI-Compatible API',
    b3_k: 'SYSTEM TRAY',
    b3_t: 'A calm, non-intrusive tray RAM booster.',
    b3_d: 'Matches Task Manager private working set stats and trims idle RAM without closing your apps.',
    b4_k: 'SAFETY REDLINE',
    b4_t: 'Hard-locked OS guardrails. Full control stays yours.',
    b4_d: 'Runs as standard user by default, hard-blocking C:\\Windows and credentials. High-impact personal data is never pre-selected.',
    sp1: 'Single Portable EXE',
    sp2_v: 'Read-Only AI',
    sp2: 'Never auto-deletes',
    sp3_v: 'No Admin',
    sp3: 'Standard user default',
    sp4: 'Fully open source',
    sp_k: 'FREE & OPEN SOURCE FOREVER',
    sp_t: 'Reclaimed dozens of gigabytes? Buy the developer a coffee.',
    sp_d: 'Cleara will never have ads, popups, paywalls, or bundled software. A GitHub Star or a cup of coffee helps fund code signing, localization, and ongoing polish.',
    sp_wc: 'WeChat Pay',
    sp_wc_s: 'Scan with WeChat',
    sp_ali: 'Alipay',
    sp_ali_s: 'Scan with Alipay',
    close_t: 'Safe Windows cleanup should be this clear.',
    close_dl: 'Download Cleara Now',
    close_gh: 'View Source on GitHub',
    ft_gh: 'GitHub Mirror',
    ft_rel: 'All Releases',
    ft_iss: 'Feedback & Issues',
    ft_ver: 'SHA-256 & Notes',
    m_title: 'SHA-256 Verification & First-Run Guide',
    m_sha_lbl: 'Official Portable EXE SHA-256',
    m_ss_lbl: 'If Windows SmartScreen shows a blue prompt',
    m_ss_p:
      'Cleara is an indie open-source tool without a commercial EV code-signing certificate yet. Fresh releases may trigger Windows SmartScreen "Windows protected your PC".',
    m_ss_1: 'Click "More info" → "Run anyway" to launch. Cleara does not request Administrator privileges on startup.',
    m_ss_2: 'Run Get-FileHash Cleara-*.exe -Algorithm SHA256 in PowerShell to verify against the hash above, or build from source.',
    m_dl_sha: 'Download SHA256SUMS.txt',
    m_dl_cf: 'Cloudflare Mirror',
    m_dl_gh: 'GitHub Releases Backup',
  };

  // Snapshot original Chinese strings from HTML before any switch
  const ZH_COPY = {};
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    if (key && !(key in ZH_COPY)) {
      ZH_COPY[key] = el.textContent;
    }
  });

  function detectInitialLang() {
    try {
      const saved = localStorage.getItem(I18N_STORAGE_KEY);
      if (saved === 'en' || saved === 'zh') return saved;
    } catch {
      /* ignore storage errors */
    }
    const navLang = (navigator.language || 'zh-CN').toLowerCase();
    return navLang.startsWith('zh') ? 'zh' : 'en';
  }

  let lang = detectInitialLang();
  const tx = (zh, en) => (lang === 'en' ? en : zh);

  function fmtMB(bytes) {
    if (!bytes || bytes <= 0) return '';
    return `${(bytes / 1048576).toFixed(1)} MB`;
  }

  let currentSha = '';
  let lastSizeTxt = '';
  let activeStageTab = 'agent';

  function setHref(id, url) {
    const el = $(id);
    if (el) el.href = url;
  }

  function renderPortableMeta() {
    const el = $('portable-meta');
    if (!el) return;
    if (lastSizeTxt) {
      el.textContent = tx(
        `${lastSizeTxt} · Windows 10/11 单文件免安装 · 零广告`,
        `${lastSizeTxt} · Windows 10/11 Single Portable EXE · Zero Ads`,
      );
    } else {
      el.textContent = tx(
        '约 12 MB · Windows 10/11 单文件免安装 · 零广告',
        '~12 MB · Windows 10/11 Single Portable EXE · Zero Ads',
      );
    }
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

    let downloadUrl = ghPortableUrl;
    let shaUrl = `${ghReleases}/download/${tag}/SHA256SUMS.txt`;

    if (sourceMode === 'r2' && r2Base) {
      downloadUrl = `${r2Base}/releases/latest/Cleara-windows-x64-portable.exe`;
      shaUrl = `${r2Base}/releases/latest/SHA256SUMS.txt`;
    } else if (sourceMode === 'same-origin') {
      downloadUrl = cfPortableUrl;
      shaUrl = './releases/latest/SHA256SUMS.txt';
    }

    if (cnbUrlFromManifest) {
      downloadUrl = cnbUrlFromManifest;
    }

    const ghBackupUrl = sourceMode === 'github' ? ghPortableUrl : `${ghReleases}/latest`;

    setHref('btn-portable', downloadUrl);
    setHref('btn-portable-bottom', downloadUrl);
    setHref('nav-download', downloadUrl);
    setHref('link-sha', shaUrl);
    setHref('link-gh-portable', ghBackupUrl);
    setHref('link-modal-gh', ghBackupUrl);
    setHref('link-cf-portable', cfPortableUrl);
    const cfBackupEl = $('link-cf-portable');
    if (cfBackupEl) {
      cfBackupEl.hidden = sourceMode !== 'same-origin' || downloadUrl === cfPortableUrl;
    }

    if ($('portable-ver-pill')) $('portable-ver-pill').textContent = tag;

    lastSizeTxt = fmtMB(info.portable?.bytes);
    renderPortableMeta();
    if (lastSizeTxt && $('metric-size')) {
      $('metric-size').textContent = lastSizeTxt;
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
  function getStatusCopy(tab) {
    if (tab === 'agent') {
      return tx(
        '收到 3 条 AI 清理建议（默认未勾选）· 点击核对',
        '3 AI picks queued (unchecked by default) · Review now',
      );
    }
    if (tab === 'deep') {
      return tx(
        '深度清理就绪 · 跨 3 块磁盘发现 8.22 GB',
        'Deep Clean ready · 8.22 GB found across 3 drives',
      );
    }
    return tx(
      '内存加速就绪 · 不关闭正在使用的软件',
      'Memory Booster ready · Never closes active apps',
    );
  }

  const navTabs = Array.from(document.querySelectorAll('[data-stage-tab]'));
  const panels = Array.from(document.querySelectorAll('[data-stage-panel]'));

  navTabs.forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-stage-tab') || 'agent';
      activeStageTab = target;
      navTabs.forEach((b) => b.classList.toggle('is-active', b === btn));
      panels.forEach((p) =>
        p.classList.toggle('is-active', p.getAttribute('data-stage-panel') === target),
      );
      if (stageStatus) {
        stageStatus.textContent = getStatusCopy(target);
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

  function renderInjectState() {
    if (!injectBtn || injectBusy) return;
    if (injectedExtra) {
      if (aiToolText) aiToolText.textContent = tx('已发现 1 项可安全清理缓存', 'Found 1 safe cache item');
      if (aiInjectPillTxt) aiInjectPillTxt.textContent = tx('已注入 4 条建议至左侧', '4 items queued on left');
      injectBtn.textContent = tx('已注入 +1 · 重演', 'Added +1 · Replay');
      if (activeStageTab === 'agent' && stageStatus) {
        stageStatus.textContent = tx(
          '已注入 1 条新 AI 建议（+860 MB，待你核对）',
          'Injected 1 new AI pick (+860 MB, ready for review)',
        );
      }
    } else {
      if (aiToolText) aiToolText.textContent = tx('已读取全盘只读快照', 'Read-only drive snapshot loaded');
      if (aiInjectPillTxt) aiInjectPillTxt.textContent = tx('已注入左侧「AI 推荐」', 'Queued in "AI Picks"');
      injectBtn.textContent = tx('模拟 AI 注入建议', 'Simulate AI Pick');
      if (activeStageTab === 'agent' && stageStatus) {
        stageStatus.textContent = getStatusCopy('agent');
      }
    }
  }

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
        injectBtn.classList.remove('is-done');
        renderInjectState();
        return;
      }

      injectBusy = true;
      injectBtn.disabled = true;
      injectBtn.textContent = tx('AI 正在诊断…', 'AI analyzing…');
      if (winPill) winPill.classList.add('is-busy');
      if (aiToolChip) aiToolChip.classList.add('busy');
      if (aiToolText) aiToolText.textContent = tx('正在扫描隐藏更新缓存…', 'Inspecting leftover update cache…');
      if (stageStatus) stageStatus.textContent = tx('AI 正在只读分析目录占用…', 'AI inspecting folders read-only…');

      setTimeout(() => {
        if (aiInjectPill) aiInjectPill.classList.add('pulse');
        if (aiInjectPillTxt) aiInjectPillTxt.textContent = tx('← 正在注入新建议 (+860 MB)', '← Queueing new pick (+860 MB)');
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
        if (aiInjectPill) aiInjectPill.classList.remove('pulse');
        injectBtn.disabled = false;
        injectBtn.classList.add('is-done');
        injectBusy = false;
        injectedExtra = true;
        renderInjectState();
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
  let currentDemoRam = 78;

  function setStageRam(pct) {
    currentDemoRam = pct;
    if (demoFill) demoFill.style.width = `${pct}%`;
    if (demoPct) demoPct.textContent = `${pct}%`;
    if (demoBadge) demoBadge.textContent = tx(`当前已用 ${pct}%`, `${pct}% used`);
    if (sideRam) sideRam.textContent = `${pct}%`;
    if (dockRamPct) dockRamPct.textContent = `${pct}%`;
    if (dockRamBar) dockRamBar.style.width = `${pct}%`;
  }

  function renderBoosterState() {
    if (!demoBtn || !demoLabel || demoBusy) return;
    setStageRam(currentDemoRam);
    if (demoCleaned) {
      demoLabel.textContent = tx(
        '整理完成 · 已回收 2.1 GB（零软件被关闭）',
        'Done · Reclaimed 2.1 GB (0 apps closed)',
      );
      if ($('demo-row-tag')) $('demo-row-tag').textContent = tx('已整理', 'Trimmed');
      demoBtn.textContent = tx('已完成 · 重演', 'Done · Replay');
      if (activeStageTab === 'booster' && stageStatus) {
        stageStatus.textContent = tx('整理完成 · 内存 78% → 54%', 'Trimmed · RAM 78% → 54%');
      }
    } else {
      demoLabel.textContent = tx('实时内存占用', 'Live Memory Usage');
      if ($('demo-row-tag')) $('demo-row-tag').textContent = tx('可瘦身', 'Trimmable');
      demoBtn.textContent = tx('一键整理内存', 'Trim Memory');
      if (activeStageTab === 'booster' && stageStatus) {
        stageStatus.textContent = getStatusCopy('booster');
      }
    }
  }

  if (demoBtn && demoMeter && demoLabel) {
    demoBtn.addEventListener('click', () => {
      if (demoBusy) return;
      if (demoCleaned) {
        demoCleaned = false;
        setStageRam(78);
        demoMeter.classList.remove('is-done');
        demoBtn.classList.remove('is-done');
        if ($('demo-row-3')) $('demo-row-3').textContent = '492 MB';
        renderBoosterState();
        return;
      }

      demoBusy = true;
      demoBtn.disabled = true;
      demoBtn.textContent = tx('检测闲置进程…', 'Checking idle apps…');
      demoLabel.textContent = tx('正在扫描后台空闲缓存页…', 'Scanning idle background working sets…');
      demoMeter.classList.add('is-sweeping');
      if (boosterList) boosterList.classList.add('is-scanning');
      if (winPill) winPill.classList.add('is-busy');

      setTimeout(() => {
        demoBtn.textContent = tx('安全回收内存…', 'Trimming RAM…');
        setStageRam(60);
      }, 480);

      setTimeout(() => {
        demoMeter.classList.remove('is-sweeping');
        demoMeter.classList.add('is-done');
        if (boosterList) boosterList.classList.remove('is-scanning');
        if (winPill) winPill.classList.remove('is-busy');
        setStageRam(54);
        if ($('demo-row-3')) $('demo-row-3').textContent = '118 MB';
        demoBtn.disabled = false;
        demoBtn.classList.add('is-done');
        demoBusy = false;
        demoCleaned = true;
        renderBoosterState();
      }, 1200);
    });
  }

  // Bento 1: AI Injection Pipeline Stepper Animation
  const bentoInjectBtn = $('btn-bento-inject');
  const flowNodes = Array.from(document.querySelectorAll('#inject-flow .flow-node'));
  const flowDestTxt = $('flow-dest-txt');
  let flowBusy = false;
  let flowDone = false;

  function renderFlowText() {
    if (!flowDestTxt) return;
    flowDestTxt.textContent = flowDone
      ? tx('已注入 2 条建议 (+3.2 GB) · 等待你确认', '2 picks queued (+3.2 GB) · awaiting your review')
      : tx('默认未勾选 · 由你一键清理或卸载', 'Unchecked by default · clean or uninstall in one click');
  }

  function runFlowDemo() {
    if (flowBusy || flowNodes.length < 3) return;
    flowBusy = true;
    flowDone = false;
    renderFlowText();
    flowNodes.forEach((n) => n.classList.remove('is-lit'));
    flowNodes[0].classList.add('is-lit');
    setTimeout(() => flowNodes[1].classList.add('is-lit'), 340);
    setTimeout(() => {
      flowNodes[2].classList.add('is-lit');
      flowDone = true;
      renderFlowText();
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

  function renderMiniTrayState() {
    if (!mtBtn || mtBusy) return;
    if (mtCleaned) {
      if (mtSub) mtSub.textContent = tx('已回收 1.8 GB', 'Freed 1.8 GB');
      mtBtn.textContent = tx('重新演示', 'Replay');
    } else {
      if (mtSub) mtSub.textContent = tx('内存占用', 'RAM Used');
      mtBtn.textContent = tx('整理内存', 'Trim RAM');
    }
  }

  if (mtBtn && mtWidget) {
    setRing(82);
    mtBtn.addEventListener('click', () => {
      if (mtBusy) return;
      if (mtCleaned) {
        mtCleaned = false;
        mtWidget.classList.remove('is-done');
        setRing(82);
        renderMiniTrayState();
        return;
      }
      mtBusy = true;
      mtBtn.textContent = tx('整理中…', 'Trimming…');
      setRing(64);
      setTimeout(() => {
        mtWidget.classList.add('is-done');
        setRing(56);
        mtBusy = false;
        mtCleaned = true;
        renderMiniTrayState();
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
          copyBtn.textContent = tx('已复制', 'Copied');
          setTimeout(() => {
            copyBtn.textContent = tx('复制', 'Copy');
          }, 1600);
        })
        .catch(() => {});
    });
  }

  function applyLanguage(nextLang) {
    lang = nextLang === 'en' ? 'en' : 'zh';
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
    document.title = tx(
      'Cleara — 让 AI 帮你看懂，再放心清理',
      'Cleara — Understand First, Clean Windows with Confidence',
    );
    const dict = lang === 'en' ? EN_COPY : ZH_COPY;
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const key = el.getAttribute('data-i18n');
      if (key && dict[key] !== undefined) {
        el.textContent = dict[key];
      }
    });
    const toggleBtn = $('btn-lang-toggle');
    if (toggleBtn) {
      toggleBtn.textContent = lang === 'en' ? '中文' : 'EN';
      toggleBtn.title = lang === 'en' ? '切换到简体中文' : 'Switch to English';
    }
    if (copyBtn) {
      copyBtn.textContent = tx('复制', 'Copy');
    }
    renderPortableMeta();
    renderInjectState();
    renderBoosterState();
    renderFlowText();
    renderMiniTrayState();
    if (activeStageTab === 'deep' && stageStatus) {
      stageStatus.textContent = getStatusCopy('deep');
    }
  }

  const langBtn = $('btn-lang-toggle');
  if (langBtn) {
    langBtn.addEventListener('click', () => {
      const next = lang === 'en' ? 'zh' : 'en';
      try {
        localStorage.setItem(I18N_STORAGE_KEY, next);
      } catch {
        /* ignore */
      }
      applyLanguage(next);
    });
  }

  applyLanguage(lang);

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
