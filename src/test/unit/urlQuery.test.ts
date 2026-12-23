import * as assert from 'assert';
import { mergeParamsFromUrl, parseQueryString, replaceUrlQuery, serializeQuery, splitUrlParts } from '../../services/urlQuery';

describe('URL 쿼리 원문 보존', () => {
  const roundTrip = (url: string): string => replaceUrlQuery(url, splitUrlParts(url).pairs);

  it('Params를 거쳐도 바뀌지 않은 쿼리 조각은 원문 그대로 보낸다', () => {
    for (const url of [
      'https://e.test/s?wsdl',
      'https://e.test/s?q=%B0%A1%B3%AA&page=1',
      'https://e.test/s?ids[]=1&ids[]=2',
      'https://e.test/s?q=a+b&r=a%20b&empty=',
      'https://e.test/s?t={{token}}#part?x=1',
    ]) {
      assert.strictEqual(roundTrip(url), url);
    }
  });

  it('EUC-KR 쿼리 옆의 다른 행을 바꿔도 %XX 바이트를 다시 인코딩하지 않는다', () => {
    const pairs = parseQueryString('q=%B0%A1&page=1');
    assert.strictEqual(serializeQuery([pairs[0], { key: 'page', value: '2' }]), 'q=%B0%A1&page=2');
  });

  it('UTF-8이 아닌 %XX와 섞인 단독 %만 %25로 바꾼다', () => {
    const [pair] = parseQueryString('q=%B0%A1+100%');
    assert.strictEqual(pair.value, '%B0%A1 100%');
    assert.strictEqual(serializeQuery([pair]), 'q=%B0%A1%20100%25');
    assert.strictEqual(roundTrip('https://e.test/s?q=%B0%A1100%&page=1'), 'https://e.test/s?q=%B0%A1100%25&page=1');
  });

  it('단독 %가 있어도 나머지 %XX는 한 번만 디코딩하고 인코딩한다', () => {
    const [pair] = parseQueryString('q=%EA%B0%80+50%&r=1');
    assert.strictEqual(pair.value, '가 50%');
    assert.strictEqual(serializeQuery([pair]), 'q=%EA%B0%80%2050%25');
    // 사용자가 Params에 직접 쓴 %41은 글자 그대로 보낸다.
    assert.strictEqual(serializeQuery([{ key: 'q', value: '100% %41' }]), 'q=100%25%20%2541');
  });

  it('새 값은 인코딩하고 {{변수}}는 남긴다', () => {
    assert.strictEqual(
      serializeQuery([{ key: 'rate', value: '100%' }, { key: '이름', value: '{{name}} & co' }]),
      'rate=100%25&%EC%9D%B4%EB%A6%84={{name}}%20%26%20co'
    );
  });

  it('비활성 행과 빈 키는 보내지 않는다', () => {
    assert.strictEqual(
      replaceUrlQuery('https://e.test/?a=1&b=2', [{ key: 'a', value: '1', enabled: false }, { key: '', value: 'x' }, { key: 'b', value: '2' }]),
      'https://e.test/?b=2'
    );
  });
});

describe('URL 입력과 Params 행 병합', () => {
  it('경로만 바꾸면 비활성 행과 URL에 없던 행을 지우지 않는다', () => {
    const rows = [
      { key: 'a', value: '1', enabled: true },
      { key: 'off', value: 'keep', enabled: false },
      { key: 'fromImport', value: 'x', enabled: true },
    ];
    assert.deepStrictEqual(mergeParamsFromUrl('https://e.test/?a=1', 'https://e.test/v2?a=1', rows), rows);
  });

  it('URL에 비쳐 있던 행만 교체·추가·삭제한다', () => {
    const rows = [{ key: 'a', value: '1', enabled: true }, { key: 'off', value: 'keep', enabled: false }];
    assert.deepStrictEqual(mergeParamsFromUrl('/?a=1', '/?a=12&b=3', rows), [
      { key: 'a', value: '12', enabled: true },
      { key: 'b', value: '3', enabled: true },
      { key: 'off', value: 'keep', enabled: false },
    ]);
    assert.deepStrictEqual(mergeParamsFromUrl('/?a=1', '/', rows), [rows[1]]);
  });
});
