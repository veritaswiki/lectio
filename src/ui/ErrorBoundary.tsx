import { Component, type ErrorInfo, type ReactNode } from 'react';

export interface ErrorBoundaryProps {
  children: ReactNode;
  label?: string;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  error: Error | null;
  info: string;
  copied: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null, info: '', copied: false };

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { error, copied: false };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    this.setState({ info: info.componentStack ?? '' });
    console.error('[lectio] render error', error, info);
  }

  private handleReset = () => {
    this.props.onReset?.();
    this.setState({ error: null, info: '', copied: false });
  };

  private handleCopy = () => {
    const { error, info } = this.state;
    if (!error) return;
    void navigator.clipboard?.writeText(`${error.message}\n${info}`).then(() => {
      this.setState({ copied: true });
    });
  };

  render() {
    const { error, info, copied } = this.state;
    const { label } = this.props;
    if (!error) return this.props.children;

    const stackPreview = info ? `\n${info.trim().split('\n').slice(0, 8).join('\n')}` : '';

    return (
      <div className={label ? 'error-panel' : 'error-page'} role="alert">
        <div className="error-card">
          <div className="error-editorial-head">
            <span className="error-kicker mono">{label ? '局部隔离保护' : '视图恢复'}</span>
            <h2 className="error-title serif">
              {label ? `「${label}」暂时遇到渲染异常` : '当前界面渲染暂时中断'}
            </h2>
            <p className="error-subtitle">
              本地 SQLite 中的笔记、词汇与记忆调度数据完好无损
              {label ? '，其余工作区不受影响。' : '，可重新加载此区域或刷新页面恢复。'}
            </p>
          </div>

          <div className="error-actions">
            <button type="button" className="btn btn-accent-solid" onClick={this.handleReset}>
              重新加载此区域
            </button>
            {!label && (
              <button type="button" className="btn" onClick={() => window.location.reload()}>
                刷新页面
              </button>
            )}
            <button type="button" className="btn" onClick={this.handleCopy}>
              {copied ? '已复制诊断信息' : '复制诊断信息'}
            </button>
          </div>

          <details className="error-details">
            <summary className="error-details-summary mono">技术详情</summary>
            <pre className="error-stack mono">
              {error.message}
              {stackPreview}
            </pre>
          </details>
        </div>
      </div>
    );
  }
}
