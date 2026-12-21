import { memo, useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { api } from '../api';
import { itemCleanedMb, LOCKED_CATS, useStore } from '../state/store';
import { fmtBytes, fmtSize, RISK_LABEL, type ScanItem } from '../types';
import { AppsView } from './AppsView';
import { BoosterView } from './BoosterView';
import { DeepCleanView } from './DeepCleanView';
import { DiagnoseView } from './DiagnoseView';
import { Icon } from './Icons';
import { LiquidButton } from './LiquidKit';
import { StartupView } from './StartupView';
import { TopBar } from './TopBar';

const SKELETON = [38, 52, 34, 46, 56, 40];

const IDLE_SCOPES = [
  {
    icon: 'sys',
    name: '系统垃圾',
    desc: '用户临时文件、显卡着色器缓存、缩略图与回收站（零管理员权限，不碰 C:\\Windows）',
  },
  {
    icon: 'app',
    name: '软件缓存',
    desc: 'Edge / Chrome 等浏览器网页缓存与常用软件运行缓存（跳过书签、密码与聊天记录）',
  },
  {
    icon: 'lnk',
    name: '无效快捷方式',
    desc: '桌面和开始菜单中指向已卸载软件的失效快捷方式',
  },
];

const CAT_DESC: Record<string, string> = {
  sys: '回收站、系统临时文件、显卡缓存与日志，均可放心清理',
  app: '浏览器与常用软件的临时缓存，绝不删除聊天记录、照片与密码',
  lnk: '桌面和开始菜单里指向已卸载软件的空快捷方式',
  reg: '软件卸载后留下的失效记录（为防影响系统，仅作展示）',
  big: '超过 500 MB 的大文件，请确认不需要后再勾选',
  agent: 'AI 助手为你排查出的可清理建议，默认未勾选',
};

const Row = memo(function Row({
  item,
  rowState,
  rowPct,
  liveSizeText,
  activeFile,
  busy,
}: {
  item: ScanItem;
  rowState: 'normal' | 'queued' | 'active' | 'done';
  rowPct: number;
  liveSizeText: string;
  activeFile: string;
  busy: boolean;
}) {
  const on = useStore((s) => !!s.checked[item.id]);
  const isOpenRaw = useStore((s) => !!s.open[item.id]);
  const toggle = useStore((s) => s.toggle);
  const toggleOpen = useStore((s) => s.toggleOpen);
  const sendChat = useStore((s) => s.sendChat);
  const toast_ = useStore((s) => s.toast_);

  const lockedCat = LOCKED_CATS.has(item.cat);
  const isOpen = !busy && isOpenRaw;
  const locked = item.pending || lockedCat || busy;
  const [locks, setLocks] = useState<string[] | null>(null);
  const [loadingLocks, setLoadingLocks] = useState(false);

  const tag =
    rowState === 'done'
      ? { cls: 'safe', text: '已清理' }
      : rowState === 'active'
        ? { cls: 'cleaning', text: '清理中' }
        : rowState === 'queued'
          ? { cls: 'mute', text: '等待中' }
          : lockedCat
            ? { cls: 'mute', text: '只读' }
            : { cls: item.risk, text: RISK_LABEL[item.risk] };

  useEffect(() => {
    if (!isOpen || locks !== null || lockedCat || item.pending) return;
    let alive = true;
    setLoadingLocks(true);
    api
      .locksForItem(item.id, item.cat, item.path)
      .then((r) => {
        if (!alive) return;
        setLocks(r);
        setLoadingLocks(false);
      })
      .catch(() => {
        if (!alive) return;
        setLocks([]);
        setLoadingLocks(false);
      });
    return () => {
      alive = false;
    };
  }, [isOpen, locks, lockedCat, item.pending, item.id, item.cat, item.path]);

  const openPath = (e: React.MouseEvent, raw: string) => {
    e.stopPropagation();
    const clean = raw.includes('→') ? raw.split('→')[0].trim() : raw;
    api.openInExplorer(clean).catch((err) => toast_(`打开失败：${String(err)}`));
  };

  const stateCls =
    rowState === 'active'
      ? 'is-cleaning'
      : rowState === 'done'
        ? 'is-done'
        : rowState === 'queued'
          ? 'is-queued'
          : '';

  return (
    <div className={`sheet-item ${isOpen ? 'open' : ''} ${stateCls}`}>
      <div className="sheet-item-inner">
        <div
          className={`hrow ${on ? 'on' : ''} ${locked ? 'locked' : ''}`}
          onClick={(e) => {
            if (busy) return;
            if ((e.target as HTMLElement).closest('.cb-hit') && !locked) {
              toggle(item.id);
              return;
            }
            toggleOpen(item.id);
          }}
        >
          <button
            type="button"
            className="cb-hit"
            disabled={locked}
            aria-label={locked ? `${item.name} 当前不可勾选` : `勾选 ${item.name}`}
            aria-pressed={on}
          >
            <span className={`cb ${on ? 'checked' : ''} ${rowState === 'done' ? 'done' : ''}`}>
              <Icon name="check" />
            </span>
          </button>

          <div className="hrow-meta">
            <div className="hrow-title">
              <span>{item.name}</span>
              {item.source === 'agent' ? <em className="badge-soft">AI</em> : null}
              {item.files > 0 && item.cat !== 'reg' && item.cat !== 'lnk' ? (
                <em>{item.files.toLocaleString()} 个文件</em>
              ) : null}
            </div>
            <div className="hrow-path">
              {rowState === 'active' && activeFile ? `正在清理：${activeFile}` : item.path}
            </div>
          </div>

          <span className="hrow-size">{liveSizeText}</span>
          <span className={`tag ${tag.cls}`}>
            {rowState === 'active' ? <i className="tag-dot" aria-hidden="true" /> : null}
            {tag.text}
          </span>
          <Icon name="chev" className="hrow-chev" />

          {rowState === 'active' ? (
            <span className="row-prog" aria-hidden="true">
              <i style={{ width: `${Math.max(8, Math.min(100, rowPct)).toFixed(1)}%` }} />
            </span>
          ) : null}
        </div>

        <div className={`detail-collapse ${isOpen ? 'open' : ''}`}>
          <div className="detail-collapse-inner">
            {isOpen ? (
              <div className="hrow-detail">
                <div className="dline">
                  <span>完整路径</span>
                  <code>{item.path}</code>
                </div>
                <div className="dline">
                  <span>最后修改</span>
                  <span>{item.acc}</span>
                </div>
                <div className="dline">
                  <span>占用进程</span>
                  <span>
                    {lockedCat
                      ? item.lock
                      : loadingLocks
                        ? '正在检测…'
                        : locks === null
                          ? item.lock
                          : locks.length > 0
                            ? locks.join('、')
                            : '无占用'}
                  </span>
                </div>
                <div className="dline">
                  <span>判定依据</span>
                  <span>{item.why}</span>
                </div>
                {item.samples && item.samples.length > 0 ? (
                  <div className="dline">
                    <span>明细样本</span>
                    <div className="dsamples">
                      {item.samples.map((s, idx) => (
                        <code key={idx}>{s}</code>
                      ))}
                    </div>
                  </div>
                ) : null}
                <div className="dacts">
                  {item.id === 'sys_recycle' ? (
                    <LiquidButton
                      variant="glass"
                      size="sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        api.openRecycleBin().catch((err) => toast_(`打开失败：${String(err)}`));
                      }}
                    >
                      <Icon name="folder" />
                      打开回收站查看
                    </LiquidButton>
                  ) : item.cat !== 'reg' && item.path && item.path !== '—' ? (
                    <LiquidButton variant="glass" size="sm" onClick={(e) => openPath(e, item.path)}>
                      <Icon name="folder" />
                      打开所在文件夹
                    </LiquidButton>
                  ) : null}
                  <LiquidButton
                    variant="glass"
                    size="sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      sendChat(
                        `请用大白话精简告诉我「${item.name}」（路径：${item.path}，大小：${item.tot}）能不能放心删、删后会有什么影响？`,
                      );
                    }}
                  >
                    问问 AI
                  </LiquidButton>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
});

export function Main() {
  const {
    scan,
    cat,
    scene,
    progress,
    scanning,
    planning,
    cleaning,
    cleanProgress,
    cleanQueuedIds,
    cleanActiveId,
    cleanDoneIds,
    cleanItemStats,
    lastClean,
    checked,
    error,
    startScan,
    toggleAllInCat,
    clearAgentProposals,
  } = useStore(
    useShallow((s) => ({
      scan: s.scan,
      cat: s.cat,
      scene: s.scene,
      progress: s.progress,
      scanning: s.scanning,
      planning: s.planning,
      cleaning: s.cleaning,
      cleanProgress: s.cleanProgress,
      cleanQueuedIds: s.cleanQueuedIds,
      cleanActiveId: s.cleanActiveId,
      cleanDoneIds: s.cleanDoneIds,
      cleanItemStats: s.cleanItemStats,
      lastClean: s.lastClean,
      checked: s.checked,
      error: s.error,
      startScan: s.startScan,
      toggleAllInCat: s.toggleAllInCat,
      clearAgentProposals: s.clearAgentProposals,
    })),
  );

  const [showReg, setShowReg] = useState(false);

  const renderCleanList = () => {
    if (scene === 'scan' || scanning) {
      return (
        <div className="view-pad">
          <div className="sec-head">
            <h3>
              正在扫描 <span>{progress.name || '准备中'}（{progress.done} / {progress.total}）</span>
            </h3>
          </div>
          <div className="glass-sheet">
            {SKELETON.map((w, i) => (
              <div className="hrow sk-row" key={i}>
                <span className="sk" style={{ width: 16, height: 16, borderRadius: 4 }} />
                <div className="hrow-meta" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <span className="sk" style={{ height: 13, width: `${w}%` }} />
                  <span className="sk" style={{ height: 10, width: `${Math.min(82, w + 26)}%` }} />
                </div>
                <span className="sk" style={{ height: 12, width: 64 }} />
                <span className="sk" style={{ height: 22, width: 52, borderRadius: 6 }} />
                <span />
              </div>
            ))}
          </div>
        </div>
      );
    }

    if (!scan) {
      if (error) {
        return (
          <div className="view-pad">
            <div className="empty-sheet glass-sheet">
              <b>扫描失败</b>
              <p>{error}</p>
              <LiquidButton variant="primary" size="sm" onClick={() => startScan()}>
                重新扫描
              </LiquidButton>
            </div>
          </div>
        );
      }
      return (
        <div className="view-pad idle-calm">
          <div className="sec-head">
            <h3>
              扫描范围 <span>点击右上角「开始扫描」后可逐项核对并一键清理</span>
            </h3>
          </div>
          <div className="glass-sheet">
            {IDLE_SCOPES.map((s) => (
              <div className="idle-row" key={s.name}>
                <span className="idle-ico" aria-hidden="true">
                  <Icon name={s.icon} />
                </span>
                <div className="hrow-meta">
                  <div className="hrow-title">
                    <span>{s.name}</span>
                  </div>
                  <div className="idle-desc-line">{s.desc}</div>
                </div>
                <span className="tag mute">待扫描</span>
              </div>
            ))}
          </div>
          <div className="view-footnote">
            扫描过程完全只读，不修改任何文件；深度清理、内存加速、软件卸载与 C 盘体检请从左侧栏对应页面进入。
          </div>
        </div>
      );
    }

    const busy = cleaning || planning;
    const queuedSet = cleaning ? new Set(cleanQueuedIds) : null;
    const doneSet = cleaning ? new Set(cleanDoneIds) : null;

    const renderItemRow = (it: ScanItem) => {
      let rowState: 'normal' | 'queued' | 'active' | 'done' = 'normal';
      let rowPct = 0;
      let liveSizeText = it.tot;
      let activeFile = '';
      if (cleaning && queuedSet && doneSet && queuedSet.has(it.id)) {
        if (doneSet.has(it.id)) {
          rowState = 'done';
          rowPct = 100;
          liveSizeText = it.mb > 0 ? '0 B' : '已清';
        } else if (cleanActiveId === it.id) {
          rowState = 'active';
          const stat = cleanItemStats[it.id];
          rowPct = stat && stat.totalFiles > 0 ? (stat.doneFiles / stat.totalFiles) * 100 : 14;
          const remMb = Math.max(0, it.mb - itemCleanedMb(it, doneSet, stat));
          liveSizeText = it.mb > 0 ? fmtSize(remMb) : it.tot;
          activeFile = cleanProgress?.itemId === it.id ? cleanProgress.currentFile : '';
        } else {
          rowState = 'queued';
        }
      }
      return (
        <Row
          key={it.id}
          item={it}
          rowState={rowState}
          rowPct={rowPct}
          liveSizeText={liveSizeText}
          activeFile={activeFile}
          busy={busy}
        />
      );
    };

    const failBanner =
      lastClean && (lastClean.failedCount ?? 0) > 0 ? (
        <div className="clean-fail-banner glass-card">
          <div className="clean-fail-head">
            <b>本次有 {lastClean.failedCount} 个目标未能清理</b>
            {lastClean.lockedBy && lastClean.lockedBy.length > 0 ? (
              <span>可能正被以下程序占用：{lastClean.lockedBy.join('、')}</span>
            ) : null}
          </div>
          {lastClean.failedItems && lastClean.failedItems.length > 0 ? (
            <ul className="clean-fail-list">
              {lastClean.failedItems.slice(0, 4).map(([p, reason], idx) => (
                <li key={idx}>
                  <code>{p}</code>
                  <span>{reason}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null;

    const emptySheet = (
      <div className="empty-sheet glass-sheet">
        {lastClean ? (
          <>
            <span className="done-badge" aria-hidden="true">
              <Icon name="check" />
            </span>
            <b>
              {lastClean.failedCount && lastClean.failedCount > 0
                ? `部分清理完成（失败 ${lastClean.failedCount} 个）`
                : lastClean.deletedFiles > 0
                  ? lastClean.deleteMode === 'recycle'
                    ? `已移入回收站 ${fmtBytes(lastClean.freedBytes)}`
                    : `清理完成，已释放 ${fmtBytes(lastClean.freedBytes)}`
                  : (lastClean.skippedCount ?? 0) > 0
                    ? '目标文件正被占用，已安全跳过'
                    : '清理完成'}
            </b>
            <p>
              {lastClean.failedCount && lastClean.failedCount > 0
                ? `已处理 ${lastClean.deletedFiles.toLocaleString()} 个文件，失败明细请查看上方提示或「设置 → 清理记录」。`
                : lastClean.deletedFiles > 0
                  ? `共处理 ${lastClean.deletedFiles.toLocaleString()} 个文件，明细已保存在「设置 → 清理记录」。`
                  : (lastClean.skippedCount ?? 0) > 0
                    ? '关闭正在使用这些缓存的软件后可重新扫描清理。'
                    : '当前可安全清理的垃圾已清空，需要时可随时重新扫描。'}
            </p>
          </>
        ) : (
          <>
            <b>{cat === 'agent' ? '当前暂无 AI 推荐项' : '当前非常干净'}</b>
            <p>
              {cat === 'agent'
                ? '你可以让右侧 AI 助手排查陌生目录，核实后会把可删项放到这里。'
                : '系统垃圾、软件缓存与无效快捷方式均未发现可清理项；如需深挖微信/游戏/大文件，可点左侧「深度清理」。'}
            </p>
          </>
        )}
      </div>
    );

    if (cat === 'agent') {
      const c = scan.categories.find((x) => x.id === 'agent');
      const items = c?.items ?? [];
      const selectable = items.filter((i) => !i.pending);
      const selectedCount = selectable.filter((i) => checked[i.id]).length;
      const totalMb = selectable.reduce((s, i) => {
        if (!doneSet) return s + i.mb;
        return s + Math.max(0, i.mb - itemCleanedMb(i, doneSet, cleanItemStats[i.id]));
      }, 0);
      const allOn = selectable.length > 0 && selectedCount === selectable.length;

      return (
        <div className="view-pad">
          {failBanner}
          <div className="sec-head">
            <h3>
              {c?.name ?? 'AI 推荐'}
              <span>
                {totalMb > 0 ? `${fmtSize(totalMb)} · ` : ''}
                {CAT_DESC.agent}
              </span>
            </h3>
            <div className="sec-acts">
              {selectable.length > 0 && !busy ? (
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => toggleAllInCat('agent', !allOn)}
                >
                  {allOn ? '取消全选' : `全选 (${selectable.length})`}
                </button>
              ) : null}
              {items.length > 0 && !busy ? (
                <button type="button" className="link-btn danger" onClick={clearAgentProposals}>
                  清空建议
                </button>
              ) : null}
            </div>
          </div>

          {items.length === 0 ? emptySheet : <div className="glass-sheet">{items.map(renderItemRow)}</div>}

          <div className="view-footnote">
            提示：AI 推荐项默认不勾选，点击任意一项可展开查看路径和删后影响。
          </div>
        </div>
      );
    }

    const quickOrder = ['sys', 'app', 'lnk', 'big'];
    const quickGroups = quickOrder
      .map((id) => scan.categories.find((x) => x.id === id))
      .filter((c): c is NonNullable<typeof c> => !!c && c.items.length > 0);
    const regCat = scan.categories.find((x) => x.id === 'reg');
    const regItems = regCat?.items ?? [];
    const regCount = regItems.reduce((s, i) => s + Math.max(1, i.files), 0);

    return (
      <div className="view-pad">
        {failBanner}

        {quickGroups.length === 0 ? (
          emptySheet
        ) : (
          quickGroups.map((g) => {
            const selectable = g.items.filter((i) => !i.pending);
            const selectedCount = selectable.filter((i) => checked[i.id]).length;
            const groupMb = selectable.reduce((s, i) => {
              if (!doneSet) return s + i.mb;
              return s + Math.max(0, i.mb - itemCleanedMb(i, doneSet, cleanItemStats[i.id]));
            }, 0);
            const groupCount =
              g.id === 'lnk'
                ? g.items
                    .filter((i) => !doneSet || !doneSet.has(i.id))
                    .reduce((s, i) => s + i.files, 0)
                : 0;
            const allOn = selectable.length > 0 && selectedCount === selectable.length;
            const summaryTxt =
              groupMb > 0
                ? fmtSize(groupMb)
                : groupCount > 0
                  ? `${groupCount} 项`
                  : '';

            return (
              <section className="clean-group-block" key={g.id}>
                <div className="sec-head">
                  <h3>
                    {g.name}
                    <span>
                      {summaryTxt ? `${summaryTxt} · ` : ''}
                      {CAT_DESC[g.id] ?? ''}
                    </span>
                  </h3>
                  <div className="sec-acts">
                    {selectable.length > 0 && !busy ? (
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() => toggleAllInCat(g.id, !allOn)}
                      >
                        {allOn ? '取消全选' : `全选 (${selectable.length})`}
                      </button>
                    ) : null}
                  </div>
                </div>
                <div className="glass-sheet">{g.items.map(renderItemRow)}</div>
              </section>
            );
          })
        )}

        {regItems.length > 0 ? (
          <div className="reg-disclosure">
            <button
              type="button"
              className={`reg-disclosure-btn ${showReg ? 'open' : ''}`}
              onClick={() => setShowReg((v) => !v)}
              aria-expanded={showReg}
            >
              <span>
                只读参考：发现 {regCount} 项软件卸载残留记录（为防影响系统，仅作展示不删除）
              </span>
              <Icon name="chev" className="reg-chev" />
            </button>
            {showReg ? <div className="glass-sheet">{regItems.map(renderItemRow)}</div> : null}
          </div>
        ) : null}

        <div className="view-footnote">
          提示：点击任意一项可展开查看路径；系统垃圾、软件缓存与无效快捷方式已合并展示，聊天记录与个人文件不会被自动勾选。
        </div>
      </div>
    );
  };

  const renderContent = () => {
    if (cat === 'deep') return <DeepCleanView />;
    if (cat === 'diagnose') return <DiagnoseView />;
    if (cat === 'booster') return <BoosterView variant="page" />;
    if (cat === 'apps') return <AppsView />;
    if (cat === 'startup') return <StartupView />;
    return renderCleanList();
  };

  const showHero = !['deep', 'diagnose', 'booster', 'apps', 'startup'].includes(cat);

  return (
    <main className="main">
      {showHero ? <TopBar /> : null}
      {error && showHero ? <div className="errbar inline-err">{error}</div> : null}
      <div className="main-scroll">
        <div key={cat} className="view-enter">
          {renderContent()}
        </div>
      </div>
    </main>
  );
}
