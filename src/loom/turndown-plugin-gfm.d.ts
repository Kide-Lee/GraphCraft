/** turndown-plugin-gfm（CommonJS 包，无自带类型）：只需已安装 @types/turndown 的 Plugin 类型。 */
declare module 'turndown-plugin-gfm' {
  import TurndownService = require('turndown');

  export const gfm: TurndownService.Plugin;
  export const tables: TurndownService.Plugin;
  export const strikethrough: TurndownService.Plugin;
  export const taskListItems: TurndownService.Plugin;
  export const highlightedCodeBlock: TurndownService.Plugin;
}