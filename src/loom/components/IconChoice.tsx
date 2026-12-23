/**
 * 图标展示与图标选择器。
 *
 * 图标来源两种：
 * - library：内置开源 Lucide 图标库（可搜索、可选用）；
 * - file：本地图标文件（与文件地址字段相同：相对项目文件目录或绝对路径，正斜杠）。
 */

import { createElement, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { IconRef } from '../types';
import { LUCIDE_ICONS } from '../icons/lucide';
import { Icon } from '../Icon';
import { isAbsolutePath, joinPath, normalizePath, relativePath, toForwardSlashes } from '../paths';
import { useT } from '../i18n';
import { Button, Segmented } from '../ui';
import { optionalDesktopGateway } from '../../application/ports/desktopGateway';
import './icon-picker.css';
// 模式切换复用 Segmented，其样式定义在设置面板样式表里；图标选择器可能在
// 设置面板打开前就出现，这里显式引入，保证分段控件有完整外观与选中态。
import './enum-settings.css';

const ICON_KEYWORDS: Record<string, string> = {
  anvil: '铁砧 锻造 打铁 forge',
  axe: '斧头 砍伐 木材 chop wood',
  bolt: '闪电 电力 能量 电力 power energy',
  bomb: '炸弹 爆炸 危险 bomb',
  book: '书 配方 指南 book recipe',
  'book-open': '打开的书 图鉴 手册 manual',
  box: '盒子 箱子 物品 货物 item crate package',
  boxes: '箱子 库存 仓库 stock warehouse',
  'brick-wall': '砖墙 建材 建筑 wall brick',
  bug: '虫子 缺陷 调试 bug debug',
  building: '建筑 楼房 building',
  'building-2': '建筑 工厂 设施 building factory',
  'brain-circuit': '科技 智能 电路 芯片 tech chip',
  brain: '大脑 科技 智慧 brain tech',
  cable: '电缆 线路 cable wire',
  calculator: '计算 数值 数学 calculator math',
  calendar: '日历 时间 日程 calendar date',
  chart: '图表 统计 chart',
  'chart-bar': '柱状图 统计 数据 chart data',
  'chart-line': '折线图 趋势 chart line',
  'chart-pie': '饼图 占比 chart pie',
  cherry: '樱桃 水果 食物 fruit food',
  chip: '芯片 电路 半导体 circuit',
  circuit: '电路 电子 circuit',
  'circuit-board': '电路板 电子 芯片 circuit board electronics',
  citrus: '柑橘 水果 食物 fruit food',
  clover: '三叶草 植物 幸运 plant luck',
  cog: '齿轮 机械 零件 设置 gear part',
  coins: '硬币 金币 货币 钱 coins money',
  compass: '指南针 方向 探索 compass explore',
  cookie: '饼干 食物 零食 food snack',
  'cooking-pot': '锅 烹饪 食物 配方 cooking pot recipe',
  crate: '板条箱 箱子 货物 crate box',
  cpu: '处理器 芯片 科技 cpu chip',
  crown: '王冠 国王 稀有 crown king rare',
  database: '数据库 存储 数据 database storage',
  diamond: '钻石 宝石 稀有 gem rare',
  dna: 'DNA 基因 生物 dna bio',
  dog: '狗 宠物 动物 dog pet',
  drill: '钻头 采矿 挖掘 drill mine',
  droplet: '水滴 液体 油 药水 drop liquid potion',
  droplets: '水滴 液体 雨 drops liquid',
  drumstick: '鸡腿 食物 肉 food meat',
  dumbbell: '哑铃 力量 训练 strength train',
  egg: '蛋 食物 鸡蛋 food egg',
  engine: '引擎 发动机 机械 engine motor',
  factory: '工厂 车间 生产 建筑 factory production building',
  fan: '风扇 通风 空气 fan air',
  feather: '羽毛 轻盈 材料 feather',
  fence: '栅栏 围栏 fence',
  file: '文件 文档 file',
  'file-code': '代码 文件 code file',
  'file-json': 'JSON 配置文件 数据 json config',
  'file-text': '文本 文件 文档 text file',
  film: '电影 胶片 视频 film video',
  filter: '过滤器 筛选 filter',
  fish: '鱼 水产 食物 fish food',
  flag: '旗帜 标记 flag',
  flame: '火焰 熔炉 燃烧 火力 fire furnace burn',
  'flask-conical': '烧瓶 化学 实验 药水 flask chem potion',
  'flask-round': '烧瓶 化学 实验 flask chem',
  flower: '花 植物 装饰 flower plant',
  folder: '文件夹 目录 folder',
  'folder-open': '打开的文件夹 folder',
  footprints: '脚印 探索 路径 footprints path',
  'fork-knife': '餐具 食物 烹饪 food utensils',
  forklift: '叉车 物流 运输 forklift transport',
  fuel: '燃料 燃油 能源 fuel energy',
  'gamepad-2': '游戏手柄 游戏 gamepad game',
  gauge: '仪表 速度 压力 gauge meter',
  gavel: '法槌 规则 法律 gavel law',
  gem: '宝石 水晶 稀有 gem crystal rare',
  ghost: '幽灵 怪物 ghost monster',
  gift: '礼物 奖励 礼盒 gift reward',
  glass: '玻璃杯 饮品 glass drink',
  'glass-water': '水杯 饮水 液体 water drink',
  glasses: '眼镜 视野 glasses',
  globe: '地球 世界 全局 globe world',
  goal: '目标 靶心 成就 goal target',
  'graduation-cap': '学士帽 科技 研究 学习 research education',
  grape: '葡萄 水果 食物 fruit food',
  grid: '网格 布局 grid layout',
  grip: '拖动 把手 grip drag',
  guitar: '吉他 音乐 乐器 music instrument',
  hammer: '锤子 锻造 建造 hammer build forge',
  hand: '手 交互 hand',
  'hand-coins': '金币 交易 经济 coins trade economy',
  handshake: '握手 合作 交易 deal trade',
  'hard-hat': '安全帽 工人 建造 helmet build',
  hash: '井号 编号 hash',
  headphones: '耳机 音乐 声音 headphones audio',
  heart: '心 生命 爱情 健康 heart health',
  'heart-pulse': '心跳 生命 医疗 健康 health medical',
  heater: '加热器 温度 热 heater heat',
  hexagon: '六边形 形状 hexagon shape',
  highlighter: '荧光笔 标记 highlighter',
  history: '历史 记录 history',
  home: '家 主页 房屋 home house',
  hospital: '医院 医疗 hospital medical',
  hourglass: '沙漏 时间 计时 hourglass time',
  house: '房屋 房子 建筑 house building',
  'ice-cream': '冰淇淋 甜点 食物 food dessert',
  image: '图片 图像 图标 image icon',
  inbox: '收件箱 消息 inbox',
  infinity: '无限 循环 infinity loop',
  info: '信息 提示 info',
  joystick: '摇杆 游戏 控制 joystick game',
  key: '钥匙 密钥 解锁 key unlock',
  keyboard: '键盘 输入 keyboard',
  lamp: '灯 照明 光源 lamp light',
  languages: '语言 翻译 language translate',
  laptop: '笔记本电脑 电脑 laptop computer',
  layers: '图层 层级 堆叠 layers stack',
  leaf: '叶子 植物 农业 自然 leaf plant nature',
  library: '图书馆 资源库 收藏 library collection',
  'life-buoy': '救生圈 帮助 救援 lifebuoy help',
  lightbulb: '灯泡 创意 灵感 科技 lightbulb idea tech',
  link: '链接 连接 引用 link chain',
  'link-2': '链接 连接 link',
  list: '列表 清单 list',
  'list-ordered': '有序列表 排序 list ordered',
  loader: '加载 旋转 loader',
  lock: '锁 锁定 安全 lock secure',
  magnet: '磁铁 吸引 magnet',
  mail: '邮件 消息 mail',
  map: '地图 区域 地图 map world',
  'map-pin': '地图标记 位置 定位 pin location',
  medal: '奖牌 勋章 成就 medal award',
  megaphone: '喇叭 公告 广播 megaphone announce',
  'memory-stick': '内存 存储 memory',
  menu: '菜单 列表 menu',
  'message-circle': '消息 聊天 评论 message chat',
  mic: '麦克风 语音 录音 mic voice',
  microchip: '微芯片 科技 chip tech',
  microscope: '显微镜 科研 实验 科技 microscope science tech',
  microwave: '微波炉 厨房 食物 microwave food',
  milestone: '里程碑 路标 milestone',
  monitor: '显示器 屏幕 电脑 monitor screen',
  moon: '月亮 夜晚 暗色 moon night',
  mountain: '山 矿石 地形 mountain mine',
  mouse: '鼠标 鼠标 mouse',
  'mouse-pointer': '鼠标指针 点击 pointer click',
  move: '移动 拖动 move drag',
  music: '音乐 音符 声音 music note',
  navigation: '导航 方向 定位 navigation',
  network: '网络 节点 连接 network node',
  notebook: '笔记本 记录 notebook',
  nut: '螺母 坚果 零件 nut',
  orbit: '轨道 环绕 星球 orbit planet',
  package: '包裹 包装 物品 货物 package item',
  'paint-bucket': '油漆桶 颜色 填充 paint color fill',
  'paint-roller': '滚筒刷 涂装 颜色 paint roller color',
  palette: '调色板 颜色 绘画 palette color',
  paperclip: '回形针 附件 clip attach',
  'party-popper': '礼花 庆祝 派对 party celebrate',
  'paw-print': '爪印 动物 宠物 paw animal pet',
  pen: '钢笔 编辑 写作 pen edit',
  'pen-tool': '钢笔工具 绘图 设计 pen design',
  pencil: '铅笔 编辑 写作 pencil edit',
  percent: '百分比 折扣 概率 percent',
  pickaxe: '镐 采矿 挖掘 矿石 pickaxe mine ore',
  pill: '药丸 药品 医疗 pill medicine',
  pizza: '披萨 食物 食物 food',
  plane: '飞机 航空 旅行 plane travel',
  play: '播放 开始 play start',
  plug: '插头 电力 连接 plug power',
  plus: '加号 添加 增加 plus add',
  'pocket-knife': '折叠刀 工具 生存 knife tool',
  podium: '领奖台 排名 podium rank',
  pointer: '指针 选择 pointer select',
  popcorn: '爆米花 零食 食物 food snack',
  power: '电源 开关 能量 power energy',
  printer: '打印机 输出 printer',
  projector: '投影仪 放映 projector',
  puzzle: '拼图 谜题 组件 puzzle piece',
  'qr-code': '二维码 码 qr code',
  rabbit: '兔子 动物 宠物 rabbit animal',
  radar: '雷达 探测 扫描 radar scan',
  radio: '收音机 广播 信号 radio signal',
  'radio-tower': '信号塔 广播 通信 tower signal',
  rainbow: '彩虹 天气 自然 rainbow',
  receipt: '收据 账单 清单 receipt',
  recycle: '回收 循环 环保 recycle',
  'refresh-ccw': '刷新 重置 撤销 refresh reset',
  'refresh-cw': '刷新 重做 refresh',
  rocket: '火箭 太空 加速 rocket space',
  route: '路线 路径 航线 route path',
  ruler: '尺子 测量 长度 ruler measure',
  sailboat: '帆船 航海 船 sailboat ship',
  satellite: '卫星 通信 太空 satellite space',
  save: '保存 存档 save',
  scale: '天平 比例 重量 scale balance',
  scan: '扫描 识别 scan',
  school: '学校 教育 学院 school education',
  scissors: '剪刀 剪切 裁剪 scissors cut',
  scroll: '卷轴 任务 文档 scroll quest',
  search: '搜索 放大镜 search find',
  server: '服务器 机房 数据 server data',
  settings: '设置 齿轮 配置 settings config',
  shapes: '形状 图形 元素 shapes',
  share: '分享 共享 share',
  shield: '盾牌 防御 保护 shield defense',
  'shield-check': '护盾 保护 安全 shield safe',
  ship: '船 舰船 运输 ship vessel',
  shirt: '衣服 装备 护甲 shirt armor equipment',
  'shopping-bag': '购物袋 商店 物品 shopping bag',
  'shopping-cart': '购物车 商店 交易 cart shop',
  shovel: '铲子 挖掘 采集 shovel dig',
  shuffle: '随机 打乱 shuffle random',
  sidebar: '侧栏 面板 sidebar',
  sigma: '求和 数学 统计 sigma math',
  signal: '信号 通信 signal',
  siren: '警报 警笛 siren alert',
  skull: '骷髅 怪物 死亡 危险 skull monster danger',
  sliders: '滑块 设置 调节 sliders settings',
  smartphone: '手机 设备 smartphone device',
  smile: '笑脸 表情 快乐 smile happy',
  snowflake: '雪花 冰 冬天 snow ice',
  sofa: '沙发 家具 装饰 sofa furniture',
  'solar-panel': '太阳能板 发电 能源 solar energy',
  soup: '汤 食物 料理 soup food',
  sparkles: '闪光 特效 魔法 星星 sparkle magic star',
  speaker: '扬声器 声音 音量 speaker sound',
  spool: '线轴 线 织物 spool thread',
  sprout: '幼苗 植物 农业 成长 sprout plant farm',
  square: '方形 方块 square block',
  star: '星星 收藏 星级 稀有 star favorite rare',
  stethoscope: '听诊器 医疗 健康 medical health',
  sticker: '贴纸 标签 sticker',
  stone: '石头 矿石 材料 stone ore',
  store: '商店 店铺 交易 store shop',
  sun: '太阳 白天 亮色 sun day',
  sunrise: '日出 早晨 时间 sunrise morning',
  sunset: '日落 傍晚 时间 sunset evening',
  'swatch-book': '色卡 颜色 色板 color palette swatch',
  sword: '剑 武器 战斗 sword weapon',
  syringe: '注射器 医疗 药品 syringe medical',
  table: '表格 数据表 table data',
  tablet: '平板 设备 tablet',
  tag: '标签 价格 标记 tag label',
  target: '目标 靶心 瞄准 target aim',
  telescope: '望远镜 天文 探索 telescope space',
  tent: '帐篷 营地 生存 tent camp',
  terminal: '终端 命令行 代码 terminal code',
  'test-tube': '试管 实验 药水 化学 test tube potion',
  thermometer: '温度计 温度 天气 thermometer temperature',
  'thumbs-up': '点赞 好评 推荐 thumbs up',
  ticket: '票 门票 券 ticket',
  timer: '计时器 时间 定时 timer',
  tool: '工具 扳手 修理 tool wrench',
  'tool-case': '工具箱 修理 工具 toolbox',
  tornado: '龙卷风 天气 自然灾害 tornado',
  tractor: '拖拉机 农场 农业 tractor farm',
  'traffic-cone': '路锥 交通 施工 cone traffic',
  train: '火车 列车 铁路 train rail',
  trash: '垃圾桶 删除 废弃 trash delete',
  'tree-deciduous': '树 森林 木材 tree forest wood',
  'tree-pine': '松树 森林 木材 pine tree forest',
  'trending-up': '上升 趋势 增长 trend up',
  triangle: '三角形 形状 triangle',
  trophy: '奖杯 成就 胜利 奖励 trophy reward',
  truck: '卡车 运输 物流 truck transport',
  turtle: '乌龟 动物 宠物 turtle animal',
  tv: '电视 屏幕 媒体 tv screen',
  umbrella: '雨伞 保护 天气 umbrella',
  user: '用户 玩家 人物 user player',
  users: '用户 队伍 玩家 群组 users team player',
  utensils: '餐具 食物 烹饪 utensils food',
  van: '面包车 运输 物流 van transport',
  vault: '保险库 金库 存储 vault safe',
  video: '视频 录像 video',
  wallet: '钱包 金钱 财产 wallet money',
  warehouse: '仓库 仓储 物流 warehouse storage',
  watch: '手表 时间 计时 watch time',
  waves: '波浪 水 海 waves water',
  waypoints: '路径点 地图 探索 waypoint map',
  webcam: '摄像头 视频 webcam',
  webhook: 'Webhook 接口 连接 webhook',
  wheat: '小麦 谷物 农业 作物 wheat farm crop',
  wifi: '无线网络 信号 wifi signal',
  wind: '风 天气 气流 wind air',
  wine: '葡萄酒 饮品 酒 wine drink',
  wrench: '扳手 修理 工具 机械 wrench tool',
  zap: '闪电 能量 电力 加速 zap energy power',
  'zoom-in': '放大 缩放 zoom in',
  'zoom-out': '缩小 缩放 zoom out',
};

/** 把本地图标路径解析为可渲染的 file URL。 */
export function iconFileUrl(path: string, projectDir: string): string {
  const raw = toForwardSlashes(path).trim();
  if (!raw) return '';
  if (/^(https?:|data:|file:)/i.test(raw)) return raw;
  const abs = isAbsolutePath(raw) ? normalizePath(raw) : joinPath(projectDir, raw);
  const normalized = normalizePath(abs);
  if (!normalized) return '';
  return `file://${normalized.startsWith('/') ? '' : '/'}${normalized}`;
}

export function iconSearchText(name: string): string {
  return `${name.replace(/-/g, ' ')} ${ICON_KEYWORDS[name] ?? ''}`.toLowerCase();
}

export function IconDisplay({
  icon,
  size = 18,
  strokeWidth = 1.8,
  projectDir = '',
  className,
  style,
}: {
  icon?: IconRef | null;
  size?: number;
  strokeWidth?: number;
  projectDir?: string;
  className?: string;
  style?: CSSProperties;
}) {
  const [failed, setFailed] = useState('');
  useEffect(() => {
    setFailed('');
  }, [icon?.source, icon?.value]);

  if (icon?.source === 'library' && icon.value && LUCIDE_ICONS[icon.value]) {
    return (
      <span
        className={`icon-display ${className ?? ''}`}
        style={{ display: 'inline-flex', width: size, height: size, flex: 'none', ...style }}
        data-icon-library={icon.value}
        aria-hidden="true"
      >
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          focusable="false"
        >
          {LUCIDE_ICONS[icon.value].map(([tag, attrs], index) =>
            createElement(tag, { key: index, ...(attrs as Record<string, string | number>) }),
          )}
        </svg>
      </span>
    );
  }
  if (icon?.source === 'file' && icon.value) {
    const isImagePath = /\.(png|svg|jpe?g|webp|ico)(?:[?#].*)?$/i.test(icon.value.trim());
    const url = isImagePath ? iconFileUrl(icon.value, projectDir) : '';
    if (url && failed !== url) {
      return (
        <img
          className={`icon-display ${className ?? ''}`}
          src={url}
          width={size}
          height={size}
          style={{ width: size, height: size, objectFit: 'contain', flex: 'none', ...style }}
          alt=""
          onError={() => setFailed(url)}
        />
      );
    }
  }
  return <Icon name="image" size={size} className={className} style={style} />;
}

/** 类型默认图标名（未显式设置图标时使用）。 */
export function defaultLibraryIconForType(typeName: string): string {
  if (typeName === '物品') return 'box';
  if (typeName === '配方') return 'book';
  if (typeName === '建筑') return 'factory';
  return 'layers';
}

export function IconPicker({
  value,
  projectDir,
  projectSaved = true,
  onChange,
  onClose,
  title,
}: {
  value?: IconRef | null;
  projectDir: string;
  projectSaved?: boolean;
  onChange(next: IconRef | null): void;
  onClose(): void;
  title?: string;
}) {
  const t = useT();
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<'library' | 'file'>(value?.source === 'file' ? 'file' : 'library');
  const [filePath, setFilePath] = useState(value?.source === 'file' ? value.value : '');
  const [fileError, setFileError] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  useEffect(() => {
    if (mode === 'library') searchRef.current?.focus();
  }, [mode]);

  const names = useMemo(() => Object.keys(LUCIDE_ICONS).sort((a, b) => a.localeCompare(b)), []);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return names;
    return names.filter((name) => iconSearchText(name).includes(q));
  }, [names, query]);

  const pickFile = async () => {
    try {
      const files = optionalDesktopGateway()?.files;
      if (!files) return;
      const picked = await files.pickFile({
        title: t('选择图标文件'),
        extensions: ['png', 'svg', 'jpg', 'jpeg', 'webp', 'ico'],
      });
      if (!picked) return;
      const relative = projectDir ? relativePath(picked, projectDir) : picked;
      setFilePath(relative);
      setFileError(null);
      onChange({ source: 'file', value: toForwardSlashes(relative) });
    } catch (error) {
      setFileError(error instanceof Error ? error.message : String(error));
    }
  };

  const commitFilePath = (raw: string) => {
    const next = toForwardSlashes(raw).trim();
    setFilePath(next);
    if (!next) {
      setFileError(null);
      return;
    }
    const isImage = /\.(png|svg|jpe?g|webp|ico)$/i.test(next);
    if (!isImage) {
      setFileError(t('请选择 png / svg / jpg / webp / ico 图标文件'));
      return;
    }
    setFileError(null);
    onChange({ source: 'file', value: next });
  };

  return (
    <div
      className="icon-picker-backdrop"
      role="presentation"
      onPointerDown={(event) => {
        event.stopPropagation();
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="icon-picker-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title || t('选择图标')}
        data-testid="icon-picker"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <div className="icon-picker-head">
          <strong>{title || t('选择图标')}</strong>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t('关闭')}>
            <Icon name="close" size={16} />
          </button>
        </div>
        <div style={{ alignSelf: 'flex-start' }}>
          <Segmented<'library' | 'file'>
            value={mode}
            onChange={setMode}
            ariaLabel={t('选择图标')}
            testId="icon-picker-tabs"
            options={[
              { value: 'library', label: t('开源图标库'), testId: 'icon-picker-tab-library' },
              { value: 'file', label: t('本地图标文件'), testId: 'icon-picker-tab-file' },
            ]}
          />
        </div>
        {mode === 'library' ? (
          <>
            <div className="icon-picker-search">
              <Icon name="search" size={14} />
              <input
                ref={searchRef}
                className="input"
                type="search"
                value={query}
                placeholder={t('搜索图标（中文 / English / 名称）')}
                data-testid="icon-picker-search"
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            <div className="icon-picker-grid" data-testid="icon-picker-grid">
              {filtered.map((name) => (
                <button
                  key={name}
                  type="button"
                  className={`icon-picker-cell${
                    value?.source === 'library' && value.value === name ? ' is-active' : ''
                  }`}
                  title={name}
                  data-testid="icon-picker-option"
                  data-icon-name={name}
                  onClick={() => {
                    onChange({ source: 'library', value: name });
                    onClose();
                  }}
                >
                  <IconDisplay icon={{ source: 'library', value: name }} size={22} />
                </button>
              ))}
              {filtered.length === 0 ? (
                <div className="icon-picker-empty">{t('没有匹配的图标，换个关键词试试。')}</div>
              ) : null}
            </div>
            <p className="icon-picker-hint">
              {t('默认使用开源 Lucide 图标库（ISC 许可）；也可以切到本地图标文件。')}
            </p>
          </>
        ) : (
          <div className="icon-picker-file">
            <div className="icon-picker-file-preview">
              {filePath ? (
                <IconDisplay
                  icon={{ source: 'file', value: filePath }}
                  size={48}
                  projectDir={projectDir}
                />
              ) : (
                <Icon name="image" size={36} />
              )}
            </div>
            <div className="icon-picker-file-form">
              <div className="icon-picker-file-row">
                <input
                  className="input"
                  type="text"
                  value={filePath}
                  placeholder={t('图标文件路径（相对于项目文件目录）')}
                  data-testid="icon-picker-file-path"
                  spellCheck={false}
                  onChange={(event) => setFilePath(event.target.value)}
                  onBlur={(event) => commitFilePath(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      commitFilePath(filePath);
                    }
                  }}
                />
                <Button
                  variant="subtle"
                  data-testid="icon-picker-file-pick"
                  onClick={() => void pickFile()}
                >
                  <Icon name="folderOpen" size={14} />
                  {t('选择文件')}
                </Button>
              </div>
              {fileError ? (
                <div className="field-error" role="alert">
                  {fileError}
                </div>
              ) : null}
              <p className="icon-picker-hint">
                {projectSaved
                  ? t('本地图标按文件地址保存，相对于项目 JSON 所在目录；也支持绝对路径。')
                  : t('项目尚未导出，路径暂按默认工程目录记录；首次导出时会自动重定位。')}
              </p>
              <div className="icon-picker-file-actions">
                <Button
                  variant="subtle"
                  onClick={() => {
                    setFilePath('');
                    setFileError(null);
                    onChange(null);
                  }}
                >
                  {t('清除图标')}
                </Button>
                <Button
                  variant="primary"
                  data-testid="icon-picker-file-confirm"
                  onClick={() => {
                    commitFilePath(filePath);
                    if (filePath.trim()) onClose();
                  }}
                >
                  {t('使用此图标')}
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
