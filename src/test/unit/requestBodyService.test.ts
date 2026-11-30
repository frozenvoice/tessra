import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { RequestBodyService } from '../../services/RequestBodyService';
import { KeyValue } from '../../models/types';

describe('RequestBodyService', () => {
  for (const bodyType of ['binary', 'formdata'] as const) {
    it(`준비가 이미 취소된 ${bodyType} 파일을 읽지 않는다`, async () => {
      const promiseFs = require('fs/promises') as typeof import('fs/promises');
      const original = promiseFs.readFile;
      const filesRead: string[] = [];
      promiseFs.readFile = (async file => {
        filesRead.push(String(file));
        return Buffer.from('synthetic-file-content');
      }) as typeof original;
      const tempFile = 'synthetic-canceled-file.bin';
      const controller = new AbortController();
      controller.abort();
      try {
        const error = await RequestBodyService.prepare({
          bodyType, body: '', headers: [], vars: [], binaryFilePath: tempFile,
          formData: [{ id: 'file', key: 'file', value: tempFile, enabled: true, type: 'file' }],
          signal: controller.signal,
        }).then(() => undefined, error => error as Error);
        assert.deepStrictEqual(filesRead, [], 'An already canceled operation must not start a file read');
        assert.strictEqual(error?.name, 'AbortError');
      } finally { promiseFs.readFile = original; }
    });
  }

  it('multipart 첫 파일 읽기 도중 취소하면 다음 파일을 읽지 않는다', async () => {
    const promiseFs = require('fs/promises') as typeof import('fs/promises');
    const original = promiseFs.readFile;
    const controller = new AbortController();
    const filesRead: string[] = [];
    promiseFs.readFile = (async (...args: Parameters<typeof original>) => {
      filesRead.push(String(args[0]));
      controller.abort();
      return Buffer.from('synthetic-first-file');
    }) as typeof original;
    try {
      const error = await RequestBodyService.prepare({
        bodyType: 'formdata', body: '', headers: [], vars: [], binaryFilePath: '',
        formData: ['first.txt', 'second.txt'].map((value, i) => ({
          id: String(i), key: String(i), value, enabled: true, type: 'file' as const,
        })),
        signal: controller.signal,
      }).then(() => undefined, error => error as Error);
      assert.deepStrictEqual(filesRead, ['first.txt']);
      assert.strictEqual(error?.name, 'AbortError');
    } finally { promiseFs.readFile = original; }
  });

  it('form-data 텍스트와 파일을 multipart 바디로 준비한다', async () => {
    const tempFile = path.join(os.tmpdir(), `tessra-formdata-${Date.now()}.txt`);
    fs.writeFileSync(tempFile, 'file-content', 'utf-8');

    try {
      const result = await RequestBodyService.prepare({
        bodyType: 'formdata',
        body: '',
        formData: [
          { id: '1', key: 'name', value: '{{user}}', enabled: true, type: 'text' },
          { id: '2', key: 'file', value: tempFile, enabled: true, type: 'file' },
        ],
        binaryFilePath: '',
        headers: [] as KeyValue[],
        vars: [{ key: 'user', value: 'tessra', enabled: true }],
      });

      assert.ok(Buffer.isBuffer(result.data));
      const body = result.data.toString('utf-8');
      assert.ok(body.includes('name="name"'));
      assert.ok(body.includes('tessra'));
      assert.ok(body.includes('name="file"; filename='));
      assert.ok(body.includes('file-content'));
      assert.ok(result.headers.some((header) => header.key === 'Content-Type' && header.value.includes('multipart/form-data')));
    } finally {
      fs.unlinkSync(tempFile);
    }
  });

  it('binary 바디는 파일을 읽고 기본 content-type을 채운다', async () => {
    const tempFile = path.join(os.tmpdir(), `tessra-binary-${Date.now()}.bin`);
    fs.writeFileSync(tempFile, Buffer.from([1, 2, 3, 4]));

    try {
      const result = await RequestBodyService.prepare({
        bodyType: 'binary',
        body: '',
        formData: [],
        binaryFilePath: tempFile,
        headers: [],
        vars: [],
      });

      assert.ok(Buffer.isBuffer(result.data));
      assert.deepStrictEqual([...result.data], [1, 2, 3, 4]);
      assert.strictEqual(result.headers[0].value, 'application/octet-stream');
    } finally {
      fs.unlinkSync(tempFile);
    }
  });
  it('raw/json/form 바디에서도 오래된 content-length를 제거한다', async () => {
    const result = await RequestBodyService.prepare({
      bodyType: 'json',
      body: '{"name":"{{user}}"}',
      formData: [],
      binaryFilePath: '',
      headers: [
        { key: 'Content-Length', value: '999', enabled: true },
        { key: 'Content-Type', value: 'application/json', enabled: true },
      ],
      vars: [{ key: 'user', value: 'tessra', enabled: true }],
    });

    assert.strictEqual(result.resolvedBody, '{"name":"tessra"}');
    assert.ok(result.headers.every((header) => header.key.toLowerCase() !== 'content-length'));
    assert.ok(result.headers.some((header) => header.key === 'Content-Type' && header.value === 'application/json'));
  });
});
