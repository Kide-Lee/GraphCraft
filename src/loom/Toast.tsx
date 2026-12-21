import { Icon } from './Icon';
import { useT } from './i18n';

export interface ToastData {
  id: number;
  message: string;
  tone?: 'info' | 'success' | 'error';
  actionLabel?: string;
  onAction?: () => void;
}

export function Toast({ toast, onDismiss }: { toast: ToastData; onDismiss: () => void }) {
  const t = useT();
  const tone = toast.tone ?? 'info';
  const isError = tone === 'error';
  // 错误用独立的叉号图标，和普通信息的中性图标区分开。
  const iconName = isError ? 'close' : tone === 'success' ? 'check' : 'info';
  return (
    <div
      className={`toast toast-${tone}`}
      role={isError ? 'alert' : 'status'}
      aria-live={isError ? 'assertive' : 'polite'}
      aria-atomic="true"
    >
      <span className="toast-icon">
        <Icon name={iconName} size={15} strokeWidth={2.1} />
      </span>
      <span className="toast-message">{toast.message}</span>
      {toast.actionLabel && toast.onAction && (
        <button type="button" className="toast-action" onClick={toast.onAction}>
          {toast.actionLabel}
        </button>
      )}
      <button type="button" className="toast-close" onClick={onDismiss} aria-label={t('关闭提示')}>
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}
