import { getCurrentWindow } from '@tauri-apps/api/window';
import { useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { isTauriRuntime } from '../api';
import { useI18n } from '../lib/i18n';
import { locToolName, locUpdateSource } from '../lib/localizeData';
import { useStore } from '../state/store';
import { fmtBytes, fmtSize } from '../types';
import { BrandMark, Icon } from './Icons';

export function TitleBar() {
  const { t, isEn } = useI18n();
  const {
    scan,
    scanning,
    planning,
    planProgress,
    cleaning,
    cleanProgress,
    lastClean,
    isElevated,
    progress,
    diagnosing,
    diagnoseProgress,
    sending,
    activeTool,
    unreadProposals,
    chatCollapsed,
    updateInfo,
    setCat,
    showSettings,
    cycleTheme,
    toggleChatCollapsed,
  } = useStore(
    useShallow((s) => ({
      scan: s.scan,
      scanning: s.scanning,
      planning: s.planning,
      planProgress: s.planProgress,
      cleaning: s.cleaning,
      cleanProgress: s.cleanProgress,
      lastClean: s.lastClean,
      isElevated: s.isElevated,
      progress: s.progress,
      diagnosing: s.diagnosing,
      diagnoseProgress: s.diagnoseProgress,
      sending: s.sending,
      activeTool: s.activeTool,
      unreadProposals: s.unreadProposals,
      chatCollapsed: s.chatCollapsed,
      updateInfo: s.updateInfo,
      setCat: s.setCat,
      showSettings: s.showSettings,
      cycleTheme: s.cycleTheme,
      toggleChatCollapsed: s.toggleChatCollapsed,
    })),
  );
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    const win = getCurrentWindow();
    let timer: number | undefined;
    win.isMaximized().then(setMaximized).catch(() => {});
    const onResize = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        win.isMaximized().then(setMaximized).catch(() => {});
      }, 120);
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('resize', onResize);
    };
  }, []);

  const handleDrag = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isTauriRuntime()) return;
    if ((e.target as HTMLElement).closest('button')) return;
    if (e.detail === 2) {
      getCurrentWindow()
        .toggleMaximize()
        .then(() => getCurrentWindow().isMaximized().then(setMaximized))
        .catch(() => {});
      return;
    }
    if (e.button === 0) {
      getCurrentWindow().startDragging().catch(() => {});
    }
  };

  let statusText = lastClean
    ? lastClean.failedCount && lastClean.failedCount > 0
      ? t(
          `部分清理完成 · 失败 ${lastClean.failedCount} 个`,
          `Partially cleaned · ${lastClean.failedCount} failed`,
        )
      : lastClean.deletedFiles > 0
        ? lastClean.deleteMode === 'recycle'
          ? t(
              `清理完成 · 已移入回收站 ${fmtBytes(lastClean.freedBytes)}`,
              `Cleaned · Moved ${fmtBytes(lastClean.freedBytes)} to Recycle Bin`,
            )
          : t(
              `清理完成 · 已释放 ${fmtBytes(lastClean.freedBytes)}`,
              `Cleaned · Freed ${fmtBytes(lastClean.freedBytes)}`,
            )
        : (lastClean.skippedCount ?? 0) > 0
          ? t('目标文件被占用 · 已安全跳过', 'Target files in use · Safely skipped')
          : t('清理完成 · 电脑很干净', 'Cleaned · Your PC is clean')
    : scan
      ? scan.totalMb > 0
        ? t(
            `扫描完成 · 共发现 ${fmtSize(scan.totalMb)} 可清理`,
            `Scan done · ${fmtSize(scan.totalMb)} found`,
          )
        : t('扫描完成 · 电脑很干净', 'Scan done · Your PC is clean')
      : t('准备就绪 · 点击开始扫描', 'Ready · Click Scan to start');
  let statusTone: 'idle' | 'busy' | 'notice' = 'idle';
  let clickable = false;

  if (cleaning && cleanProgress) {
    statusTone = 'busy';
    if (cleanProgress.phase === 'elevating') {
      statusText = t('等待管理员授权…', 'Waiting for admin approval…');
    } else {
      const pct =
        cleanProgress.totalFiles > 0
          ? Math.min(100, Math.round((cleanProgress.doneFiles / cleanProgress.totalFiles) * 100))
          : 0;
      statusText = t(
        `正在清理 · ${cleanProgress.itemName || '处理中'}${cleanProgress.totalFiles > 0 ? ` (${pct}%)` : ''}`,
        `Cleaning · ${cleanProgress.itemName || 'Working'}${cleanProgress.totalFiles > 0 ? ` (${pct}%)` : ''}`,
      );
    }
  } else if (planning) {
    statusTone = 'busy';
    statusText =
      planProgress && planProgress.totalItems > 0
        ? t(
            `正在核对 · ${planProgress.doneItems}/${planProgress.totalItems} ${planProgress.itemName || ''}`,
            `Verifying · ${planProgress.doneItems}/${planProgress.totalItems} ${planProgress.itemName || ''}`,
          ).trim()
        : t('正在核对清理项…', 'Verifying selected items…');
  } else if (scanning) {
    statusTone = 'busy';
    statusText = t(
      `正在扫描 · ${progress.done} / ${progress.total} ${progress.name || ''}`,
      `Scanning · ${progress.done} / ${progress.total}`,
    ).trim();
  } else if (diagnosing) {
    statusTone = 'busy';
    statusText = diagnoseProgress?.total
      ? t(
          `正在体检 C 盘 · ${diagnoseProgress.done} / ${diagnoseProgress.total} ${diagnoseProgress.name || ''}`,
          `Checking C: drive · ${diagnoseProgress.done} / ${diagnoseProgress.total}`,
        ).trim()
      : t('正在体检 C 盘空间…', 'Checking C: drive health…');
  } else if (sending) {
    statusTone = 'busy';
    statusText = activeTool
      ? t(`AI 正在查看${locToolName(activeTool, false)}…`, `AI checking ${locToolName(activeTool, true)}…`)
      : t('AI 正在思考回复…', 'AI is thinking…');
  } else if (unreadProposals > 0) {
    statusTone = 'notice';
    statusText = t(
      `收到 ${unreadProposals} 条新清理建议（未勾选）· 点击查看`,
      `${unreadProposals} new AI suggestion${unreadProposals > 1 ? 's' : ''} (unchecked) · Review`,
    );
    clickable = true;
  }

  return (
    <header className="titlebar" data-tauri-drag-region onMouseDown={handleDrag}>
      <div className="tb-left" data-tauri-drag-region>
        <BrandMark size={18} />
        <span className="tb-name">Cleara</span>
        {!isTauriRuntime() ? (
          <span className="tb-preview">{t('预览数据', 'Preview')}</span>
        ) : isElevated ? (
          <span
            className="tb-admin"
            title={t(
              '当前已按需启用管理员权限；文件清理引擎仍硬封死 Windows 系统与个人文档',
              'Running as Administrator on demand; deletion engine still hard-locks Windows OS & personal folders',
            )}
          >
            {t('管理员', 'Admin')}
          </span>
        ) : null}
      </div>

      <button
        type="button"
        className={`tb-status ${statusTone} ${clickable ? 'clickable' : ''}`}
        onClick={() => {
          if (clickable) setCat('agent');
        }}
        title={clickable ? t('跳转到 AI 推荐列表', 'Go to AI Picks') : statusText}
      >
        <i className="tb-dot" />
        <span>{statusText}</span>
      </button>

      <div className="tb-right">
        {updateInfo?.hasUpdate ? (
          <button
            type="button"
            className="tb-upd-pill"
            onClick={() => showSettings(true, 'about')}
            title={t(
              `发现新版本 ${updateInfo.tag}（${updateInfo.sourceLabel}），点击查看并一键升级`,
              `Update ${updateInfo.tag} (${locUpdateSource(updateInfo.sourceLabel, isEn)}) available — click to upgrade`,
            )}
          >
            <i className="tb-upd-dot" />
            <span>{t(`新版 ${updateInfo.tag}`, `New ${updateInfo.tag}`)}</span>
          </button>
        ) : null}
        <button
          type="button"
          className={`tb-tool tb-ai-toggle ${!chatCollapsed ? 'active' : ''} ${chatCollapsed && unreadProposals > 0 ? 'has-dot' : ''}`}
          onClick={() => toggleChatCollapsed()}
          title={
            chatCollapsed
              ? t('展开 AI 清理顾问 (Ctrl+J)', 'Show AI Advisor (Ctrl+J)')
              : t('收起 AI 清理顾问 (Ctrl+J)', 'Hide AI Advisor (Ctrl+J)')
          }
          aria-label={chatCollapsed ? t('展开 AI 清理顾问', 'Show AI Advisor') : t('收起 AI 清理顾问', 'Hide AI Advisor')}
          aria-pressed={!chatCollapsed}
        >
          <Icon name="panelRight" />
        </button>
        <button
          type="button"
          className="tb-tool"
          onClick={() => cycleTheme()}
          title={t('切换毛玻璃主题', 'Switch theme')}
          aria-label={t('切换毛玻璃主题', 'Switch theme')}
        >
          <Icon name="palette" />
        </button>
        <button
          type="button"
          className={`tb-tool ${updateInfo?.hasUpdate ? 'has-dot' : ''}`}
          onClick={() => showSettings(true, updateInfo?.hasUpdate ? 'about' : 'appearance')}
          title={
            updateInfo?.hasUpdate
              ? t(`设置 · 发现新版本 ${updateInfo.tag}`, `Settings · Update ${updateInfo.tag}`)
              : t('设置', 'Settings')
          }
          aria-label={t('打开设置', 'Open settings')}
        >
          <Icon name="gear" />
        </button>
        <span className="tb-div" aria-hidden="true" />
        <button
          type="button"
          className="tb-win"
          aria-label={t('最小化', 'Minimize')}
          onClick={() => {
            if (isTauriRuntime()) getCurrentWindow().minimize().catch(() => {});
          }}
        >
          <svg viewBox="0 0 12 12">
            <path d="M2 6h8" />
          </svg>
        </button>
        <button
          type="button"
          className="tb-win"
          aria-label={maximized ? t('还原窗口', 'Restore') : t('最大化', 'Maximize')}
          onClick={() => {
            if (isTauriRuntime()) {
              getCurrentWindow()
                .toggleMaximize()
                .then(() => getCurrentWindow().isMaximized().then(setMaximized))
                .catch(() => {});
            }
          }}
        >
          {maximized ? (
            <svg viewBox="0 0 12 12">
              <path d="M3.5 4.5h5v5h-5zM4.5 4.5V2.5h5v5h-1" />
            </svg>
          ) : (
            <svg viewBox="0 0 12 12">
              <rect x="2.2" y="2.2" width="7.6" height="7.6" rx="1" />
            </svg>
          )}
        </button>
        <button
          type="button"
          className="tb-win close"
          aria-label={t('关闭窗口', 'Close')}
          onClick={() => {
            if (isTauriRuntime()) getCurrentWindow().close().catch(() => {});
          }}
        >
          <svg viewBox="0 0 12 12">
            <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" />
          </svg>
        </button>
      </div>
    </header>
  );
}
