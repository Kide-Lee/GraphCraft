import { useEffect, useRef } from 'react';
import { Icon } from '../Icon';
import { useT } from '../i18n';
import { Button, useDialogFocus } from '../ui';

const STEP_ENUM =
  '左栏常驻按钮最下面是「选择」。点开后可以新建选择类型、在类型里添加元素，并设置哪些类型的元素可以作为卡片显示在画布上。 点击当前类型顶部的齿轮，可以增加或调整字段：整数、小数、文本、开关、选择、文件地址、数组和字典。选择字段可以引用资源，也可以自定义选项，并支持单选或多选。';
const STEP_CREATE =
  '新建的元素默认隐藏在左栏列表里，点眼睛才会出现在当前页；右键画布空白处新建的卡片会直接放在右键的位置。 如果某个字段引用另一个可作卡片的选择类型，两张卡片之间会自动出现引用箭头；右键从一张卡片拖到另一张，可以快速填写能对上的字段。';
const STEP_TABLE =
  '表格的列是字段、行是该类型的全部元素。拖动列标题 / 行标题可以排序，眼睛按钮可以隐藏行列，单元格可以直接修改元素字段（包括字典）。 选中一张或多张卡片后按 Ctrl+D / Ctrl+C / Ctrl+V，会像配方网络一样复制它们，并把副本接回原来共享的上下游引用。';

const SHORTCUTS: { keys: string[]; label: string }[] = [
  { keys: ['右键空白'], label: '打开新建菜单：新建卡片，或新建一张表格' },
  { keys: ['拖拽空白'], label: '平移画布' },
  { keys: ['空格', '拖拽'], label: '在任意位置平移' },
  { keys: ['中键拖拽'], label: '平移画布' },
  { keys: ['W', 'A', 'S', 'D'], label: '按住平移画布' },
  { keys: ['Shift', '拖拽'], label: '框选卡片' },
  { keys: ['Shift', '点选'], label: '加选 / 减选卡片' },
  { keys: ['滚轮'], label: '以指针为中心缩放' },
  { keys: ['F'], label: '适应当前页全部内容' },
  { keys: ['右键拖拽'], label: '从卡片拖到另一张卡片，自动填写可对应的选择字段' },
  { keys: ['Ctrl', 'Z'], label: '撤销' },
  { keys: ['Ctrl', 'Shift', 'Z'], label: '重做' },
  { keys: ['Ctrl', 'Y'], label: '重做' },
  { keys: ['Ctrl', 'D'], label: '为选中卡片创建副本（支持多选）' },
  { keys: ['Ctrl', 'C'], label: '复制选中卡片' },
  { keys: ['Ctrl', 'V'], label: '把复制的内容粘贴为副本' },
  { keys: ['Delete'], label: '删除选中卡片 / 表格' },
  { keys: ['Backspace'], label: '删除选中卡片 / 表格' },
  { keys: ['Esc'], label: '取消选择 / 关闭弹窗' },
  { keys: ['Ctrl', 'S'], label: '立即保存到本地' },
  { keys: ['?'], label: '打开帮助' },
];

/** 鼠标手势用普通文本表达；只有键盘按键才套 kbd，避免把鼠标操作画成键帽。 */
const MOUSE_GESTURES = new Set([
  '右键空白',
  '右键拖拽',
  '拖拽空白',
  '拖拽',
  '点选',
  '滚轮',
  '中键拖拽',
]);

export function HelpDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useDialogFocus(dialogRef);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopImmediatePropagation();
        event.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', handleEscape, true);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleEscape, true);
    };
  }, []);

  return (
    <div
      className="modal-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="dialog help-dialog" ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="help-title">
        <div className="dialog-head">
          <div>
            <h2 id="help-title" className="dialog-title">
              {t('快捷键与帮助')}
            </h2>
            <p className="dialog-subtitle">
              {t('选择类型决定卡片与字段；引用关系决定箭头；表格把字段排成矩阵来批量编辑。')}
            </p>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label={t('关闭帮助')}
            title={t('关闭')}
          >
            <Icon name="close" size={18} />
          </button>
        </div>

        <div className="help-scroll">
          <div className="help-steps">
            <div className="help-step">
              <span className="help-step-no">01</span>
              <div>
                <strong>{t('在「选择」里建立自己的数据分类')}</strong>
                <p>{t(STEP_ENUM)}</p>
              </div>
            </div>
            <div className="help-step">
              <span className="help-step-no">02</span>
              <div>
                <strong>{t('右键空白处，放下一张卡片或一张表格')}</strong>
                <p>{t(STEP_CREATE)}</p>
              </div>
            </div>
            <div className="help-step">
              <span className="help-step-no">03</span>
              <div>
                <strong>{t('表格与配方式的复制网络')}</strong>
                <p>{t(STEP_TABLE)}</p>
              </div>
            </div>
          </div>

          <div className="help-grid-wrap">
            <h3 className="help-subtitle">{t('快捷键')}</h3>
            <div className="shortcut-grid">
              {SHORTCUTS.map((item) => (
                <div className="shortcut-row" key={item.keys.join('+')}>
                  <span className="shortcut-label">{t(item.label)}</span>
                  <span className="shortcut-keys">
                    {item.keys.map((key) =>
                      MOUSE_GESTURES.has(key) ? (
                        <span key={key} className="shortcut-label">
                          {t(key)}
                        </span>
                      ) : (
                        <kbd key={key}>{t(key)}</kbd>
                      ),
                    )}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="help-foot">
          <Button variant="primary" onClick={onClose}>
            {t('开始编织')}
            <Icon name="arrowRight" size={16} />
          </Button>
        </div>
      </div>
    </div>
  );
}
