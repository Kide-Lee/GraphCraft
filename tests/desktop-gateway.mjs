import assert from 'node:assert/strict';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url);
const { createDesktopGateway, desktopGateway, optionalDesktopGateway, provideDesktopGateway } =
  await jiti.import('../src/application/ports/desktopGateway.ts');

let calls = [];
const fake = {
  isDesktop: true,
  files: { defaultProjectDir: async () => 'C:/test' },
  windowControls: { minimize: () => calls.push('minimize') },
  openProject: async () => ({ path: 'C:/test/project.json', text: '{}' }),
  prepareExport: async (options) => ({ token: options.kind, filePath: 'C:/test/export.json' }),
  writeExport: async (token, bytes) => {
    calls.push([token, [...bytes]]);
    return { saved: true };
  },
  toggleDevTools: () => calls.push('devtools'),
};

// 工厂不解析环境；可以在没有 window/Electron 的 Node 中实例化。
let resolved = 0;
const access = createDesktopGateway(() => { resolved += 1; return fake; });
assert.equal(resolved, 0);
assert.equal(access.get(), fake);
assert.equal(resolved, 1);
assert.equal(createDesktopGateway(() => undefined).optional(), undefined);
assert.throws(() => createDesktopGateway(() => undefined).get(), /桌面桥接不可用/);

// 应用调用和测试替身使用同一入口，异步结果、参数与订阅对象原样保留。
const restore = provideDesktopGateway(fake);
try {
  assert.equal(desktopGateway(), fake);
  assert.equal(await desktopGateway().files.defaultProjectDir(), 'C:/test');
  assert.deepEqual(await desktopGateway().openProject(), { path: 'C:/test/project.json', text: '{}' });
  const target = await desktopGateway().prepareExport({ kind: 'json', suggestedName: 'x.json' });
  assert.deepEqual(await desktopGateway().writeExport(target.token, new Uint8Array([1, 2])), { saved: true });
  desktopGateway().windowControls.minimize();
  desktopGateway().toggleDevTools();
  assert.deepEqual(calls, [['json', [1, 2]], 'minimize', 'devtools']);

  const removeAbsent = provideDesktopGateway(undefined);
  assert.equal(optionalDesktopGateway(), undefined);
  assert.throws(() => desktopGateway(), /桌面桥接不可用/);
  removeAbsent();
  removeAbsent();
  assert.equal(desktopGateway(), fake);

  const removeA = provideDesktopGateway({ ...fake, isDesktop: true });
  const second = { ...fake, isDesktop: true };
  const removeB = provideDesktopGateway(second);
  removeA(); // 非栈顶释放不应复活旧 provider 或移除新 provider。
  assert.equal(desktopGateway(), second);
  removeB();
  assert.equal(desktopGateway(), fake);
} finally {
  restore();
}
assert.equal(optionalDesktopGateway(), undefined);
console.log('desktop-gateway: all assertions passed');
