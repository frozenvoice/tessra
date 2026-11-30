import * as assert from 'assert';
import * as http from 'http';
import * as net from 'net';
import * as zlib from 'zlib';
import { EventEmitter } from 'events';
import { YamlParserService } from '../../services/YamlParserService';
import { SseStream } from '../../services/SseStream';
import { HttpService } from '../../services/HttpService';
import { WebSocketConnection, WebSocketMessage } from '../../services/WebSocketService';

class SocketFixture extends EventEmitter {
  destroyed = false;
  write(): boolean { return true; }
  setTimeout(): this { return this; }
  end(callback?: () => void): this { callback?.(); return this; }
  destroy(): this { this.destroyed = true; this.emit('close', false); return this; }
}

describe('Bounded resource contracts', () => {
  it('round-trips finite seeded flow documents without changing keys or scalar values', () => {
    let state = 0x57414c;
    const next = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state; };
    const values: unknown[] = [null, true, false, '한글 😀', 'text: value', '1e2', '', 0, -2, 1.5];
    for (let index = 0; index < 64; index++) {
      const expected = { openapi: '3.0.3', title: `Document ${index}`, examples: {
        null: values[next() % values.length], '1e2': values[next() % values.length],
        'a:b': [values[next() % values.length], values[next() % values.length]],
      } };
      const input = JSON.stringify(expected);
      assert.deepStrictEqual(YamlParserService.parse(input, { maxBytes: 512, maxDepth: 8, maxNodes: 64 }), expected);
    }
  });

  it('applies byte, depth and node budgets to small ordinary YAML documents', () => {
    const input = 'name: 한글\nitems: [one, two, three]\n';
    const bytes = Buffer.byteLength(input);
    assert.deepStrictEqual(YamlParserService.parse(input, { maxBytes: bytes }), { name: '한글', items: ['one', 'two', 'three'] });
    assert.throws(() => YamlParserService.parse(input, { maxBytes: bytes - 1 }), /size limit/);
    assert.throws(() => YamlParserService.parse('a: {b: {c: value}}', { maxDepth: 1 }), /maximum depth/);
    assert.throws(() => YamlParserService.parse('items: [one, two, three]', { maxNodes: 3 }), /node count/);
  });

  it('retains the same bounded SSE tail over many UTF-8 chunk boundaries', () => {
    const data = Array.from({ length: 24 }, (_, index) => `data: 값-${index}\n\n`).join('');
    const bytes = Buffer.from(data);
    for (let chunkSize = 1; chunkSize <= 24; chunkSize++) {
      const stream = new SseStream({ status: 200, statusText: 'OK', headers: {} }, 0, undefined,
        { maxRetainedEvents: 3, maxRetainedBytes: 64, maxRawBytes: 31, maxBatchEvents: 2,
          maxBatchBytes: 32, maxLineBytes: 32, maxEventBytes: 32, maxPendingBytes: 48 });
      for (let offset = 0; offset < bytes.length; offset += chunkSize) { stream.push(bytes.subarray(offset, offset + chunkSize)); }
      const result = stream.end('completed');
      assert.deepStrictEqual(result.events.map(event => event.data), ['값-21', '값-22', '값-23']);
      assert.strictEqual(result.receivedEvents, 24);
      assert.strictEqual(result.evictedEvents, 21);
      assert.strictEqual(Buffer.from(result.rawBodyBase64, 'base64').length, 31);
      assert.strictEqual(result.rawTruncatedBytes, bytes.length - 31);
      assert.ok(result.retainedBytes <= 64);
      stream.push(Buffer.from('data: late\n\n'));
      assert.deepStrictEqual(stream.snapshot.events, result.events);
    }
  });

  it('repeatedly decodes ordinary nested compression and rejects a lower byte budget', async () => {
    const body = Buffer.from(JSON.stringify({ message: '한글 😀', entries: ['one', 'two', 'three'] }));
    const encoded = zlib.brotliCompressSync(zlib.gzipSync(body));
    const server = http.createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip, br' });
      response.end(encoded);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const url = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}/`;
      for (let index = 0; index < 16; index++) {
        const response = await new HttpService().send('GET', url, [], '', { maxResponseSizeBytes: 512 }).promise;
        assert.strictEqual(response.body, body.toString('utf8'));
        assert.strictEqual(response.size, body.length);
        await assert.rejects(new HttpService().send('GET', url, [], '', { maxResponseSizeBytes: 32 }).promise, /Response exceeded max size/);
      }
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });

  it('keeps WebSocket text delivery stable across small frame splits and enforces a smaller frame budget', () => {
    const text = Buffer.from('normal 한글');
    const frame = Buffer.concat([Buffer.from([0x81, text.length]), text]);
    const handshake = Buffer.from('HTTP/1.1 101 Switching Protocols\r\nSec-WebSocket-Accept: expected\r\n\r\n');
    for (let split = 1; split <= frame.length; split++) {
      const socket = new SocketFixture();
      const messages: WebSocketMessage[] = [];
      const connection = new WebSocketConnection(socket as unknown as net.Socket, 'expected', 1000, 32, 64);
      connection.on('message', message => messages.push(message));
      connection.on('error', error => { throw error; });
      socket.emit('data', handshake);
      socket.emit('data', frame.subarray(0, split));
      socket.emit('data', frame.subarray(split));
      assert.deepStrictEqual(messages, [{ type: 'text', data: text.toString('utf8'), size: text.length }]);
      socket.emit('data', Buffer.from([0x88, 2, 3, 232]));
      assert.strictEqual(socket.destroyed, true);
    }
    const socket = new SocketFixture();
    const errors: Error[] = [];
    const connection = new WebSocketConnection(socket as unknown as net.Socket, 'expected', 1000, 4, 8);
    connection.on('error', error => errors.push(error));
    socket.emit('data', handshake);
    socket.emit('data', frame);
    assert.strictEqual(errors.length, 1);
    assert.match(errors[0].message, /frame size exceeded/);
    assert.strictEqual(socket.destroyed, true);
  });
});
