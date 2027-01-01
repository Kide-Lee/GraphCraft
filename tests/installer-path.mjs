#!/usr/bin/env node
/**
 * 安装期 graft 命令 PATH 注册的静态回归：
 * 覆盖 electron-builder 配置、Windows NSIS 自定义页 / 安装 / 卸载逻辑、
 * Linux 包装脚本、deb 的 debconf 模板 / config / postinst / postrm，以及安装文档。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function read(relPath) {
  // 统一换行，避免 CRLF 源文件导致断言误报。
  return fs.readFileSync(path.join(root, relPath), 'utf8').replace(/\r\n?/g, '\n');
}

const results = [];
function check(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}`);
  } catch (error) {
    results.push({ name, ok: false, detail: error?.stack || String(error) });
    console.error(`  ✗ ${name}\n      ${error?.stack || error}`);
  }
}

const yml = read('electron-builder.yml');
const nsis = read('build/installer.nsh');
const cmd = read('build/cli/graft.cmd');
const sh = read('build/cli/graft');
const templates = read('build/linux/templates');
const config = read('build/linux/config');
const afterInstall = read('build/linux/after-install.tpl');
const afterRemove = read('build/linux/after-remove.tpl');
const cliDoc = read('docs/agent-cli.md');
const readme = read('README.md');
const pkg = JSON.parse(read('package.json'));

check('electron-builder 引用 NSIS include、deb 脚本与 extraResources 启动器', () => {
  assert.match(yml, /^nsis:\n(?:.*\n)*?  include: installer\.nsh\n/m);
  assert.match(yml, /^  afterInstall: build\/linux\/after-install\.tpl$/m);
  assert.match(yml, /^  afterRemove: build\/linux\/after-remove\.tpl$/m);
  assert.match(yml, /^\s+- from: build\/cli\/graft\.cmd\n\s+to: cli\/graft\.cmd$/m);
  assert.match(yml, /^\s+- from: build\/cli\/graft\n\s+to: cli\/graft$/m);
  assert.match(yml, /^\s+- from: dist-cli\/graphcraft\.mjs\n\s+to: cli\/graphcraft\.mjs$/m);
});

check('deb 通过 fpm 打入 debconf 模板与 config 脚本，并声明 debconf 依赖', () => {
  assert.match(yml, /^\s+- --deb-templates\n\s+- build\/linux\/templates$/m);
  assert.match(yml, /^\s+- --deb-config\n\s+- build\/linux\/config$/m);
  assert.match(yml, /^\s+- debconf \| debconf-2\.0$/m);
});

check('NSIS 自定义页默认勾选，文案不重复提示', () => {
  assert.match(nsis, /!macro customPageAfterChangeDir/);
  assert.match(nsis, /Page custom GraftAddToPathPageCreate GraftAddToPathPageLeave/);
  assert.match(nsis, /"将 graft 命令添加到 PATH"/);
  // 未取消时默认勾选：customInit 先置 "1"，仅当注册表 AddToPath 为 "0" 才置 "0"。
  assert.match(nsis, /StrCpy \$GraftAddToPathState "1"\n\s+ReadRegStr \$GraftPathCompare SHELL_CONTEXT "\$\{INSTALL_REGISTRY_KEY\}" "AddToPath"\n\s+\$\{If\} \$GraftPathCompare == "0"\n\s+StrCpy \$GraftAddToPathState "0"/);
  // 页面以状态决定勾选：非 "0" 即勾选。
  assert.match(nsis, /\$\{If\} \$GraftAddToPathState != "0"\n\s+\$\{NSD_Check\} \$GraftAddToPathCheckbox/);
  // 更新安装不显示页面，沿用状态。
  assert.match(nsis, /\$\{If\} \$\{isUpdated\}\n\s+Abort/);
});

check('NSIS 安装时按用户/所有用户写 PATH 并记下选择，卸载时仅移除该目录项', () => {
  assert.match(nsis, /WriteRegExpandStr HKLM "SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment" "Path"/);
  assert.match(nsis, /ReadRegStr \$GraftPathCurrent HKLM "SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment" "Path"/);
  assert.match(nsis, /ReadRegStr \$GraftPathCurrent HKCU "Environment" "Path"/);
  assert.match(nsis, /WriteRegExpandStr HKCU "Environment" "Path"/);
  assert.match(nsis, /SendMessage \$\{HWND_BROADCAST\} \$\{WM_SETTINGCHANGE\} 0 "STR:Environment"/);
  // PATH 可能被 NSIS 变量长度截断时直接放弃写回，避免丢掉用户的长 PATH。
  assert.match(nsis, /IntOp \$GraftPathPos \$\{NSIS_MAX_STRLEN\} - 1\n\s+\$\{If\} \$GraftPathLen >= \$GraftPathPos\n\s+StrCpy \$GraftPathTooLong "1"/);
  assert.equal((nsis.match(/\$\{If\} \$GraftPathTooLong == "1"\n\s+Return/g) || []).length, 2);
  assert.match(nsis, /WriteRegStr SHELL_CONTEXT "\$\{INSTALL_REGISTRY_KEY\}" "AddToPath" "1"/);
  assert.match(nsis, /WriteRegStr SHELL_CONTEXT "\$\{INSTALL_REGISTRY_KEY\}" "AddToPath" "0"/);
  assert.match(nsis, /StrCpy \$GraftPathTarget "\$INSTDIR\\resources\\cli"/);
  // customUnInstall：升级场景（${isUpdated}）跳过清理；否则读取 AddToPath，仅当非 "0" 才调用 un. 前缀清理函数。
  assert.match(
    nsis,
    /!macro customUnInstall\n(?:.*\n)*?\s+\$\{IfNot\} \$\{isUpdated\}\n\s+StrCpy \$GraftMode \$installMode\n\s+ReadRegStr \$GraftPathCompare SHELL_CONTEXT "\$\{INSTALL_REGISTRY_KEY\}" "AddToPath"\n\s+\$\{If\} \$GraftPathCompare != "0"\n\s+StrCpy \$GraftPathTarget "\$INSTDIR\\resources\\cli"\n\s+Call un\.GraftRemovePathEntry\n\s+\$\{EndIf\}\n\s+\$\{EndIf\}\n!macroend/,
  );
  // 卸载器函数必须带 un. 前缀（electron-builder 分两次编译）。
  assert.match(nsis, /!insertmacro GraftRemovePathEntryMACRO un\.GraftRemovePathEntry/);
  assert.match(nsis, /!ifdef BUILD_UNINSTALLER\n\s+!insertmacro GraftTrimTrailingBackslashMACRO un\.GraftTrimTrailingBackslash/);
});

check('NSIS 追加 PATH 前按最终长度（原 PATH + 分隔符 + target）判断，超限跳过写回', () => {
  assert.match(
    nsis,
    /StrLen \$GraftPathLen \$GraftPathTarget\n\s+StrLen \$GraftPathPos \$GraftPathCurrent\n\s+\$\{If\} \$GraftPathPos != 0\n/,
  );
  assert.match(
    nsis,
    /IntOp \$GraftPathPos \$GraftPathPos - 1\n\s+StrCpy \$GraftPathChar \$GraftPathCurrent 1 \$GraftPathPos\n\s+\$\{If\} \$GraftPathChar != ";"\n\s+IntOp \$GraftPathLen \$GraftPathLen \+ 1\n\s+\$\{EndIf\}\n\s+StrLen \$GraftPathPos \$GraftPathCurrent\n\s+IntOp \$GraftPathLen \$GraftPathLen \+ \$GraftPathPos\n\s+\$\{EndIf\}\n\s+IntOp \$GraftPathPos \$\{NSIS_MAX_STRLEN\} - 1\n\s+\$\{If\} \$GraftPathLen >= \$GraftPathPos\n\s+StrCpy \$GraftPathTooLong "1"\n\s+Return/,
  );
});

check('NSIS 辅助函数不直接引用稍后声明的 $installMode（避免 include 顺序编译失败）', () => {
  const helperSection = nsis.split('!macro customInit')[0];
  assert.doesNotMatch(helperSection, /\$installMode\b/);
  assert.match(nsis, /\$\{If\} \$GraftMode == "all"/);
  assert.match(nsis, /StrCpy \$GraftMode \$installMode/);
});

check('NSIS 仅安装器使用的变量在卸载器编译时被排除（6001 警告会被视为错误）', () => {
  assert.match(nsis, /!ifndef BUILD_UNINSTALLER\nVar GraftAddToPathState\nVar GraftAddToPathCheckbox\nVar GraftPathFound\n!endif/);
});

check('Windows 启动器用电子运行时执行同目录 CLI，保留参数与退出码', () => {
  assert.match(cmd, /set "ELECTRON_RUN_AS_NODE=1"/);
  assert.match(cmd, /%~dp0graphcraft\.mjs/);
  assert.match(cmd, /%~dp0\.\.\\\.\.\\GraphCraft\.exe/);
  assert.match(cmd, /"%GRAFT_APP%" "%GRAFT_CLI%" %\*/);
  assert.match(cmd, /exit \/b %ERRORLEVEL%/);
});

check('Linux 启动器可执行，解析符号链接后用电子运行时执行同目录 CLI', () => {
  const mode = fs.statSync(path.join(root, 'build/cli/graft')).mode;
  assert.notEqual(mode & 0o111, 0, 'build/cli/graft 必须带可执行位');
  assert.match(sh, /^#!\/bin\/sh\n/);
  assert.match(sh, /readlink -f "\$self"/);
  assert.match(sh, /app="\$dir\/\.\.\/\.\.\/graphcraft"/);
  assert.match(sh, /app="\$dir\/\.\.\/\.\.\/GraphCraft\.exe"/);
  assert.match(sh, /cli="\$dir\/graphcraft\.mjs"/);
  assert.match(sh, /ELECTRON_RUN_AS_NODE=1 exec "\$app" "\$cli" "\$@"/);
  assert.match(sh, /exit 127/);
});

check('debconf 模板默认 true，config 以 high 优先级询问', () => {
  assert.match(templates, /^Template: graphcraft\/add-to-path$/m);
  assert.match(templates, /^Type: boolean$/m);
  assert.match(templates, /^Default: true$/m);
  assert.match(config, /\. \/usr\/share\/debconf\/confmodule/);
  assert.match(config, /db_input high graphcraft\/add-to-path \|\| true/);
  assert.match(config, /db_go \|\| true/);
});

check('deb 模板只使用 electron-builder 已定义的占位符', () => {
  const allowed = new Set(['executable', 'sanitizedProductName', 'productFilename']);
  for (const [name, text] of [['after-install.tpl', afterInstall], ['after-remove.tpl', afterRemove]]) {
    const found = [...text.matchAll(/\$\{([a-zA-Z]+)\}/g)].map((match) => match[1]);
    assert.ok(found.length > 0, `${name} 应保留默认模板占位符`);
    for (const placeholder of found) {
      assert.ok(allowed.has(placeholder), `${name} 出现未定义占位符 \${${placeholder}}`);
    }
    // 追加的 shell 变量不得写成 ${VAR}（会被 electron-builder 误当作宏）。
    for (const forbidden of ['${GRAFT_', '${RET}', '${APPARMOR_']) {
      assert.ok(!text.includes(forbidden), `${name} 不应出现 ${forbidden}`);
    }
  }
});

check('deb postinst 保留默认逻辑，按 debconf 答案创建或移除 /usr/bin/graft 链接', () => {
  assert.match(afterInstall, /update-alternatives --install '\/usr\/bin\/\$\{executable\}'/);
  assert.match(afterInstall, /update-desktop-database/);
  assert.match(afterInstall, /APPARMOR_PROFILE_TARGET/);
  assert.match(afterInstall, /GRAFT_CLI='\/opt\/\$\{sanitizedProductName\}\/resources\/cli\/graft'/);
  assert.match(afterInstall, /GRAFT_LINK='\/usr\/bin\/graft'/);
  assert.match(afterInstall, /\. \/usr\/share\/debconf\/confmodule/);
  assert.match(afterInstall, /db_input high graphcraft\/add-to-path \|\| true/);
  assert.match(afterInstall, /db_get graphcraft\/add-to-path \|\| true/);
  assert.match(afterInstall, /db_stop \|\| true/);
  // 未作答或 debconf 不可用时回退默认 true（只有明确 false/0 才不注册）。
  assert.match(afterInstall, /GRAFT_ADD_PATH=true/);
  assert.match(afterInstall, /if \[ "\$RET" = "false" \] \|\| \[ "\$RET" = "0" \]; then\n\s+GRAFT_ADD_PATH=false/);
  assert.match(afterInstall, /if \[ "\$GRAFT_ADD_PATH" = "true" \] && \[ -f "\$GRAFT_CLI" \]; then\n\s+chmod 0755 "\$GRAFT_CLI" \|\| true\n\s+if \[ -L "\$GRAFT_LINK" \] && \[ "\$\(readlink "\$GRAFT_LINK"\)" = "\$GRAFT_CLI" \]; then/);
  assert.match(afterInstall, /elif \[ -L "\$GRAFT_LINK" \] && \[ "\$\(readlink "\$GRAFT_LINK"\)" = "\$GRAFT_CLI" \]; then\n\s+# The question was declined/);
});

check('deb postinst 不覆盖外来 /usr/bin/graft，创建或刷新失败不致 postinst 失败', () => {
  // 外来文件 / 链接（含目录与悬空链接）：跳过并输出 warning 到 stderr，内容不改动。
  assert.match(
    afterInstall,
    /elif \[ -e "\$GRAFT_LINK" \] \|\| \[ -L "\$GRAFT_LINK" \]; then\n\s+#[^\n]*\n\s+echo "GraphCraft: warning: \$GRAFT_LINK already exists and is not managed by GraphCraft; leaving it unchanged\.[^\n]*" >&2/,
  );
  // 只有指向我们启动器的链接才刷新；创建/刷新失败只警告，不使 postinst 退出非 0。
  assert.match(afterInstall, /ln -sfn "\$GRAFT_CLI" "\$GRAFT_LINK" \|\| echo "GraphCraft: warning: could not refresh \$GRAFT_LINK; add \$GRAFT_CLI to PATH manually\." >&2/);
  assert.match(afterInstall, /ln -sfn "\$GRAFT_CLI" "\$GRAFT_LINK" \|\| echo "GraphCraft: warning: could not create \$GRAFT_LINK; add \$GRAFT_CLI to PATH manually\." >&2/);
  assert.doesNotMatch(afterInstall, /^\s+ln -sfn "\$GRAFT_CLI" "\$GRAFT_LINK"\s*$/m);
  // 拒绝安装 / 启动器缺失时只删除自己的链接。
  const decline = afterInstall.slice(afterInstall.indexOf('elif [ -L "$GRAFT_LINK" ]'));
  assert.match(decline, /rm -f "\$GRAFT_LINK" \|\| true/);
});

check('deb postrm 保留 GUI 清理逻辑，仅删除指向我们启动器的 /usr/bin/graft 链接', () => {
  assert.match(afterRemove, /update-alternatives --remove '\$\{executable\}' '\/opt\/\$\{sanitizedProductName\}\/\$\{executable\}'/);
  assert.match(afterRemove, /APPARMOR_PROFILE_DEST='\/etc\/apparmor\.d\/\$\{executable\}'/);
  // 追加段落里删除 /usr/bin/graft 必须严格位于「链接指向我们启动器」的判断内。
  const marker = '# GraphCraft: remove the graft CLI link';
  const index = afterRemove.indexOf(marker);
  assert.ok(index >= 0, '缺少 GraphCraft 清理段落');
  const graftCleanup = afterRemove.slice(index);
  assert.match(
    graftCleanup,
    /if \[ -L '\/usr\/bin\/graft' \] && \[ "\$\(readlink '\/usr\/bin\/graft'\)" = '\/opt\/\$\{sanitizedProductName\}\/resources\/cli\/graft' \]; then\n\s+rm -f '\/usr\/bin\/graft'\nfi\n?$/,
  );
  assert.equal((graftCleanup.match(/rm -f '\/usr\/bin\/graft'/g) || []).length, 1);
  // 默认的 GUI（/usr/bin/graphcraft）清理逻辑仍然保留。
  assert.match(afterRemove, /^if type update-alternatives >\/dev\/null 2>&1; then$/m);
  assert.match(afterRemove, /rm -f '\/usr\/bin\/\$\{executable\}'/);
});

check('文档说明安装向导默认勾选、debconf 默认加入与 AppImage/macOS 手动方式', () => {
  assert.match(readme, /将 graft 命令添加到 PATH/);
  assert.match(readme, /debconf/);
  assert.match(readme, /docs\/agent-cli\.md/);
  assert.match(cliDoc, /将 graft 命令添加到 PATH/);
  assert.match(cliDoc, /默认勾选/);
  assert.match(cliDoc, /debconf/);
  assert.match(cliDoc, /Default|默认/);
  assert.match(cliDoc, /dpkg-reconfigure 'graphcraft'/);
  assert.match(cliDoc, /AppImage/);
  assert.match(cliDoc, /\/Applications\/GraphCraft\.app\/Contents\/MacOS\/GraphCraft/);
  assert.match(cliDoc, /ELECTRON_RUN_AS_NODE=1/);
  assert.match(cliDoc, /不需要系统 Node\.js|不需要 Node/);
  // 源码用户的 npm link 说明保留。
  assert.match(cliDoc, /npm link/);
  assert.match(cliDoc, /resources\/cli\/graft/);
});

check('package.json 提供 test:installer-path 脚本', () => {
  assert.equal(pkg.scripts['test:installer-path'], 'node tests/installer-path.mjs');
});

const failed = results.filter((entry) => !entry.ok);
console.log(`\ninstaller-path: ${results.length - failed.length} 通过 / ${failed.length} 失败 / 共 ${results.length}`);
if (failed.length > 0) process.exit(1);
