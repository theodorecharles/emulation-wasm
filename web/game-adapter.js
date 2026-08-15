(function () {
  'use strict';

  const runtime = {
    state: 'launcher',
    stateBeforeContextLoss: 'launcher',
    module: null,
    context: null,
    controllerProfile: null,
    pressedActions: new Set(),
    loadedScripts: new Map()
  };

  function unavailable(context, reason) {
    const variant = context.variant || context.config.id;
    return new Error(reason || `${variant} native runtime has not reached its WebAssembly milestone.`);
  }

  async function loadControllerProfile(context) {
    const module = await import('/controller-profiles.mjs');
    return module.controllerProfileFor(context.variant);
  }

  function nativeInput(action, value, pressed) {
    if (!action) return;
    if (pressed || Math.abs(Number(value) || 0) > 0.0001) runtime.pressedActions.add(action);
    else runtime.pressedActions.delete(action);
    if (!runtime.module || typeof runtime.module.emulationSetAction !== 'function') return;
    runtime.module.emulationSetAction(action, Number(value) || 0, Boolean(pressed));
  }

  function releaseControllerActions() {
    for (const action of runtime.pressedActions) nativeInput(action, 0, false);
    runtime.pressedActions.clear();
  }

  function mapControllerFrame(detail) {
    const profile = runtime.controllerProfile;
    const gamepad = detail?.gamepad;
    if (!profile || !gamepad) return;
    for (const [index, control] of Object.entries(profile.gamepad.axes)) {
      const value = Math.max(-1, Math.min(1, Number(gamepad.axes[Number(index)]) || 0));
      nativeInput(profile.actions[control], value, Math.abs(value) > 0.0001);
    }
    for (const [index, control] of Object.entries(profile.gamepad.buttons)) {
      const button = gamepad.buttons[Number(index)] || { pressed: false, value: 0 };
      const value = profile.preserveAnalogButtonValues ? Number(button.value) || 0 : (button.pressed ? 1 : 0);
      nativeInput(profile.actions[control], value, Boolean(button.pressed));
    }
  }

  function keyboardInput(event, pressed) {
    if (runtime.state !== 'gameplay' || event.repeat) return;
    const action = runtime.controllerProfile?.keyboard?.[event.code];
    if (!action) return;
    nativeInput(action, pressed ? 1 : 0, pressed);
    event.preventDefault();
  }

  function loadScript(source) {
    const url = new URL(String(source), location.href).href;
    if (!runtime.loadedScripts.has(url)) {
      runtime.loadedScripts.set(url, new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = url;
        script.onload = resolve;
        script.onerror = () => reject(new Error(`Could not load native runtime ${source}.`));
        document.head.appendChild(script);
      }));
      runtime.loadedScripts.get(url).catch(() => runtime.loadedScripts.delete(url));
    }
    return runtime.loadedScripts.get(url);
  }

  function ensureDirectory(FS, directory) {
    if (typeof FS.mkdirTree === 'function') return FS.mkdirTree(directory);
    if (typeof FS.createPath !== 'function') throw new Error(`Native filesystem cannot create ${directory}.`);
    let parent = '/';
    for (const segment of directory.split('/').filter(Boolean)) {
      try { FS.createPath(parent, segment, true, true); } catch (error) {
        try { FS.stat(`${parent === '/' ? '' : parent}/${segment}`); } catch (_) { throw error; }
      }
      parent = `${parent === '/' ? '' : parent}/${segment}` || '/';
    }
  }

  globalThis.WasmGameAdapter = Object.freeze({
    async init(context) {
      runtime.context = context;
      runtime.controllerProfile = await loadControllerProfile(context);
      context.elements.canvas.addEventListener('contextmenu', event => event.preventDefault());
      globalThis.addEventListener('keydown', event => keyboardInput(event, true));
      globalThis.addEventListener('keyup', event => keyboardInput(event, false));
      globalThis.addEventListener('blur', releaseControllerActions);
    },

    controllerProfile() {
      return runtime.controllerProfile;
    },

    controllerFrame(detail) {
      mapControllerFrame(detail);
    },

    controllerChanged(detail, context) {
      if (detail?.selection === 'disabled' || detail?.activeIndex == null) releaseControllerActions();
      const active = detail?.controllers?.find(controller => controller.index === detail.activeIndex);
      context.log(active ? `[emulation-wasm] controller active: ${active.id}` : '[emulation-wasm] controller inactive');
    },

    persistenceChanged(detail, context) {
      const failed = detail?.mounts?.find(mount => mount.lastError);
      if (failed) context.log(`[emulation-wasm] persistence error: ${failed.lastError}`);
    },

    async start(context) {
      runtime.state = 'loading';
      context.setEngineState('loading');
      context.setLoading('Preparing console runtime…', 'Checking native runtime and selected media.', 5);
      try {
        if (context.config.runtimeReady !== true) throw unavailable(context);
        if (context.config.runtime?.requiresRandomAccessMedia) {
          throw unavailable(context,
            `${context.variant} requires the range-backed random-access media contract before it can start.`);
        }

        const media = await context.dataClient.media.load(undefined, {
          onProgress(detail) {
            const count = Math.max(1, Number(detail.total) || 1);
            const index = Math.max(0, Number(detail.index) || 0);
            context.setLoading('Loading selected media…', detail.name || '', 10 + Math.round((index / count) * 35));
          }
        });
        const native = context.config.runtime;
        await loadScript(native.script);
        const factory = globalThis[native.factory];
        if (typeof factory !== 'function') throw new Error(`${native.script} did not register ${native.factory}().`);
        runtime.module = await factory({
          noInitialRun: true,
          canvas: context.elements.canvas,
          locateFile: name => name.endsWith('.wasm') ? native.wasm : new URL(name, native.script).href,
          print: context.log,
          printErr: context.log
        });
        if (!runtime.module?.FS || typeof runtime.module.callMain !== 'function') {
          throw new Error('Native runtime does not expose the required FS and callMain seams.');
        }

        const persistent = await context.persistence.attach(runtime.module.FS, { root: context.persistence.root });
        for (const name of ['config', 'saves', 'states', 'screenshots']) {
          ensureDirectory(runtime.module.FS, `${persistent.root}/${name}`);
        }
        const mounted = await context.framework.mountOwnerFiles(runtime.module, media.entries, {
          root: '/media', preservePaths: true, mode: 'memfs',
          onProgress: detail => context.setLoading('Mounting selected media…', detail.path || '', 55)
        });
        const primary = `${mounted.root}/${media.primary}`;
        context.setLoading('Starting emulator core…', context.config.engine || context.variant, 80);
        runtime.module.callMain([
          '--system', context.variant,
          '--media', primary,
          '--persistent-root', persistent.root
        ]);
        runtime.state = 'gameplay';
        context.showRuntime('gameplay');
        context.setLoading('Running', '', 100);
      } catch (error) {
        runtime.state = 'crashed';
        context.setEngineState('crashed');
        throw error;
      }
    },

    resize(detail) {
      if (!runtime.module) return;
      if (typeof runtime.module.setCanvasSize === 'function') {
        runtime.module.setCanvasSize(detail.requestedWidth, detail.requestedHeight, false);
      }
      runtime.module.emulationResize?.(detail.requestedWidth, detail.requestedHeight);
    },

    readEngineState() {
      return runtime.state;
    },

    captureLost() {},
    inputCaptureChanged() {},
    preferencesChanged() {},
    contextLost() {
      runtime.stateBeforeContextLoss = runtime.state;
      releaseControllerActions();
      runtime.state = 'paused';
    },
    contextRestored() {
      if (runtime.module && runtime.stateBeforeContextLoss === 'gameplay') runtime.state = 'gameplay';
    }
  });
})();
