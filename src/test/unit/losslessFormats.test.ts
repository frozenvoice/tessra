import * as assert from 'assert';
import { JsonNumber, parseJsonLossless, stringifyJsonLossless } from '../../services/losslessJson';
import { ResponseCompareService } from '../../services/ResponseCompareService';
import { xmlTokenize } from '../../services/xmlTokenizer';
import { formatJson, formatXml } from '../../webview/client/responseFormatting';

describe('JSON 숫자 원문 보존', () => {
  it('double로 표현할 수 없는 정수와 표기를 그대로 유지한다', () => {
    const body = '{"id":9007199254740993,"price":1.0,"tiny":1E-400,"list":[12345678901234567890,-0],"text":"9007199254740993 \\" 1.0"}';
    assert.strictEqual(stringifyJsonLossless(parseJsonLossless(body)), body);
    assert.strictEqual(formatJson(body, 'compact', '  '), body);
    assert.match(formatJson(body, 'pretty', '  '), /\n {2}"id": 9007199254740993,\n/);
  });

  it('원문이 필요한 숫자만 감싸고 나머지는 일반 값으로 둔다', () => {
    const parsed = parseJsonLossless('{"id":9007199254740993,"n":2}') as { id: unknown; n: unknown };
    assert.ok(parsed.id instanceof JsonNumber);
    assert.strictEqual(String(parsed.id), '9007199254740993');
    assert.strictEqual(parsed.n, 2);
  });

  it('올바르지 않은 JSON은 고치지 않는다', () => {
    assert.throws(() => parseJsonLossless('{"a":01}'), SyntaxError);
    assert.strictEqual(formatJson('{"a":01}', 'pretty', '  '), '{"a":01}');
  });

  it('비교는 마지막 자리만 다른 큰 정수를 구분하고 1과 1.0은 같게 본다', () => {
    const compare = (left: string, right: string) => {
      const snapshot = (label: string, body: string) => ({ label, body, contentType: 'application/json', status: 200, statusText: 'OK', resolvedUrl: 'https://e.test' });
      return ResponseCompareService.prepareComparison(snapshot('L', left), snapshot('R', right),
        { mode: 'normalized', includeMetadataSummary: true, ignoreHeaders: [], ignoreJsonPaths: [] });
    };
    const changed = compare('{"id":9007199254740992,"n":1}', '{"id":9007199254740993,"n":1.0}');
    assert.match(changed.left.content, /Changed JSON Paths: \$\.id\s/);
    assert.ok(changed.left.content.includes('"id":9007199254740992'));
    assert.ok(changed.right.content.includes('"id":9007199254740993'));
  });
});

describe('XML 토큰 분리', () => {
  const legacyPattern = /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\/[^>]+>|<[^>]+\/\s*>|<[^>]+>/g;
  const legacyType = (tag: string): string => tag.startsWith('<?') ? 'decl' : tag.startsWith('<!--') ? 'comment'
    : tag.startsWith('<![CDATA[') ? 'cdata' : tag.startsWith('</') ? 'close' : /\/\s*>$/.test(tag) ? 'self' : 'open';
  const legacy = (xml: string) => {
    const tokens: Array<{ type: string; value: string }> = [];
    const pushText = (text: string): void => { if (text.trim()) { tokens.push({ type: 'text', value: text.trim() }); } };
    let last = 0;
    for (const match of xml.matchAll(legacyPattern)) {
      pushText(xml.slice(last, match.index));
      tokens.push({ type: legacyType(match[0]), value: match[0] });
      last = match.index + match[0].length;
    }
    pushText(xml.slice(last));
    return tokens;
  };

  it('이전 정규식과 같은 토큰을 만든다', () => {
    for (const xml of [
      '<?xml version="1.0"?><!-- a > b --><r a="1"><b/> text <c /><![CDATA[<x>]]></r>',
      '<!DOCTYPE html><p>a < b</p>', '<r><!-- open <b>x</b></r>', 'plain', '', '<>', '<a', '<a><></a>', '<a\n/ >',
    ]) {
      assert.deepStrictEqual(xmlTokenize(xml), legacy(xml), xml);
    }
  });

  it('닫히지 않은 주석이 반복되어도 입력 길이에 비례해 끝난다', () => {
    const started = process.hrtime.bigint();
    xmlTokenize('<!--'.repeat(200_000));
    xmlTokenize('<a'.repeat(200_000));
    xmlTokenize('<a ' + '/ '.repeat(200_000));
    assert.ok(Number(process.hrtime.bigint() - started) / 1e6 < 2000);
    assert.strictEqual(formatXml('<a><b/></a>', 'compact', '  '), '<a><b/></a>');
  });
});
