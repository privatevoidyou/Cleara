import { useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { api } from '../../api';
import sponsorAlipayQr from '../../assets/sponsor-alipay.jpg';
import sponsorWechatQr from '../../assets/sponsor-wechat.jpg';
import { dateLocale, normalizeLanguagePref, useI18n } from '../../lib/i18n';
import { locUpdateSource } from '../../lib/localizeData';
import { useStore } from '../../state/store';
import { fmtBytes, type LanguagePref } from '../../types';
import { BrandMark, Icon } from '../Icons';
import { LiquidButton, LiquidSegmented, LiquidSwitch } from '../LiquidKit';
import { formatLastChecked, type BatchGroup, type SettingsFormBridge } from './shared';

export function HistoryTab() {
  const { t, isEn } = useI18n();
  const { journal, cleanStats, loadJournal, clearJournal, toast_ } = useStore(
    useShallow((s) => ({
      journal: s.journal,
      cleanStats: s.cleanStats,
      loadJournal: s.loadJournal,
      clearJournal: s.clearJournal,
      toast_: s.toast_,
    })),
  );

  const [jPath, setJPath] = useState('');
  const [openBatch, setOpenBatch] = useState<Record<string, boolean>>({});
  const [confirmClearLog, setConfirmClearLog] = useState(false);
  const clearLogTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    void loadJournal();
    api.journalPath().then(setJPath).catch(() => {});
    return () => {
      window.clearTimeout(clearLogTimerRef.current);
    };
  }, [loadJournal]);

  const batches = useMemo<BatchGroup[]>(() => {
    const map = new Map<string, BatchGroup>();
    for (const e of journal) {
      const mode = e.deleteMode || 'permanent';
      const cur = map.get(e.batchId) ?? {
        batchId: e.batchId,
        time: e.time,
        totalBytes: 0,
        totalFiles: 0,
        totalFailed: 0,
        elevated: e.elevated,
        deleteMode: mode,
        entries: [],
      };
      if (cur.deleteMode !== mode) {
        cur.deleteMode = 'mixed';
      }
      cur.totalBytes += e.bytes;
      cur.totalFiles += e.files;
      cur.totalFailed += e.failed;
      cur.elevated = cur.elevated || e.elevated;
      cur.time = Math.max(cur.time, e.time);
      cur.entries.push(e);
      map.set(e.batchId, cur);
    }
    return Array.from(map.values()).sort((a, b) => b.time - a.time);
  }, [journal]);

  return (
    <section className="ssec glass-sheet">
      <div className="hist-head">
        <div>
          <h4>{t('清理历史（按批次聚合）', 'Cleanup History (By Batch)')}</h4>
          <p className="desc">
            <code>{jPath || t('读取中…', 'Loading…')}</code>
          </p>
        </div>
        <div className="row-btns">
          <LiquidButton
            variant="glass"
            size="sm"
            onClick={() => api.openRecycleBin().catch(() => {})}
          >
            {t('打开回收站', 'Open Recycle Bin')}
          </LiquidButton>
          <LiquidButton
            variant="danger"
            size="sm"
            disabled={journal.length === 0}
            onClick={() => {
              if (!confirmClearLog) {
                setConfirmClearLog(true);
                window.clearTimeout(clearLogTimerRef.current);
                clearLogTimerRef.current = window.setTimeout(
                  () => setConfirmClearLog(false),
                  3500,
                );
                return;
              }
              window.clearTimeout(clearLogTimerRef.current);
              setConfirmClearLog(false);
              void clearJournal();
            }}
          >
            {confirmClearLog ? t('再次点击确认清空', 'Click again to confirm') : t('清空日志', 'Clear Log')}
          </LiquidButton>
        </div>
      </div>

      {cleanStats && cleanStats.totalBytes > 0 ? (
        <div className="stats-banner">
          <div className="stats-cell">
            <span>{t('累计已释放空间', 'Total Space Freed')}</span>
            <b>{fmtBytes(cleanStats.totalBytes)}</b>
          </div>
          <div className="stats-cell">
            <span>{t('累计处理文件', 'Files Cleaned')}</span>
            <b>{t(`${cleanStats.totalFiles.toLocaleString()} 个`, cleanStats.totalFiles.toLocaleString())}</b>
          </div>
          <div className="stats-cell">
            <span>{t('累计清理批次', 'Cleanup Runs')}</span>
            <b>{t(`${cleanStats.totalBatches.toLocaleString()} 次`, cleanStats.totalBatches.toLocaleString())}</b>
          </div>
          {cleanStats.recycleBytes > 0 && cleanStats.permanentBytes > 0 ? (
            <div className="stats-cell subtle">
              <span>{t('方式分布', 'Breakdown')}</span>
              <b>
                {t('彻底', 'Perm')} {fmtBytes(cleanStats.permanentBytes)} · {t('回收站', 'Bin')}{' '}
                {fmtBytes(cleanStats.recycleBytes)}
              </b>
            </div>
          ) : null}
        </div>
      ) : null}

      {batches.length === 0 ? (
        <span className="muted-txt">{t('暂无清理记录。', 'No cleanup history yet.')}</span>
      ) : (
        <div className="batch-list">
          {batches.map((b) => {
            const expanded = !!openBatch[b.batchId];
            return (
              <div className="batch-card" key={b.batchId}>
                <button
                  type="button"
                  className="batch-head"
                  onClick={() => setOpenBatch((p) => ({ ...p, [b.batchId]: !expanded }))}
                >
                  <div>
                    <b>{new Date(b.time * 1000).toLocaleString(dateLocale())}</b>
                    <span>
                      {t(
                        `批次 #${b.batchId} · ${b.entries.length} 条目 · ${b.totalFiles} 文件${b.totalFailed > 0 ? ` · 失败 ${b.totalFailed}` : ''}`,
                        `Batch #${b.batchId} · ${b.entries.length} items · ${b.totalFiles} files${b.totalFailed > 0 ? ` · ${b.totalFailed} failed` : ''}`,
                      )}
                    </span>
                  </div>
                  <div className="row-btns">
                    <span
                      className={`tag ${
                        b.deleteMode === 'recycle'
                          ? 'safe'
                          : b.deleteMode === 'mixed'
                            ? 'suggest'
                            : 'caution'
                      }`}
                    >
                      {b.deleteMode === 'recycle'
                        ? t('回收站', 'Recycle Bin')
                        : b.deleteMode === 'mixed'
                          ? t('混合模式', 'Mixed')
                          : t('彻底删除', 'Permanent')}
                    </span>
                    <b>{fmtBytes(b.totalBytes)}</b>
                  </div>
                </button>
                {expanded ? (
                  <div className="batch-body">
                    {b.deleteMode === 'recycle' || b.deleteMode === 'mixed' ? (
                      <div className="batch-restore-bar">
                        <span>
                          {t(
                            '该批次包含移入回收站的文件，清空回收站前均可直接还原',
                            'This batch includes files moved to Recycle Bin — restore anytime before emptying.',
                          )}
                        </span>
                        <LiquidButton
                          variant="glass"
                          size="sm"
                          onClick={() =>
                            api
                              .openRecycleBin()
                              .catch((err) =>
                                toast_(t(`打开回收站失败：${String(err)}`, `Failed to open Recycle Bin: ${String(err)}`)),
                              )
                          }
                        >
                          <Icon name="undo" />
                          {t('打开回收站还原', 'Open Recycle Bin')}
                        </LiquidButton>
                      </div>
                    ) : null}
                    {b.entries.map((e, idx) => (
                      <div className="jitem" key={idx}>
                        <div className="jt">
                          <b>{e.itemName}</b>
                          <span>
                            {b.deleteMode === 'mixed'
                              ? `${e.deleteMode === 'recycle' ? t('回收站', 'Bin') : t('彻底删除', 'Perm')} · `
                              : ''}
                            {t(`${e.files} 文件`, `${e.files} files`)} · {fmtBytes(e.bytes)}
                            {e.skipped ? t(` · 跳过 ${e.skipped}`, ` · ${e.skipped} skipped`) : ''}
                            {e.failed ? t(` · 异常 ${e.failed}`, ` · ${e.failed} failed`) : ''}
                          </span>
                        </div>
                        {e.sample.slice(0, 3).map((s) => (
                          <code key={s}>{s}</code>
                        ))}
                        {e.failedSample && e.failedSample.length > 0 ? (
                          <div className="jitem-fail">
                            <span>{t('失败明细：', 'Failed details: ')}</span>
                            {e.failedSample.slice(0, 3).map((fs, fi) => (
                              <code key={fi}>{fs}</code>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function GeneralTab({
  form,
  setForm,
  formRef,
  saveChainRef,
  updateAndSave,
}: Pick<SettingsFormBridge, 'form' | 'setForm' | 'formRef' | 'saveChainRef' | 'updateAndSave'>) {
  const { t, isEn } = useI18n();
  const { isElevated, relaunchAdmin, setLanguage, toast_ } = useStore(
    useShallow((s) => ({
      isElevated: s.isElevated,
      relaunchAdmin: s.relaunchAdmin,
      setLanguage: s.setLanguage,
      toast_: s.toast_,
    })),
  );

  const [autostart, setAutostart] = useState(false);
  const [autostartBusy, setAutostartBusy] = useState(false);
  const [cfgPath, setCfgPath] = useState('');
  const [lDir, setLDir] = useState('');

  useEffect(() => {
    api.settingsPath().then(setCfgPath).catch(() => {});
    api.logDir().then(setLDir).catch(() => {});
    api.getAutostart().then(setAutostart).catch(() => {});
  }, []);

  const toggleAutostart = async (next: boolean) => {
    if (autostartBusy) return;
    setAutostartBusy(true);
    try {
      const actual = await api.setAutostart(next);
      setAutostart(actual);
      toast_(
        actual
          ? t(
              '已开启开机静默自启：下次开机自动驻留托盘，不弹窗',
              'Silent tray startup enabled — runs quietly in the tray at boot',
            )
          : t('已关闭开机自动启动', 'Auto-start on boot disabled'),
      );
    } catch (e) {
      toast_(String(e));
    } finally {
      setAutostartBusy(false);
    }
  };

  const langValue: LanguagePref = normalizeLanguagePref(form.language);

  return (
    <>
      <section className="ssec glass-sheet setting-group">
        <div className="sg-row">
          <div className="sg-copy">
            <b>{t('界面语言 / Language', 'Language / 界面语言')}</b>
            <span>
              {t(
                '即时生效，同步切换主界面、托盘悬浮窗、托盘右键菜单与 AI 顾问回复语言',
                'Applies immediately to main window, tray popover, tray menu, and AI Advisor replies',
              )}
            </span>
          </div>
          <div style={{ width: 248, flexShrink: 0 }}>
            <LiquidSegmented
              height={32}
              fullWidth
              value={langValue}
              onChange={(nextLang: LanguagePref) => {
                const next = { ...formRef.current, language: nextLang };
                formRef.current = next;
                setForm(next);
                saveChainRef.current = saveChainRef.current.then(async () => {
                  await setLanguage(nextLang);
                });
              }}
              options={[
                { value: 'auto', label: t('跟随系统', 'Auto') },
                { value: 'zh-CN', label: '简体中文' },
                { value: 'en-US', label: 'English' },
              ]}
            />
          </div>
        </div>
        <div className="sg-row">
          <div className="sg-copy">
            <b>{t('关闭主窗口时隐藏到系统托盘', 'Minimize to System Tray on Close')}</b>
            <span>
              {t(
                '保持「内存加速」常驻任务栏托盘，左键托盘秒弹悬浮窗，右键可彻底退出',
                'Keeps RAM Booster quietly ready in the tray; left-click for popover, right-click to quit',
              )}
            </span>
          </div>
          <LiquidSwitch
            label={t('关闭主窗口时隐藏到系统托盘', 'Minimize to System Tray on Close')}
            checked={form.minimizeToTray ?? true}
            onChange={(v) => void updateAndSave('minimizeToTray', v)}
          />
        </div>
        <div className="sg-row">
          <div className="sg-copy">
            <b>{t('托盘图标实时显示内存占比', 'Live RAM % on Tray Icon')}</b>
            <span>
              {t(
                '在右下角任务栏实时显示当前内存百分比与绿/黄/红负载条，无需点开就能一眼掌握占用',
                'Shows live RAM percentage and color load bar directly on the taskbar tray icon',
              )}
            </span>
          </div>
          <LiquidSwitch
            label={t('托盘图标实时显示内存占比', 'Live RAM % on Tray Icon')}
            checked={form.trayRamIcon ?? true}
            onChange={(v) => void updateAndSave('trayRamIcon', v)}
          />
        </div>
        <div className="sg-row">
          <div className="sg-copy">
            <b>{t('双击托盘图标动作', 'Double-Click Tray Icon')}</b>
            <span>
              {t(
                '单击托盘始终打开内存与端口小窗；双击可自选顺手动作（选「无动作」时单击零延迟秒开）',
                'Single-click opens the memory & port popover; choose what double-click does (Off = instant 0ms single-click)',
              )}
            </span>
          </div>
          <div style={{ width: 256, flexShrink: 0 }}>
            <LiquidSegmented
              height={32}
              fullWidth
              value={form.trayDoubleClick ?? 'quick_trim'}
              onChange={(v: 'quick_trim' | 'open_main' | 'disabled') =>
                void updateAndSave('trayDoubleClick', v)
              }
              options={[
                { value: 'quick_trim', label: t('整理内存', 'Trim RAM') },
                { value: 'open_main', label: t('打开主窗', 'Open App') },
                { value: 'disabled', label: t('无动作', 'Off') },
              ]}
            />
          </div>
        </div>
        <div className="sg-row">
          <div className="sg-copy">
            <b>{t('内存 ≥ 90% 自动释放', 'Auto-Trim RAM at ≥ 90%')}</b>
            <span>
              {t(
                '后台每 15 秒轻量检测，持续达到 90% 时自动无损整理闲置内存（绝不关闭软件、自动跳过当前窗口与放音程序），触发后按冷却 CD 避免频繁整理',
                'Checks RAM every 15s and safely trims idle memory when usage stays ≥ 90% (never closes apps; skips active windows & audio), with cooldown to prevent thrashing',
              )}
            </span>
          </div>
          <div style={{ width: 256, flexShrink: 0 }}>
            <LiquidSegmented
              height={32}
              fullWidth
              value={String(form.autoTrimRamCdMins ?? 5) as '0' | '5' | '10'}
              onChange={(v: '0' | '5' | '10') =>
                void updateAndSave('autoTrimRamCdMins', Number(v) as 0 | 5 | 10)
              }
              options={[
                { value: '0', label: t('关闭', 'Off') },
                { value: '5', label: t('5 分钟 CD', '5m CD') },
                { value: '10', label: t('10 分钟 CD', '10m CD') },
              ]}
            />
          </div>
        </div>
        <div className="sg-row">
          <div className="sg-copy">
            <b>{t('开机自动启动（后台静默驻留托盘）', 'Launch Silently in Tray at Boot')}</b>
            <span>
              {t(
                '无需管理员权限，开机后在右下角静默待命，不弹窗、随时一点就清内存',
                'Starts silently in the tray without admin prompts or popup windows',
              )}
            </span>
          </div>
          <LiquidSwitch
            label={t('开机自动启动（后台静默驻留托盘）', 'Launch Silently in Tray at Boot')}
            checked={autostart}
            disabled={autostartBusy}
            onChange={(v) => void toggleAutostart(v)}
          />
        </div>
      </section>

      <section className="ssec glass-sheet setting-group">
        <div className="sg-row">
          <div className="sg-copy">
            <b>{t('当前运行权限', 'Privilege Mode')}</b>
            <span>
              {isElevated
                ? t(
                    '当前处于管理员模式，修改系统级启动项、虚拟内存与深度内存回收无需重复授权（文件清理仍硬封死 C:\\Windows）',
                    'Running as Administrator — system startup, pagefile & deep RAM trim enabled (C:\\Windows remains hard-locked)',
                  )
                : t(
                    '默认以普通用户运行（零管理员授权弹窗）；仅在修改系统启动项、虚拟内存或深度回收内存时按需提权，文件删除永不提权',
                    'Standard user mode (zero admin prompts). Elevate only on demand for system startup, pagefile, or deep RAM trim.',
                  )}
            </span>
          </div>
          {isElevated ? (
            <span className="tag safe">{t('管理员模式', 'Admin')}</span>
          ) : (
            <LiquidButton variant="glass" size="sm" onClick={() => void relaunchAdmin()}>
              {t('切换管理员模式', 'Relaunch as Admin')}
            </LiquidButton>
          )}
        </div>
        <div className="sg-row">
          <div className="sg-copy">
            <b>{t('配置文件路径', 'Config File')}</b>
            <code>{cfgPath || t('读取中…', 'Loading…')}</code>
          </div>
        </div>
        <div className="sg-row">
          <div className="sg-copy">
            <b>{t('运行日志目录', 'Log Folder')}</b>
            <code>{lDir || t('读取中…', 'Loading…')}</code>
          </div>
          <LiquidButton
            variant="glass"
            size="sm"
            onClick={() => api.openLogDir().catch((e) => toast_(String(e)))}
          >
            {t('打开目录', 'Open')}
          </LiquidButton>
        </div>
      </section>
    </>
  );
}

export function AboutTab({
  form,
  formRef,
  scheduleTextPersist,
  flushPendingText,
  updateAndSave,
}: Pick<
  SettingsFormBridge,
  'form' | 'formRef' | 'scheduleTextPersist' | 'flushPendingText' | 'updateAndSave'
>) {
  const { t, isEn } = useI18n();
  const {
    disks,
    appVersion,
    updateInfo,
    checkingUpdate,
    applyingUpdate,
    updateProg,
    updateErr,
    lastUpdateCheckAt,
    checkForUpdates,
    applyUpdate,
    toast_,
  } = useStore(
    useShallow((s) => ({
      disks: s.disks,
      appVersion: s.appVersion,
      updateInfo: s.updateInfo,
      checkingUpdate: s.checkingUpdate,
      applyingUpdate: s.applyingUpdate,
      updateProg: s.updateProg,
      updateErr: s.updateErr,
      lastUpdateCheckAt: s.lastUpdateCheckAt,
      checkForUpdates: s.checkForUpdates,
      applyUpdate: s.applyUpdate,
      toast_: s.toast_,
    })),
  );

  const [showMirrorCfg, setShowMirrorCfg] = useState(false);
  const [showSponsor, setShowSponsor] = useState(false);

  const handleCheckUpdate = async () => {
    if (checkingUpdate || applyingUpdate) return;
    await flushPendingText();
    await checkForUpdates({
      silent: false,
      mirrorOverride: formRef.current.updateMirrorUrl?.trim() || undefined,
    });
  };

  const handleApplyUpdate = async () => {
    if (!updateInfo || !updateInfo.downloadUrl || applyingUpdate) return;
    await flushPendingText();
    await applyUpdate(formRef.current.updateMirrorUrl?.trim() || undefined);
  };

  return (
    <>
      <section className="ssec glass-sheet upd-hero">
        <div className="upd-top">
          <div className="upd-brand">
            <span className="upd-logo" aria-hidden="true">
              <BrandMark size={26} />
            </span>
            <div>
              <div className="upd-title-row">
                <h4>Cleara</h4>
                <span className="ssec-meta">v{appVersion}</span>
                <span className="tag safe">{t('开源免费 · MIT', 'Free · MIT')}</span>
              </div>
              <p className="desc">
                {t(
                  '不删系统盘、零广告的 Windows 全盘清理、深度诊断与托盘加速工具',
                  'Free, ad-free, open-source Windows disk cleaner, diagnostics & tray RAM booster',
                )}
              </p>
            </div>
          </div>
          <LiquidButton
            variant="primary"
            size="sm"
            sheen={!checkingUpdate && !applyingUpdate}
            disabled={checkingUpdate || applyingUpdate}
            onClick={() => void handleCheckUpdate()}
          >
            {checkingUpdate ? t('正在检查…', 'Checking…') : t('检查更新', 'Check Updates')}
          </LiquidButton>
        </div>

        <div className="upd-channel-note">
          <Icon name="shield" />
          <span>
            {t(
              '三源并发更新：同时探测腾讯 CNB 国内直连、Cloudflare 镜像与 GitHub Releases，自动选用最新版本并强制 SHA-256 完整性校验。',
              'Multi-source updates race Tencent CNB, Cloudflare mirror, and GitHub Releases with mandatory SHA-256 verification.',
            )}
          </span>
        </div>

        <div className="upd-auto-row">
          <div className="sg-copy">
            <b>{t('打开主界面时静默检查更新', 'Check for Updates When Opening Cleara')}</b>
            <span>
              {t(
                `仅在你点开主界面时静默检测新版（上次检查：${formatLastChecked(lastUpdateCheckAt, false)}）；常驻托盘时不打扰，发现新版后在主界面顶部轻提示，绝不弹窗或自动下载`,
                `Quietly checks only when you open the main window (last checked: ${formatLastChecked(lastUpdateCheckAt, true)}). Never interrupts while in the tray or auto-downloads.`,
              )}
            </span>
          </div>
          <LiquidSwitch
            label={t('打开主界面时静默检查更新', 'Check for Updates When Opening Cleara')}
            checked={form.autoCheckUpdates ?? true}
            onChange={(v) => void updateAndSave('autoCheckUpdates', v)}
          />
        </div>

        {updateInfo ? (
          <div className={`upd-result ${updateInfo.hasUpdate ? 'has-new' : 'up-to-date'}`}>
            <div className="upd-result-head">
              <div>
                <b>
                  {updateInfo.hasUpdate
                    ? t(`发现新版本 ${updateInfo.tag}`, `New version ${updateInfo.tag} available`)
                    : t(`当前已是最新版本 (v${updateInfo.currentVersion})`, `Up to date (v${updateInfo.currentVersion})`)}
                </b>
                <span className="upd-src-tag">{locUpdateSource(updateInfo.sourceLabel, isEn)}</span>
              </div>
              {updateInfo.hasUpdate && updateInfo.sizeBytes > 0 ? (
                <span className="ssec-meta">
                  {fmtBytes(updateInfo.sizeBytes)} ·{' '}
                  {updateInfo.installKind === 'setup' ? t('安装版', 'Installer') : t('便携版', 'Portable')}
                </span>
              ) : null}
            </div>

            {updateInfo.hasUpdate && updateInfo.notes ? (
              <pre className="upd-notes">{updateInfo.notes}</pre>
            ) : null}

            {updateProg ? (
              <div className="upd-prog">
                <div className="upd-prog-row">
                  <span>
                    {updateProg.phase === 'verifying'
                      ? t('正在校验 SHA-256 完整性…', 'Verifying SHA-256 checksum…')
                      : updateProg.phase === 'ready'
                        ? t('校验通过，准备完成升级', 'Verified — preparing upgrade…')
                        : t(`正在下载更新包… ${updateProg.percent}%`, `Downloading… ${updateProg.percent}%`)}
                  </span>
                  {updateProg.totalBytes > 0 ? (
                    <span>
                      {fmtBytes(updateProg.downloadedBytes)} / {fmtBytes(updateProg.totalBytes)}
                    </span>
                  ) : null}
                </div>
                <div className="meter">
                  <i style={{ width: `${Math.min(100, Math.max(4, updateProg.percent))}%` }} />
                </div>
              </div>
            ) : null}

            {updateInfo.hasUpdate ? (
              <div className="upd-acts">
                <LiquidButton
                  variant="primary"
                  size="sm"
                  disabled={applyingUpdate || !updateInfo.downloadUrl}
                  onClick={() => void handleApplyUpdate()}
                >
                  {applyingUpdate
                    ? t('正在下载并校验…', 'Downloading & verifying…')
                    : updateProg?.phase === 'ready'
                      ? t('已下载校验完成（点击重试）', 'Verified (Retry)')
                      : t('立即下载并升级', 'Download & Upgrade')}
                </LiquidButton>
                <LiquidButton
                  variant="glass"
                  size="sm"
                  onClick={() =>
                    api
                      .openExternalUrl(
                        updateInfo.releasePage ||
                          'https://github.com/privatevoidyou/Cleara/releases',
                      )
                      .catch((e) => toast_(String(e)))
                  }
                >
                  {t('浏览器打开下载页', 'Open Release Page')}
                </LiquidButton>
              </div>
            ) : null}
          </div>
        ) : null}

        {updateErr ? (
          <div className="upd-err">
            <span>{updateErr}</span>
            <button
              type="button"
              className="inline-link"
              onClick={() =>
                api.openExternalUrl('https://cleara-app.pages.dev').catch((e) => toast_(String(e)))
              }
            >
              {t('在浏览器打开官方下载站 →', 'Open official website →')}
            </button>
          </div>
        ) : null}

        <div className="upd-mirror-wrap">
          <button
            type="button"
            className={`upd-mirror-toggle ${showMirrorCfg ? 'open' : ''}`}
            onClick={() => setShowMirrorCfg((v) => !v)}
          >
            <span>
              {t('Cloudflare 镜像源配置', 'Update Mirror URL')}
              {form.updateMirrorUrl?.trim()
                ? t(' · 已自定义', ' · Custom')
                : t('（已内置官方国内镜像 · 可自定义）', ' (Built-in official mirror)')}
            </span>
            <Icon name="chev" className="reg-chev" />
          </button>
          {showMirrorCfg ? (
            <div className="upd-mirror-body">
              <input
                className="glass-inp"
                value={form.updateMirrorUrl ?? ''}
                placeholder={t(
                  '留空默认使用 https://cleara-app.pages.dev（也可填入你的自定义 HTTPS 域名）',
                  'Leave blank for https://cleara-app.pages.dev (or enter a custom HTTPS origin)',
                )}
                onChange={(e) =>
                  scheduleTextPersist({ ...formRef.current, updateMirrorUrl: e.target.value })
                }
                onBlur={() => void flushPendingText()}
              />
              <p className="desc">
                {t(
                  '默认已内置官方 Cloudflare 镜像（https://cleara-app.pages.dev）；当 GitHub 无法直连时会自动读取 /releases/latest/latest.json 拉取新版并原地升级。',
                  'Uses https://cleara-app.pages.dev by default to fetch /releases/latest/latest.json for fast verified upgrades.',
                )}
              </p>
            </div>
          ) : null}
        </div>

        <div className="upd-links">
          <button
            type="button"
            className="inline-link"
            onClick={() =>
              api.openExternalUrl('https://cleara-app.pages.dev').catch((e) => toast_(String(e)))
            }
          >
            {t('Cleara 官方网站 →', 'Official Website →')}
          </button>
          <button
            type="button"
            className="inline-link"
            onClick={() =>
              api
                .openExternalUrl('https://github.com/privatevoidyou/Cleara')
                .catch((e) => toast_(String(e)))
            }
          >
            {t('GitHub 开源仓库 →', 'GitHub Repo →')}
          </button>
          <button
            type="button"
            className="inline-link"
            onClick={() =>
              api
                .openExternalUrl('https://github.com/privatevoidyou/Cleara/releases')
                .catch((e) => toast_(String(e)))
            }
          >
            {t('全部发行版本 →', 'All Releases →')}
          </button>
        </div>
      </section>

      <section className="ssec glass-sheet sponsor-card">
        <div className="ssec-head">
          <div>
            <h4>{t('支持免费开源 · 请作者喝杯咖啡', 'Support Open Source · Buy Me a Coffee')}</h4>
            <p className="desc">
              {t(
                'Cleara 永远免费、零广告、MIT 开源。如果它帮你清出了几十 G 空间，欢迎给 GitHub 点 Star 或扫码请作者喝杯咖啡 ☕',
                'Cleara is 100% free, ad-free, and MIT open source forever. If it helped you reclaim disk space, a GitHub Star or coffee is warmly appreciated ☕',
              )}
            </p>
          </div>
          <LiquidButton
            variant="glass"
            size="sm"
            onClick={() => setShowSponsor((v) => !v)}
          >
            {showSponsor ? t('收起赞赏码', 'Hide QR') : t('展开赞赏码 ☕', 'Show QR ☕')}
          </LiquidButton>
        </div>
        {showSponsor ? (
          <div className="sponsor-qr-grid">
            <div className="sponsor-qr-item">
              <img src={sponsorWechatQr} alt={t('微信赞赏码', 'WeChat Pay Sponsor QR')} />
              <b>{t('微信赞赏', 'WeChat Pay')}</b>
              <span>{t('微信扫一扫请喝咖啡', 'Scan with WeChat')}</span>
            </div>
            <div className="sponsor-qr-item">
              <img src={sponsorAlipayQr} alt={t('支付宝收款码', 'Alipay Sponsor QR')} />
              <b>{t('支付宝', 'Alipay')}</b>
              <span>{t('支付宝扫一扫支持开源', 'Scan with Alipay')}</span>
            </div>
          </div>
        ) : null}
      </section>

      <section className="ssec glass-sheet">
        <div className="ssec-head">
          <h4>{t('本地固定磁盘', 'Local Fixed Drives')}</h4>
          <span className="ssec-meta">{t(`${disks.length} 个分区`, `${disks.length} drives`)}</span>
        </div>
        <div className="disk-list">
          {disks.map((d) => {
            const pct = d.totalGb > 0 ? (d.usedGb / d.totalGb) * 100 : 0;
            return (
              <div className="disk-item" key={d.drive}>
                <div className="disk-card-row">
                  <span>
                    <b>{d.drive}</b> <em className="muted-txt">{d.fs || t('未知', 'Unknown')}</em>
                  </span>
                  <span>
                    {t(
                      `已用 ${d.usedGb} GB / ${d.totalGb} GB · 可用 ${d.freeGb} GB`,
                      `${d.usedGb} / ${d.totalGb} GB used · ${d.freeGb} GB free`,
                    )}
                  </span>
                </div>
                <div className="meter">
                  <i className={pct > 85 ? 'warn' : ''} style={{ width: `${pct.toFixed(1)}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </>
  );
}
