/**
 * Minimal S3-compatible client (AWS Signature Version 4, path-style URLs).
 * Works with Amazon S3, Cloudflare R2, Backblaze B2, Wasabi, DigitalOcean Spaces, MinIO.
 * No SDK dependency: uses Node's crypto and fetch.
 */
const crypto = require('crypto');

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmac(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

/** RFC 3986 encoding as S3 expects it. */
function encodeRfc3986(str) {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodePath(path) {
  return path
    .split('/')
    .map((seg) => encodeRfc3986(seg))
    .join('/');
}

function amzDates(date = new Date()) {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

function decodeXml(s) {
  return String(s)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function resolveEndpoint(cfg) {
  let endpoint = String(cfg.endpoint || '').trim();
  if (!endpoint) {
    const region = cfg.region && cfg.region !== 'auto' ? cfg.region : 'us-east-1';
    endpoint = `https://s3.${region}.amazonaws.com`;
  }
  if (!/^https?:\/\//i.test(endpoint)) endpoint = `https://${endpoint}`;
  return endpoint.replace(/\/+$/, '');
}

function createS3Client(cfg) {
  const endpoint = resolveEndpoint(cfg);
  const region = String(cfg.region || 'auto').trim() || 'auto';
  const bucket = String(cfg.bucket || '').trim();
  const accessKeyId = String(cfg.accessKeyId || '').trim();
  const secretAccessKey = String(cfg.secretAccessKey || '').trim();
  const timeoutMs = Number(cfg.timeoutMs) || 120_000;
  const base = new URL(endpoint);
  const basePath = base.pathname.replace(/\/+$/, '');

  async function request(method, key, { query = {}, body = null, headers = {} } = {}) {
    const objectPath = `${basePath}/${bucket}${key ? `/${key}` : ''}`;
    const canonicalUri = encodePath(objectPath) || '/';
    const queryKeys = Object.keys(query).sort();
    const canonicalQuery = queryKeys
      .map((k) => `${encodeRfc3986(k)}=${encodeRfc3986(String(query[k]))}`)
      .join('&');
    const payload = body || Buffer.alloc(0);
    const payloadHash = sha256Hex(payload);
    const { amzDate, dateStamp } = amzDates();

    const allHeaders = {
      host: base.host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)])),
    };
    const signedHeaderNames = Object.keys(allHeaders).sort();
    const canonicalHeaders = signedHeaderNames.map((h) => `${h}:${allHeaders[h].trim()}\n`).join('');
    const signedHeaders = signedHeaderNames.join(';');
    const canonicalRequest = [method, canonicalUri, canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join('\n');
    const scope = `${dateStamp}/${region}/s3/aws4_request`;
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
    const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
    const kRegion = hmac(kDate, region);
    const kService = hmac(kRegion, 's3');
    const kSigning = hmac(kService, 'aws4_request');
    const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

    const sendHeaders = { ...allHeaders };
    delete sendHeaders.host;
    sendHeaders.authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

    const url = `${base.protocol}//${base.host}${canonicalUri}${canonicalQuery ? `?${canonicalQuery}` : ''}`;
    const res = await fetch(url, {
      method,
      headers: sendHeaders,
      body: body && method !== 'GET' && method !== 'HEAD' ? body : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const code = (text.match(/<Code>([^<]+)<\/Code>/) || [])[1];
      const msg = (text.match(/<Message>([^<]+)<\/Message>/) || [])[1];
      const err = new Error(
        `Storage ${method} failed (${res.status}${code ? ` ${code}` : ''})${msg ? `: ${decodeXml(msg)}` : ''}`
      );
      err.status = res.status;
      err.code = code;
      throw err;
    }
    return res;
  }

  return {
    endpoint,
    bucket,
    async putObject(key, body, contentType = 'application/octet-stream') {
      await request('PUT', key, { body, headers: { 'content-type': contentType } });
    },
    async getObject(key) {
      const res = await request('GET', key);
      return Buffer.from(await res.arrayBuffer());
    },
    async deleteObject(key) {
      await request('DELETE', key);
    },
    async listObjects(prefix = '') {
      const out = [];
      let token = null;
      for (let page = 0; page < 50; page += 1) {
        const query = { 'list-type': '2', prefix };
        if (token) query['continuation-token'] = token;
        const res = await request('GET', '', { query });
        const xml = await res.text();
        const blocks = xml.match(/<Contents>[\s\S]*?<\/Contents>/g) || [];
        for (const b of blocks) {
          const key = decodeXml((b.match(/<Key>([\s\S]*?)<\/Key>/) || [])[1] || '');
          const size = Number((b.match(/<Size>(\d+)<\/Size>/) || [])[1] || 0);
          const lastModified = (b.match(/<LastModified>([^<]+)<\/LastModified>/) || [])[1] || null;
          if (key) out.push({ key, size, lastModified });
        }
        const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml);
        token = decodeXml((xml.match(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/) || [])[1] || '');
        if (!truncated || !token) break;
      }
      return out;
    },
  };
}

module.exports = { createS3Client };
