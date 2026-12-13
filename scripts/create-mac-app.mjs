import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const run = (file, args) => execFileSync(file, args, { stdio: 'inherit' });

function refreshDesktopShortcut(destination) {
  const shortcut = path.join(os.homedir(), 'Desktop/ScholarLite.app');
  // Only refresh our existing link; leave custom launchers and real apps alone.
  if (!fs.lstatSync(shortcut, { throwIfNoEntry: false })?.isSymbolicLink()) return;
  const target = path.resolve(path.dirname(shortcut), fs.readlinkSync(shortcut));
  if (target !== destination) return;
  const replacement = path.join(path.dirname(shortcut), `.ScholarLite-${process.pid}.app`);
  fs.symlinkSync(destination, replacement, 'dir');
  try {
    // A new filesystem identity makes Finder discard the old link's icon cache.
    fs.renameSync(replacement, shortcut);
  } finally {
    if (fs.lstatSync(replacement, { throwIfNoEntry: false })) fs.unlinkSync(replacement);
  }
}

// A checkout-linked application does not need rebuilding for every JS change.
// Reuse only our matching bundle; never modify or delete a previous bundle in place.
function isCurrent(bundle, fingerprint) {
  const resources = path.join(bundle, 'Contents/Resources');
  try {
    return path.resolve(resources, fs.readlinkSync(path.join(resources, 'app'))) === path.resolve(root) &&
      fs.readFileSync(path.join(resources, 'ScholarLite.build'), 'utf8') === fingerprint &&
      spawnSync('/usr/bin/codesign', ['--verify', bundle]).status === 0;
  } catch {
    return false;
  }
}

// A local application entry point, linked to this checkout so PDF.js, native OCR
// and the existing Python environment retain their original runtime locations.
export function createMacApp({ reuse = false } = {}) {
  if (process.platform !== 'darwin') throw new Error('此启动入口需要 macOS。');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const release = path.join(root, 'release');
  const destination = path.join(release, 'ScholarLite.app');
  const fingerprint = createHash('sha256')
    .update(fs.readFileSync(fileURLToPath(import.meta.url)))
    .update(fs.readFileSync(path.join(root, 'assets/app-icon.png')))
    .update(fs.readFileSync(path.join(root, 'node_modules/electron/dist/version')))
    .update(pkg.version).update(process.arch).digest('hex');
  if (reuse && isCurrent(destination, fingerprint)) return destination;
  fs.mkdirSync(release, { recursive: true });
  const staging = fs.mkdtempSync(path.join(release, '.mac-app-'));
  const bundle = path.join(staging, 'ScholarLite.app');
  const contents = path.join(bundle, 'Contents');
  try {
    run('/usr/bin/ditto', ['--noqtn', path.join(root, 'node_modules/electron/dist/Electron.app'), bundle]);
    const plist = path.join(contents, 'Info.plist');
    const hasKey = key => spawnSync('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, plist]).status === 0;
    for (const [key, value] of Object.entries({
      CFBundleName: 'ScholarLite', CFBundleDisplayName: 'ScholarLite',
      CFBundleExecutable: 'ScholarLite', CFBundleIdentifier: 'app.local.scholarlite',
      CFBundleShortVersionString: pkg.version, CFBundleVersion: pkg.version,
      CFBundleIconFile: 'ScholarLite.icns',
      LSApplicationCategoryType: 'public.app-category.productivity',
    })) {
      const command = hasKey(key) ? `Set :${key} ${value}` : `Add :${key} string ${value}`;
      run('/usr/libexec/PlistBuddy', ['-c', command, plist]);
    }
    if (hasKey('ElectronAsarIntegrity')) run('/usr/libexec/PlistBuddy', ['-c', 'Delete :ElectronAsarIntegrity', plist]);
    fs.renameSync(path.join(contents, 'MacOS/Electron'), path.join(contents, 'MacOS/ScholarLite'));
    createIconSet(path.join(contents, 'Resources/ScholarLite.icns'));
    fs.writeFileSync(path.join(contents, 'Resources/ScholarLite.build'), fingerprint);
    fs.symlinkSync(root, path.join(contents, 'Resources/app'), 'dir');
    run('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', bundle]);
    run('/usr/bin/codesign', ['--verify', bundle]);
    const previous = path.join(release, `ScholarLite-previous-${Date.now()}.app`);
    const replacing = fs.existsSync(destination);
    if (replacing) fs.renameSync(destination, previous);
    try {
      fs.renameSync(bundle, destination);
    } catch (error) {
      if (replacing && !fs.existsSync(destination)) fs.renameSync(previous, destination);
      throw error;
    }
    refreshDesktopShortcut(destination);
    console.log(`ScholarLite: ${destination}`);
    return destination;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

function createIconSet(output) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'scholarlite-icon-'));
  const iconset = path.join(temp, 'ScholarLite.iconset');
  fs.mkdirSync(iconset);
  try {
    for (const size of [16, 32, 128, 256, 512]) {
      for (const scale of [1, 2]) {
        const pixels = size * scale;
        run('/usr/bin/sips', ['-z', String(pixels), String(pixels), path.join(root, 'assets/app-icon.png'), '--out',
          path.join(iconset, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`)]);
      }
    }
    run('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', output]);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  createMacApp();
}
