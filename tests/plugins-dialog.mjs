import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const root = process.cwd();
const topBar = fs.readFileSync(path.join(root, 'src/loom/components/TopBar.tsx'), 'utf8');
const dialog = fs.readFileSync(path.join(root, 'src/loom/components/PluginsDialog.tsx'), 'utf8');

assert.match(topBar, /data-testid="menu-plugins"/);
assert.match(topBar, /onOpenPlugins/);
assert.match(dialog, /manager\.list\(\)/);
assert.match(dialog, /manager\.subscribe\(refresh\)/);
assert.match(dialog, /manager\.setEnabled\(plugin\.id, !plugin\.enabled\)/);
assert.match(dialog, /plugin\.core \? t\('始终启用'\)/);
assert.match(dialog, /扩展包安装暂不支持/);
assert.match(dialog, /plugin\.core \|\| busy/);
console.log('plugins-dialog: all assertions passed');
