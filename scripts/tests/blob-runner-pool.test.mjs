import test from 'node:test';
import assert from 'node:assert/strict';

import { loadTsModule } from './helpers/load-ts-module.mjs';

test('BlobJobRunner sliding worker pool advances past slow entries while preserving deterministic sequence order', async () => {
  const { BlobJobRunner } = await loadTsModule('src/background/blob-runner.ts');

  const startedUrls = [];
  const completedUrls = [];
  let releaseSlowEntry;
  const slowGate = new Promise((resolve) => {
    releaseSlowEntry = resolve;
  });

  let fastTwoDone;
  const fastTwoCompleted = new Promise((resolve) => {
    fastTwoDone = resolve;
  });
  let fastThreeDone;
  const fastThreeCompleted = new Promise((resolve) => {
    fastThreeDone = resolve;
  });

  const runner = new BlobJobRunner({
    async fetchImpl(url) {
      startedUrls.push(url);
      if (url.endsWith('/1.jpg')) {
        await slowGate;
      }
      completedUrls.push(url);
      if (url.endsWith('/2.jpg')) {
        fastTwoDone();
      }
      if (url.endsWith('/3.jpg')) {
        fastThreeDone();
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'image/jpeg' },
        async arrayBuffer() {
          return Uint8Array.from([1, 2, 3, 4]).buffer;
        }
      };
    },
    createObjectURL: () => 'blob:test/pool-order',
    revokeObjectURL: () => {}
  });

  await runner.start({
    jobId: 'pool-job',
    maxConcurrency: 2,
    entries: [
      {
        imageId: 'img-1',
        sequence: 1,
        sourceUrl: 'https://example.com/1.jpg',
        candidateUrls: ['https://example.com/1.jpg'],
        filename: '001.jpg'
      },
      {
        imageId: 'img-2',
        sequence: 2,
        sourceUrl: 'https://example.com/2.jpg',
        candidateUrls: ['https://example.com/2.jpg'],
        filename: '002.jpg'
      },
      {
        imageId: 'img-3',
        sequence: 3,
        sourceUrl: 'https://example.com/3.jpg',
        candidateUrls: ['https://example.com/3.jpg'],
        filename: '003.jpg'
      }
    ]
  });

  await Promise.all([fastTwoCompleted, fastThreeCompleted]);
  assert.deepEqual(startedUrls, [
    'https://example.com/1.jpg',
    'https://example.com/2.jpg',
    'https://example.com/3.jpg'
  ]);
  assert.deepEqual(completedUrls, [
    'https://example.com/2.jpg',
    'https://example.com/3.jpg'
  ]);

  releaseSlowEntry();
  const result = await runner.result('pool-job');
  assert.deepEqual(
    result.zippedEntries.map((entry) => entry.sequence),
    [1, 2, 3]
  );
  assert.deepEqual(result.failedEntries, []);
  assert.equal(await runner.release('pool-job'), true);
});
