/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * A tiny DNS-over-HTTPS answerer (RFC 8484 wire format) for the Firefox
 * end-to-end test: Firefox resolves every name through it, so the test can
 * give a site's subdomain a DNS alias (CNAME) to a tracker without any real
 * DNS. Names outside the zone get NXDOMAIN.
 */

/** zone: name → { cname } or { a: '127.0.0.1' } */
export const DNS_ZONE = Object.freeze({
  // Adobe Analytics under news.example's name, reached directly (looked up, then blocked)...
  'smetrics.news.example': { cname: 'news.example.sc.omtrdc.net' },
  // ...and the same alias reached through the proxy (never looked up).
  'metrics.news.example': { cname: 'news.example.sc.omtrdc.net' },
  // The site's hosting: an alias that is not tracking.
  'static.news.example': { cname: 'news.example.cdn.example' },
  // Server-side Tag Manager under the site's name: its gtm.js gets the stand-in.
  'ss.news.example': { cname: 'news-example.stape.io' },
  'news.example.sc.omtrdc.net': { a: '127.0.0.1' },
  'news-example.stape.io': { a: '127.0.0.1' },
  'news.example.cdn.example': { a: '127.0.0.1' },
});

const TYPE_A = 1;
const TYPE_CNAME = 5;

function readName(buf, offset) {
  const labels = [];
  for (let off = offset; labels.length < 64; ) {
    const len = buf[off];
    if (len === 0) return { name: labels.join('.'), end: off + 1 };
    if ((len & 0xc0) === 0xc0) {
      const rest = readName(buf, ((len & 0x3f) << 8) | buf[off + 1]);
      return { name: [...labels, rest.name].filter(Boolean).join('.'), end: off + 2 };
    }
    labels.push(buf.toString('latin1', off + 1, off + 1 + len));
    off += 1 + len;
  }
  throw new Error('bad name');
}

const encodeName = (name) =>
  Buffer.concat([...name.split('.').filter(Boolean).map((label) => Buffer.concat([Buffer.from([label.length]), Buffer.from(label, 'latin1')])), Buffer.from([0])]);

function record(name, type, data, ttl = 60) {
  const fixed = Buffer.alloc(10);
  fixed.writeUInt16BE(type, 0);
  fixed.writeUInt16BE(1, 2); // IN
  fixed.writeUInt32BE(ttl, 4);
  fixed.writeUInt16BE(data.length, 8);
  return Buffer.concat([encodeName(name), fixed, data]);
}

/** The question in a query: { name, type }. */
export function question(query) {
  const { name, end } = readName(query, 12);
  return { name: name.toLowerCase(), type: query.readUInt16BE(end), end };
}

/** The answer to a DNS query (a Buffer), following aliases within the zone. */
export function answer(query, zone = DNS_ZONE) {
  const q = question(query);
  const records = [];
  let rcode = 3; // NXDOMAIN
  let name = q.name;
  for (let hop = 0; hop < 8 && zone[name]; hop++) {
    rcode = 0;
    const entry = zone[name];
    if (entry.cname) {
      records.push(record(name, TYPE_CNAME, encodeName(entry.cname)));
      name = entry.cname;
      continue;
    }
    if (q.type === TYPE_A && entry.a) records.push(record(name, TYPE_A, Buffer.from(entry.a.split('.').map(Number))));
    break;
  }
  const header = Buffer.alloc(12);
  header.writeUInt16BE(query.readUInt16BE(0), 0); // the query's id
  header.writeUInt16BE(0x8000 | 0x0400 | (query.readUInt16BE(2) & 0x0100) | 0x0080 | rcode, 2); // QR AA (RD) RA
  header.writeUInt16BE(1, 4);
  header.writeUInt16BE(records.length, 6);
  return Buffer.concat([header, query.subarray(12, q.end + 4), ...records]);
}
