import { Component, type ErrorInfo, type ReactNode } from 'react';
import { api } from '../api';
import { tx } from '../lib/i18n';

interface Props {
  children: ReactNode;
  scope?: string;
}

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    const scope = this.props.scope ?? 'app';
    const detail = `${scope} crash: ${error.message} | ${info.componentStack?.slice(0, 300) ?? ''}`;
    api.log(detail);
  }

  render() {
    if (!this.state.error) {
      return this.props.children;
    }
    const msg = this.state.error.message || String(this.state.error);
    return (
      <div className="err-boundary" role="alert">
        <div className="err-boundary-card glass-card">
          <h3>{tx('界面遇到了一点意外', 'Something went wrong')}</h3>
          <p>
            {tx(
              '不必担心，你的文件和系统数据没有受到任何影响。详细日志已自动记录，点击下方按钮即可恢复界面。',
              'Your files and system data are completely safe. The error has been logged; click below to recover.',
            )}
          </p>
          <code>{msg}</code>
          <div className="err-boundary-acts">
            <button
              type="button"
              className="mini-glass"
              onClick={() => {
                navigator.clipboard?.writeText(msg).catch(() => {});
              }}
            >
              {tx('复制报错', 'Copy Error')}
            </button>
            <button
              type="button"
              className="mini-glass"
              onClick={() => this.setState({ error: null })}
            >
              {tx('尝试恢复', 'Try Recover')}
            </button>
            <button
              type="button"
              className="mini-danger"
              onClick={() => window.location.reload()}
            >
              {tx('刷新界面', 'Reload')}
            </button>
          </div>
        </div>
      </div>
    );
  }
}
