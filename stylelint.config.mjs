/**
 * stylelint 配置：把「样式回退」挡在提交前。
 *
 * 目标不是一次清理干净，而是让**新增**样式不再重复旧问题。
 * 因此存量文件在 overrides 里逐条豁免，每迁移完一个文件就删掉对应一行。
 */

export default {
  rules: {
    // 颜色只允许出现在 src/styles/tokens.css
    'color-no-hex': true,
    'color-named': 'never',
    // 不允许 !important
    'declaration-no-important': true,
    // 限制选择器复杂度
    'selector-max-id': 0,
    'selector-max-compound-selectors': 3,
    // 组件类统一前缀；tokens 文件与既有文件除外
    'selector-class-pattern': [
      '^(gc-|loom-|is-|has-)[a-z0-9-]+$|^[a-z][a-z0-9-]*$',
      { message: '新增全局类请用 gc- 前缀（控件内部类由 CSS Modules 生成，不受此规则约束）' },
    ],
  },
  overrides: [
    {
      // 设计变量本身就是颜色字面量的唯一存放处
      files: ['src/styles/tokens.css'],
      rules: { 'color-no-hex': null, 'color-named': null },
    },
    {
      // 存量文件：迁移完成一个，就从这里删掉一行
      files: [
        'src/styles.css',
        'src/workspace.css',
        'src/loom/components/canvas.css',
        'src/loom/components/enum-settings.css',
        'src/loom/components/icon-picker.css',
        'src/loom/components/inspector.css',
        // 调色盘规则从 inspector.css 原样搬到此处（存量的 20 条 hex 未改写）。
        'src/loom/components/fields/color.css',
        'src/loom/components/language-settings.css',
        'src/loom/components/nav.css',
        'src/loom/components/table.css',
      ],
      rules: { 'color-no-hex': null, 'color-named': null, 'declaration-no-important': null },
    },
  ],
};
