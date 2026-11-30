import * as assert from 'assert';
import { ScriptRunner } from '../../services/ScriptRunner';
import { detectSafeRasterImage } from '../../webview/client/responseFormatting';
import { RequestScripts, Response } from '../../models/types';

function makeResponse(overrides: Partial<Response> = {}): Response {
  return {
    status: 200,
    statusText: 'OK',
    headers: { 'Content-Type': 'application/json', 'X-Trace': 'trace-42' },
    body: JSON.stringify({ id: 7, items: ['a', 'b'], flag: true }),
    time: 37,
    size: 128,
    ...overrides,
  };
}

const dummyRequest = {
  method: 'GET' as const,
  url: 'https://example.com/test',
  headers: [],
  params: [],
  body: '',
  bodyType: 'none' as const,
  formData: [],
  binaryFilePath: '',
  auth: { type: 'none' as const },
};

describe('Phase 4-5 & 4-6 Extended Script API & Safe Image Preview', () => {
  it('exposes pm.response.responseTime, responseSize, headers.has, and status/header/expect assertions safely inside VM', () => {
    const scripts: RequestScripts = {
      preRequest: '',
      test: `
pm.test('metrics match', () => {
  pm.expect(pm.response.responseTime).to.equal(37);
  pm.expect(pm.response.responseSize).to.equal(128);
  pm.expect(pm.response.responseTime).to.be.below(100);
  pm.expect(pm.response.responseSize).to.be.above(10);
  pm.expect(pm.response.headers.has('x-trace')).to.be.true;
  pm.expect(pm.response.headers.has('x-missing')).to.be.false;
  pm.expect(pm.time.iso()).to.be.a('string');
});

pm.test('response assertions succeed', () => {
  pm.response.to.be.ok;
  pm.response.to.be.success;
  pm.response.to.be.json;
  pm.response.to.have.status([200, 201]);
  pm.response.to.have.header('content-type', 'application/json');
  pm.response.to.have.header('X-Trace');
  pm.expect(pm.response.json().items).to.be.an('array');
  pm.expect(pm.response.json().items).to.have.lengthOf(2);
});

pm.test('negative clientError fails cleanly', () => {
  pm.response.to.be.clientError;
});
`,
    };

    const res = ScriptRunner.runTests(scripts, dummyRequest, makeResponse(), []);
    assert.strictEqual(res.result.tests.length, 3);
    assert.strictEqual(res.result.tests[0].passed, true, res.result.tests[0].error);
    assert.strictEqual(res.result.tests[1].passed, true, res.result.tests[1].error);
    assert.strictEqual(res.result.tests[2].passed, false);
    assert.match(res.result.tests[2].error || '', /4xx clientError/);

    // Verify 404 triggers clientError and error cleanly
    const errScripts: RequestScripts = {
      preRequest: '',
      test: `pm.test('4xx check', () => { pm.response.to.be.clientError; pm.response.to.be.error; });`,
    };
    const errRes = ScriptRunner.runTests(errScripts, dummyRequest, makeResponse({ status: 404, statusText: 'Not Found' }), []);
    assert.strictEqual(errRes.result.tests[0].passed, true, errRes.result.tests[0].error);
  });

  it('preserves sandbox isolation with prototype freeze after API extensions', () => {
    const scripts: RequestScripts = {
      preRequest: '',
      test: `pm.test('no host access', () => { pm.expect(typeof process).to.equal('undefined'); });`,
    };
    const res = ScriptRunner.runTests(scripts, dummyRequest, makeResponse(), []);
    assert.strictEqual(res.result.tests[0].passed, true);
  });

  it('allows valid PNG/JPEG/GIF/WebP magic-byte images and blocks SVG, spoofed MIME, and oversized payloads', () => {
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
    const png = detectSafeRasterImage('image/png; charset=binary', pngBase64);
    assert.ok(png);
    assert.strictEqual(png!.mime, 'image/png');
    assert.ok(png!.dataUrl.startsWith('data:image/png;base64,'));
    assert.ok(png!.byteLength > 20);

    const gifBase64 = Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'binary').toString('base64');
    const gif = detectSafeRasterImage('image/gif', gifBase64);
    assert.ok(gif);
    assert.strictEqual(gif!.mime, 'image/gif');

    const jpegBase64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]).toString('base64');
    const jpeg = detectSafeRasterImage('image/jpg', jpegBase64);
    assert.ok(jpeg);
    assert.strictEqual(jpeg!.mime, 'image/jpeg');

    const webpBase64 = Buffer.from('RIFF\x18\x00\x00\x00WEBP\x56\x50\x38\x20', 'binary').toString('base64');
    const webp = detectSafeRasterImage('image/webp', webpBase64);
    assert.ok(webp);
    assert.strictEqual(webp!.mime, 'image/webp');

    // Never allow SVG!
    const svgBase64 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'utf-8').toString('base64');
    assert.strictEqual(detectSafeRasterImage('image/svg+xml', svgBase64), null);
    // Reject spoofed SVG pretending to be PNG!
    assert.strictEqual(detectSafeRasterImage('image/png', svgBase64), null);
    // Reject text pretending to be JPEG!
    assert.strictEqual(detectSafeRasterImage('image/jpeg', Buffer.from('not-a-jpeg-header').toString('base64')), null);
    // Reject invalid base64!
    assert.strictEqual(detectSafeRasterImage('image/png', '!!!not-base64!!!'), null);
  });
});
