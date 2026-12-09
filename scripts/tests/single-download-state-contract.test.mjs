import test from 'node:test';
import assert from 'node:assert/strict';

import { loadTsModule } from './helpers/load-ts-module.mjs';

test('single download suppresses duplicate pending clicks and keeps a completed image retryable', async () => {
  const {
    createSingleDownloadState,
    acceptSingleDownload,
    settleSingleDownload
  } = await loadTsModule('src/content/single-download-state.ts');

  const idle = createSingleDownloadState('image-1');
  assert.equal(idle.phase, 'idle');

  const accepted = acceptSingleDownload(idle);
  assert.equal(accepted.accepted, true);
  assert.equal(accepted.state.phase, 'pending');
  assert.equal(accepted.state.disabled, true);

  const duplicate = acceptSingleDownload(accepted.state);
  assert.equal(duplicate.accepted, false);
  assert.deepEqual(duplicate.state, accepted.state);

  const complete = settleSingleDownload(accepted.state, { state: 'complete' });
  assert.equal(complete.phase, 'complete');
  assert.equal(complete.disabled, false);
  assert.equal(complete.removeImageId, null);
  assert.equal(complete.error, null);

  const retry = acceptSingleDownload(complete);
  assert.equal(retry.accepted, true);
  assert.equal(retry.state.phase, 'pending');
  assert.equal(retry.state.disabled, true);
});

test('single start rejection and later interruption remain retryable with persistent error detail', async () => {
  const {
    createSingleDownloadState,
    acceptSingleDownload,
    settleSingleDownload
  } = await loadTsModule('src/content/single-download-state.ts');

  const firstPending = acceptSingleDownload(createSingleDownloadState('image-2')).state;
  const rejected = settleSingleDownload(firstPending, {
    state: 'rejected',
    error: 'browser rejected the request'
  });
  assert.equal(rejected.phase, 'retry');
  assert.equal(rejected.disabled, false);
  assert.equal(rejected.error, 'browser rejected the request');
  assert.equal(rejected.removeImageId, null);

  const retryPending = acceptSingleDownload(rejected);
  assert.equal(retryPending.accepted, true);
  assert.equal(retryPending.state.phase, 'pending');

  const interrupted = settleSingleDownload(retryPending.state, {
    state: 'interrupted',
    error: 'NETWORK_FAILED'
  });
  assert.equal(interrupted.phase, 'retry');
  assert.equal(interrupted.disabled, false);
  assert.equal(interrupted.error, 'NETWORK_FAILED');

  const completedRetry = settleSingleDownload(
    acceptSingleDownload(interrupted).state,
    { state: 'complete' }
  );
  assert.equal(completedRetry.phase, 'complete');
  assert.equal(completedRetry.disabled, false);
  assert.equal(completedRetry.removeImageId, null);
  assert.equal(acceptSingleDownload(completedRetry).accepted, true);
});

test('external submission is terminal for the button but never removes the page image', async () => {
  const {
    createSingleDownloadState,
    acceptSingleDownload,
    settleSingleDownload
  } = await loadTsModule('src/content/single-download-state.ts');

  const pending = acceptSingleDownload(createSingleDownloadState('image-external')).state;
  const submitted = settleSingleDownload(pending, { state: 'submitted' });

  assert.equal(submitted.phase, 'submitted');
  assert.equal(submitted.disabled, true);
  assert.equal(submitted.error, null);
  assert.equal(submitted.removeImageId, null);
  assert.equal(acceptSingleDownload(submitted).accepted, false);
});

test('SingleDownloadController switches labels cleanly between en and zh and marks uncertain class', async () => {
  const { SingleDownloadController } = await loadTsModule('src/content/single-download-state.ts');
  const originalHTMLElement = globalThis.HTMLElement;
  globalThis.HTMLElement = class {};

  try {
    class ButtonStub {
      constructor() {
        this.classes = new Set();
        this.attributes = new Map();
        this.disabled = false;
        this.title = '';
        this.label = Object.assign(new globalThis.HTMLElement(), { textContent: '' });
        this.icon = { style: { display: '' } };
        this.classList = {
          toggle: (name, force) => {
            if (force) this.classes.add(name);
            else this.classes.delete(name);
          }
        };
      }
      querySelector(selector) {
        if (selector === '.pinvault-single-download-btn-label') return this.label;
        if (selector === 'svg') return this.icon;
        return null;
      }
      setAttribute(name, value) {
        this.attributes.set(name, value);
      }
    }

    const controller = new SingleDownloadController();
    const button = new ButtonStub();
    controller.register('img-zh', button);
    assert.equal(button.label.textContent, 'Download');

    controller.setLanguage('zh');
    assert.equal(button.label.textContent, '下载');
    assert.equal(button.title, '下载这张图片');

    controller.setLanguage('en');
    assert.equal(button.label.textContent, 'Download');

    await controller.start('img-zh', button, async () => ({
      success: false,
      state: 'uncertain',
      error: 'timeout'
    }));
    assert.equal(button.classes.has('uncertain'), true);
    assert.equal(button.disabled, true);
    assert.equal(button.label.textContent, 'Submission uncertain — check downloader');

    controller.setLanguage('zh');
    assert.equal(button.label.textContent, '提交状态不明 — 请核查下载器');
    assert.equal(button.title, '提交状态不明 — 请核查下载器: timeout');
  } finally {
    if (originalHTMLElement === undefined) {
      delete globalThis.HTMLElement;
    } else {
      globalThis.HTMLElement = originalHTMLElement;
    }
  }
});
