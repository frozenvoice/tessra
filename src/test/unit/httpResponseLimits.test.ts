import * as assert from 'assert';
import * as http from 'http';
import * as net from 'net';
import * as zlib from 'zlib';
import { HttpService } from '../../services/HttpService';

describe('HttpService incremental response limits', () => {
  it('bounds concurrent compression layers even when every intermediate body is small', async () => {
    const server = http.createServer((request, response) => {
      const layers = request.url === '/five' ? 5 : 6;
      let bytes: Buffer = Buffer.from('ok');
      for (let i = 0; i < layers; i++) { bytes = zlib.gzipSync(bytes); }
      response.writeHead(200, { 'Content-Encoding': Array(layers).fill('gzip').join(', ') });
      response.end(bytes);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const url = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
      const client = new HttpService();
      assert.strictEqual((await client.send('GET', url + '/five', [], '').promise).body, 'ok');
      await assert.rejects(client.send('GET', url + '/six', [], '').promise, /content.encoding layers/i);
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });

  for (const [method, status] of [['HEAD', 200], ['GET', 204], ['GET', 304]] as const) {
    it(`accepts ${method} ${status} representation encoding headers without a body`, async () => {
      const server = http.createServer((_request, response) => {
        response.writeHead(status, { 'Content-Type': 'text/plain', 'Content-Encoding': 'gzip' });
        response.end();
      });
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      try {
        const url = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}/`;
        const result = await new HttpService().send(method, url, [], '').promise;
        assert.strictEqual(result.status, status);
        assert.strictEqual(result.body, '');
        assert.strictEqual(result.size, 0);
        assert.strictEqual(result.headers['content-encoding'], 'gzip');
      } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
    });
  }

  for (const encoding of ['gzip', 'deflate', 'br', 'gzip, br']) {
    it(`rejects an over-limit ${encoding} body before the server ends its response`, async () => {
      const plain = Buffer.alloc(4096, 'a');
      const compressed = encoding === 'deflate' ? zlib.deflateSync(plain)
        : encoding === 'br' ? zlib.brotliCompressSync(plain)
        : encoding === 'gzip, br' ? zlib.brotliCompressSync(zlib.gzipSync(plain))
        : zlib.gzipSync(plain);
      let closed!: () => void;
      const responseClosed = new Promise<void>(resolve => { closed = resolve; });
      const server = http.createServer((_request, response) => {
        response.on('close', closed);
        response.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Encoding': encoding });
        response.write(compressed);
        // EOF는 보내지 않는다. 크기 제한은 종료를 기다리지 않고 받은 bytes에 적용한다.
      });
      const sockets = new Set<net.Socket>();
      server.on('connection', socket => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
      });
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      const url = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}/`;
      const handle = new HttpService().send('GET', url, [], '', { maxResponseSizeBytes: 1024 });
      let safety: ReturnType<typeof setTimeout> | undefined;
      try {
        const completed = (async () => {
          await assert.rejects(handle.promise, /Response exceeded max size/);
          await responseClosed;
        })();
        await Promise.race([completed, new Promise<never>((_resolve, reject) => {
          safety = setTimeout(() => reject(new Error('Size limit did not close the unfinished response')), 1500);
        })]);
      } finally {
        clearTimeout(safety);
        handle.abort();
        for (const socket of sockets) { socket.destroy(); }
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
    });
  }
});
