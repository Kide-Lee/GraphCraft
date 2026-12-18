import { defineConfig } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Pick a locally installed Chromium-based browser so the suite never has to
 * download one:
 * - Windows keeps the original behaviour (system Microsoft Edge).
 * - Linux / macOS looks for Chrome / Chromium / Edge, then for a Helium AppImage.
 *   If the AppImage cannot mount (no FUSE), it is unpacked into a cache dir and
 *   the inner binary is used.
 * - PLAYWRIGHT_EXECUTABLE_PATH overrides detection.
 */
function findExecutable(): string | undefined {
  const explicit = process.env.PLAYWRIGHT_EXECUTABLE_PATH?.trim();
  if (explicit) return explicit;

  if (process.platform === 'win32') return undefined;

  const directCandidates = [
    process.env.CHROMIUM_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
    '/usr/bin/microsoft-edge-stable',
    '/usr/bin/helium',
    '/usr/bin/helium-browser',
    '/opt/helium/helium',
  ].filter((value): value is string => Boolean(value));

  for (const candidate of directCandidates) {
    if (fs.existsSync(candidate)) return candidate;
  }

  const appImageCandidates = [
    process.env.HELIUM_APPIMAGE,
    path.join(os.homedir(), 'Applications', 'helium.AppImage'),
    path.join(os.homedir(), '.local', 'bin', 'helium.AppImage'),
  ].filter((value): value is string => Boolean(value));

  for (const appImage of appImageCandidates) {
    if (!fs.existsSync(appImage)) continue;
    try {
      execFileSync(appImage, ['--version'], { stdio: 'ignore', timeout: 15_000 });
      return appImage;
    } catch {
      const extracted = extractAppImage(appImage);
      if (extracted) return extracted;
    }
  }

  try {
    execFileSync('helium', ['--version'], { stdio: 'ignore', timeout: 15_000 });
    return 'helium';
  } catch {
    return undefined;
  }
}

function extractAppImage(appImage: string): string | undefined {
  const cacheRoot = process.env.HELIUM_EXTRACT_DIR
    ? process.env.HELIUM_EXTRACT_DIR
    : path.join(os.tmpdir(), 'recipe-loom-helium');
  const squashfsRoot = path.join(cacheRoot, 'squashfs-root');
  const innerCandidates = [
    path.join(squashfsRoot, 'opt', 'helium', 'helium'),
    path.join(squashfsRoot, 'usr', 'bin', 'helium'),
  ];
  const cached = innerCandidates.find((candidate) => fs.existsSync(candidate));
  if (cached) return cached;

  try {
    fs.mkdirSync(cacheRoot, { recursive: true });
    execFileSync(appImage, ['--appimage-extract'], {
      cwd: cacheRoot,
      stdio: 'ignore',
      timeout: 180_000,
    });
  } catch {
    return undefined;
  }
  return innerCandidates.find((candidate) => fs.existsSync(candidate));
}

/** Chromium writes profiles / Crash Reports into HOME, which can be read-only. */
function browserEnv(): Record<string, string> | undefined {
  const home = os.homedir();
  let homeWritable = false;
  try {
    const probe = path.join(home, `.recipe-loom-write-probe-${process.pid}`);
    fs.writeFileSync(probe, '');
    fs.rmSync(probe, { force: true });
    homeWritable = true;
  } catch {
    homeWritable = false;
  }
  if (homeWritable) return undefined;

  const fallback = path.join(os.tmpdir(), 'recipe-loom-browser-home');
  fs.mkdirSync(path.join(fallback, '.config'), { recursive: true });
  fs.mkdirSync(path.join(fallback, '.cache'), { recursive: true });
  fs.mkdirSync(path.join(fallback, '.local', 'share'), { recursive: true });
  return {
    ...process.env,
    HOME: fallback,
    XDG_CONFIG_HOME: path.join(fallback, '.config'),
    XDG_CACHE_HOME: path.join(fallback, '.cache'),
    XDG_DATA_HOME: path.join(fallback, '.local', 'share'),
    XDG_RUNTIME_DIR: fallback,
    DBUS_SESSION_BUS_ADDRESS: 'disabled:',
  } as Record<string, string>;
}

const executablePath = findExecutable();
// Helium 151 segfaults whenever a BrowserContext closes; tests/fixtures.ts
// keeps one shared context per worker when this flag is set.
if (executablePath && /helium/i.test(executablePath)) {
  process.env.RL_SHARED_CONTEXT = '1';
}
const env = executablePath ? browserEnv() : undefined;
const browserOptions =
  process.platform === 'win32' && !executablePath
    ? { channel: 'msedge' }
    : executablePath
      ? {
          launchOptions: {
            executablePath,
            args: ['--no-sandbox', '--disable-dev-shm-usage'],
            ...(env ? { env } : {}),
          },
        }
      : {};

export default defineConfig({
  testDir: './tests',
  testMatch: /.*\.spec\.ts/,
  timeout: 45_000,
  expect: { timeout: 8_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  webServer: {
    command: 'npm run dev',
    url: 'http://127.0.0.1:5173',
    reuseExistingServer: true,
    timeout: 120_000,
  },
  use: {
    baseURL: 'http://127.0.0.1:5173',
    browserName: 'chromium',
    headless: true,
    viewport: { width: 1440, height: 900 },
    colorScheme: 'dark',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    ...browserOptions,
  },
});
