import { useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { api } from '../../api';
import { useStore } from '../../state/store';
import { fmtBytes } from '../../types';
import { BrandMark, Icon } from '../Icons';
import { LiquidButton, LiquidSwitch } from '../LiquidKit';
import { formatLastChecked, type BatchGroup, type SettingsFormBridge } from './shared';

export function HistoryTab() {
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
          <h4>清理历史（按批次聚合）</h4>
          <p className="desc">
            <code>{jPath || '读取中…'}</code>
          </p>
        </div>
        <div className="row-btns">
          <LiquidButton
            variant="glass"
            size="sm"
            onClick={() => api.openRecycleBin().catch(() => {})}
          >
            打开回收站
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
            {confirmClearLog ? '再次点击确认清空' : '清空日志'}
          </LiquidButton>
        </div>
      </div>

      {cleanStats && cleanStats.totalBytes > 0 ? (
        <div className="stats-banner">
          <div className="stats-cell">
            <span>累计已释放空间</span>
            <b>{fmtBytes(cleanStats.totalBytes)}</b>
          </div>
          <div className="stats-cell">
            <span>累计处理文件</span>
            <b>{cleanStats.totalFiles.toLocaleString()} 个</b>
          </div>
          <div className="stats-cell">
            <span>累计清理批次</span>
            <b>{cleanStats.totalBatches.toLocaleString()} 次</b>
          </div>
          {cleanStats.recycleBytes > 0 && cleanStats.permanentBytes > 0 ? (
            <div className="stats-cell subtle">
              <span>方式分布</span>
              <b>
                彻底 {fmtBytes(cleanStats.permanentBytes)} · 回收站{' '}
                {fmtBytes(cleanStats.recycleBytes)}
              </b>
            </div>
          ) : null}
        </div>
      ) : null}

      {batches.length === 0 ? (
        <span className="muted-txt">暂无清理记录。</span>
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
                    <b>{new Date(b.time * 1000).toLocaleString('zh-CN')}</b>
                    <span>
                      批次 #{b.batchId} · {b.entries.length} 条目 · {b.totalFiles} 文件
                      {b.totalFailed > 0 ? ` · 失败 ${b.totalFailed}` : ''}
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
                        ? '回收站'
                        : b.deleteMode === 'mixed'
                          ? '混合模式'
                          : '彻底删除'}
                    </span>
                    <b>{fmtBytes(b.totalBytes)}</b>
                  </div>
                </button>
                {expanded ? (
                  <div className="batch-body">
                    {b.deleteMode === 'recycle' || b.deleteMode === 'mixed' ? (
                      <div className="batch-restore-bar">
                        <span>该批次包含移入回收站的文件，清空回收站前均可直接还原</span>
                        <LiquidButton
                          variant="glass"
                          size="sm"
                          onClick={() =>
                            api
                              .openRecycleBin()
                              .catch((err) => toast_(`打开回收站失败：${String(err)}`))
                          }
                        >
                          <Icon name="undo" />
                          打开回收站还原
                        </LiquidButton>
                      </div>
                    ) : null}
                    {b.entries.map((e, idx) => (
                      <div className="jitem" key={idx}>
                        <div className="jt">
                          <b>{e.itemName}</b>
                          <span>
                            {b.deleteMode === 'mixed'
                              ? `${e.deleteMode === 'recycle' ? '回收站' : '彻底删除'} · `
                              : ''}
                            {e.files} 文件 · {fmtBytes(e.bytes)}
                            {e.skipped ? ` · 跳过 ${e.skipped}` : ''}
                            {e.failed ? ` · 异常 ${e.failed}` : ''}
                          </span>
                        </div>
                        {e.sample.slice(0, 3).map((s) => (
                          <code key={s}>{s}</code>
                        ))}
                        {e.failedSample && e.failedSample.length > 0 ? (
                          <div className="jitem-fail">
                            <span>失败明细：</span>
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
  updateAndSave,
}: Pick<SettingsFormBridge, 'form' | 'updateAndSave'>) {
  const { isElevated, relaunchAdmin, toast_ } = useStore(
    useShallow((s) => ({
      isElevated: s.isElevated,
      relaunchAdmin: s.relaunchAdmin,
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
          ? '已开启开机静默自启：下次开机自动驻留托盘，不弹窗'
          : '已关闭开机自动启动',
      );
    } catch (e) {
      toast_(String(e));
    } finally {
      setAutostartBusy(false);
    }
  };

  return (
    <>
      <section className="ssec glass-sheet setting-group">
        <div className="sg-row">
          <div className="sg-copy">
            <b>关闭主窗口时隐藏到系统托盘</b>
            <span>保持「内存加速」常驻任务栏托盘，左键托盘秒弹悬浮窗，右键可彻底退出</span>
          </div>
          <LiquidSwitch
            label="关闭主窗口时隐藏到系统托盘"
            checked={form.minimizeToTray ?? true}
            onChange={(v) => void updateAndSave('minimizeToTray', v)}
          />
        </div>
        <div className="sg-row">
          <div className="sg-copy">
            <b>开机自动启动（后台静默驻留托盘）</b>
            <span>无需管理员权限，开机后在右下角静默待命，不弹窗、随时一点就清内存</span>
          </div>
          <LiquidSwitch
            label="开机自动启动（后台静默驻留托盘）"
            checked={autostart}
            disabled={autostartBusy}
            onChange={(v) => void toggleAutostart(v)}
          />
        </div>
      </section>

      <section className="ssec glass-sheet setting-group">
        <div className="sg-row">
          <div className="sg-copy">
            <b>当前运行权限</b>
            <span>
              {isElevated
                ? '当前处于管理员模式，修改系统级启动项、虚拟内存与深度内存回收无需重复授权（文件清理仍硬封死 C:\\Windows）'
                : '默认以普通用户运行（零管理员授权弹窗）；仅在修改系统启动项、虚拟内存或深度回收内存时按需提权，文件删除永不提权'}
            </span>
          </div>
          {isElevated ? (
            <span className="tag safe">管理员模式</span>
          ) : (
            <LiquidButton variant="glass" size="sm" onClick={() => void relaunchAdmin()}>
              切换管理员模式
            </LiquidButton>
          )}
        </div>
        <div className="sg-row">
          <div className="sg-copy">
            <b>配置文件路径</b>
            <code>{cfgPath || '读取中…'}</code>
          </div>
        </div>
        <div className="sg-row">
          <div className="sg-copy">
            <b>运行日志目录</b>
            <code>{lDir || '读取中…'}</code>
          </div>
          <LiquidButton
            variant="glass"
            size="sm"
            onClick={() => api.openLogDir().catch((e) => toast_(String(e)))}
          >
            打开目录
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
                <span className="tag safe">开源免费 · MIT</span>
              </div>
              <p className="desc">
                不删系统盘、零广告的 Windows 全盘清理、深度诊断与托盘加速工具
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
            {checkingUpdate ? '正在检查…' : '检查更新'}
          </LiquidButton>
        </div>

        <div className="upd-channel-note">
          <Icon name="shield" />
          <span>
            双源并发更新：同时探测 GitHub Releases 与 Cloudflare / CNB 国内镜像，自动选用最新版本并强制 64 位 SHA-256 校验。
          </span>
        </div>

        <div className="upd-auto-row">
          <div className="sg-copy">
            <b>每 24 小时自动检查更新</b>
            <span>
              后台静默检测新版本（上次检查：{formatLastChecked(lastUpdateCheckAt)}），仅在发现新版时在顶部轻提示，绝不自动下载或弹窗打扰
            </span>
          </div>
          <LiquidSwitch
            label="每 24 小时自动检查更新"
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
                    ? `发现新版本 ${updateInfo.tag}`
                    : `当前已是最新版本 (v${updateInfo.currentVersion})`}
                </b>
                <span className="upd-src-tag">{updateInfo.sourceLabel}</span>
              </div>
              {updateInfo.hasUpdate && updateInfo.sizeBytes > 0 ? (
                <span className="ssec-meta">
                  {fmtBytes(updateInfo.sizeBytes)} ·{' '}
                  {updateInfo.installKind === 'setup' ? '安装版' : '便携版'}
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
                      ? '正在校验 SHA-256 完整性…'
                      : updateProg.phase === 'ready'
                        ? '校验通过，准备完成升级'
                        : `正在下载更新包… ${updateProg.percent}%`}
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
                    ? '正在下载并校验…'
                    : updateProg?.phase === 'ready'
                      ? '已下载校验完成（点击重试）'
                      : '立即下载并升级'}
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
                  浏览器打开下载页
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
              在浏览器打开官方下载站 →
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
              Cloudflare 镜像源配置
              {form.updateMirrorUrl?.trim() ? ' · 已自定义' : '（已内置官方国内镜像 · 可自定义）'}
            </span>
            <Icon name="chev" className="reg-chev" />
          </button>
          {showMirrorCfg ? (
            <div className="upd-mirror-body">
              <input
                className="glass-inp"
                value={form.updateMirrorUrl ?? ''}
                placeholder="留空默认使用 https://cleara-app.pages.dev（也可填入你的自定义 HTTPS 域名）"
                onChange={(e) =>
                  scheduleTextPersist({ ...formRef.current, updateMirrorUrl: e.target.value })
                }
                onBlur={() => void flushPendingText()}
              />
              <p className="desc">
                默认已内置官方 Cloudflare 镜像（<code>https://cleara-app.pages.dev</code>）；当 GitHub 无法直连时会自动读取{' '}
                <code>/releases/latest/latest.json</code> 拉取新版并原地升级。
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
            Cleara 官方网站 →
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
            GitHub 开源仓库 →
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
            全部发行版本 →
          </button>
        </div>
      </section>

      <section className="ssec glass-sheet">
        <div className="ssec-head">
          <h4>本地固定磁盘</h4>
          <span className="ssec-meta">{disks.length} 个分区</span>
        </div>
        <div className="disk-list">
          {disks.map((d) => {
            const pct = d.totalGb > 0 ? (d.usedGb / d.totalGb) * 100 : 0;
            return (
              <div className="disk-item" key={d.drive}>
                <div className="disk-card-row">
                  <span>
                    <b>{d.drive}</b> <em className="muted-txt">{d.fs || '未知'}</em>
                  </span>
                  <span>
                    已用 {d.usedGb} GB / {d.totalGb} GB · 可用 {d.freeGb} GB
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
