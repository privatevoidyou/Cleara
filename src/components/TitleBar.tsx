import { getCurrentWindow } from '@tauri-apps/api/window';
import { useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { isTauriRuntime } from '../api';
import { useStore } from '../state/store';
import { fmtBytes, fmtSize } from '../types';
import { BrandMark, Icon } from './Icons';

export function TitleBar() {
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
      ? `部分清理完成 · 失败 ${lastClean.failedCount} 个`
      : lastClean.deletedFiles > 0
        ? lastClean.deleteMode === 'recycle'
          ? `清理完成 · 已移入回收站 ${fmtBytes(lastClean.freedBytes)}`
          : `清理完成 · 已释放 ${fmtBytes(lastClean.freedBytes)}`
        : (lastClean.skippedCount ?? 0) > 0
          ? '目标文件被占用 · 已安全跳过'
          : '清理完成 · 电脑很干净'
    : scan
      ? scan.totalMb > 0
        ? `扫描完成 · 共发现 ${fmtSize(scan.totalMb)} 可清理`
        : '扫描完成 · 电脑很干净'
      : '准备就绪 · 点击开始扫描';
  let statusTone: 'idle' | 'busy' | 'notice' = 'idle';
  let clickable = false;

  if (cleaning && cleanProgress) {
    statusTone = 'busy';
    if (cleanProgress.phase === 'elevating') {
      statusText = '等待管理员授权…';
    } else {
      const pct =
        cleanProgress.totalFiles > 0
          ? Math.min(100, Math.round((cleanProgress.doneFiles / cleanProgress.totalFiles) * 100))
          : 0;
      statusText = `正在清理 · ${cleanProgress.itemName || '处理中'}${cleanProgress.totalFiles > 0 ? ` (${pct}%)` : ''}`;
    }
  } else if (planning) {
    statusTone = 'busy';
    statusText =
      planProgress && planProgress.totalItems > 0
        ? `正在核对 · ${planProgress.doneItems}/${planProgress.totalItems} ${planProgress.itemName || ''}`.trim()
        : '正在核对清理项…';
  } else if (scanning) {
    statusTone = 'busy';
    statusText = `正在扫描 · ${progress.done} / ${progress.total} ${progress.name || ''}`.trim();
  } else if (diagnosing) {
    statusTone = 'busy';
    statusText = diagnoseProgress?.total
      ? `正在体检 C 盘 · ${diagnoseProgress.done} / ${diagnoseProgress.total} ${diagnoseProgress.name || ''}`.trim()
      : '正在体检 C 盘空间…';
  } else if (sending) {
    const toolLabel: Record<string, string> = {
      get_deep_scan_summary: '全盘深度雷达',
      get_scan_summary: '扫描结果',
      inspect_directory: '目录占用',
      get_item_detail: '条目详情',
      list_installed_apps: '已装软件',
      disk_usage: '磁盘空间',
      list_startup_items: '开机启动项',
      propose_cleanup_items: '整理建议',
      propose_uninstall_apps: '核对卸载入口',
      cli_snapshot: '全盘雷达快照',
      antigravity_cli: 'Antigravity 分析',
      codex_cli: 'Codex 分析',
      claude_cli: 'Claude 分析',
      opencode_cli: 'OpenCode 分析',
      workbuddy_cli: 'WorkBuddy 分析',
    };
    statusTone = 'busy';
    statusText = activeTool ? `AI 正在查看${toolLabel[activeTool] ?? '信息'}…` : 'AI 正在思考回复…';
  } else if (unreadProposals > 0) {
    statusTone = 'notice';
    statusText = `收到 ${unreadProposals} 条新清理建议（未勾选）· 点击查看`;
    clickable = true;
  }

  return (
    <header className="titlebar" data-tauri-drag-region onMouseDown={handleDrag}>
      <div className="tb-left" data-tauri-drag-region>
        <BrandMark size={18} />
        <span className="tb-name">Cleara</span>
        {!isTauriRuntime() ? (
          <span className="tb-preview">预览数据</span>
        ) : isElevated ? (
          <span
            className="tb-admin"
            title="当前已按需启用管理员权限；文件清理引擎仍硬封死 Windows 系统与个人文档"
          >
            管理员
          </span>
        ) : null}
      </div>

      <button
        type="button"
        className={`tb-status ${statusTone} ${clickable ? 'clickable' : ''}`}
        onClick={() => {
          if (clickable) setCat('agent');
        }}
        title={clickable ? '跳转到 AI 推荐列表' : statusText}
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
            title={`发现新版本 ${updateInfo.tag}（${updateInfo.sourceLabel}），点击查看并一键升级`}
          >
            <i className="tb-upd-dot" />
            <span>新版 {updateInfo.tag}</span>
          </button>
        ) : null}
        <button
          type="button"
          className={`tb-tool tb-ai-toggle ${!chatCollapsed ? 'active' : ''} ${chatCollapsed && unreadProposals > 0 ? 'has-dot' : ''}`}
          onClick={() => toggleChatCollapsed()}
          title={chatCollapsed ? '展开 AI 清理顾问 (Ctrl+J)' : '收起 AI 清理顾问 (Ctrl+J)'}
          aria-label={chatCollapsed ? '展开 AI 清理顾问' : '收起 AI 清理顾问'}
          aria-pressed={!chatCollapsed}
        >
          <Icon name="panelRight" />
        </button>
        <button
          type="button"
          className="tb-tool"
          onClick={() => cycleTheme()}
          title="切换毛玻璃主题"
          aria-label="切换毛玻璃主题"
        >
          <Icon name="palette" />
        </button>
        <button
          type="button"
          className={`tb-tool ${updateInfo?.hasUpdate ? 'has-dot' : ''}`}
          onClick={() => showSettings(true, updateInfo?.hasUpdate ? 'about' : 'appearance')}
          title={updateInfo?.hasUpdate ? `设置 · 发现新版本 ${updateInfo.tag}` : '设置'}
          aria-label="打开设置"
        >
          <Icon name="gear" />
        </button>
        <span className="tb-div" aria-hidden="true" />
        <button
          type="button"
          className="tb-win"
          aria-label="最小化"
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
          aria-label={maximized ? '还原窗口' : '最大化'}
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
          aria-label="关闭窗口"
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
