export interface YamlParseOptions {
  maxBytes?: number;
  maxDepth?: number;
  maxNodes?: number;
}

interface ParsedLine {
  lineNumber: number;
  indent: number;
  content: string;
}

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const DEFAULT_MAX_DEPTH = 64;
const DEFAULT_MAX_NODES = 100_000;
const BLOCKED_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * OpenAPI/Swagger 문서 가져오기용 오프라인 경량 YAML 파서.
 * 외부 네트워크 참조나 앵커/별칭(alias bomb)을 허용하지 않는 안전 부분집합만 지원한다.
 */
export class YamlParserService {
  static parse(source: string, options: YamlParseOptions = {}): unknown {
    const docs = this.parseAll(source, options);
    return docs.length > 0 ? docs[0] : null;
  }

  static parseAll(source: string, options: YamlParseOptions = {}): unknown[] {
    if (typeof source !== 'string') {
      throw new Error('YAML input must be a string.');
    }

    const normalizedSource = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    if (Buffer.byteLength(normalizedSource, 'utf-8') > maxBytes) {
      throw new Error(`YAML document exceeds the ${maxBytes}-byte size limit.`);
    }

    const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
    const maxNodes = options.maxNodes ?? DEFAULT_MAX_NODES;
    const rawLines = normalizedSource.split(/\r?\n/);
    const state = { nodes: 0, maxDepth, maxNodes };

    const docs: string[][] = [];
    let currentDoc: string[] = [];
    let sawExplicitDocStart = false;

    for (let i = 0; i < rawLines.length; i++) {
      const line = rawLines[i];
      if (/^---(?:\s|$|#)/.test(line)) {
        if (currentDoc.some((entry) => entry.trim() && !entry.trim().startsWith('#'))) {
          docs.push(currentDoc);
        }
        currentDoc = [];
        sawExplicitDocStart = true;
        const remainder = line.slice(3).trim();
        if (remainder && !remainder.startsWith('#')) {
          currentDoc.push(remainder);
        }
        continue;
      }
      if (/^\.\.\.(?:\s|$|#)/.test(line)) {
        if (currentDoc.some((entry) => entry.trim() && !entry.trim().startsWith('#'))) {
          docs.push(currentDoc);
        }
        currentDoc = [];
        sawExplicitDocStart = false;
        continue;
      }
      currentDoc.push(line);
    }

    if (currentDoc.some((entry) => entry.trim() && !entry.trim().startsWith('#')) || (!docs.length && !sawExplicitDocStart)) {
      docs.push(currentDoc);
    }

    const parsedDocs: unknown[] = [];
    for (const docLines of docs) {
      const parsed = this.parseSingleDocument(docLines, state);
      if (parsed !== undefined) {
        parsedDocs.push(parsed);
      }
    }
    return parsedDocs;
  }

  private static parseSingleDocument(
    rawLines: string[],
    state: { nodes: number; maxDepth: number; maxNodes: number }
  ): unknown {
    const lines: ParsedLine[] = [];
    let blockScalar: { baseIndent: number; headerLine: number } | null = null;

    for (let index = 0; index < rawLines.length; index++) {
      const raw = rawLines[index];
      const lineNumber = index + 1;
      const trimmed = raw.trim();

      if (blockScalar) {
        if (!trimmed) {
          lines.push({ lineNumber, indent: blockScalar.baseIndent + 1, content: raw });
          continue;
        }
        const indent = this.countLeadingSpaces(raw, lineNumber);
        if (indent > blockScalar.baseIndent) {
          lines.push({ lineNumber, indent, content: raw });
          continue;
        }
        blockScalar = null;
      }

      if (!trimmed || trimmed.startsWith('#')) {
        continue;
      }

      const indent = this.countLeadingSpaces(raw, lineNumber);
      const stripped = this.stripInlineComment(raw.slice(indent), lineNumber);
      if (!stripped.trim()) {
        continue;
      }

      lines.push({ lineNumber, indent, content: stripped.trimEnd() });
      const blockCheck = this.detectBlockScalarHeader(stripped);
      if (blockCheck) {
        blockScalar = { baseIndent: indent, headerLine: lineNumber };
      }
    }

    if (lines.length === 0) {
      return null;
    }

    // 멀티라인 flow ({ ... } / [ ... ]) 또는 첫 줄 파싱 지원
    const cursor = { index: 0, lines, rawLines, state };
    const result = this.parseNode(cursor, lines[0].indent, 0);
    if (cursor.index < lines.length) {
      throw new Error(`Unexpected YAML content at line ${lines[cursor.index].lineNumber}.`);
    }
    return result;
  }

  private static parseNode(
    cursor: {
      index: number;
      lines: ParsedLine[];
      rawLines: string[];
      state: { nodes: number; maxDepth: number; maxNodes: number };
    },
    expectedIndent: number,
    depth: number
  ): unknown {
    if (depth > cursor.state.maxDepth) {
      throw new Error(`YAML nesting exceeds the maximum depth of ${cursor.state.maxDepth}.`);
    }
    this.bumpNodeCount(cursor.state);

    const line = cursor.lines[cursor.index];
    if (!line) {
      return null;
    }

    const text = line.content.trimStart();
    if (text === '-' || text.startsWith('- ')) {
      return this.parseSequence(cursor, line.indent, depth);
    }

    const colonIndex = this.findMappingColonIndex(text);
    if (colonIndex >= 0) {
      return this.parseMapping(cursor, line.indent, depth);
    }

    if (text.startsWith('{') || text.startsWith('[')) {
      const flowText = this.collectFlowExpression(cursor, expectedIndent);
      return this.parseFlowValue(flowText, line.lineNumber, depth, cursor.state);
    }

    cursor.index++;
    return this.parseScalar(text, line.lineNumber);
  }

  private static parseSequence(
    cursor: {
      index: number;
      lines: ParsedLine[];
      rawLines: string[];
      state: { nodes: number; maxDepth: number; maxNodes: number };
    },
    seqIndent: number,
    depth: number
  ): unknown[] {
    if (depth > cursor.state.maxDepth) {
      throw new Error(`YAML nesting exceeds the maximum depth of ${cursor.state.maxDepth}.`);
    }

    const items: unknown[] = [];
    while (cursor.index < cursor.lines.length) {
      const line = cursor.lines[cursor.index];
      if (line.indent < seqIndent) { break; }
      if (line.indent > seqIndent) {
        throw new Error(`Invalid YAML indentation at line ${line.lineNumber}.`);
      }

      const trimmed = line.content.trimStart();
      if (trimmed !== '-' && !trimmed.startsWith('- ')) {
        break;
      }

      this.bumpNodeCount(cursor.state);
      const itemText = trimmed.slice(1).trimStart();
      const itemStartColumn = line.indent + (trimmed.length - trimmed.slice(1).trimStart().length);
      cursor.index++;

      if (!itemText) {
        const nextLine = cursor.lines[cursor.index];
        if (!nextLine || nextLine.indent <= seqIndent) {
          items.push(null);
        } else {
          items.push(this.parseNode(cursor, nextLine.indent, depth + 1));
        }
        continue;
      }

      this.assertSafeScalarToken(itemText, line.lineNumber);

      if (itemText === '-' || itemText.startsWith('- ')) {
        // 중첩 compact sequence (`- - value`)
        const syntheticLine: ParsedLine = {
          lineNumber: line.lineNumber,
          indent: itemStartColumn,
          content: itemText,
        };
        cursor.index--;
        cursor.lines[cursor.index] = syntheticLine;
        items.push(this.parseSequence(cursor, itemStartColumn, depth + 1));
        continue;
      }

      const colonIndex = this.findMappingColonIndex(itemText);
      if (colonIndex >= 0) {
        // compact sequence-of-mappings (`- key: value`)
        const syntheticLine: ParsedLine = {
          lineNumber: line.lineNumber,
          indent: itemStartColumn,
          content: itemText,
        };
        cursor.index--;
        cursor.lines[cursor.index] = syntheticLine;
        items.push(this.parseMapping(cursor, itemStartColumn, depth + 1));
        continue;
      }

      const blockHeader = this.parseBlockScalarIndicator(itemText);
      if (blockHeader) {
        items.push(this.consumeBlockScalar(cursor, seqIndent, blockHeader));
        continue;
      }

      if (itemText.startsWith('{') || itemText.startsWith('[')) {
        cursor.index--;
        const flowText = this.collectFlowExpressionFromPrefix(cursor, itemText, seqIndent);
        items.push(this.parseFlowValue(flowText, line.lineNumber, depth + 1, cursor.state));
        continue;
      }

      items.push(this.parseScalar(itemText, line.lineNumber));
    }
    return items;
  }

  private static parseMapping(
    cursor: {
      index: number;
      lines: ParsedLine[];
      rawLines: string[];
      state: { nodes: number; maxDepth: number; maxNodes: number };
    },
    mapIndent: number,
    depth: number
  ): Record<string, unknown> {
    if (depth > cursor.state.maxDepth) {
      throw new Error(`YAML nesting exceeds the maximum depth of ${cursor.state.maxDepth}.`);
    }

    const result: Record<string, unknown> = {};
    const keys = new Set<string>();
    while (cursor.index < cursor.lines.length) {
      const line = cursor.lines[cursor.index];
      if (line.indent < mapIndent) { break; }
      if (line.indent > mapIndent) {
        throw new Error(`Invalid YAML indentation at line ${line.lineNumber}.`);
      }

      const text = line.content.trimStart();
      if (text === '-' || text.startsWith('- ')) {
        break;
      }

      const colonIndex = this.findMappingColonIndex(text);
      if (colonIndex < 0) {
        throw new Error(`Expected "key: value" mapping entry at line ${line.lineNumber}.`);
      }

      this.bumpNodeCount(cursor.state);
      const rawKey = text.slice(0, colonIndex).trim();
      const key = this.parseMappingKey(rawKey, line.lineNumber);
      if (keys.has(key)) {
        throw new Error(`Duplicate YAML mapping key "${key}" at line ${line.lineNumber}.`);
      }
      keys.add(key);
      if (key === '<<') {
        throw new Error(`YAML merge keys ("<<") at line ${line.lineNumber} are not supported.`);
      }

      const rawValue = text.slice(colonIndex + 1).trimStart();
      cursor.index++;

      let parsedValue: unknown;
      if (!rawValue) {
        const nextLine = cursor.lines[cursor.index];
        if (!nextLine || nextLine.indent < mapIndent) {
          parsedValue = null;
        } else if (nextLine.indent === mapIndent && (nextLine.content.trimStart() === '-' || nextLine.content.trimStart().startsWith('- '))) {
          // YAML allows sequence items at the same indent as parent key
          parsedValue = this.parseSequence(cursor, nextLine.indent, depth + 1);
        } else if (nextLine.indent === mapIndent) {
          parsedValue = null;
        } else {
          parsedValue = this.parseNode(cursor, nextLine.indent, depth + 1);
        }
      } else {
        this.assertSafeScalarToken(rawValue, line.lineNumber);
        const blockHeader = this.parseBlockScalarIndicator(rawValue);
        if (blockHeader) {
          parsedValue = this.consumeBlockScalar(cursor, mapIndent, blockHeader);
        } else if (rawValue.startsWith('{') || rawValue.startsWith('[')) {
          cursor.index--;
          const flowText = this.collectFlowExpressionFromPrefix(cursor, rawValue, mapIndent);
          parsedValue = this.parseFlowValue(flowText, line.lineNumber, depth + 1, cursor.state);
        } else {
          parsedValue = this.parseScalar(rawValue, line.lineNumber);
        }
      }

      if (!BLOCKED_OBJECT_KEYS.has(key)) {
        Object.defineProperty(result, key, {
          value: parsedValue,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    }

    return result;
  }

  private static detectBlockScalarHeader(text: string): boolean {
    const colon = this.findMappingColonIndex(text);
    if (colon >= 0) {
      return this.parseBlockScalarIndicator(text.slice(colon + 1).trimStart()) !== null;
    }
    const trimmed = text.trimStart();
    if (trimmed.startsWith('- ')) {
      return this.parseBlockScalarIndicator(trimmed.slice(2).trimStart()) !== null;
    }
    return false;
  }

  private static parseBlockScalarIndicator(
    text: string
  ): { folded: boolean; chomp: 'clip' | 'strip' | 'keep'; explicitIndent: number | null } | null {
    const match = text.match(/^([|>])(?:([-+])([1-9])?|([1-9])([-+])?)?$/);
    if (!match) { return null; }
    const folded = match[1] === '>';
    const chompChar = match[2] || match[5] || '';
    const indentChar = match[3] || match[4] || '';
    return {
      folded,
      chomp: chompChar === '-' ? 'strip' : chompChar === '+' ? 'keep' : 'clip',
      explicitIndent: indentChar ? Number(indentChar) : null,
    };
  }

  private static consumeBlockScalar(
    cursor: { index: number; lines: ParsedLine[] },
    parentIndent: number,
    header: { folded: boolean; chomp: 'clip' | 'strip' | 'keep'; explicitIndent: number | null }
  ): string {
    const captured: string[] = [];
    let contentIndent: number | null = header.explicitIndent !== null ? parentIndent + header.explicitIndent : null;

    while (cursor.index < cursor.lines.length) {
      const line = cursor.lines[cursor.index];
      const isBlank = !line.content.trim();
      if (!isBlank && line.indent <= parentIndent) {
        break;
      }
      if (isBlank && contentIndent === null) {
        captured.push('');
        cursor.index++;
        continue;
      }
      if (contentIndent === null) {
        contentIndent = line.indent;
      }
      if (isBlank) {
        captured.push(line.content.length > contentIndent ? line.content.slice(contentIndent) : '');
      } else {
        captured.push(line.content.slice(contentIndent));
      }
      cursor.index++;
    }

    while (captured.length > 0 && captured[captured.length - 1] === '' && header.chomp !== 'keep') {
      captured.pop();
    }

    const joined = header.folded ? this.foldBlockLines(captured) : captured.join('\n');
    if (header.chomp === 'strip') {
      return joined;
    }
    return joined ? `${joined}\n` : (header.chomp === 'keep' ? '\n' : '');
  }

  private static foldBlockLines(lines: string[]): string {
    if (lines.length === 0) { return ''; }
    let out = '';
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (i === 0) {
        out += line;
        continue;
      }
      const prev = lines[i - 1];
      if (!line || !prev || /^\s/.test(line) || /^\s/.test(prev)) {
        out += '\n' + line;
      } else {
        out += ' ' + line;
      }
    }
    return out;
  }

  private static collectFlowExpression(
    cursor: { index: number; lines: ParsedLine[] },
    _expectedIndent: number
  ): string {
    const first = cursor.lines[cursor.index].content.trimStart();
    return this.collectFlowExpressionFromPrefix(cursor, first, 0);
  }

  private static collectFlowExpressionFromPrefix(
    cursor: { index: number; lines: ParsedLine[] },
    firstText: string,
    minIndent: number
  ): string {
    const chunks: string[] = [firstText];
    const startLine = cursor.lines[cursor.index].lineNumber;
    cursor.index++;

    while (!this.isBalancedFlowExpression(chunks.join(' '))) {
      if (cursor.index >= cursor.lines.length || cursor.lines[cursor.index].indent < minIndent) {
        throw new Error(`Unterminated YAML flow collection starting at line ${startLine}.`);
      }
      chunks.push(cursor.lines[cursor.index].content.trim());
      cursor.index++;
    }
    return chunks.join(' ');
  }

  private static isBalancedFlowExpression(text: string): boolean {
    let braceDepth = 0;
    let bracketDepth = 0;
    let quote: '"' | "'" | null = null;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quote === "'") {
        if (ch === "'" && text[i + 1] === "'") { i++; continue; }
        if (ch === "'") { quote = null; }
        continue;
      }
      if (quote === '"') {
        if (ch === '\\') { i++; continue; }
        if (ch === '"') { quote = null; }
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; continue; }
      if (ch === '{') { braceDepth++; }
      else if (ch === '}') { braceDepth--; }
      else if (ch === '[') { bracketDepth++; }
      else if (ch === ']') { bracketDepth--; }
      if (braceDepth < 0 || bracketDepth < 0) {
        return true;
      }
    }
    return quote === null && braceDepth === 0 && bracketDepth === 0;
  }

  private static parseFlowValue(
    text: string,
    lineNumber: number,
    depth: number,
    state: { nodes: number; maxDepth: number; maxNodes: number }
  ): unknown {
    let pos = 0;
    const src = text.trim();

    const skipWs = (): void => {
      while (pos < src.length && /\s/.test(src[pos])) { pos++; }
    };

    const readValue = (curDepth: number): unknown => {
      if (curDepth > state.maxDepth) {
        throw new Error(`YAML nesting exceeds the maximum depth of ${state.maxDepth}.`);
      }
      this.bumpNodeCount(state);
      skipWs();
      if (pos >= src.length) {
        throw new Error(`Unexpected end of YAML flow expression at line ${lineNumber}.`);
      }
      if (src[pos] === '[') { return readArray(curDepth); }
      if (src[pos] === '{') { return readObject(curDepth); }
      if (src[pos] === '"' || src[pos] === "'") {
        return this.parseQuotedAt(src, pos, lineNumber, (endPos) => { pos = endPos; });
      }
      const start = pos;
      while (pos < src.length && src[pos] !== ',' && src[pos] !== ']' && src[pos] !== '}') {
        pos++;
      }
      const token = src.slice(start, pos).trim();
      this.assertSafeScalarToken(token, lineNumber);
      return this.parseScalar(token, lineNumber);
    };

    const readArray = (curDepth: number): unknown[] => {
      pos++; // [
      const arr: unknown[] = [];
      skipWs();
      if (src[pos] === ']') { pos++; return arr; }
      while (pos < src.length) {
        arr.push(readValue(curDepth + 1));
        skipWs();
        if (src[pos] === ',') {
          pos++;
          skipWs();
          if (src[pos] === ']') { pos++; return arr; }
          continue;
        }
        if (src[pos] === ']') { pos++; return arr; }
        throw new Error(`Invalid YAML flow array syntax at line ${lineNumber}.`);
      }
      throw new Error(`Unterminated YAML flow array at line ${lineNumber}.`);
    };

    const readObject = (curDepth: number): Record<string, unknown> => {
      pos++; // {
      const obj: Record<string, unknown> = {};
      const keys = new Set<string>();
      skipWs();
      if (src[pos] === '}') { pos++; return obj; }
      while (pos < src.length) {
        skipWs();
        let key: string;
        if (src[pos] === '"' || src[pos] === "'") {
          key = this.parseQuotedAt(src, pos, lineNumber, (endPos) => { pos = endPos; });
        } else {
          const start = pos;
          while (pos < src.length && src[pos] !== ':' && src[pos] !== ',' && src[pos] !== '}') {
            pos++;
          }
          key = this.parseMappingKey(src.slice(start, pos).trim(), lineNumber);
        }
        if (keys.has(key)) {
          throw new Error(`Duplicate YAML mapping key "${key}" at line ${lineNumber}.`);
        }
        keys.add(key);
        skipWs();
        if (src[pos] !== ':') {
          throw new Error(`Expected ":" in YAML flow mapping at line ${lineNumber}.`);
        }
        pos++;
        const value = readValue(curDepth + 1);
        if (key === '<<') {
          throw new Error(`YAML merge keys ("<<") at line ${lineNumber} are not supported.`);
        }
        if (!BLOCKED_OBJECT_KEYS.has(key)) {
          Object.defineProperty(obj, key, {
            value,
            enumerable: true,
            writable: true,
            configurable: true,
          });
        }
        skipWs();
        if (src[pos] === ',') {
          pos++;
          skipWs();
          if (src[pos] === '}') { pos++; return obj; }
          continue;
        }
        if (src[pos] === '}') { pos++; return obj; }
        throw new Error(`Invalid YAML flow mapping syntax at line ${lineNumber}.`);
      }
      throw new Error(`Unterminated YAML flow mapping at line ${lineNumber}.`);
    };

    const value = readValue(depth);
    skipWs();
    if (pos < src.length) {
      throw new Error(`Trailing YAML flow content at line ${lineNumber}.`);
    }
    return value;
  }

  private static parseQuotedAt(
    src: string,
    startPos: number,
    lineNumber: number,
    onEnd: (endPos: number) => void
  ): string {
    const quote = src[startPos];
    let i = startPos + 1;
    let out = '';
    if (quote === "'") {
      while (i < src.length) {
        if (src[i] === "'") {
          if (src[i + 1] === "'") {
            out += "'";
            i += 2;
            continue;
          }
          onEnd(i + 1);
          return out;
        }
        out += src[i++];
      }
      throw new Error(`Unterminated single-quoted YAML string at line ${lineNumber}.`);
    }

    while (i < src.length) {
      const ch = src[i];
      if (ch === '"') {
        onEnd(i + 1);
        return out;
      }
      if (ch === '\\') {
        i++;
        if (i >= src.length) {
          throw new Error(`Unterminated escape sequence in YAML string at line ${lineNumber}.`);
        }
        const esc = src[i++];
        switch (esc) {
          case 'n': out += '\n'; break;
          case 'r': out += '\r'; break;
          case 't': out += '\t'; break;
          case 'b': out += '\b'; break;
          case 'f': out += '\f'; break;
          case '\\': out += '\\'; break;
          case '"': out += '"'; break;
          case '/': out += '/'; break;
          case '0': out += '\0'; break;
          case 'x': {
            const hex = src.slice(i, i + 2);
            if (!/^[0-9a-fA-F]{2}$/.test(hex)) {
              throw new Error(`Invalid \\x escape in YAML string at line ${lineNumber}.`);
            }
            out += String.fromCharCode(parseInt(hex, 16));
            i += 2;
            break;
          }
          case 'u': {
            const hex = src.slice(i, i + 4);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
              throw new Error(`Invalid \\u escape in YAML string at line ${lineNumber}.`);
            }
            out += String.fromCharCode(parseInt(hex, 16));
            i += 4;
            break;
          }
          default:
            out += esc;
            break;
        }
        continue;
      }
      out += ch;
      i++;
    }
    throw new Error(`Unterminated double-quoted YAML string at line ${lineNumber}.`);
  }

  private static countLeadingSpaces(line: string, lineNumber: number): number {
    let count = 0;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === ' ') {
        count++;
        continue;
      }
      if (ch === '\t') {
        throw new Error(`Tabs are not allowed for indentation in YAML (line ${lineNumber}).`);
      }
      break;
    }
    return count;
  }

  private static stripInlineComment(text: string, _lineNumber: number): string {
    let quote: '"' | "'" | null = null;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quote === "'") {
        if (ch === "'" && text[i + 1] === "'") { i++; continue; }
        if (ch === "'") { quote = null; }
        continue;
      }
      if (quote === '"') {
        if (ch === '\\') { i++; continue; }
        if (ch === '"') { quote = null; }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === '#' && (i === 0 || /\s/.test(text[i - 1]))) {
        return text.slice(0, i);
      }
    }
    return text;
  }

  private static findMappingColonIndex(text: string): number {
    let quote: '"' | "'" | null = null;
    let flowDepth = 0;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quote === "'") {
        if (ch === "'" && text[i + 1] === "'") { i++; continue; }
        if (ch === "'") { quote = null; }
        continue;
      }
      if (quote === '"') {
        if (ch === '\\') { i++; continue; }
        if (ch === '"') { quote = null; }
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; continue; }
      if (ch === '{' || ch === '[') { flowDepth++; continue; }
      if ((ch === '}' || ch === ']') && flowDepth > 0) { flowDepth--; continue; }
      if (ch === ':' && flowDepth === 0) {
        const next = text[i + 1];
        if (next === undefined || next === ' ' || next === '\t') {
          return i;
        }
      }
    }
    return -1;
  }

  private static parseMappingKey(rawKey: string, lineNumber: number): string {
    this.assertSafeScalarToken(rawKey, lineNumber);
    if (!rawKey) {
      return '';
    }
    if ((rawKey.startsWith('"') && rawKey.endsWith('"')) || (rawKey.startsWith("'") && rawKey.endsWith("'"))) {
      return this.parseQuotedString(rawKey, lineNumber);
    }
    return rawKey;
  }

  private static parseScalar(raw: string, lineNumber: number): unknown {
    const trimmed = raw.trim();
    if (!trimmed) { return ''; }
    this.assertSafeScalarToken(trimmed, lineNumber);

    if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
      return this.parseQuotedString(trimmed, lineNumber);
    }

    if (trimmed === 'null' || trimmed === 'Null' || trimmed === 'NULL' || trimmed === '~') {
      return null;
    }
    if (trimmed === 'true' || trimmed === 'True' || trimmed === 'TRUE') {
      return true;
    }
    if (trimmed === 'false' || trimmed === 'False' || trimmed === 'FALSE') {
      return false;
    }
    if (/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
    return trimmed;
  }

  private static parseQuotedString(trimmed: string, lineNumber: number): string {
    let endPos = -1;
    const decoded = this.parseQuotedAt(trimmed, 0, lineNumber, (end) => { endPos = end; });
    if (endPos !== trimmed.length) {
      throw new Error(`Invalid trailing characters after quoted YAML string at line ${lineNumber}.`);
    }
    return decoded;
  }

  private static assertSafeScalarToken(token: string, lineNumber: number): void {
    const trimmed = token.trim();
    if (!trimmed || trimmed.startsWith('"') || trimmed.startsWith("'")) {
      return;
    }
    if (/^&[A-Za-z0-9_-]+(?:\s|$|[:,\]\}])/.test(trimmed) || /^\*[A-Za-z0-9_-]+(?:\s|$|[:,\]\}])/.test(trimmed)) {
      throw new Error(`YAML anchors and aliases at line ${lineNumber} are not supported for safety.`);
    }
    if (/^!(?:!|[A-Za-z<])/.test(trimmed)) {
      throw new Error(`Custom YAML tags at line ${lineNumber} are not supported.`);
    }
  }

  private static bumpNodeCount(state: { nodes: number; maxNodes: number }): void {
    state.nodes++;
    if (state.nodes > state.maxNodes) {
      throw new Error(`YAML document exceeds the maximum node count (${state.maxNodes}).`);
    }
  }
}
