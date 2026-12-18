import { useEffect, useRef } from 'react';
import { Icon } from './Icon';

const SHORTCUTS: { keys: string[]; label: string }[] = [
  { keys: ['N'], label: '添加新配方' },
  { keys: ['拖拽空白处'], label: '平移画布' },
  { keys: ['空格', '拖拽'], label: '在任意位置平移' },
  { keys: ['W', 'A', 'S', 'D'], label: '按住平移画布（按屏幕像素等速）' },
  { keys: ['Shift', '拖拽'], label: '框选卡片，可整体拖动或删除' },
  { keys: ['Shift', '点选'], label: '加选 / 减选单张卡片' },
  { keys: ['分组'], label: '多选后创建分组，整组拖动 / 隐藏' },
  { keys: ['滚轮'], label: '以指针为中心缩放' },
  { keys: ['F'], label: '适应全部卡片' },
  { keys: ['Ctrl', 'Z'], label: '撤销上一步' },
  { keys: ['Ctrl', 'Shift', 'Z'], label: '重做' },
  { keys: ['Ctrl', 'D'], label: '复制选中的配方' },
  { keys: ['Delete'], label: '删除选中的卡片' },
  { keys: ['Esc'], label: '取消选择 / 关闭弹窗' },
  { keys: ['Ctrl', 'S'], label: '立即保存到本地' },
];

export function HelpDialog({ onClose }: { onClose: () => void }) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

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
      <div className="dialog help-dialog" role="dialog" aria-modal="true" aria-labelledby="help-title">
        <div className="dialog-head">
          <div>
            <div className="panel-eyebrow">FIELD GUIDE</div>
            <h2 id="help-title" className="dialog-title">
              快捷键与上手
            </h2>
            <p className="dialog-subtitle">配方与物品卡片自动连线，拖动出入点就能整理每根线。</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭帮助" title="关闭">
            <Icon name="close" size={18} />
          </button>
        </div>

        <div className="help-scroll">
          <div className="help-steps">
            <div className="help-step">
              <span className="help-step-no">01</span>
              <div>
                <strong>添加配方，卡片自动生成</strong>
                <p>在左侧常驻的「配方」按钮里点「添加配方」，写下名称、建筑与每批耗时，再填上原料和产物。原料可以留空，例如采矿。建筑卡片只保留名称、建筑和节拍；每种原料、产物都会得到一张独立的物品卡片，同名物料自动连起来。</p>
              </div>
            </div>
            <div className="help-step">
              <span className="help-step-no">02</span>
              <div>
                <strong>拖动卡片与出入点</strong>
                <p>直接拖动配方卡片或物品卡片整理位置。每条连线的两端各有一个小圆点，可以沿任意卡片的四条边自由拖动，改变进出口；点击连线可以查看物料用量、满速速率和所属配方。</p>
              </div>
            </div>
            <div className="help-step">
              <span className="help-step-no">03</span>
              <div>
                <strong>左栏管理配方、物品与建筑</strong>
                <p>画布左侧常驻「物品 / 配方 / 建筑」三个按钮，点开后在按钮右侧显示对应列表。左栏里的卡片可以拖动排序，拖到分组标题上即可归组，也可以新建分组并给它命名。配方分类用来添加或隐藏配方；物品分类可以添加独立物品、隐藏物品卡片并查看它被哪些配方使用；建筑分类可以添加建筑，隐藏建筑会一起隐藏属于它的全部配方卡片。</p>
              </div>
            </div>
          </div>

          <div className="help-grid-wrap">
            <h3 className="help-subtitle">快捷键</h3>
            <div className="shortcut-grid">
              {SHORTCUTS.map((item) => (
                <div className="shortcut-row" key={item.label}>
                  <span className="shortcut-label">{item.label}</span>
                  <span className="shortcut-keys">
                    {item.keys.map((key) => (
                      <kbd key={key}>{key}</kbd>
                    ))}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="inline-notice help-notice">
            <Icon name="info" size={15} />
            <span>
              顶栏左侧是文件操作与画布工具，中间显示当前文件名，右侧是保存提示、主题切换与窗口按钮；底栏左侧是标签页，右侧是缩放控制。新标签页默认隐藏全部配方，你可以在左栏里逐个点开需要的配方。隐藏的配方、物品与建筑仍留在各自的列表中，点眼睛即可恢复。连线与自动生成的物品卡片都由配方里的原料和产物自动生成，修改物料就会同步增删。
              「配方织机」是一个特殊的 JSON 编辑器：用「打开」载入 .recipe-loom.json，用「导出」另存为 JSON 或 PNG。不需要账号，配方、隐藏状态与视角只保存在这台电脑的应用数据里，不会上传到任何服务器。卸载应用或重置应用数据前，记得先导出 JSON 文件。
            </span>
          </div>
        </div>

        <div className="help-foot">
          <button type="button" className="btn btn-primary" onClick={onClose}>
            开始织网
            <Icon name="arrowRight" size={16} />
          </button>
        </div>
      </div>
    </div>
  );
}
