import { Fragment, memo, useCallback, useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { api } from '../api';
import { driveOfPath } from '../lib/aiSession';
import { resolveProviderModelControls, sanitizeEffortForLevels } from '../lib/aiModels';
import { tx, useI18n } from '../lib/i18n';
import { locToolName } from '../lib/localizeData';
import { applyPointerGlow } from '../lib/motion';
import {
  providerSupportsImages,
  resolveActiveProvider,
  useStore,
  type ChatEntry,
} from '../state/store';
import { fmtSize, type Proposal, type UninstallProposal } from '../types';
import { EffortControl } from './EffortControl';
import { Icon } from './Icons';
import { ModelPicker } from './ModelPicker';

function getChips(t: (zh: string, en: string) => string) {
  return [
    {
      icon: 'harddrive',
      label: t('深挖 C 盘能删的', 'Inspect C: Drive'),
      sub: t('全面排查 C 盘软件缓存、更新包与离线数据', 'Find C: caches, old updaters & site data'),
      prompt: t(
        '请重点深挖我 C 盘里所有软件沉淀的缓存、旧更新安装包（*-updater）、浏览器大站离线存储（WebStorage/IndexedDB）、腾讯/社交软件运行缓存、LocalLow、.cache 与 AI 历史产物，用大白话极简按「放心删 / 建议删 / 别乱删」汇报，把全部真实可清理子目录尽可能全地放进左侧「AI 推荐」，不常用大软件给出官方卸载卡片。',
        'Inspect my C: drive for large app caches, old *-updater installers, browser offline data, chat caches, and .cache / AI histories. Summarize concisely into Safe / Suggested / Keep and queue cleanable folders into AI Picks, plus official uninstall cards for large unused apps.',
      ),
    },
    {
      icon: 'search',
      label: t('全盘看看能删啥', 'Scan All Drives'),
      sub: t('跨 C/D/E 盘查大缓存与大文件', 'Find big caches & files across C/D/E'),
      prompt: t(
        '请帮我全盘排查占用大的缓存和大文件，用大白话极简按「放心删 / 建议删 / 别乱删」告诉我结论，能删的直接放到左侧「AI 推荐」，不常用大软件给出官方卸载卡片。',
        'Scan all drives for large caches and big files. Give a concise Safe / Suggested / Keep summary, add cleanable folders to AI Picks, and suggest official uninstall cards for large unused apps.',
      ),
    },
    {
      icon: 'shield',
      label: t('微信 / QQ / 飞书', 'Chat Apps'),
      sub: t('分清能删缓存与聊天记录', 'Separate safe caches from chat history'),
      prompt: t(
        '请帮我查一下微信、QQ、飞书、企业微信在 C 盘和其他盘各占了多大空间，用大白话精简告诉我哪些缓存能放心删、哪些图片视频和本地文字聊天记录可按需清，把可删项直接放到左侧「AI 推荐」。',
        'Check how much space chat apps (WeChat, QQ, Discord, Slack, Teams, Feishu) use across my drives. Separate safe caches from photos/videos and chat databases, and queue safe items into AI Picks.',
      ),
    },
    {
      icon: 'move',
      label: t('哪些软件可卸载', 'Apps to Uninstall'),
      sub: t('找出大体积不常用软件并官方卸载', 'Find large apps with official uninstallers'),
      prompt: t(
        '请帮我看看有哪些体积大又不常用的软件，适合卸载的精简列出并直接给官方卸载卡片。',
        'Review my installed apps and list large, rarely-used apps that are safe to remove, with official uninstall cards.',
      ),
    },
  ];
}

const PATH_RE = /(?:[A-Za-z]:\\|<用户目录>\\|%[A-Za-z0-9_]+%\\)/;

function renderInlineMarkdown(text: string, allowBold = true): React.ReactNode {
  const re = allowBold
    ? /(\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)|\*\*[^*\n]+\*\*|`[^`\n]+`)/g
    : /(\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)|`[^`\n]+`)/g;
  const parts = text.split(re);
  return parts.map((part, i) => {
    const lm = part.match(/^\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)$/);
    if (lm) {
      const [, label, href] = lm;
      return (
        <button
          key={i}
          type="button"
          className="msg-link"
          title={href}
          onClick={() => {
            api.openExternalUrl(href).catch((e) => useStore.getState().toast_(String(e)));
          }}
        >
          {label}
          <Icon name="external" />
        </button>
      );
    }
    if (allowBold && part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={i}>{renderInlineMarkdown(part.slice(2, -2), false)}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code key={i} className="msg-code">
          {part.slice(1, -1)}
        </code>
      );
    }
    return part;
  });
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

function isTableDivider(line: string): boolean {
  const t = line.trim();
  return t.includes('|') && /^\|?[\s:|\-]+\|?$/.test(t) && t.includes('-');
}

function renderMarkdown(text: string) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const nodes: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed) {
      i++;
      continue;
    }

    // 围栏代码块（支持 ```lang ... ```；流式期间自动隐藏 cleaner-proposals / cleaner-uninstall 原始 JSON 块）
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim().toLowerCase();
      const isHiddenBlock = lang.startsWith('cleaner-proposals') || lang.startsWith('cleaner-uninstall');
      i++;
      const codeLines: string[] = [];
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length && lines[i].trim().startsWith('```')) {
        i++;
      }
      if (!isHiddenBlock && codeLines.length > 0) {
        nodes.push(
          <pre className="msg-pre" key={`pre_${i}`}>
            {lang ? <span className="msg-pre-lang">{lang}</span> : null}
            <code>{codeLines.join('\n')}</code>
          </pre>,
        );
      }
      continue;
    }

    if (trimmed.includes('|') && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
      const headers = splitTableRow(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim().length > 1) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      nodes.push(
        <div className="msg-table-wrap" key={`t_${i}`}>
          <table className="msg-table">
            <thead>
              <tr>
                {headers.map((h, hi) => (
                  <th key={hi}>{renderInlineMarkdown(h)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {headers.map((_, ci) => (
                    <td key={ci}>{renderInlineMarkdown(r[ci] ?? '')}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    const hm = trimmed.match(/^#{1,4}\s+(.+)$/);
    if (hm) {
      nodes.push(
        <div className="msg-h" key={`h_${i}`}>
          {renderInlineMarkdown(hm[1])}
        </div>,
      );
      i++;
      continue;
    }

    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*•]\s+/, ''));
        i++;
      }
      nodes.push(
        <ul className="msg-ul" key={`u_${i}`}>
          {items.map((it, ii) => (
            <li key={ii}>{renderInlineMarkdown(it)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i++;
      }
      nodes.push(
        <ol className="msg-ol" key={`o_${i}`}>
          {items.map((it, ii) => (
            <li key={ii}>{renderInlineMarkdown(it)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    const para: string[] = [];
    while (i < lines.length) {
      const t = lines[i].trim();
      if (
        !t ||
        t.startsWith('```') ||
        /^#{1,4}\s+/.test(t) ||
        /^[-*•]\s+/.test(t) ||
        /^\d+\.\s+/.test(t) ||
        (t.includes('|') && i + 1 < lines.length && isTableDivider(lines[i + 1]))
      ) {
        break;
      }
      para.push(lines[i]);
      i++;
    }
    nodes.push(
      <p className="msg-p" key={`p_${i}`}>
        {para.map((pl, pi) => (
          <Fragment key={pi}>
            {pi > 0 ? <br /> : null}
            {renderInlineMarkdown(pl)}
          </Fragment>
        ))}
      </p>,
    );
  }

  return nodes;
}

const MAX_IMAGES = 4;
const MAX_RAW_FILE_BYTES = 20 * 1024 * 1024;
const MAX_IMG_EDGE = 1600;
const ALLOWED_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error(tx('读取图片失败', 'Failed to read image')));
    };
    reader.onerror = () => reject(new Error(tx('读取图片失败', 'Failed to read image')));
    reader.readAsDataURL(file);
  });
}

async function prepareImageFile(file: File): Promise<string> {
  const mime = (file.type || '').toLowerCase();
  if (!mime.startsWith('image/')) {
    throw new Error(tx('仅支持 PNG、JPG、WEBP 或 GIF 图片', 'Only PNG, JPG, WEBP, or GIF images are supported'));
  }
  if (file.size > MAX_RAW_FILE_BYTES) {
    throw new Error(tx('图片过大（超过 20 MB），请截取需要分析的区域后再发', 'Image exceeds 20 MB limit — please crop it smaller'));
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(tx('无法解析该图片文件', 'Could not decode image file')));
      el.src = url;
    });
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    if (w <= 0 || h <= 0) {
      throw new Error(tx('图片尺寸无效', 'Invalid image dimensions'));
    }
    const maxSide = Math.max(w, h);
    if (ALLOWED_MIMES.has(mime) && maxSide <= MAX_IMG_EDGE && file.size <= 900 * 1024) {
      return await readFileAsDataUrl(file);
    }
    const scale = maxSide > MAX_IMG_EDGE ? MAX_IMG_EDGE / maxSide : 1;
    const cw = Math.max(1, Math.round(w * scale));
    const ch = Math.max(1, Math.round(h * scale));
    const canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return await readFileAsDataUrl(file);
    }
    ctx.drawImage(img, 0, 0, cw, ch);
    const png = canvas.toDataURL('image/png');
    if (png.length <= 1_900_000) {
      return png;
    }
    const jpg = canvas.toDataURL('image/jpeg', 0.86);
    if (jpg.length <= 5_400_000) {
      return jpg;
    }
    return canvas.toDataURL('image/jpeg', 0.72);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function ThinkingIndicator({
  activeTool,
  activeStatus,
}: {
  activeTool: string | null;
  activeStatus: string | null;
}) {
  const { t, isEn } = useI18n();
  const [elapsed, setElapsed] = useState(0);
  const thinkStages = isEn
    ? [
        'Thinking…',
        'Checking what is safe to delete…',
        'Excluding system & important files…',
        'Preparing concise suggestions…',
      ]
    : [
        '正在思考中…',
        '正在核对哪些可以放心删…',
        '正在排除系统和重要文件…',
        '正在整理精简清理建议…',
      ];

  useEffect(() => {
    setElapsed(0);
    const timer = window.setInterval(() => {
      setElapsed((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  let stage = !isEn ? activeStatus?.trim() || '' : '';
  if (!stage) {
    if (activeTool === 'cli_snapshot') {
      stage =
        elapsed >= 4
          ? t('正在核对各目录体积与软件分布…', 'Measuring folders & installed apps…')
          : t('正在读取目录与磁盘占用…', 'Reading disk usage snapshot…');
    } else if (activeTool === 'get_deep_scan_summary') {
      stage = t('正在全盘扫描缓存与大文件…', 'Scanning caches & large files…');
    } else if (activeTool === 'inspect_directory') {
      stage = t('正在查看目录占用情况…', 'Inspecting folder size…');
    } else if (activeTool === 'propose_cleanup_items') {
      stage = t('正在核验路径并加入左侧推荐…', 'Verifying paths & queuing suggestions…');
    } else {
      stage = thinkStages[Math.floor(elapsed / 4) % thinkStages.length];
    }
  } else if (elapsed >= 6 && stage.includes('分析')) {
    stage = thinkStages[1 + (Math.floor((elapsed - 6) / 5) % (thinkStages.length - 1))];
  }

  return (
    <div className="think-box" role="status" aria-live="polite">
      <div className="think-head">
        <span className="think-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span className="think-label">{stage}</span>
        <span className="think-time">{elapsed > 0 ? `${elapsed}s` : t('运行中', 'Live')}</span>
      </div>
      <div className="think-bars" aria-hidden="true">
        <i style={{ width: '82%' }} />
        <i style={{ width: '58%' }} />
      </div>
    </div>
  );
}

interface ChatMessageItemProps {
  m: ChatEntry;
  activeTool: string | null;
  activeStatus: string | null;
  connected: boolean;
  sending: boolean;
  isExtracting: boolean;
  extractDisabled: boolean;
  confirmUninstKey: string | null;
  busyUninstKey: string | null;
  launchedUninst: Record<string, boolean>;
  onPreviewImg: (src: string) => void;
  onConfirmUninstKey: (key: string | null) => void;
  onLaunchUninstall: (rowKey: string, u: UninstallProposal) => void;
  onExtract: (msgId: string) => void;
  onJumpAgent: (msgProposals?: Proposal[]) => void;
  onJumpApps: () => void;
  onCopy: (content: string) => void;
  onDelete: (msgId: string) => void;
  onRetry?: () => void;
}

const ChatMessageItem = memo(function ChatMessageItem({
  m,
  activeTool,
  activeStatus,
  connected,
  sending,
  isExtracting,
  extractDisabled,
  confirmUninstKey,
  busyUninstKey,
  launchedUninst,
  onPreviewImg,
  onConfirmUninstKey,
  onLaunchUninstall,
  onExtract,
  onJumpAgent,
  onJumpApps,
  onCopy,
  onDelete,
  onRetry,
}: ChatMessageItemProps) {
  const { t, isEn } = useI18n();
  const uniqueTools = m.tools ? Array.from(new Set(m.tools)) : [];
  const props = m.proposals ?? [];
  const hasProposals = props.length > 0;
  const propTotalMb = props.reduce((s, p) => s + p.mb, 0);
  const uninsts = m.uninstallProposals ?? [];
  const canExtract =
    m.id !== 'welcome' &&
    m.role === 'ai' &&
    !m.streaming &&
    !m.error &&
    PATH_RE.test(m.content) &&
    connected;

  return (
    <div className={`msg ${m.role} ${m.error ? 'err' : ''}`}>
      {uniqueTools.length > 0 ? (
        <div className="tools">
          {uniqueTools.map((tl) => {
            const isLive = m.streaming && activeTool === tl;
            return (
              <span key={tl} className={isLive ? 'live' : ''}>
                {isLive ? <i className="tool-live-dot" aria-hidden="true" /> : null}
                {locToolName(tl, isEn)}
              </span>
            );
          })}
        </div>
      ) : null}
      {m.images && m.images.length > 0 ? (
        <div className="msg-imgs">
          {m.images.map((src, idx) => (
            <button
              key={idx}
              type="button"
              className="msg-thumb"
              onClick={() => onPreviewImg(src)}
              title={t('点击查看大图', 'Click to preview')}
            >
              <img src={src} alt={t(`截图 ${idx + 1}`, `Screenshot ${idx + 1}`)} />
            </button>
          ))}
        </div>
      ) : m.imageCount && m.imageCount > 0 ? (
        <div className="msg-img-meta">
          <Icon name="image" />
          <span>
            {t(
              `曾附带 ${m.imageCount} 张截图（仅保留文字记录）`,
              `Had ${m.imageCount} screenshot(s) (text only kept)`,
            )}
          </span>
        </div>
      ) : null}
      <div className="msg-body">
        {m.streaming && !m.content ? (
          <ThinkingIndicator activeTool={activeTool} activeStatus={activeStatus} />
        ) : (
          <>
            {m.role === 'ai'
              ? renderMarkdown(
                  m.id === 'welcome' && isEn
                    ? 'Hi! I can help you check which caches are safe to delete, why C: is filling up, or which apps can be safely uninstalled. I am read-only and never delete files automatically.'
                    : m.content,
                )
              : renderInlineMarkdown(m.content)}
            {m.streaming ? (
              activeStatus ? (
                <div className="think-inline">
                  <span className="think-dots" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                  <span>{isEn ? 'Working…' : activeStatus}</span>
                </div>
              ) : (
                <span className="stream-caret" />
              )
            ) : null}
          </>
        )}
      </div>
      {uninsts.length > 0 ? (
        <div className="uninst-card">
          <div className="uninst-head">
            {t('已核对的官方卸载入口（点选确认后才启动）', 'Verified official uninstallers (runs only after confirmation)')}
          </div>
          {uninsts.map((u) => {
            const rk = `${m.id}:${u.appId}`;
            const asking = confirmUninstKey === rk;
            const busy = busyUninstKey === rk;
            const done = !!launchedUninst[rk];
            const sub = [u.publisher, u.sizeText !== '未知' ? u.sizeText : '']
              .filter(Boolean)
              .join(' · ');
            return (
              <div key={u.appId} className="uninst-row">
                <div className="uninst-info">
                  <b>{u.name}</b>
                  {sub ? <span>{sub}</span> : null}
                  <p>{u.reason}</p>
                </div>
                <div className="uninst-acts">
                  {done ? (
                    <span className="tag safe">{t('已唤起', 'Launched')}</span>
                  ) : u.canUninstall && asking ? (
                    <>
                      <button
                        type="button"
                        className="mini-glass"
                        disabled={busy}
                        onClick={() => onConfirmUninstKey(null)}
                      >
                        {t('取消', 'Cancel')}
                      </button>
                      <button
                        type="button"
                        className="mini-danger"
                        disabled={busy}
                        onClick={() => onLaunchUninstall(rk, u)}
                      >
                        {busy ? t('启动中…', 'Starting…') : t('确认启动', 'Confirm')}
                      </button>
                    </>
                  ) : u.canUninstall ? (
                    <button
                      type="button"
                      className="mini-danger"
                      disabled={!!busyUninstKey}
                      onClick={() => onConfirmUninstKey(rk)}
                      title={u.uninstallHint || t('通过安全白名单接口启动官方卸载程序', 'Launch official uninstaller')}
                    >
                      {t('官方卸载', 'Uninstall')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="mini-glass"
                      onClick={() => onLaunchUninstall(rk, u)}
                      title={u.uninstallHint || t('复制软件名并打开系统已安装的应用', 'Copy name & open Windows Installed Apps')}
                    >
                      {t('系统应用卸载', 'Windows Apps')}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
      {hasProposals ? (
        <div className="prop-card">
          <div className="prop-preview">
            {props.slice(0, 4).map((p) => (
              <div className="prop-row" key={p.id} title={p.path}>
                <span>{p.name}</span>
                <b>{p.tot}</b>
              </div>
            ))}
            {props.length > 4 ? (
              <div className="prop-more">{t(`另有 ${props.length - 4} 项`, `+${props.length - 4} more`)}</div>
            ) : null}
          </div>
          <button type="button" className="proposal-link ready" onClick={() => onJumpAgent(props)}>
            <span>
              {t(`查看「AI 推荐」· ${props.length} 项`, `Open AI Picks · ${props.length} items`)}
              {propTotalMb > 0 ? ` (${fmtSize(propTotalMb)})` : ''}
            </span>
            <Icon name="chev" className="rot-r" />
          </button>
        </div>
      ) : canExtract ? (
        <>
          <button
            type="button"
            className="proposal-link"
            disabled={sending || extractDisabled}
            onClick={() => onExtract(m.id)}
          >
            <span className="prop-btn-lbl">
              {isExtracting ? <i className="tag-dot" aria-hidden="true" /> : null}
              {isExtracting
                ? t('正在核验路径并实测大小…', 'Verifying paths & sizes…')
                : t('加入可清理项到左侧「AI 推荐」', 'Queue Cleanable Paths to AI Picks')}
            </span>
            {!isExtracting ? <Icon name="plus" className="act-ico" /> : null}
          </button>
          {m.extractNote ? (
            <div className="extract-note">
              <div>{m.extractNote}</div>
              {m.extractReasons && m.extractReasons.length > 0 ? (
                <ul>
                  {m.extractReasons.map((r, ri) => (
                    <li key={ri}>{r}</li>
                  ))}
                </ul>
              ) : null}
              {m.suggestApps ? (
                <button type="button" className="inline-link" onClick={onJumpApps}>
                  {t('前往左侧「软件卸载」安全卸载 →', 'Go to Uninstaller →')}
                </button>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}
      {m.id !== 'welcome' && !m.streaming ? (
        <div className="msg-acts">
          {m.content.trim() ? (
            <button
              type="button"
              className="msg-act-btn"
              onClick={() => onCopy(m.content)}
              title={t('复制消息内容', 'Copy message')}
            >
              {t('复制', 'Copy')}
            </button>
          ) : null}
          {onRetry && !sending ? (
            <button
              type="button"
              className="msg-act-btn retry"
              onClick={onRetry}
              title={t('移除此条失败回复并使用原提问重新生成', 'Retry with original prompt')}
            >
              {t('重试', 'Retry')}
            </button>
          ) : null}
          {!sending ? (
            <button
              type="button"
              className="msg-act-btn del"
              onClick={() => onDelete(m.id)}
              title={t('删除这条消息（可撤销）', 'Delete this message (undoable)')}
            >
              {t('删除', 'Delete')}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
});

export function ChatPanel() {
  const { t, isEn } = useI18n();
  const chips = getChips(t);
  const {
    chat,
    sending,
    extractingMsgId,
    activeTool,
    activeStatus,
    settings,
    agents,
    models,
    sendChat,
    stopChat,
    deleteChatMessage,
    retryChatMessage,
    clearChat,
    extractProposalsForMessage,
    setModel,
    setEffort,
    setCat,
    setAgentDriveFilter,
    showSettings,
    toast_,
    chatCollapsed,
  } = useStore(
    useShallow((s) => ({
      chat: s.chat,
      sending: s.sending,
      extractingMsgId: s.extractingMsgId,
      activeTool: s.activeTool,
      activeStatus: s.activeStatus,
      settings: s.settings,
      agents: s.agents,
      models: s.models,
      sendChat: s.sendChat,
      stopChat: s.stopChat,
      deleteChatMessage: s.deleteChatMessage,
      retryChatMessage: s.retryChatMessage,
      clearChat: s.clearChat,
      extractProposalsForMessage: s.extractProposalsForMessage,
      setModel: s.setModel,
      setEffort: s.setEffort,
      setCat: s.setCat,
      setAgentDriveFilter: s.setAgentDriveFilter,
      showSettings: s.showSettings,
      toast_: s.toast_,
      chatCollapsed: s.chatCollapsed,
    })),
  );
  const [text, setText] = useState('');
  const [images, setImages] = useState<string[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [previewImg, setPreviewImg] = useState<string | null>(null);
  const [confirmUninstKey, setConfirmUninstKey] = useState<string | null>(null);
  const [busyUninstKey, setBusyUninstKey] = useState<string | null>(null);
  const [launchedUninst, setLaunchedUninst] = useState<Record<string, boolean>>({});
  const [dragging, setDragging] = useState(false);

  const launchSuggestedUninstall = useCallback(
    async (rowKey: string, u: UninstallProposal) => {
      if (busyUninstKey) return;
      if (!u.canUninstall) {
        try {
          await navigator.clipboard.writeText(u.name);
        } catch {
          /* ignore */
        }
        api
          .openSystemTool('installed_apps')
          .then(() =>
            toast_(
              tx(
                `已复制「${u.name}」，在系统应用页粘贴搜索即可卸载`,
                `Copied "${u.name}" — paste it in Windows Installed Apps to uninstall`,
              ),
            ),
          )
          .catch((e) => toast_(String(e)));
        return;
      }
      setBusyUninstKey(rowKey);
      try {
        const msg = await api.uninstallApp(u.appId);
        setConfirmUninstKey(null);
        setLaunchedUninst((prev) => ({ ...prev, [rowKey]: true }));
        toast_(msg);
        void useStore.getState().refreshApps();
      } catch (e) {
        toast_(String(e));
      } finally {
        setBusyUninstKey(null);
      }
    },
    [busyUninstKey, toast_],
  );

  const onJumpAgent = useCallback(
    (msgProposals?: Proposal[]) => {
      const scan = useStore.getState().scan;
      const agentItems = scan?.categories.find((c) => c.id === 'agent')?.items ?? [];
      if (agentItems.length > 0) {
        const drives = Array.from(
          new Set((msgProposals ?? []).map((p) => driveOfPath(p.path)).filter((d) => d.length === 2)),
        );
        if (drives.length === 1 && agentItems.some((it) => driveOfPath(it.path) === drives[0])) {
          setAgentDriveFilter(drives[0]);
        } else if (drives.length > 1) {
          setAgentDriveFilter('ALL');
        }
        setCat('agent');
      } else {
        toast_(tx('左侧「AI 推荐」已清空或已清理完成', 'AI Picks is already empty or cleaned'));
      }
    },
    [setAgentDriveFilter, setCat, toast_],
  );

  const onJumpApps = useCallback(() => {
    setCat('apps');
  }, [setCat]);

  const msgsRef = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const nearBottomRef = useRef(true);
  const prevScrollTopRef = useRef(0);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  const onCopyMsg = useCallback(
    (content: string) => {
      if (!navigator.clipboard) {
        toast_(tx('当前环境暂不支持自动复制', 'Clipboard copy not supported'));
        return;
      }
      navigator.clipboard
        .writeText(content)
        .then(() => toast_(tx('已复制到剪贴板', 'Copied to clipboard')))
        .catch(() => toast_(tx('复制失败', 'Copy failed')));
    },
    [toast_],
  );

  useEffect(() => {
    if (!previewImg) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPreviewImg(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [previewImg]);

  const addImageFiles = async (rawFiles: File[]) => {
    const imgFiles = rawFiles.filter((f) => (f.type || '').toLowerCase().startsWith('image/'));
    if (imgFiles.length === 0) {
      if (rawFiles.length > 0) {
        toast_(tx('仅支持附加 PNG / JPG / WebP / GIF 图片截图', 'Only PNG / JPG / WebP / GIF images are supported'));
      }
      return;
    }
    const curProv = resolveActiveProvider(
      useStore.getState().settings,
      useStore.getState().agents,
    );
    if (!providerSupportsImages(curProv)) {
      toast_(
        curProv.connected
          ? tx(
              `当前连接的 ${curProv.label} 暂不支持看图，直接复制粘贴文件夹路径或名称发给我就行`,
              `${curProv.label} doesn't support images — paste the folder path or name instead`,
            )
          : tx('请先连接 AI 助手后再发送截图', 'Connect an AI provider first to send screenshots'),
      );
      return;
    }
    const remain = MAX_IMAGES - images.length;
    if (remain <= 0) {
      toast_(tx(`单条消息最多附加 ${MAX_IMAGES} 张截图`, `Up to ${MAX_IMAGES} images per message`));
      return;
    }
    const picked = imgFiles.slice(0, remain);
    if (imgFiles.length > remain) {
      toast_(
        tx(
          `单条消息最多附加 ${MAX_IMAGES} 张截图，已自动取前 ${remain} 张`,
          `Up to ${MAX_IMAGES} images allowed; added the first ${remain}`,
        ),
      );
    }
    const nextUrls: string[] = [];
    let firstErr = '';
    for (const f of picked) {
      try {
        nextUrls.push(await prepareImageFile(f));
      } catch (err) {
        if (!firstErr) firstErr = err instanceof Error ? err.message : String(err);
      }
    }
    if (nextUrls.length > 0) {
      setImages((prev) => [...prev, ...nextUrls].slice(0, MAX_IMAGES));
    }
    if (firstErr) {
      toast_(firstErr);
    }
  };

  useEffect(() => {
    const applyClamped = () => {
      if (useStore.getState().chatCollapsed) {
        document.documentElement.style.setProperty('--chat-w', '0px');
        return;
      }
      const maxW =
        window.innerWidth <= 1120
          ? Math.min(310, Math.max(260, window.innerWidth - 620))
          : Math.min(580, Math.max(280, window.innerWidth - 580));
      let preferred = window.innerWidth <= 1120 ? 290 : 376;
      try {
        const saved = Number(window.localStorage.getItem('cleaner.chatWidth'));
        if (Number.isFinite(saved) && saved >= 260) {
          preferred = saved;
        }
      } catch {
        /* ignore */
      }
      const clamped = Math.round(Math.min(maxW, Math.max(260, preferred)));
      document.documentElement.style.setProperty('--chat-w', `${clamped}px`);
    };
    applyClamped();
    window.addEventListener('resize', applyClamped);
    return () => {
      window.removeEventListener('resize', applyClamped);
      dragCleanupRef.current?.();
    };
  }, []);

  useEffect(() => {
    const el = taRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(180, Math.max(46, el.scrollHeight))}px`;
  }, [text]);

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragCleanupRef.current?.();
    window.dispatchEvent(new Event('cleara:chat-drag-start'));
    const startX = e.clientX;
    const aside = e.currentTarget.parentElement as HTMLElement | null;
    const startW = aside ? aside.getBoundingClientRect().width : 376;
    let lastRawW = startW;
    setDragging(true);
    const onMove = (ev: PointerEvent) => {
      const maxW = Math.min(580, Math.max(280, window.innerWidth - 580));
      lastRawW = startW + (startX - ev.clientX);
      if (lastRawW < 280) {
        // 连续阻尼磁吸区（280px 往下平滑压缩，消除 220px 处突跳断层）
        const visualW = Math.round(Math.max(140, 280 - (280 - lastRawW) * 0.65));
        document.documentElement.style.setProperty('--chat-w', `${visualW}px`);
      } else {
        const next = Math.round(Math.min(maxW, lastRawW));
        document.documentElement.style.setProperty('--chat-w', `${next}px`);
      }
    };
    const cleanupOnly = () => {
      setDragging(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      dragCleanupRef.current = null;
    };
    const finish = () => {
      cleanupOnly();
      if (lastRawW < 220) {
        useStore.getState().setChatCollapsed(true);
        return;
      }
      const maxW = Math.min(580, Math.max(280, window.innerWidth - 580));
      const finalW = Math.round(Math.min(maxW, Math.max(280, lastRawW)));
      document.documentElement.style.setProperty('--chat-w', `${finalW}px`);
      try {
        window.localStorage.setItem('cleaner.chatWidth', String(finalW));
      } catch {
        /* ignore */
      }
    };
    dragCleanupRef.current = cleanupOnly;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  };

  const resetChatWidth = () => {
    const maxW = Math.min(580, Math.max(280, window.innerWidth - 580));
    const defW = Math.round(Math.min(maxW, 376));
    document.documentElement.style.setProperty('--chat-w', `${defW}px`);
    try {
      window.localStorage.setItem('cleaner.chatWidth', String(defW));
    } catch {
      /* ignore */
    }
  };

  const handleScroll = () => {
    const el = msgsRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    // 用户主动向上滚动时立即解除底部吸附，绝不在流式输出期间抢夺滚轮
    if (el.scrollTop < prevScrollTopRef.current - 4 && dist > 20) {
      nearBottomRef.current = false;
    } else if (dist < 36) {
      nearBottomRef.current = true;
    }
    prevScrollTopRef.current = el.scrollTop;
    const shouldShow = dist > 110;
    setShowScrollBottom((prev) => (prev === shouldShow ? prev : shouldShow));
  };

  const scrollToBottom = useCallback(() => {
    nearBottomRef.current = true;
    setShowScrollBottom(false);
    end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, []);

  const lastMsg = chat[chat.length - 1];
  const lastLen = lastMsg?.content.length ?? 0;
  const lastCardSig = `${lastMsg?.proposals?.length ?? 0}:${lastMsg?.uninstallProposals?.length ?? 0}:${lastMsg?.extractNote ?? ''}`;
  useEffect(() => {
    if (nearBottomRef.current) {
      end.current?.scrollIntoView({ behavior: sending ? 'auto' : 'smooth', block: 'end' });
    }
  }, [chat.length, lastLen, lastCardSig, sending]);

  const active = resolveActiveProvider(settings, agents);
  const supportsImages = providerSupportsImages(active);

  useEffect(() => {
    if (!supportsImages && images.length > 0) {
      setImages([]);
      toast_(tx('已切换至不支持识图的 AI 来源，待发送截图已自动移除', 'Switched to a text-only AI provider; attached screenshots removed'));
    }
  }, [supportsImages, images.length, toast_]);
  const {
    models: pickerModels,
    presets: pickerPresets,
    canonicalModelId,
    impliedEffort,
    effortLevels,
    defaultEffort,
    effortModelLabel,
  } = resolveProviderModelControls(active, agents, models, settings?.model ?? '');
  const showModelBar = active.connected && active.id !== 'offline' && active.id !== 'none';
  const canEffort = effortLevels.length > 0;
  const effectiveEffortValue =
    sanitizeEffortForLevels(settings?.reasoningEffort ?? '', effortLevels) ||
    sanitizeEffortForLevels(impliedEffort, effortLevels);
  const isWelcomeOnly = chat.length === 1 && chat[0]?.id === 'welcome';

  const connLabel =
    active.id === 'offline'
      ? t('已离线', 'Offline')
      : active.connected
        ? active.label
        : t('未连接', 'Not Connected');

  const canSend = !sending && active.connected && (text.trim().length > 0 || images.length > 0);

  const send = () => {
    if (!active.connected) {
      toast_(t('请先接入本机 AI 工具或配置云端模型', 'Connect a local AI tool or cloud API in Settings first'));
      showSettings(true, 'agent');
      return;
    }
    const trimmed = text.trim();
    if ((!trimmed && images.length === 0) || sending) return;
    nearBottomRef.current = true;
    setShowScrollBottom(false);
    const pending = images;
    setText('');
    setImages([]);
    void sendChat(trimmed, pending);
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const files: File[] = [];
    for (const it of items) {
      if (it.kind === 'file' && it.type.toLowerCase().startsWith('image/')) {
        const f = it.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length === 0) return;
    const plain = e.clipboardData?.getData('text/plain') ?? '';
    if (!plain.trim()) {
      e.preventDefault();
    }
    void addImageFiles(files);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length > 0) {
      void addImageFiles(files);
    }
  };

  return (
    <aside
      className={`chat ${dragging ? 'resizing' : ''}`}
      aria-label={t('AI 清理顾问', 'AI Cleanup Advisor')}
      aria-hidden={chatCollapsed}
      inert={chatCollapsed ? true : undefined}
    >
      <div
        className="chat-resizer"
        onPointerDown={startResize}
        onDoubleClick={resetChatWidth}
        title={t('拖动调整宽度；向右侧拖窄可磁吸收起，双击恢复默认宽度', 'Drag to resize; drag right to collapse; double-click to reset')}
        aria-hidden="true"
      />
      <div className="chat-head">
        <div className="chat-top">
          <div className="chat-title">
            <span className="chat-title-ico" aria-hidden="true">
              <Icon name="spark" />
            </span>
            <span>{t('AI 助手', 'AI Advisor')}</span>
            <em className="ro-tag">{t('只读顾问', 'Read-only')}</em>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {chat.length > 1 && !sending ? (
              <button
                type="button"
                className="chat-clear-btn"
                onClick={() => {
                  setImages([]);
                  clearChat();
                }}
                title={t('清空全部对话记录（不影响左侧 AI 推荐，支持一键撤销）', 'Clear all chat messages (keeps AI Picks; undoable)')}
              >
                <Icon name="trash" />
                <span>{t('清空', 'Clear')}</span>
              </button>
            ) : null}
            <button
              type="button"
              className={`conn-pill ${active.connected ? 'on' : ''}`}
              onClick={() => showSettings(true, 'agent')}
              title={
                active.connected
                  ? t(`当前使用 ${active.label}（点击前往 AI 设置切换来源）`, `Connected: ${active.label} (click to configure)`)
                  : t('点击前往设置选择 Antigravity / Codex / Magpie / 豆包 / DeepSeek', 'Click to configure local AI or cloud API')
              }
            >
              <i className="conn-dot" aria-hidden="true" />
              <span>{connLabel}</span>
            </button>
            <button
              type="button"
              className="chat-fold-btn"
              onClick={() => useStore.getState().setChatCollapsed(true)}
              title={t('收起 AI 面板 (Ctrl+J)', 'Hide AI panel (Ctrl+J)')}
              aria-label={t('收起 AI 面板', 'Hide AI panel')}
            >
              <Icon name="panelRight" />
            </button>
          </div>
        </div>

        {showModelBar ? (
          <div className="chat-controls">
            <ModelPicker
              compact
              value={canonicalModelId}
              models={pickerModels}
              defaultLabel={effortModelLabel}
              presets={pickerPresets}
              onChange={(id) => setModel(id)}
            />
            {canEffort ? (
              <EffortControl
                levels={effortLevels}
                value={effectiveEffortValue}
                defaultLevel={defaultEffort}
                modelLabel={effortModelLabel}
                onChange={(e) => setEffort(e)}
              />
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="msgs-wrap">
      <div className="msgs" ref={msgsRef} onScroll={handleScroll}>
        {isWelcomeOnly ? (
          <div className="ai-welcome-stage">
            <div className="ai-welcome-card">
              <div className="ai-welcome-orb" aria-hidden="true">
                <Icon name="spark" />
              </div>
              <h4>{t('只读全盘清理顾问', 'Read-Only Cleanup Advisor')}</h4>
              <p>
                {t(
                  '帮你看懂陌生目录、定位 C 盘暴涨原因或筛查可卸载软件。绝不自动删改任何文件，所有建议由你核对后决定。',
                  'Explains unfamiliar folders, pinpoints what fills up C:, and recommends safe removals. Never modifies files automatically.',
                )}
              </p>
              {!active.connected ? (
                <>
                  <p className="ai-offline-reassure">
                    {t(
                      '不接 AI 也 100% 免费畅用：左侧的一键清理、深度清理、内存加速、软件卸载与开机启动全部离线独立可用。',
                      '100% free & offline without AI: Quick Clean, Deep Clean, RAM Booster, Uninstaller, and Startup Manager all work independently.',
                    )}
                  </p>
                  <button
                    type="button"
                    className="ai-connect-cta"
                    onClick={() => showSettings(true, 'agent')}
                  >
                    <Icon name="spark" />
                    <span>{t('接入本机 AI 或配置云模型 →', 'Connect Local AI or Cloud API →')}</span>
                  </button>
                </>
              ) : null}
            </div>
            <div className="ai-starter-grid">
              {chips.map((c) => (
                <button
                  key={c.icon}
                  type="button"
                  className={`ai-starter-card glow-card ${!active.connected ? 'needs-setup' : ''}`}
                  disabled={sending}
                  onPointerMove={(e) => applyPointerGlow(e.currentTarget, e.clientX, e.clientY)}
                  onClick={() => {
                    if (!active.connected) {
                      toast_(t('请先接入本机 AI 或配置云端模型', 'Configure local AI or a cloud API first'));
                      showSettings(true, 'agent');
                      return;
                    }
                    nearBottomRef.current = true;
                    setShowScrollBottom(false);
                    void sendChat(c.prompt);
                  }}
                >
                  <span className="ai-starter-ico" aria-hidden="true">
                    <Icon name={c.icon} />
                  </span>
                  <div className="ai-starter-copy">
                    <b>{c.label}</b>
                    <span>{active.connected ? c.sub : t('点击去配置 AI 后即可使用', 'Click to set up AI first')}</span>
                  </div>
                </button>
              ))}
            </div>
          </div>
        ) : (
          chat.map((m, idx) => {
            const prevUser =
              m.role === 'ai' && idx > 0 && chat[idx - 1]?.role === 'me' ? chat[idx - 1] : null;
            const canRetryMsg =
              m.role === 'ai' &&
              !m.streaming &&
              !!prevUser &&
              (Boolean(m.error) || m.content.includes('已停止生成') || m.content.includes('Generation stopped'));
            return (
              <ChatMessageItem
                key={m.id}
                m={m}
                activeTool={m.streaming ? activeTool : null}
                activeStatus={m.streaming ? activeStatus : null}
                connected={active.connected}
                sending={sending}
                isExtracting={extractingMsgId === m.id}
                extractDisabled={!!extractingMsgId}
                confirmUninstKey={confirmUninstKey}
                busyUninstKey={busyUninstKey}
                launchedUninst={launchedUninst}
                onPreviewImg={setPreviewImg}
                onConfirmUninstKey={setConfirmUninstKey}
                onLaunchUninstall={launchSuggestedUninstall}
                onExtract={extractProposalsForMessage}
                onJumpAgent={onJumpAgent}
                onJumpApps={onJumpApps}
                onCopy={onCopyMsg}
                onDelete={deleteChatMessage}
                onRetry={
                  canRetryMsg && prevUser
                    ? () => {
                        nearBottomRef.current = true;
                        setShowScrollBottom(false);
                        void retryChatMessage(m.id);
                      }
                    : undefined
                }
              />
            );
          })
        )}
        <div ref={end} />
      </div>
      {!isWelcomeOnly && showScrollBottom ? (
        <button
          type="button"
          className="chat-scroll-bottom-btn"
          onClick={scrollToBottom}
          title={t('回到底部最新回复', 'Scroll to bottom')}
        >
          {t('回到底部 ↓', 'Latest ↓')}
        </button>
      ) : null}
      </div>

      <div className="chat-foot">
        {!isWelcomeOnly ? (
          <div className="chips">
            {chips.map((c) => (
              <button
                key={c.icon}
                type="button"
                className="chip"
                onClick={() => {
                  nearBottomRef.current = true;
                  void sendChat(c.prompt);
                }}
                disabled={sending || !active.connected}
              >
                {c.label}
              </button>
            ))}
          </div>
        ) : null}

        <div
          className={`composer ${dragOver ? 'drag-over' : ''}`}
          onDragOver={(e) => {
            if (Array.from(e.dataTransfer?.types ?? []).includes('Files')) {
              e.preventDefault();
              setDragOver(true);
            }
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setDragOver(false);
            }
          }}
          onDrop={handleDrop}
        >
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            multiple
            hidden
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = '';
              if (files.length > 0) {
                void addImageFiles(files);
              }
            }}
          />
          {images.length > 0 ? (
            <div className="composer-imgs" aria-label={t('待发送截图', 'Attached screenshots')}>
              {images.map((src, idx) => (
                <div key={idx} className="composer-thumb">
                  <button
                    type="button"
                    className="composer-thumb-hit"
                    onClick={() => setPreviewImg(src)}
                    title={t('点击预览大图', 'Preview')}
                  >
                    <img src={src} alt={t(`待发送截图 ${idx + 1}`, `Image ${idx + 1}`)} />
                  </button>
                  <button
                    type="button"
                    className="composer-thumb-del"
                    aria-label={t(`移除第 ${idx + 1} 张截图`, `Remove image ${idx + 1}`)}
                    onClick={() => setImages((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    <Icon name="close" />
                  </button>
                </div>
              ))}
            </div>
          ) : null}
          <textarea
            ref={taRef}
            rows={2}
            className="composer-inp"
            value={text}
            placeholder={
              active.connected
                ? supportsImages
                  ? t('问我：这个目录能删吗？（支持粘贴或拖入截图）', 'Ask me: Is this folder safe to delete? (Paste or drop screenshots)')
                  : t('问我：这个目录或软件能删吗？（直接粘贴路径或名称即可）', 'Ask me: Is this folder or app safe to remove? (Paste path or name)')
                : t('点右上角接入本机 AI 工具或云端模型', 'Click top-right to connect local AI or cloud API')
            }
            onChange={(e) => setText(e.target.value)}
            onPaste={handlePaste}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
          />
          <div className="composer-bar">
            <div className="composer-bar-left">
              <button
                type="button"
                className="img-btn"
                disabled={sending || !supportsImages || images.length >= MAX_IMAGES}
                onClick={() => fileRef.current?.click()}
                title={
                  supportsImages
                    ? t(`添加截图或图片（最多 ${MAX_IMAGES} 张，也支持 Ctrl+V 直接粘贴）`, `Attach screenshots (up to ${MAX_IMAGES}, or press Ctrl+V)`)
                    : active.connected
                      ? t(`当前 ${active.label} 暂不支持看图，可直接粘贴路径提问，或在设置中切换支持识图的模型`, `${active.label} doesn't support images`)
                      : t('连接 AI 助手后可附加截图', 'Connect an AI provider to attach screenshots')
                }
                aria-label={t('添加截图', 'Attach image')}
              >
                <Icon name="image" />
                <span>{images.length > 0 ? `${images.length}/${MAX_IMAGES}` : t('截图', 'Image')}</span>
              </button>
              <span className="composer-tip">
                {supportsImages
                  ? t('支持粘贴/拖入 · Enter 发送', 'Paste/drop image · Enter to send')
                  : t('Enter 发送 · Shift+Enter 换行', 'Enter to send · Shift+Enter newline')}
              </span>
            </div>
            {sending ? (
              <button
                type="button"
                className="stop-btn"
                onClick={stopChat}
                title={t('停止本次 AI 回复', 'Stop generating')}
                aria-label={t('停止生成', 'Stop')}
              >
                <span className="stop-sq" aria-hidden="true" />
                <span>{t('停止', 'Stop')}</span>
              </button>
            ) : (
              <button
                type="button"
                className={`send-btn ${canSend ? 'ready' : ''}`}
                onClick={send}
                disabled={!canSend}
                aria-label={t('发送', 'Send')}
              >
                <svg viewBox="0 0 16 16">
                  <path d="M8 12.5V3.5M4.2 7.2L8 3.4l3.8 3.8" />
                </svg>
              </button>
            )}
          </div>
        </div>
      </div>

      {previewImg ? (
        <div
          className="img-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={t('图片预览', 'Image preview')}
          onClick={() => setPreviewImg(null)}
        >
          <button
            type="button"
            className="img-lightbox-close"
            aria-label={t('关闭预览', 'Close preview')}
            onClick={() => setPreviewImg(null)}
          >
            <Icon name="close" />
          </button>
          <img
            src={previewImg}
            alt={t('截图大图预览', 'Image preview')}
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      ) : null}
    </aside>
  );
}
