import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../lib/i18n';
import type { ModelInfo } from '../types';
import { Icon } from './Icons';

interface Props {
  value: string;
  models: ModelInfo[];
  onChange: (id: string) => void;
  /** 当 value 为空（自动选择）时展示实际默认命中的模型名 */
  defaultLabel?: string;
  /** 预设模型快捷建议（如豆包接入点示例、DeepSeek / 智谱 / 硅基流动推荐模型） */
  presets?: { id: string; label: string }[];
  /** 紧凑模式：用于聊天面板标题栏 */
  compact?: boolean;
  disabled?: boolean;
}

function ctxText(n: number) {
  if (!n) return '';
  if (n >= 1_000_000) return `${Math.round(n / 1_000_000)}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}K`;
  return String(n);
}

export function ModelPicker({ value, models, onChange, defaultLabel, presets, compact, disabled }: Props) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  const mergedModels = useMemo(() => {
    const seen = new Set(models.map((m) => m.id));
    const extras: ModelInfo[] = (presets ?? [])
      .filter((p) => p.id && !seen.has(p.id))
      .map((p) => ({
        id: p.id,
        label: p.label,
        tools: true,
        context: 0,
        reasoning: false,
        reasoningLevels: [],
      }));
    return [...models, ...extras];
  }, [models, presets]);

  const current = mergedModels.find((m) => m.id === value);
  const label =
    current?.label ??
    (value || (defaultLabel ? t(`自动 · ${defaultLabel}`, `Auto · ${defaultLabel}`) : t('自动选择模型', 'Auto Model')));

  const list = useMemo(() => {
    const k = q.trim().toLowerCase();
    if (!k) return mergedModels;
    return mergedModels.filter(
      (m) => m.label.toLowerCase().includes(k) || m.id.toLowerCase().includes(k),
    );
  }, [mergedModels, q]);

  const trimmedQ = q.trim();
  const showManualOption =
    trimmedQ.length > 0 && !mergedModels.some((m) => m.id.toLowerCase() === trimmedQ.toLowerCase());

  useEffect(() => {
    if (!open) return;
    setQ('');
    setActive(0);
    const t = window.setTimeout(() => input.current?.focus(), 30);
    return () => window.clearTimeout(t);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const update = () => setRect(trigger.current?.getBoundingClientRect() ?? null);
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (pop.current?.contains(t) || trigger.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        window.setTimeout(() => trigger.current?.focus(), 0);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const maxActiveIdx = list.length + (showManualOption ? 1 : 0);

  useEffect(() => {
    if (!open || !pop.current) return;
    const activeEl = pop.current.querySelector<HTMLElement>('.mp-item.on');
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  const width = compact ? 330 : 400;
  let style: React.CSSProperties = { width };
  if (rect) {
    const below = window.innerHeight - rect.bottom - 12;
    let left = compact ? rect.right - width : rect.left;
    left = Math.min(Math.max(8, left), window.innerWidth - width - 8);
    if (below >= 340 || below >= rect.top) {
      style = { ...style, top: rect.bottom + 6, left };
    } else {
      style = { ...style, bottom: window.innerHeight - rect.top + 6, left };
    }
  }

  const choose = (id: string) => {
    onChange(id);
    setOpen(false);
  };

  return (
    <>
      <button
        type="button"
        ref={trigger}
        className={`mp-trigger ${compact ? 'compact' : ''} ${open ? 'open' : ''}`}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        title={t('切换模型', 'Switch model')}
      >
        <span className="mp-label">{label}</span>
        <Icon name="chev" className="mp-chev" />
      </button>

      {open && rect
        ? createPortal(
            <div className="mp-pop popover-surface" ref={pop} style={style}>
              <div className="mp-search">
                <Icon name="search" />
                <input
                  ref={input}
                  value={q}
                  placeholder={t(
                    '搜索模型，或直接输入模型名 / 豆包接入点 ID（如 ep-...）',
                    'Search models or type a custom model / endpoint ID',
                  )}
                  onChange={(e) => {
                    const nextQ = e.target.value;
                    setQ(nextQ);
                    setActive(nextQ.trim() ? 1 : 0);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setActive((a) => Math.min(a + 1, maxActiveIdx));
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      setActive((a) => Math.max(a - 1, 0));
                    } else if (e.key === 'Enter') {
                      e.preventDefault();
                      if (active === 0) {
                        choose('');
                      } else if (active >= 1 && active <= list.length) {
                        choose(list[active - 1].id);
                      } else if (showManualOption) {
                        choose(trimmedQ);
                      } else {
                        choose('');
                      }
                    }
                  }}
                />
              </div>

              <div className="mp-list" role="listbox">
                <button
                  type="button"
                  role="option"
                  aria-selected={!value}
                  className={`mp-item ${active === 0 ? 'on' : ''} ${!value ? 'sel' : ''}`}
                  onMouseEnter={() => setActive(0)}
                  onClick={() => choose('')}
                >
                  <div className="mp-main">
                    <b>{t('自动选择', 'Auto')}</b>
                    <span>{t('优先挑支持工具调用的模型', 'Prefer models with tool-calling support')}</span>
                  </div>
                  {!value ? <Icon name="check" className="mp-check" /> : null}
                </button>

                {list.map((m, i) => (
                  <button
                    type="button"
                    role="option"
                    aria-selected={value === m.id}
                    key={m.id}
                    className={`mp-item ${active === i + 1 ? 'on' : ''} ${value === m.id ? 'sel' : ''}`}
                    onMouseEnter={() => setActive(i + 1)}
                    onClick={() => choose(m.id)}
                  >
                    <div className="mp-main">
                      <b>{m.label}</b>
                      <span>{m.id}</span>
                    </div>
                    <div className="mp-badges">
                      {m.reasoning ? (
                        <em className="rsn">
                          {m.reasoningLevels.length > 0
                            ? t(`${m.reasoningLevels.length}档推理`, `${m.reasoningLevels.length} levels`)
                            : t('推理', 'Reasoning')}
                        </em>
                      ) : null}
                      {m.tools ? <em className="tool">{t('工具', 'Tools')}</em> : null}
                      {m.context ? <em>{ctxText(m.context)}</em> : null}
                    </div>
                    {value === m.id ? <Icon name="check" className="mp-check" /> : null}
                  </button>
                ))}

                {showManualOption ? (
                  <button
                    type="button"
                    role="option"
                    aria-selected={false}
                    className={`mp-item ${active === list.length + 1 ? 'on' : ''}`}
                    onMouseEnter={() => setActive(list.length + 1)}
                    onClick={() => choose(trimmedQ)}
                  >
                    <div className="mp-main">
                      <b>{t('使用自定义模型 / 接入点 ID', 'Use custom model / endpoint ID')}</b>
                      <span>{trimmedQ}</span>
                    </div>
                    <div className="mp-badges">
                      <em className="tool">{t('回车确认', 'Enter')}</em>
                    </div>
                  </button>
                ) : null}

                {list.length === 0 && !showManualOption ? (
                  <div className="mp-empty">
                    {t(
                      '暂无列表，直接输入模型 ID（如 deepseek-chat / ep-...）即可使用',
                      'No models listed — type any model ID (e.g. deepseek-chat) to use it',
                    )}
                  </div>
                ) : null}
              </div>

            </div>,
            document.body,
          )
        : null}
    </>
  );
}
