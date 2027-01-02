export interface XmlToken {
  type: 'text' | 'decl' | 'comment' | 'cdata' | 'close' | 'self' | 'open';
  value: string;
}

const DELIMITED_SECTIONS = [
  { open: '<?', close: '?>' },
  { open: '<!--', close: '-->' },
  { open: '<![CDATA[', close: ']]>' },
] as const;

/**
 * 표시·비교용 XML/HTML 토큰 분리. 닫히지 않은 `<!--`가 반복되어도 끝까지 다시 훑지 않도록
 * 종료 구분자가 없다는 사실을 한 번만 확인한다. 전체 비용은 입력 길이에 비례한다.
 */
export function xmlTokenize(xml: string): XmlToken[] {
  const tokens: XmlToken[] = [];
  const missing = new Set<string>();
  let textStart = 0;
  let cursor = 0;

  let wasted = 0;

  const findEnd = (delimiter: string, from: number): number => {
    if (missing.has(delimiter)) { return -1; }
    const index = xml.indexOf(delimiter, from);
    if (index < 0) { missing.add(delimiter); return -1; }
    return index + delimiter.length;
  };
  /**
   * 속성 값 안의 `>`는 태그의 끝이 아니다. 따옴표가 닫히지 않는 등 태그로 볼 수 없으면 -1이고 가까운 `>`에서 끊는다.
   * 그렇게 버린 검사가 입력 길이를 넘으면 더 시도하지 않아 전체 비용을 선형으로 유지한다.
   */
  const findTagEnd = (start: number): number => {
    if (wasted > xml.length || !/[A-Za-z_:\u0080-\uffff]/.test(xml.charAt(start + 1))) { return -1; }
    let index = start + 1;
    let afterEquals = false;
    while (index < xml.length) {
      const char = xml[index];
      if (char === '>') { return index + 1; }
      if (char === '<') { break; }
      if (afterEquals && (char === '"' || char === "'")) {
        const close = findEnd(char, index + 1);
        if (close < 0) { break; }
        index = close;
        afterEquals = false;
        continue;
      }
      if (char === '=') { afterEquals = true; } else if (char.trim()) { afterEquals = false; }
      index++;
    }
    wasted += index - start;
    return -1;
  };
  /** DOCTYPE의 내부 선언 `[ … ]`에 든 `>`를 건너뛴다. */
  const findDeclarationEnd = (start: number): number => {
    const end = xml.indexOf('>', start);
    const subset = end < 0 ? -1 : xml.slice(start, end).indexOf('[');
    if (subset < 0 || missing.has('subset')) { return -1; }
    for (let close = xml.indexOf(']', start + subset); close >= 0; close = xml.indexOf(']', close + 1)) {
      let next = close + 1;
      while (next < xml.length && !xml[next].trim()) { next++; }
      if (xml[next] === '>') { return next + 1; }
    }
    missing.add('subset');
    return -1;
  };
  const pushText = (end: number): void => {
    const text = xml.slice(textStart, end).trim();
    if (text) { tokens.push({ type: 'text', value: text }); }
  };

  while (cursor < xml.length) {
    const start = xml.indexOf('<', cursor);
    if (start < 0) { break; }
    const section = DELIMITED_SECTIONS.find((candidate) => xml.startsWith(candidate.open, start));
    let end = section ? findEnd(section.close, start + section.open.length)
      : xml.startsWith('<!', start) ? findDeclarationEnd(start) : findTagEnd(start);
    if (end < 0) { end = findEnd('>', start + 1); }
    if (end < 0) { break; }
    if (end === start + 2) { cursor = start + 1; continue; }

    pushText(start);
    const value = xml.slice(start, end);
    tokens.push({ type: classifyTag(value), value });
    textStart = end;
    cursor = end;
  }

  pushText(xml.length);
  return tokens;
}

function classifyTag(tag: string): XmlToken['type'] {
  if (tag.startsWith('<?')) { return 'decl'; }
  if (tag.startsWith('<!--')) { return 'comment'; }
  if (tag.startsWith('<![CDATA[')) { return 'cdata'; }
  if (tag.startsWith('<!')) { return 'decl'; }
  if (tag.startsWith('</')) { return 'close'; }
  return tag.slice(0, -1).trimEnd().endsWith('/') ? 'self' : 'open';
}
