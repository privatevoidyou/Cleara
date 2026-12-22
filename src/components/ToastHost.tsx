import { createPortal } from 'react-dom';
import { useStore } from '../state/store';

function resolveToastTone(msg: string): 'ok' | 'warn' | 'bad' {
  if (/(失败|错误|异常|无法|拒绝|无权)/.test(msg)) return 'bad';
  if (/(不存在|未找到|未连接|跳过|请先|忙碌|稍候)/.test(msg)) return 'warn';
  return 'ok';
}

export function ToastHost() {
  const toast = useStore((s) => s.toast);
  const unreadProposals = useStore((s) => s.unreadProposals);
  const setCat = useStore((s) => s.setCat);
  const clearToast = useStore((s) => s.clearToast);

  if (!toast || typeof document === 'undefined') return null;
  const clickable = unreadProposals > 0 && toast.includes('AI 推荐');
  const tone = resolveToastTone(toast);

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
        title={clickable ? '点击跳转到左侧 AI 推荐' : '点击关闭提示'}
      >
        <i className={`toast-dot tone-${tone}`} aria-hidden="true" />
        <span>{toast}</span>
      </div>
    </div>,
    document.body,
  );
}
