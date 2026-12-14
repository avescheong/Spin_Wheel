import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const distOfflineDir = path.join(rootDir, 'dist-offline');
const releaseRootDir = path.join(rootDir, 'release');
const packageDirName = 'SpinWheel-Windows-Offline';
const packageDir = path.join(releaseRootDir, packageDirName);
const zipPath = path.join(releaseRootDir, `${packageDirName}.zip`);

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

function injectBeforeTag(html, tag, snippet) {
  const idx = html.toLowerCase().lastIndexOf(tag.toLowerCase());
  if (idx === -1) {
    throw new Error(`Could not find closing tag "${tag}" in built HTML.`);
  }
  return `${html.slice(0, idx)}${snippet}\n  ${html.slice(idx)}`;
}

function auditOfflineHtml(html) {
  if (/<script\b[^>]*\bsrc\s*=/i.test(html)) {
    throw new Error('Offline audit failed: external <script src="..."> tag found in SpinWheel.html.');
  }
  if (/<link\b[^>]*\brel\s*=\s*["']?stylesheet\b/i.test(html)) {
    throw new Error('Offline audit failed: external <link rel="stylesheet"> tag found in SpinWheel.html.');
  }
  if (/fonts\.googleapis\.com|fonts\.gstatic\.com/i.test(html)) {
    throw new Error('Offline audit failed: Google Fonts reference found in SpinWheel.html.');
  }

  const urlMatches = html.match(/https?:\/\/[^\s"'<>`)\\]+/gi) ?? [];
  const disallowedUrls = [...new Set(urlMatches)].filter(
    (url) => !url.startsWith('http://www.w3.org/') && !url.startsWith('https://www.w3.org/'),
  );
  if (disallowedUrls.length > 0) {
    console.warn(
      `[pack-offline] Note: found ${disallowedUrls.length} non-W3C http(s) URL string(s) inside bundle:\n  - ${disallowedUrls.join('\n  - ')}`,
    );
  }
}

function main() {
  console.log('[pack-offline] Building offline Vite bundle...');
  const viteBin = path.join(rootDir, 'node_modules', 'vite', 'bin', 'vite.js');
  execFileSync(process.execPath, [viteBin, 'build'], {
    cwd: rootDir,
    env: { ...process.env, OFFLINE_BUILD: 'true' },
    stdio: 'inherit',
  });

  const builtHtmlPath = path.join(distOfflineDir, 'index.html');
  if (!fs.existsSync(builtHtmlPath)) {
    throw new Error(`Expected built HTML at ${builtHtmlPath}`);
  }

  const assetsDir = path.join(distOfflineDir, 'assets');
  if (!fs.existsSync(assetsDir)) {
    throw new Error(`Expected assets directory at ${assetsDir}`);
  }

  const assetFiles = fs.readdirSync(assetsDir);
  const leftoverFonts = assetFiles.filter((file) => /\.(woff2?|ttf|otf|eot)$/i.test(file));
  if (leftoverFonts.length > 0) {
    throw new Error(
      `Offline build failed to inline font assets: ${leftoverFonts.join(', ')}`,
    );
  }

  const cssFiles = assetFiles.filter((file) => file.endsWith('.css'));
  const jsFiles = assetFiles.filter((file) => file.endsWith('.js'));
  if (cssFiles.length !== 1 || jsFiles.length !== 1) {
    throw new Error(
      `Expected exactly 1 CSS and 1 JS file in ${assetsDir}, got CSS=[${cssFiles.join(', ')}], JS=[${jsFiles.join(', ')}]`,
    );
  }

  const cssContent = fs.readFileSync(path.join(assetsDir, cssFiles[0]), 'utf8');
  const jsContent = fs.readFileSync(path.join(assetsDir, jsFiles[0]), 'utf8');
  let html = fs.readFileSync(builtHtmlPath, 'utf8');

  html = html
    .replace(/<link\b[^>]*\brel\s*=\s*["']?stylesheet\b[^>]*>\s*/gi, '')
    .replace(/<link\b[^>]*\brel\s*=\s*["']?modulepreload\b[^>]*>\s*/gi, '')
    .replace(/<script\b[^>]*\bsrc\s*=\s*["'][^"']+["'][^>]*>\s*<\/script>\s*/gi, '');

  const safeCss = cssContent.replace(/<\/(style)/gi, (_m, tag) => `<\\/${tag}`);
  const safeJs = jsContent.replace(/<\/(script)/gi, (_m, tag) => `<\\/${tag}`);

  html = injectBeforeTag(html, '</head>', `<style>\n${safeCss}\n    </style>`);
  html = injectBeforeTag(html, '</body>', `<script>\n${safeJs}\n    </script>`);

  auditOfflineHtml(html);

  fs.rmSync(packageDir, { recursive: true, force: true });
  fs.mkdirSync(packageDir, { recursive: true });

  const outHtmlPath = path.join(packageDir, 'SpinWheel.html');
  fs.writeFileSync(outHtmlPath, html, 'utf8');

  const batContent = [
    '@echo off',
    'setlocal DisableDelayedExpansion',
    '',
    'set "HTML_PATH=%~dp0SpinWheel.html"',
    'if not exist "%HTML_PATH%" (',
    '  echo [SpinWheel] Could not find "%HTML_PATH%".',
    '  pause',
    '  exit /b 1',
    ')',
    '',
    'setlocal EnableDelayedExpansion',
    'set "URL_PATH=!HTML_PATH:\\=/!"',
    'set "URL_PATH=!URL_PATH: =%%20!"',
    'set "URL_PATH=!URL_PATH:#=%%23!"',
    '',
    'set "BROWSER="',
    'if exist "%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe" set "BROWSER=%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe"',
    'if not defined BROWSER if exist "%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe" set "BROWSER=%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe"',
    'if not defined BROWSER if exist "%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe" set "BROWSER=%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe"',
    'if not defined BROWSER if exist "%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe" set "BROWSER=%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe"',
    'if not defined BROWSER if exist "%LocalAppData%\\Google\\Chrome\\Application\\chrome.exe" set "BROWSER=%LocalAppData%\\Google\\Chrome\\Application\\chrome.exe"',
    '',
    'if defined BROWSER (',
    '  start "" "!BROWSER!" --app="file:///!URL_PATH!" --window-size=1280,840',
    '  exit /b 0',
    ')',
    '',
    'start "" "!HTML_PATH!"',
    'exit /b 0',
    '',
  ].join('\r\n');

  const outBatPath = path.join(packageDir, 'Launch_SpinWheel.bat');
  fs.writeFileSync(outBatPath, batContent, 'utf8');

  const readmeContent = [
    'SpinWheel - Windows Offline Edition',
    '===================================',
    '',
    'How to Run',
    '----------',
    '1. Double-click "Launch_SpinWheel.bat" to open SpinWheel in a clean desktop',
    '   App Mode window using Microsoft Edge or Google Chrome (with automatic',
    '   fallback to your default browser if neither is found).',
    '2. Or double-click "SpinWheel.html" directly to open it in any browser.',
    '',
    'Offline & Portable',
    '------------------',
    '- 100% self-contained: all code, styles, icons, and fonts are bundled inside',
    '  SpinWheel.html. No internet connection, Node.js, or installer is required.',
    '- Copy the whole folder (or just SpinWheel.html) to a USB drive or classroom',
    '  PC and run it anywhere.',
    '',
    'Saved Data',
    '----------',
    '- Your entries, settings, winner history, and saved wheels are stored locally',
    '  in your browser storage (localStorage).',
    '- Note: Keeping SpinWheel.html in the same folder path preserves its local',
    '  saved wheels across sessions in Edge/Chrome.',
    '',
  ].join('\r\n');

  const outReadmePath = path.join(packageDir, 'README_OFFLINE.txt');
  fs.writeFileSync(outReadmePath, readmeContent, 'utf8');

  if (fs.existsSync(zipPath)) {
    fs.rmSync(zipPath, { force: true });
  }

  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `Compress-Archive -Path '${packageDir.replace(/'/g, "''")}' -DestinationPath '${zipPath.replace(/'/g, "''")}' -Force`,
    ],
    { cwd: rootDir, stdio: 'inherit' },
  );

  const htmlStats = fs.statSync(outHtmlPath);
  const batStats = fs.statSync(outBatPath);
  const readmeStats = fs.statSync(outReadmePath);
  const zipStats = fs.statSync(zipPath);

  console.log('\n[pack-offline] Windows offline package ready:');
  console.log(`  - ${outHtmlPath} (${formatBytes(htmlStats.size)})`);
  console.log(`  - ${outBatPath} (${formatBytes(batStats.size)})`);
  console.log(`  - ${outReadmePath} (${formatBytes(readmeStats.size)})`);
  console.log(`  - ${zipPath} (${formatBytes(zipStats.size)})`);
}

main();
