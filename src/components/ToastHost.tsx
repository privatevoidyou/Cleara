import { createPortal } from 'react-dom';
import { useStore } from '../state/store';

export function ToastHost() {
  const toast = useStore((s) => s.toast);
  const unreadProposals = useStore((s) => s.unreadProposals);
  const setCat = useStore((s) => s.setCat);
  const clearToast = useStore((s) => s.clearToast);

  if (!toast || typeof document === 'undefined') return null;
  const clickable = unreadProposals > 0 && toast.includes('AI 推荐');

  return createPortal(
    <div className="toast-host" role="status" aria-live="polite">
      <div
        className={`toast-card popover-surface ${clickable ? 'clickable' : ''}`}
        onClick={() => {
          if (clickable) {
            setCat('agent');
          }
          clearToast();
        }}
        title={clickable ? '点击跳转到左侧 AI 推荐' : '点击关闭提示'}
      >
        <i className="toast-dot" aria-hidden="true" />
        <span>{toast}</span>
      </div>
    </div>,
    document.body,
  );
}
