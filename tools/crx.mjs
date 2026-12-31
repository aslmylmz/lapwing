/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 * The optional signed Chromium release. The browser, not Lapwing, checks for updates.
 */

import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';

// The only protobuf type in the CRX3 header is a length-delimited field.
// https://chromium.googlesource.com/chromium/src/+/main/components/crx_file/crx3.proto
function varint(n) {
  const bytes = [];
  while (n >= 128) {
    bytes.push((n & 127) | 128);
    n >>>= 7;
  }
  return Buffer.from([...bytes, n]);
}

function field(number, bytes) {
  return Buffer.concat([varint((number << 3) | 2), varint(bytes.length), bytes]);
}

function uint32(n) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(n);
  return bytes;
}

function crx3(archive, key, publicKey, crxId) {
  const data = field(1, crxId);
  // Match Chromium's crx_creator.cc: RSA PKCS#1 v1.5 with SHA-256.
  const signed = Buffer.concat([Buffer.from('CRX3 SignedData\0'), uint32(data.length), data, archive]);
  const proof = Buffer.concat([field(1, publicKey), field(2, sign('sha256', signed, key))]);
  const header = Buffer.concat([field(2, proof), field(10000, data)]);
  return Buffer.concat([Buffer.from('Cr24'), uint32(3), uint32(header.length), header, archive]);
}

/** Use the same files and ZIP writer as the ordinary build, never a live browser's folder. */
export function signedRelease(files, zip, { pem, expectedId, repository }) {
  const manifest = JSON.parse(files.get('manifest.json'));
  const { version } = manifest;
  // Both values go into URLs and XML attributes. Allow only their literal syntax.
  if (!/^[\w-]+\/(?!\.{1,2}$)[\w.-]+$/.test(repository)) throw new Error('Expected a GitHub owner/repository');
  const parts = typeof version === 'string' ? version.split('.') : [];
  const validPart = (n) => /^(0|[1-9]\d*)$/.test(n) && Number(n) <= 65535;
  if (parts.length > 4 || !parts.every(validPart) || parts.every((n) => n === '0')) throw new Error('Invalid Chromium extension version');

  if (!pem?.length) throw new Error('Pass the signing key on stdin');
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength < 2048) throw new Error('Use an RSA key of at least 2048 bits');
  const publicKey = createPublicKey(key).export({ type: 'spki', format: 'der' });
  // Chromium displays each hexadecimal digit of the CRX ID as a letter from a to p.
  const crxId = createHash('sha256').update(publicKey).digest().subarray(0, 16);
  const id = crxId.toString('hex').replace(/./g, (c) => 'abcdefghijklmnop'[parseInt(c, 16)]);
  if (expectedId !== undefined && expectedId !== id) throw new Error('Signing key does not match CRX_EXTENSION_ID');

  const releases = `https://github.com/${repository}/releases`;
  const name = `lapwing-chrome-${version}.crx`;
  manifest.update_url = `${releases}/latest/download/update.xml`;
  const copy = new Map(files);
  copy.set('manifest.json', Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`));
  const crx = crx3(zip(copy), key, publicKey, crxId);
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<gupdate xmlns="http://www.google.com/update2/response" protocol="2.0">
  <app appid="${id}">
    <updatecheck codebase="${releases}/download/v${version}/${name}" version="${version}"/>
  </app>
</gupdate>
`;
  return { name, id, crx, xml };
}
