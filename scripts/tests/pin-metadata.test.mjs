import test from 'node:test';
import assert from 'node:assert/strict';

import { loadTsModule } from './helpers/load-ts-module.mjs';

test('extractBoardName excludes Pinterest search/system routes and extracts board names cleanly', async () => {
  const { extractBoardName, isOwnInjectedNode } = await loadTsModule('src/content/pin-metadata.ts');
  const emptyDoc = { querySelector: () => null };

  assert.equal(extractBoardName('https://www.pinterest.com/search/pins/?q=cat', emptyDoc), 'Pinterest');
  assert.equal(extractBoardName('https://www.pinterest.com/pin/123456/', emptyDoc), 'Pinterest');
  assert.equal(extractBoardName('https://www.pinterest.com/creator/my%20art%20board/', emptyDoc), 'my art board');
  assert.equal(
    extractBoardName('https://www.pinterest.com/', { querySelector: () => ({ textContent: '  Cozy Rooms  ' }) }),
    'Cozy Rooms'
  );

  globalThis.Node = { ELEMENT_NODE: 1 };
  assert.equal(isOwnInjectedNode({ nodeType: 1, classList: { contains: (name) => name === 'pinvault-overlay-controls' } }), true);
  assert.equal(isOwnInjectedNode({ nodeType: 1, classList: { contains: () => false } }), false);
});
