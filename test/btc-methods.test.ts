// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { create, toBinary } from '@bufbuild/protobuf';
import { Psbt } from 'bitcoinjs-lib';
import { describe, expect, it, vi } from 'vitest';
import { PairedBitBox } from '../src/index.js';
import type { Info } from '../src/internal/hww.js';
import type { EncryptedChannel } from '../src/internal/pairing.js';
import { BTCSignNextResponse_Type } from '../src/proto/gen/btc_pb.js';
import { ResponseSchema } from '../src/proto/gen/hww_pb.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const vectors = JSON.parse(readFileSync(
  path.join(__dirname, 'data/btc-transaction-test-vectors.json'),
  'utf8',
)) as { vectors: { psbt: { transaction: string } }[] };
const validPsbt = Psbt.fromHex(vectors.vectors[0]!.psbt.transaction).toBase64();

function paired(version = '9.26.0') {
  const query = vi.fn<EncryptedChannel['query']>(async () => {
    throw new Error('unexpected device query');
  });
  const info: Info = {
    version,
    product: 'bitbox02-multi',
    unlocked: true,
    initialized: true,
  };
  return {
    bitbox: new PairedBitBox({
      channel: { query } as EncryptedChannel,
      info,
      close(): void {},
    }),
    query,
  };
}

describe('Bitcoin host validation', () => {
  it('uses the shared keypath parser', async () => {
    const { bitbox, query } = paired();
    await expect(bitbox.btcXpub('btc', 'not-a-keypath', 'xpub', false))
      .rejects.toMatchObject({ code: 'keypath-parse' });
    await expect(bitbox.btcAddress(
      'btc',
      'also-not-a-keypath',
      { simpleType: 'p2wpkh' },
      false,
    )).rejects.toMatchObject({ code: 'keypath-parse' });
    expect(query).not.toHaveBeenCalled();
  });

  it('keeps invalid BTC discriminants on the invalid-type surface', async () => {
    const { bitbox, query } = paired();
    await expect(bitbox.btcXpub(
      'doge' as 'btc',
      "m/84'/0'/0'",
      'xpub',
      false,
    )).rejects.toMatchObject({ code: 'invalid-type' });
    await expect(bitbox.btcAddress(
      'btc',
      "m/84'/0'/0'/0/0",
      { simpleType: 'legacy' as 'p2wpkh' },
      false,
    )).rejects.toMatchObject({ code: 'invalid-type' });
    expect(query).not.toHaveBeenCalled();
  });

  it('validates the coin in the legacy xpubs fallback with no keypaths', async () => {
    const { bitbox, query } = paired('9.23.0');
    await expect(bitbox.btcXpubs('doge' as 'btc', [], 'xpub'))
      .rejects.toMatchObject({ code: 'invalid-type' });
    expect(query).not.toHaveBeenCalled();
  });

  it('rejects non-xpub/tpub versions in script configs', async () => {
    const { bitbox, query } = paired();
    await expect(bitbox.btcAddress(
      'btc',
      "m/48'/0'/0'/2'/0/0",
      {
        multisig: {
          threshold: 1,
          xpubs: [
            'ypub6WqXiL3fbDK5QNPe3hN4uSVkEvuE8wXoNCcecgggSuKVpU3Kc4fTvhuLgUhtnbAdaTb9gpz5PQdvzcsKPTLgW2CPkF5ZNRzQeKFT4NSc1xN',
          ],
          ourXpubIndex: 0,
          scriptType: 'p2wsh',
        },
      },
      false,
    )).rejects.toMatchObject({ code: 'invalid-type' });
    expect(query).not.toHaveBeenCalled();
  });

  it('parses the PSBT before applying the firmware gate', async () => {
    const { bitbox, query } = paired('9.14.0');
    await expect(bitbox.btcSignPSBT('btc', 'not a PSBT', undefined, 'default'))
      .rejects.toMatchObject({ code: 'psbt-parse' });
    await expect(bitbox.btcSignPSBT('btc', validPsbt, undefined, 'default'))
      .rejects.toMatchObject({
        code: 'version',
        message: 'firmware version >=9.15.0 required',
      });
    expect(query).not.toHaveBeenCalled();
  });

  it('validates PSBT options before querying the device', async () => {
    const { bitbox, query } = paired();
    await expect(bitbox.btcSignPSBT(
      'doge' as 'btc',
      validPsbt,
      undefined,
      'default',
    )).rejects.toMatchObject({ code: 'invalid-type' });
    await expect(bitbox.btcSignPSBT(
      'btc',
      validPsbt,
      undefined,
      'bits' as 'default',
    )).rejects.toMatchObject({ code: 'invalid-type' });
    await expect(bitbox.btcSignPSBT(
      'btc',
      validPsbt,
      { scriptConfig: { simpleType: 'legacy' as 'p2wpkh' }, keypath: [] },
      'default',
    )).rejects.toMatchObject({ code: 'invalid-type' });
    expect(query).not.toHaveBeenCalled();
  });

  it('gates message signing before querying the device', async () => {
    const { bitbox, query } = paired('9.4.9');
    await expect(bitbox.btcSignMessage(
      'btc',
      {
        scriptConfig: { simpleType: 'p2wpkh' },
        keypath: "m/84'/0'/0'/0/0",
      },
      new TextEncoder().encode('message'),
    )).rejects.toMatchObject({
      code: 'version',
      message: 'firmware version >=9.5.0 required',
    });
    expect(query).not.toHaveBeenCalled();
  });
});

describe('Bitcoin signature validation', () => {
  it.each([0, 1, 31, 32, 63, 64, 65, 66])('validates a %i-byte Schnorr signature', async (length) => {
    const { bitbox, query } = paired();
    const psbt = Psbt.fromBase64(validPsbt);
    const fingerprint = psbt.data.inputs[0]!.tapBip32Derivation![0]!.masterFingerprint;
    const signature = new Uint8Array(length).fill(1);
    const otherSignature = new Uint8Array(64).fill(2);
    const responses = [
      create(ResponseSchema, { response: { case: 'fingerprint', value: { fingerprint } } }),
      ...[
        { type: BTCSignNextResponse_Type.INPUT, index: 0 },
        { type: BTCSignNextResponse_Type.INPUT, index: 1 },
        { type: BTCSignNextResponse_Type.INPUT, index: 0 },
        { type: BTCSignNextResponse_Type.INPUT, index: 1, hasSignature: true, signature },
        { type: BTCSignNextResponse_Type.DONE, hasSignature: true, signature: otherSignature },
      ].map(value => create(ResponseSchema, { response: { case: 'btcSignNext', value } })),
    ];
    for (const response of responses) {
      query.mockResolvedValueOnce(toBinary(ResponseSchema, response));
    }

    const result = bitbox.btcSignPSBT('tbtc', validPsbt, undefined, 'default');
    if (length === 64) {
      const signedPsbt = Psbt.fromBase64(await result);
      expect(signedPsbt.data.inputs.map(input => input.tapKeySig))
        .toEqual([signature, otherSignature]);
      expect(query).toHaveBeenCalledTimes(responses.length);
    } else {
      await expect(result).rejects.toMatchObject({
        code: 'btc-sign',
        message: expect.stringContaining('signature must be 64 bytes'),
      });
    }
  });
});
