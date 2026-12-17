// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';

import { parseSimulatorScreens } from './simulator-util.js';

describe('parseSimulatorScreens', () => {
  it('keeps the complete status message in the body', () => {
    const output = `STATUS SCREEN START
TITLE: Transaction
confirmed
STATUS SCREEN END
STATUS SCREEN START
TITLE: Success
STATUS SCREEN END`;
    expect(parseSimulatorScreens(output)).toEqual([
      { type: 'status', body: 'Transaction\nconfirmed' },
      { type: 'status', body: 'Success' },
    ]);
  });

  it('rejects unknown status fields', () => {
    expect(() => parseSimulatorScreens('STATUS SCREEN START\nAMOUNT: 1 BTC\nSTATUS SCREEN END'))
      .toThrow();
  });
});
