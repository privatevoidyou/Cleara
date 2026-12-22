import { createPortal } from 'react-dom';
import { useI18n } from '../lib/i18n';
import { useStore } from '../state/store';

function resolveToastTone(msg: string): 'ok' | 'warn' | 'bad' {
  if (/(失败|错误|异常|无法|拒绝|无权|failed|error|denied|cannot)/i.test(msg)) return 'bad';
  if (/(不存在|未找到|未连接|跳过|请先|忙碌|稍候|not connected|skipped|busy|offline|cancelled)/i.test(msg)) return 'warn';
  return 'ok';
}

export function ToastHost() {
  const { t } = useI18n();
  const toast = useStore((s) => s.toast);
  const unreadProposals = useStore((s) => s.unreadProposals);
  const setCat = useStore((s) => s.setCat);
  const clearToast = useStore((s) => s.clearToast);

  if (!toast || typeof document === 'undefined') return null;
  const msg = toast.message;
  const hasAction = !!toast.action;
  const clickable = !hasAction && unreadProposals > 0 && (msg.includes('AI 推荐') || msg.includes('AI Picks'));
  const tone = resolveToastTone(msg);

  return createPortal(
    <div className="toast-host" role="status" aria-live="polite">
      <div
        className={`toast-card popover-surface tone-${tone} ${clickable ? 'clickable' : ''}`}
        onClick={() => {
          if (clickable) {
            setCat('agent');
          }
          clearToast();
        }}
        title={clickable ? t('点击跳转到左侧 AI 推荐', 'Click to open AI Picks') : t('点击关闭提示', 'Click to dismiss')}
      >
        <i className={`toast-dot tone-${tone}`} aria-hidden="true" />
        <span>{msg}</span>
        {toast.action ? (
          <button
            type="button"
            className="toast-act-btn"
            onClick={(e) => {
              e.stopPropagation();
              const fn = toast.action?.onClick;
              clearToast();
              fn?.();
            }}
          >
            {toast.action.label}
          </button>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
