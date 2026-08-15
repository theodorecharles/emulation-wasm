import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { controllerProfileFor, controllerProfiles } from '../adapters/controller-profiles.mjs';

const repoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = file => JSON.parse(fs.readFileSync(path.join(repoDir, file), 'utf8'));
const require = createRequire(import.meta.url);

test('four variants and five image identities are locked', () => {
  const manifest = readJson('web/wasm-game.json');
  const images = readJson('images.json');
  assert.deepEqual(Object.keys(manifest.variants), ['nes', 'snes', 'ps1', 'ps2']);
  assert.deepEqual(images.images.map(image => image.name), [
    'emulation-wasm', 'nes-wasm', 'snes-wasm', 'ps1-wasm', 'ps2-wasm'
  ]);
  assert.deepEqual(images.images.map(image => image.variant), ['suite', 'nes', 'snes', 'ps1', 'ps2']);
  assert.ok(images.images.slice(1).every(image => image.locked === true));
});

test('all public statuses use the portfolio vocabulary', () => {
  const manifest = readJson('web/wasm-game.json');
  for (const variant of Object.values(manifest.variants)) {
    assert.equal(variant.status, 'Still in development');
    assert.equal(variant.runtimeReady, false);
  }
});

test('manifest declares framework-owned persistence and custom controller policy', () => {
  const manifest = readJson('web/wasm-game.json');
  assert.deepEqual(manifest.controller, {
    mode: 'custom', connectOnLauncher: true, allowKeyboardFallback: true
  });
  assert.equal(manifest.persistence.root, '/persistent/{variant}');
  assert.equal(manifest.persistence.requestDurability, true);
  assert.ok(manifest.persistence.intervalMs > manifest.persistence.debounceMs);
});

test('adapter profiles cover each variant and preserve analog PS2 values', () => {
  assert.deepEqual(Object.keys(controllerProfiles), ['nes', 'snes', 'ps1', 'ps2']);
  for (const variant of Object.keys(controllerProfiles)) {
    const profile = controllerProfileFor(variant);
    assert.equal(profile.mode, 'custom');
    assert.equal(profile.keyboard.KeyW, 'dpad.up');
    assert.equal(profile.keyboard.KeyA, 'dpad.left');
    assert.equal(profile.actions['dpad.up'], `${variant}.up`);
    assert.equal(profile.actions['dpad.left'], `${variant}.left`);
    assert.equal(profile.gamepad.buttons[9], 'start');
    assert.ok(Object.isFrozen(profile));
  }
  assert.equal(controllerProfileFor('ps2').preserveAnalogButtonValues, true);
  assert.throws(() => controllerProfileFor('unknown'), /Unknown controller profile/);
});

test('downstream owns no framework document artifacts', () => {
  const forbidden = ['index.html', 'service-worker.js', 'app.webmanifest'];
  for (const name of forbidden) assert.equal(fs.existsSync(path.join(repoDir, 'web', name)), false);
  const css = fs.readdirSync(path.join(repoDir, 'web'), { recursive: true }).filter(name => String(name).endsWith('.css'));
  assert.deepEqual(css, []);
});

test('framework 0.9 normalizes the active fixed-plus-media suite fail closed', () => {
  const { normalizeManifestCollection } = require('../../wasm-game-framework/server/provisioning.js');
  const manifests = normalizeManifestCollection(readJson('web/wasm-game-data.json'));
  assert.deepEqual([...manifests.keys()], ['nes', 'snes', 'ps1', 'ps2']);
  assert.equal(manifests.get('nes').files.length, 0);
  assert.equal(manifests.get('nes').mediaLibrary.minimumEntries, 1);
  assert.equal(manifests.get('snes').mediaLibrary.maxFilesPerEntry, 1);
  assert.deepEqual(manifests.get('ps1').files.map(file => file.name), [
    'scph5500.bin', 'scph5501.bin', 'scph5502.bin'
  ]);
  assert.equal(manifests.get('ps1').mediaLibrary.validator.export, 'validateConsoleMediaBundle');
  assert.equal(manifests.get('ps2').mediaLibrary.maxBrowserCacheBytes, 0,
    'PS2 must fail closed until the range-backed random-access contract exists');
});

test('adapter uses the released controller, persistence, and selected-media contracts', () => {
  const adapter = fs.readFileSync(path.join(repoDir, 'web/game-adapter.js'), 'utf8');
  assert.match(adapter, /controllerFrame\(detail\)/);
  assert.match(adapter, /controllerChanged\(detail, context\)/);
  assert.doesNotMatch(adapter, /controllerInput|controllerConnected|controllerDisconnected/);
  assert.match(adapter, /context\.dataClient\.media\.load/);
  assert.match(adapter, /await context\.persistence\.attach/);
  assert.match(adapter, /context\.framework\.mountOwnerFiles/);
  assert.match(adapter, /requiresRandomAccessMedia/);
  const staging = fs.readFileSync(path.join(repoDir, 'scripts/prepare-site.mjs'), 'utf8');
  assert.match(staging, /'wasm-game-data\.json'/,
    'every suite and locked image must ship the active declarative data policy');
});

test('normal launcher and README copy avoid storage boilerplate', () => {
  const manifest = readJson('web/wasm-game.json');
  const normal = [manifest.description, ...Object.values(manifest.variants).flatMap(value => [value.description, value.pwa.description])].join('\n');
  assert.doesNotMatch(normal, /\b(?:legal(?:ly)?|illegal|piracy|owner[- ]?(?:supplied|provided)|game data|cached?|uploaded?)\b/i);
  assert.doesNotMatch(fs.readFileSync(path.join(repoDir, 'README.md'), 'utf8'), /\b(?:legal(?:ly)?|illegal|piracy)\b/i);
});

test('source lock and shell scripts validate', () => {
  execFileSync(process.execPath, [path.join(repoDir, 'scripts/verify-source-lock.mjs')], { stdio: 'pipe' });
  for (const script of ['fetch-sources.sh', 'build-native-core.sh', 'build-web.sh', 'build-images.sh']) {
    const result = spawnSync('bash', ['-n', path.join(repoDir, 'scripts', script)], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  }
});

test('native core builder exposes only verified milestones', () => {
  const script = fs.readFileSync(path.join(repoDir, 'scripts/build-native-core.sh'), 'utf8');
  assert.match(script, /nestopia-jg\/nestopia\/libnestopia-jg\.a/);
  assert.match(script, /bsnes-jg\/bsnes\/libbsnes-jg\.a/);
  assert.match(script, /USE_VENDORED_SAMPLERATE=1/);
  assert.match(script, /PS1 core audit reached Emscripten compilation/);
  assert.match(script, /existing Play! browser host is intentionally excluded/);
});

test('Play native build policy excludes its existing browser host', () => {
  const play = readJson('source-lock.json').sources.play;
  assert.deepEqual(play.excludedFromBuild, ['js/play_browser', 'Source/ui_js', 'build_cmake']);
  const runtimeSources = [
    'CMakeLists.txt', 'web/game-adapter.js', 'scripts/build-web.sh', 'scripts/prepare-site.mjs'
  ].map(file => fs.readFileSync(path.join(repoDir, file), 'utf8')).join('\n');
  assert.doesNotMatch(runtimeSources, /js\/play_browser|Source\/ui_js|generated Play\.wasm/);
});

test('framework lock names the tested 0.9.1 release exactly', () => {
  const lock = readJson('framework-lock.json');
  assert.equal(lock.version, '0.9.1');
  assert.equal(lock.status, 'released');
  assert.match(lock.commit, /^[0-9a-f]{40}$/);
  assert.equal(lock.commit, '68bfbd1dbc0104084c7760e486b7437d4c7bb90e');
  assert.ok(lock.requiredContracts.includes('variant-scoped-persistence'));
  assert.ok(lock.requiredContracts.includes('launch-card-controller-connection'));
  assert.ok(lock.requiredContracts.includes('media-library-provisioning'));
  assert.ok(lock.requiredContracts.includes('atomic-multi-file-media'));
  assert.ok(lock.requiredContracts.includes('selected-media-browser-cache'));
});
