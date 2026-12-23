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

  const findEnd = (delimiter: string, from: number): number => {
    if (missing.has(delimiter)) { return -1; }
    const index = xml.indexOf(delimiter, from);
    if (index < 0) { missing.add(delimiter); return -1; }
    return index + delimiter.length;
  };
  const pushText = (end: number): void => {
    const text = xml.slice(textStart, end).trim();
    if (text) { tokens.push({ type: 'text', value: text }); }
  };

  while (cursor < xml.length) {
    const start = xml.indexOf('<', cursor);
    if (start < 0) { break; }
    const section = DELIMITED_SECTIONS.find((candidate) => xml.startsWith(candidate.open, start));
    let end = section ? findEnd(section.close, start + section.open.length) : -1;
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
  if (tag.startsWith('</')) { return 'close'; }
  return tag.slice(0, -1).trimEnd().endsWith('/') ? 'self' : 'open';
}
