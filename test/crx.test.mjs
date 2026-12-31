import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import { signedRelease } from '../tools/crx.mjs';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const repository = 'example/lapwing';
const releases = `https://github.com/${repository}/releases`;

function build(version, options = {}) {
  const manifest = { version, name: 'Lapwing', manifest_version: 3 };
  const files = new Map([['manifest.json', Buffer.from(JSON.stringify(manifest))], ['LICENSE', Buffer.from('GPL')]]);
  // Inspect the copy just before compression. Use known bytes as the archive for signature checks.
  const zip = (copy) => {
    assert.deepEqual(JSON.parse(copy.get('manifest.json')), { ...manifest, update_url: `${releases}/latest/download/update.xml` });
    assert.deepEqual(copy.get('LICENSE'), files.get('LICENSE'));
    return Buffer.from('test archive');
  };
  const result = signedRelease(files, zip, { pem, repository, ...options });
  assert.deepEqual(JSON.parse(files.get('manifest.json')), manifest, 'the unpacked build and ZIP stay unchanged');
  return result;
}

// Read the length-delimited protobuf fields independently of the writer.
function fields(bytes) {
  let pos = 0;
  function integer() {
    let n = 0;
    for (let shift = 0; ; shift += 7) {
      const byte = bytes.readUInt8(pos++);
      n |= (byte & 127) << shift;
      if (byte < 128) return n;
    }
  }
  const out = {};
  while (pos < bytes.length) {
    const tag = integer();
    assert.equal(tag & 7, 2);
    const size = integer();
    out[tag >>> 3] = bytes.subarray(pos, pos + size);
    pos += size;
  }
  assert.equal(pos, bytes.length);
  return out;
}

test('CRX3 signs the ID and archive; the feed names the matching versioned asset', () => {
  const { crx, id, xml, name } = build('1.0.0');
  assert.equal(crx.toString('ascii', 0, 4), 'Cr24');
  assert.equal(crx.readUInt32LE(4), 3);
  const start = 12 + crx.readUInt32LE(8);
  const header = fields(crx.subarray(12, start));
  const proof = fields(header[2]);
  const data = header[10000];
  assert.deepEqual(proof[1], publicKey.export({ type: 'spki', format: 'der' }));
  const hash = createHash('sha256').update(proof[1]).digest().subarray(0, 16);
  assert.deepEqual(fields(data)[1], hash);
  assert.equal(id, [...hash].map((b) => String.fromCharCode(97 + (b >> 4), 97 + (b & 15))).join(''));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(data.length);
  assert.equal(crx.subarray(start).toString(), 'test archive');
  const signed = Buffer.concat([Buffer.from('CRX3 SignedData\0'), size, data, crx.subarray(start)]);
  assert.ok(verify('sha256', signed, publicKey, proof[2]));
  assert.equal(name, 'lapwing-chrome-1.0.0.crx');
  assert.ok(xml.includes(`<app appid="${id}">`));
  assert.ok(xml.includes(`<updatecheck codebase="${releases}/download/v1.0.0/${name}" version="1.0.0"/>`));
  const next = build('1.0.1', { expectedId: id });
  assert.equal(next.id, id);
  assert.ok(next.xml.includes('/download/v1.0.1/lapwing-chrome-1.0.1.crx'));
});

test('refuses a missing or mismatched key and unsafe feed attributes', () => {
  assert.throws(() => build('1', { pem: '' }), /signing key/);
  assert.throws(() => build('1', { expectedId: 'wrong' }), /CRX_EXTENSION_ID/);
  assert.throws(() => build('1', { repository: 'example/repo"' }), /repository/);
  for (const v of ['0.0', '1.01', '1.0.65536', '1.0.0.0.1', '1.0"']) assert.throws(() => build(v), /version/);
});
