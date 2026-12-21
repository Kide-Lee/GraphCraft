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
  const iconName = tone === 'error' ? 'info' : tone === 'success' ? 'check' : 'info';
  return (
    <div className={`toast toast-${tone}`} role="status" aria-live="polite">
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
