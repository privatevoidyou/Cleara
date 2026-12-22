import assert from 'node:assert/strict';
import {
  fromPersistedChatMessages,
  MAX_PERSISTED_CHAT_MESSAGES,
  mergeProposalsIntoScan,
  shouldAutoCollapseAiPanel,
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
import {
  extractWhitelistTargets,
  isHighRiskPath,
  isPathCoveredByWhitelist,
} from '../src/lib/risk.ts';
import type { AgentInfo, ChatEntry, Proposal, ScanResult } from '../src/types.ts';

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

console.log('All core frontend tests passed.');
