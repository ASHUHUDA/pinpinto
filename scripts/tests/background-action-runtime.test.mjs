import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as nodeSetTimeout, clearTimeout as nodeClearTimeout } from 'node:timers';

import { loadTsModule } from './helpers/load-ts-module.mjs';
import {
  installMinimalDom,
  restoreActionRuntimeGlobals
} from './helpers/action-runtime-harness.mjs';

afterEach(restoreActionRuntimeGlobals);

test('background generic cancel does not cancel an in-flight single-image download', async () => {
  installMinimalDom();
  globalThis.setTimeout = nodeSetTimeout;
  globalThis.clearTimeout = nodeClearTimeout;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'image/png' },
    async arrayBuffer() { return Uint8Array.from([1, 2, 3]).buffer; }
  });

  let onMessageListener;
  const downloadCalls = [];
  const cancelCalls = [];

  globalThis.chrome = {
    runtime: {
      id: 'pinpinto-test',
      onInstalled: { addListener() {} },
      onMessage: {
        addListener(listener) {
          onMessageListener = listener;
        }
      },
      async sendMessage() {},
      openOptionsPage() {}
    },
    tabs: {
      onUpdated: { addListener() {} },
      onRemoved: { addListener() {} },
      async query() { return []; },
      async sendMessage() {},
      async get() { return null; }
    },
    contextMenus: {
      removeAll(callback) { callback?.(); },
      create() {},
      onClicked: { addListener() {} }
    },
    downloads: {
      onChanged: { addListener() {} },
      onDeterminingFilename: { addListener() {} },
      async download(options) {
        downloadCalls.push(options);
        return 77;
      },
      async cancel(downloadId) {
        cancelCalls.push(downloadId);
      }
    },
    sidePanel: { setPanelBehavior() {} },
    storage: {
      sync: {
        async get() { return {}; },
        async set() {},
        async remove() {}
      },
      local: {
        async get() { return {}; },
        async set() {}
      },
      session: {
        async get() { return {}; },
        async set() {}
      }
    },
    scripting: {
      async executeScript() { return [{ result: true }]; }
    }
  };

  await loadTsModule('src/background.ts');
  assert.equal(typeof onMessageListener, 'function');

  class FixedDate extends Date {
    constructor(...args) {
      if (args.length === 0) super('2026-05-05T10:11:12Z');
      else super(...args);
    }
  }
  globalThis.Date = FixedDate;

  const singleDownloadResponse = await new Promise((resolve) => {
    onMessageListener({
      action: 'downloadImage',
      imageData: {
        url: 'https://example.com/a.png',
        title: 'A',
        originalFilename: 'a.png'
      },
      settings: { singleImageDownloadMethod: 'browser' }
    }, {}, resolve);
  });

  assert.equal(singleDownloadResponse.success, true);
  assert.equal(downloadCalls.length, 1);
  assert.match(downloadCalls[0].filename, /^PinPinto\/PinPinto-\d{8}_\d{6}\.png$/);

  const cancelResponse = await new Promise((resolve) => {
    onMessageListener({ action: 'cancelDownload' }, {}, resolve);
  });

  assert.equal(cancelResponse.success, true);
  assert.deepEqual(cancelCalls, []);
});

test('unrelated browser downloads do not consume queued PinPinto filenames', async () => {
  installMinimalDom();
  globalThis.setTimeout = nodeSetTimeout;
  globalThis.clearTimeout = nodeClearTimeout;

  let onDeterminingFilenameListener;
  const tabQueryCalls = [];
  const sessionStore = {};
  globalThis.chrome = {
    runtime: {
      id: 'pinpinto-test',
      onInstalled: { addListener() {} },
      onMessage: { addListener() {} },
      async sendMessage() {}
    },
    tabs: {
      onUpdated: { addListener() {} },
      onRemoved: { addListener() {} },
      async query(arg) { tabQueryCalls.push(arg); return []; },
      async sendMessage() {}
    },
    contextMenus: {
      removeAll(callback) { callback?.(); },
      create() {},
      onClicked: { addListener() {} }
    },
    downloads: {
      onChanged: { addListener() {} },
      onDeterminingFilename: {
        addListener(listener) { onDeterminingFilenameListener = listener; }
      }
    },
    sidePanel: { setPanelBehavior() {} },
    storage: {
      sync: { async get() { return {}; }, async set() {}, async remove() {} },
      local: { async get() { return {}; }, async set() {} },
      session: {
        async get(key) { return { [key]: sessionStore[key] }; },
        async set(update) { Object.assign(sessionStore, update); }
      }
    },
    scripting: { async executeScript() { return [{ result: true }]; } }
  };

  await loadTsModule('src/background.ts');
  const { BACKGROUND_RUNTIME_STATE_KEY } = await loadTsModule('src/background/runtime-state.ts');
  sessionStore[BACKGROUND_RUNTIME_STATE_KEY] = {
    externalDownloadIds: [],
    requestedFilenames: [['blob:pinpinto-zip', 'PinPinto/PinPinto_archive.zip']]
  };

  // Re-initialize so runtimeState reads seeded sessionStore.
  await loadTsModule('src/background.ts');

  const foreignSuggestion = await new Promise((resolve) => {
    onDeterminingFilenameListener(
      { id: 901, url: 'https://example.org/installer.exe', filename: 'installer.exe', byExtensionId: 'other-ext' },
      (suggestion) => resolve(suggestion)
    );
  });
  assert.equal(foreignSuggestion, undefined);

  const webTabSuggestion = await new Promise((resolve) => {
    onDeterminingFilenameListener(
      { id: 902, url: 'https://example.org/report.pdf', filename: 'report.pdf' },
      (suggestion) => resolve(suggestion)
    );
  });
  assert.equal(webTabSuggestion, undefined);

  const pinpintoSuggestion = await new Promise((resolve) => {
    onDeterminingFilenameListener(
      { id: 903, url: 'blob:redirected-pinpinto', filename: 'download', byExtensionId: 'pinpinto-test' },
      (suggestion) => resolve(suggestion)
    );
  });
  assert.deepEqual(pinpintoSuggestion, {
    filename: 'PinPinto/PinPinto_archive.zip',
    conflictAction: 'uniquify'
  });
  assert.deepEqual(tabQueryCalls, []);
});

test('onInstalled preserves pre-seeded or concurrently updated sync settings and acknowledges pageStatsChanged', async () => {
  installMinimalDom();
  globalThis.setTimeout = nodeSetTimeout;
  globalThis.clearTimeout = nodeClearTimeout;

  let onInstalledListener;
  let onMessageListener;
  const syncChangedListeners = new Set();
  const syncStore = { singleImageDownloadMethod: 'browser' };
  const setCalls = [];
  const warnMessages = [];
  const originalWarn = console.warn;
  console.warn = (...args) => {
    warnMessages.push(args.join(' '));
  };

  try {
    globalThis.chrome = {
      runtime: {
        id: 'pinpinto-test',
        onInstalled: { addListener(listener) { onInstalledListener = listener; } },
        onMessage: { addListener(listener) { onMessageListener = listener; } },
        async sendMessage() {}
      },
      tabs: {
        onUpdated: { addListener() {} },
        onRemoved: { addListener() {} },
        async query() { return []; },
        async sendMessage() {}
      },
      contextMenus: {
        removeAll(callback) { callback?.(); },
        create() {},
        onClicked: { addListener() {} }
      },
      downloads: {
        onChanged: { addListener() {} },
        onDeterminingFilename: { addListener() {} }
      },
      sidePanel: { setPanelBehavior() {} },
      storage: {
        onChanged: {
          addListener(listener) { syncChangedListeners.add(listener); },
          removeListener(listener) { syncChangedListeners.delete(listener); }
        },
        sync: {
          async get(keys) {
            const requested = Array.isArray(keys) ? keys : Object.keys(keys ?? {});
            const result = {};
            for (const key of requested) {
              if (Object.hasOwn(syncStore, key)) {
                result[key] = syncStore[key];
              }
            }
            // Simulate concurrent seedSettings write while onInstalled is awaiting storage.sync.get.
            syncStore.downloadAsZip = false;
            for (const listener of syncChangedListeners) {
              listener({ downloadAsZip: { newValue: false } }, 'sync');
            }
            return result;
          },
          async set(patch) {
            setCalls.push(patch);
            Object.assign(syncStore, patch);
          },
          async remove() {}
        },
        local: { async get() { return {}; }, async set() {} },
        session: { async get() { return {}; }, async set() {} }
      },
      scripting: { async executeScript() { return [{ result: true }]; } }
    };

    await loadTsModule('src/background.ts');
    assert.equal(typeof onInstalledListener, 'function');

    onInstalledListener({ reason: 'install' });
    await new Promise((resolve) => nodeSetTimeout(resolve, 10));

    assert.equal(syncStore.singleImageDownloadMethod, 'browser');
    assert.equal(syncStore.downloadAsZip, false);
    assert.equal(setCalls.length, 1);
    assert.equal(Object.hasOwn(setCalls[0], 'singleImageDownloadMethod'), false);
    assert.equal(Object.hasOwn(setCalls[0], 'downloadAsZip'), false);
    assert.equal(setCalls[0].language, 'en');
    assert.equal(syncChangedListeners.size, 0);

    const statsAck = await new Promise((resolve) => {
      onMessageListener({ action: 'pageStatsChanged', total: 4, selectedCount: 2 }, {}, resolve);
    });
    assert.deepEqual(statsAck, { received: true });
    assert.equal(warnMessages.some((msg) => msg.includes('pageStatsChanged')), false);
  } finally {
    console.warn = originalWarn;
  }
});
