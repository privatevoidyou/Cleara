import assert from 'node:assert/strict';
import {
  collectAgentDrives,
  driveOfPath,
  filterAgentItemsByDrive,
  fromPersistedChatMessages,
  MAX_PERSISTED_CHAT_MESSAGES,
  mergeProposalsIntoScan,
  normalizeAgentDriveFilter,
  pruneEmptyItemsFromScan,
  removeChatMessage,
  removeChatTurnForRetry,
  resolveAutoAgentDriveFilter,
  shouldAutoCollapseAiPanel,
  syncAgentProposalsInScan,
  toPersistedChatMessages,
  WELCOME_CHAT,
} from '../src/lib/aiSession.ts';
import { providerSupportsImages, resolveActiveProvider } from '../src/lib/provider.ts';
import {
  getLang,
  normalizeLanguagePref,
  resolveLanguage,
  riskLabel,
  setActiveLanguagePref,
  tx,
} from '../src/lib/i18n.ts';
import {
  locBoostReportSummary,
  locCatName,
  locDeepAppName,
  locDeepGroupName,
  locDeepItemName,
  locDiagnoseEstimate,
  locItemNameForConfirm,
  locPortScope,
  locScanItemName,
  locStartupHint,
} from '../src/lib/localizeData.ts';
import { computeUnifiedSummary, filterQuickItemsForUnified } from '../src/lib/cleanHub.ts';
import {
  extractWhitelistTargets,
  isHighRiskPath,
  isPathCoveredByWhitelist,
} from '../src/lib/risk.ts';
import type { AgentInfo, ChatEntry, DeepCleanResult, Proposal, ScanResult } from '../src/types.ts';

function run(name: string, fn: () => void) {
  fn();
  console.log(`ok - ${name}`);
}

run('isHighRiskPath detects virtual disks, chat DBs, AI memory, and model caches', () => {
  assert.equal(isHighRiskPath('D:\\VMs\\wsl\\ext4.vhdx'), true);
  assert.equal(isHighRiskPath('C:\\Users\\demo\\Documents\\WeChat Files\\wxid_1\\Msg\\MicroMsg.db'), true);
  assert.equal(isHighRiskPath('C:\\Users\\demo\\.claude\\projects\\foo'), true);
  assert.equal(isHighRiskPath('C:\\Users\\demo\\.codex\\sessions\\2026'), true);
  assert.equal(isHighRiskPath('C:\\Users\\demo\\.cache\\huggingface\\hub'), true);
  assert.equal(isHighRiskPath('C:\\Users\\demo\\.ollama\\models\\blobs'), true);
  assert.equal(isHighRiskPath('C:\\Users\\demo\\AppData\\Roaming\\Apple Computer\\MobileSync\\Backup\\0001'), true);
  assert.equal(isHighRiskPath('C:\\Users\\demo\\Documents\\Hisuite\\backup\\P60'), true);
  assert.equal(isHighRiskPath('C:\\Users\\demo\\AppData\\Local\\Temp\\foo.tmp'), false);
  assert.equal(isHighRiskPath('C:\\Users\\demo\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Cache'), false);
});

run('extractWhitelistTargets cleans paths and rejects placeholders', () => {
  assert.deepEqual(
    extractWhitelistTargets('D:/Tools/Cache///'),
    ['D:\\Tools\\Cache'],
  );
  assert.deepEqual(
    extractWhitelistTargets('C:\\Users\\a\\Desktop\\old.lnk → D:\\Gone\\app.exe'),
    ['C:\\Users\\a\\Desktop\\old.lnk'],
  );
  assert.deepEqual(
    extractWhitelistTargets('多路径占位', ['D:\\A\\Cache\\', 'd:/a/cache', 'E:\\B\\Temp']),
    ['D:\\A\\Cache', 'E:\\B\\Temp'],
  );
  assert.deepEqual(extractWhitelistTargets('系统回收站（全部磁盘）'), []);
  assert.deepEqual(extractWhitelistTargets('—'), []);
});

run('isPathCoveredByWhitelist enforces path component boundary', () => {
  const wl = ['D:\\Work\\App', 'C:\\Users\\demo\\Logs\\'];
  assert.equal(isPathCoveredByWhitelist('D:\\Work\\App', wl), true);
  assert.equal(isPathCoveredByWhitelist('d:/work/app/cache/1.tmp', wl), true);
  assert.equal(isPathCoveredByWhitelist('D:\\Work\\App2\\cache', wl), false);
  assert.equal(isPathCoveredByWhitelist('C:\\Users\\demo\\Logs\\today.log', wl), true);
});

run('shouldAutoCollapseAiPanel only auto-collapses on unset preference when disconnected', () => {
  assert.equal(shouldAutoCollapseAiPanel(null, false), true);
  assert.equal(shouldAutoCollapseAiPanel(null, true), false);
  assert.equal(shouldAutoCollapseAiPanel(false, false), false);
  assert.equal(shouldAutoCollapseAiPanel(true, true), false);
});

run('chat persistence strips welcome/streaming/base64 and caps at 40 messages', () => {
  const raw: ChatEntry[] = [WELCOME_CHAT];
  for (let i = 0; i < 48; i += 1) {
    raw.push({
      id: `m_${i}`,
      role: i % 2 === 0 ? 'me' : 'ai',
      content: `消息 ${i}`,
      images: i === 47 ? ['data:image/png;base64,AAA', 'data:image/png;base64,BBB'] : undefined,
    });
  }
  raw.push({ id: 'stream_1', role: 'ai', content: '半截', streaming: true });

  const persisted = toPersistedChatMessages(raw);
  assert.equal(persisted.length, MAX_PERSISTED_CHAT_MESSAGES);
  assert.equal(persisted[0].id, 'm_8');
  assert.equal(persisted[persisted.length - 1].id, 'm_47');
  assert.equal(persisted[persisted.length - 1].imageCount, 2);
  assert.equal('images' in persisted[persisted.length - 1], false);

  const restored = fromPersistedChatMessages(persisted);
  assert.equal(restored[0].id, 'welcome');
  assert.equal(restored.length, MAX_PERSISTED_CHAT_MESSAGES + 1);
  assert.equal(restored[restored.length - 1].imageCount, 2);
  assert.equal(restored[restored.length - 1].noForwardImages, true);

  // Per-message deletion protects welcome/streaming and keeps remaining order
  const sampleChat: ChatEntry[] = [
    WELCOME_CHAT,
    { id: 'u1', role: 'me', content: 'Q1' },
    { id: 'a1', role: 'ai', content: 'Err1', error: true },
    { id: 'u2', role: 'me', content: 'Q2' },
    { id: 'a2', role: 'ai', content: 'Ok2' },
    { id: 'a3', role: 'ai', content: '...', streaming: true },
  ];
  assert.equal(removeChatMessage(sampleChat, 'welcome').length, sampleChat.length);
  assert.equal(removeChatMessage(sampleChat, 'a3').length, sampleChat.length);
  const afterDelErr = removeChatMessage(sampleChat, 'a1');
  assert.deepEqual(
    afterDelErr.map((m) => m.id),
    ['welcome', 'u1', 'u2', 'a2', 'a3'],
  );

  // Retry cleanup removes failed AI bubble + paired preceding user prompt only
  const afterRetry = removeChatTurnForRetry(sampleChat, 'a1');
  assert.deepEqual(
    afterRetry.map((m) => m.id),
    ['welcome', 'u2', 'a2', 'a3'],
  );
  // Deleting the last remaining non-welcome message leaves WELCOME_CHAT intact
  const onlyWelcome = removeChatMessage([WELCOME_CHAT, { id: 'u1', role: 'me', content: 'hi' }], 'u1');
  assert.deepEqual(onlyWelcome.map((m) => m.id), ['welcome']);
});

run('mergeProposalsIntoScan updates same-path proposal IDs and leaves items unchecked', () => {
  const baseScan: ScanResult = {
    categories: [
      {
        id: 'sys',
        name: '系统垃圾',
        icon: 'sys',
        group: 1,
        items: [
          {
            id: 'sys_temp',
            cat: 'sys',
            name: '临时文件',
            tot: '100 MB',
            mb: 100,
            files: 10,
            risk: 'safe',
            path: 'C:\\Temp',
            acc: '今天',
            lock: '无',
            why: '临时缓存',
            defaultOn: true,
            pending: false,
          },
        ],
      },
    ],
    totalMb: 100,
    defaultMb: 100,
    elapsedMs: 10,
    scannedPaths: 1,
    truncated: false,
  };
  const p1: Proposal = {
    id: 'agent_1',
    name: '测试缓存',
    path: 'D:\\App\\Cache',
    tot: '250 MB',
    mb: 250,
    files: 20,
    risk: 'suggest',
    why: 'AI 推荐',
  };
  const first = mergeProposalsIntoScan(baseScan, { sys_temp: true }, [p1]);
  assert.equal(first.addedCount, 1);
  assert.equal(first.scan.totalMb, 100);
  assert.equal(first.checked.agent_1, undefined);

  const p2: Proposal = { ...p1, id: 'agent_2', mb: 300, tot: '300 MB' };
  const second = mergeProposalsIntoScan(first.scan, { ...first.checked, agent_1: true }, [p2]);
  assert.equal(second.addedCount, 0);
  assert.equal(second.checked.agent_1, undefined);
  assert.equal(second.checked.agent_2, undefined);
  const agentItems = second.scan.categories.find((c) => c.id === 'agent')?.items ?? [];
  assert.equal(agentItems.length, 1);
  assert.equal(agentItems[0].id, 'agent_2');

  // New batch from another drive is prepended to the top & drive helpers isolate it cleanly
  const pF: Proposal = {
    id: 'agent_f1',
    name: '编译缓存',
    path: 'F:\\computer_cleaner\\src-tauri\\target',
    tot: '3.25 GB',
    mb: 3328,
    files: 1862,
    risk: 'safe',
    why: 'AI 推荐',
  };
  const third = mergeProposalsIntoScan(second.scan, second.checked, [pF]);
  const mergedItems = third.scan.categories.find((c) => c.id === 'agent')?.items ?? [];
  assert.equal(mergedItems.length, 2);
  assert.equal(mergedItems[0].id, 'agent_f1');
  assert.equal(mergedItems[1].id, 'agent_2');
  assert.equal(driveOfPath(pF.path), 'F:');
  assert.equal(normalizeAgentDriveFilter('f\\'), 'F:');
  assert.equal(normalizeAgentDriveFilter('all'), 'ALL');
  assert.equal(filterAgentItemsByDrive(mergedItems, 'F:').length, 1);
  assert.equal(filterAgentItemsByDrive(mergedItems, 'F:')[0].id, 'agent_f1');
  assert.deepEqual(
    collectAgentDrives(mergedItems).map((d) => d.drive),
    ['D:', 'F:'],
  );
  assert.equal(resolveAutoAgentDriveFilter(['F:'], [pF], 'ALL'), 'F:');
  assert.equal(resolveAutoAgentDriveFilter([], [pF], 'C:'), 'F:');
  assert.equal(resolveAutoAgentDriveFilter(['C:', 'F:'], [pF], 'C:'), 'ALL');
});

run('syncAgentProposalsInScan removes cleaned overlaps, updates shrunk items, and clears stale checks', () => {
  const base = mergeProposalsIntoScan(
    {
      categories: [
        {
          id: 'sys',
          name: '系统垃圾',
          icon: 'sys',
          group: 1,
          items: [
            {
              id: 'sys_temp',
              cat: 'sys',
              name: '临时文件',
              tot: '50 MB',
              mb: 50,
              files: 5,
              risk: 'safe',
              path: 'C:\\Temp',
              acc: '今天',
              lock: '无',
              why: '临时',
              defaultOn: true,
              pending: false,
            },
          ],
        },
      ],
      totalMb: 50,
      defaultMb: 50,
      elapsedMs: 10,
      scannedPaths: 1,
      truncated: false,
    },
    { sys_temp: true },
    [
      {
        id: 'agent_logs',
        name: '腾讯软件运行日志',
        path: 'C:\\Users\\demo\\AppData\\Roaming\\Tencent\\Logs',
        tot: '345.3 MB',
        mb: 345.3,
        files: 7,
        risk: 'safe',
        why: 'AI 推荐',
      },
      {
        id: 'agent_vsix',
        name: 'VS Code 旧插件安装包',
        path: 'C:\\Users\\demo\\AppData\\Roaming\\Code\\CachedExtensionVSIXs',
        tot: '462.4 MB',
        mb: 462.4,
        files: 4,
        risk: 'safe',
        why: 'AI 推荐',
      },
    ],
  );
  const checkedBefore = { ...base.checked, agent_logs: true, agent_vsix: true };
  // Space Clean emptied agent_logs completely and shrunk agent_vsix down to 1 file (80 MB)
  const synced = syncAgentProposalsInScan(base.scan, checkedBefore, [
    {
      id: 'agent_vsix',
      name: 'VS Code 旧插件安装包',
      path: 'C:\\Users\\demo\\AppData\\Roaming\\Code\\CachedExtensionVSIXs',
      tot: '80.0 MB',
      mb: 80.0,
      files: 1,
      risk: 'safe',
      why: 'AI 推荐',
    },
  ]);
  assert.equal(synced.removedCount, 1);
  assert.equal(synced.updatedCount, 1);
  assert.equal(synced.checked.agent_logs, undefined);
  assert.equal(synced.checked.agent_vsix, true);
  assert.equal(synced.checked.sys_temp, true);
  const rem = synced.scan?.categories.find((c) => c.id === 'agent')?.items ?? [];
  assert.equal(rem.length, 1);
  assert.equal(rem[0].files, 1);
  assert.equal(rem[0].mb, 80.0);

  // Empty-plan pruning removes already-cleaned agent item and removes empty agent category
  const pruned = pruneEmptyItemsFromScan(synced.scan, synced.checked, ['agent_vsix']);
  assert.equal(pruned.removedCount, 1);
  assert.equal(pruned.checked.agent_vsix, undefined);
  assert.equal(pruned.scan?.categories.find((c) => c.id === 'agent'), undefined);
});

run('resolveActiveProvider follows local CLI priority and custom key check', () => {
  const mkAgent = (id: string, found: boolean): AgentInfo => ({
    id,
    name: id,
    kind: 'cli',
    found,
    detail: '',
    endpoint: '',
    models: [],
  });
  const none = resolveActiveProvider({ mode: 'auto', baseUrl: '' }, [mkAgent('codex', false)]);
  assert.equal(none.connected, false);
  assert.equal(none.id, 'none');

  const codex = resolveActiveProvider({ mode: 'auto', baseUrl: '' }, [
    mkAgent('claude', true),
    mkAgent('codex', true),
  ]);
  assert.equal(codex.id, 'codex');
  assert.equal(codex.connected, true);
  assert.equal(providerSupportsImages(codex), true);
  assert.equal(providerSupportsImages(none), false);

  for (const cliId of ['antigravity', 'claude', 'opencode', 'workbuddy'] as const) {
    const cliProv = resolveActiveProvider({ mode: cliId, baseUrl: '' }, [mkAgent(cliId, true)]);
    assert.equal(cliProv.connected, true);
    assert.equal(providerSupportsImages(cliProv), true, `${cliId} should support screenshots`);
  }
  const offline = resolveActiveProvider({ mode: 'offline', baseUrl: '' }, [mkAgent('antigravity', true)]);
  assert.equal(providerSupportsImages(offline), false);

  const customNoKey = resolveActiveProvider(
    { mode: 'custom', baseUrl: 'https://api.deepseek.com/v1', apiKey: '', hasApiKey: false },
    [],
  );
  assert.equal(customNoKey.connected, false);
  assert.equal(customNoKey.label, 'DeepSeek');

  const customWithSavedKey = resolveActiveProvider(
    { mode: 'custom', baseUrl: 'https://api.deepseek.com/v1', apiKey: '', hasApiKey: true },
    [],
  );
  assert.equal(customWithSavedKey.connected, true);
});

run('i18n preference normalization, reactive switch, and backend data localization', () => {
  assert.equal(normalizeLanguagePref('EN'), 'en-US');
  assert.equal(normalizeLanguagePref('en_US'), 'en-US');
  assert.equal(normalizeLanguagePref('zh'), 'zh-CN');
  assert.equal(normalizeLanguagePref('zh-Hans'), 'zh-CN');
  assert.equal(normalizeLanguagePref('unknown'), 'auto');
  assert.equal(resolveLanguage('en-US'), 'en-US');
  assert.equal(resolveLanguage('zh-CN'), 'zh-CN');

  const prev = getLang();
  try {
    setActiveLanguagePref('en-US');
    assert.equal(getLang(), 'en-US');
    assert.equal(tx('你好', 'Hello'), 'Hello');
    assert.equal(riskLabel('safe'), 'Safe');
    assert.equal(riskLabel('caution'), 'Caution');
    assert.equal(locCatName('agent', 'AI 推荐', true), 'AI Picks');
    assert.equal(locDeepGroupName('social', '社交与办公', true), 'Chat & Office');
    assert.ok(
      locStartupHint(
        {
          id: 's1',
          name: 'DeadApp',
          command: 'C:\\Missing\\dead.exe',
          location: 'HKCU',
          scope: 'user',
          enabled: true,
          protected: false,
          category: 'other',
          targetExists: false,
        },
        true,
      ).includes('no longer exists'),
    );
    assert.ok(
      locBoostReportSummary(
        {
          closedGroups: 0,
          closedProcs: 0,
          retainedGroups: 0,
          trimmedProcs: 4,
          trimmedBytes: 64 * 1024 * 1024,
          realAvailGain: 0,
          summary: '已整理 4 个进程',
        },
        (b) => `${Math.round(b / 1048576)} MB`,
        true,
      ).includes('Trimmed 4 idle procs'),
    );
    assert.equal(
      locScanItemName({ id: 'app_steam', name: 'Steam 未完成下载缓存' }, true),
      'Steam Incomplete Download Cache',
    );
    assert.equal(
      locDeepItemName({ id: 'deep_wechat_cache_c', name: '微信运行缓存、更新包与日志', appName: '微信', kind: 'cache' }, true),
      'WeChat Runtime Cache, Updaters & Logs',
    );
    assert.equal(locDeepAppName('手机整机备份', true), 'Phone Backup');
    assert.equal(locPortScope('仅本机', true), 'Local only');
    assert.equal(locPortScope('指定地址', true), 'Specific IP');
    assert.equal(locDiagnoseEstimate('当前占 12.0 GB（视负载与内存而定）', true), 'Using 12.0 GB');
    assert.equal(
      locItemNameForConfirm({ id: 'deep_mobile_backups_c', cat: 'deep_mobile_backup', name: '手机备份' }, true),
      'iPhone / Huawei / Xiaomi PC Phone Backups',
    );

    setActiveLanguagePref('zh-CN');
    assert.equal(getLang(), 'zh-CN');
    assert.equal(tx('你好', 'Hello'), '你好');
    assert.equal(riskLabel('safe'), '放心删');
  } finally {
    setActiveLanguagePref(prev);
  }
});

run('cleanHub deduplicates Quick & Deep results and computes unified totals accurately', () => {
  const scan: ScanResult = {
    totalMb: 1800,
    totalFiles: 50,
    categories: [
      {
        id: 'sys',
        name: '系统缓存',
        totalMb: 200,
        items: [
          {
            id: 'sys_temp',
            cat: 'sys',
            name: '系统临时文件',
            path: 'C:\\Users\\demo\\AppData\\Local\\Temp',
            files: 20,
            mb: 200,
            tot: '200 MB',
            risk: 'safe',
            reason: 'safe',
            defaultOn: true,
          },
        ],
      },
      {
        id: 'app',
        name: '应用缓存',
        totalMb: 600,
        items: [
          {
            id: 'app_wechat_cache',
            cat: 'app',
            name: '微信缓存',
            path: 'D:\\WeChat Files\\wxid_1\\FileStorage\\Cache',
            files: 10,
            mb: 400,
            tot: '400 MB',
            risk: 'safe',
            reason: 'safe',
            defaultOn: true,
          },
          {
            id: 'app_custom_note',
            cat: 'app',
            name: '小众笔记缓存',
            path: 'C:\\Users\\demo\\AppData\\Local\\MyNotes\\Cache',
            files: 5,
            mb: 200,
            tot: '200 MB',
            risk: 'suggest',
            reason: 'suggest',
            defaultOn: false,
          },
        ],
      },
      {
        id: 'big',
        name: '大文件',
        totalMb: 1000,
        items: [
          {
            id: 'big_iso',
            cat: 'big',
            name: 'Win11.iso',
            path: 'D:\\Downloads\\Win11.iso',
            files: 1,
            mb: 1000,
            tot: '1000 MB',
            risk: 'caution',
            reason: 'big',
            defaultOn: false,
          },
        ],
      },
    ],
  };

  const deepScan: DeepCleanResult = {
    totalMb: 2400,
    safeMb: 1400,
    cautionMb: 1000,
    totalFiles: 35,
    elapsedMs: 1200,
    scannedDrives: ['C:', 'D:'],
    items: [
      {
        id: 'deep_wechat_cache_d',
        group: 'social',
        appName: '微信',
        name: '微信运行缓存、更新包与日志',
        drive: 'D:',
        path: 'D:\\WeChat Files\\wxid_1\\FileStorage\\Cache',
        roots: ['D:\\WeChat Files\\wxid_1\\FileStorage\\Cache'],
        mb: 400,
        files: 10,
        tot: '400 MB',
        risk: 'safe',
        kind: 'cache',
        defaultOn: true,
        readOnly: false,
        reason: 'safe',
        impact: 'none',
      },
      {
        id: 'deep_wechat_media_d',
        group: 'social',
        appName: '微信',
        name: '微信聊天图片与视频',
        drive: 'D:',
        path: 'D:\\WeChat Files\\wxid_1\\FileStorage\\Video',
        roots: ['D:\\WeChat Files\\wxid_1\\FileStorage\\Video'],
        mb: 1000,
        files: 20,
        tot: '1000 MB',
        risk: 'caution',
        kind: 'chat_media',
        defaultOn: false,
        readOnly: false,
        reason: 'chat',
        impact: 'media',
        ageBuckets: {
          allBytes: 1000 * 1_048_576,
          allFiles: 20,
          d90Bytes: 600 * 1_048_576,
          d90Files: 12,
          d180Bytes: 400 * 1_048_576,
          d180Files: 8,
          d365Bytes: 100 * 1_048_576,
          d365Files: 2,
        },
      },
      {
        id: 'deep_wechat_db_d',
        group: 'social',
        appName: '微信',
        name: '微信聊天记录数据库',
        drive: 'D:',
        path: 'D:\\WeChat Files\\wxid_1\\Msg',
        roots: ['D:\\WeChat Files\\wxid_1\\Msg'],
        mb: 500,
        files: 5,
        tot: '500 MB',
        risk: 'ban',
        kind: 'chat_db',
        defaultOn: false,
        readOnly: true,
        reason: 'db',
        impact: 'db',
      },
      {
        id: 'deep_big_iso',
        group: 'big_files',
        appName: '大文件',
        name: 'Win11.iso',
        drive: 'D:',
        path: 'D:\\Downloads\\Win11.iso',
        roots: ['D:\\Downloads\\Win11.iso'],
        mb: 1000,
        files: 1,
        tot: '1000 MB',
        risk: 'caution',
        kind: 'big_file',
        defaultOn: false,
        readOnly: false,
        reason: 'big',
        impact: 'file',
      },
    ],
  };

  // Phase 1 only (before Deep Scan arrives): all Quick items stay visible
  const phase1Quick = filterQuickItemsForUnified(
    scan.categories.flatMap((c) => c.items),
    null,
  );
  assert.deepEqual(
    phase1Quick.map((i) => i.id),
    ['sys_temp', 'app_wechat_cache', 'app_custom_note', 'big_iso'],
  );

  // Phase 2 arrived: Quick `big_iso` & overlapping `app_wechat_cache` are deduplicated;
  // unique `sys_temp` and `app_custom_note` stay visible!
  const phase2Quick = filterQuickItemsForUnified(
    scan.categories.flatMap((c) => c.items),
    deepScan,
  );
  assert.deepEqual(
    phase2Quick.map((i) => i.id),
    ['sys_temp', 'app_custom_note'],
  );

  // Unified summary with readOnly chat_db still locked: must NOT count chat_db even if deepChecked has it
  const summaryLocked = computeUnifiedSummary({
    scan,
    deepScan,
    checked: { sys_temp: true, app_wechat_cache: true },
    deepChecked: { deep_wechat_cache_d: true, deep_wechat_db_d: true },
    deepUnlocked: {},
    deepAgeDays: 90,
  });
  // Total cleanable = sys_temp(200) + app_custom_note(200) + deep_wechat_cache(400) + deep_wechat_media_d90(600) + deep_big_iso(1000) = 2400 (chat_db locked)
  assert.equal(summaryLocked.totalCleanableMb, 2400);
  // Selected = sys_temp(200) + deep_wechat_cache_d(400) = 600 (app_wechat_cache deduplicated, chat_db locked)
  assert.equal(summaryLocked.selectedMb, 600);
  assert.equal(summaryLocked.selectedCount, 2);

  // Select chat_media with 90-day cutoff (600 MB) + unlock chat_db (500 MB) => 600 + 600 + 500 = 1700 MB
  const summaryUnlocked = computeUnifiedSummary({
    scan,
    deepScan,
    checked: { sys_temp: true },
    deepChecked: { deep_wechat_cache_d: true, deep_wechat_media_d: true, deep_wechat_db_d: true },
    deepUnlocked: { deep_wechat_db_d: true },
    deepAgeDays: 90,
  });
  assert.equal(summaryUnlocked.selectedMb, 1700);
  assert.equal(summaryUnlocked.selectedCount, 4);
  assert.equal(summaryUnlocked.totalCleanableMb, 2900);
});

console.log('All core frontend tests passed.');
