// JSON 숫자의 원문 표기를 보존하는 파싱·직렬화. 64비트 ID처럼 double로 표현할 수 없는 값이
// 표시·복사·비교에서 다른 숫자로 바뀌지 않게 한다. 응답 표시 전용이며 스크립트 실행 값은 바꾸지 않는다.

// 응답이 표식과 같은 문자열을 담아도 숫자로 바뀌지 않도록 실행마다 예측할 수 없는 값을 섞는다.
const NUMBER_MARKER = `\uE000tessra-number-${Math.random().toString(36).slice(2)}:`;
const STRING_OR_NUMBER = /"[^"\\]*(?:\\[\s\S][^"\\]*)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
const MARKED_NUMBER = new RegExp(`"${NUMBER_MARKER}(-?[0-9.eE+-]+)"`, 'g');

/** double로 바꾸면 표기가 달라지는 JSON 숫자의 원문. */
export class JsonNumber {
  constructor(readonly raw: string) {}

  toJSON(): string {
    return NUMBER_MARKER + this.raw;
  }

  toString(): string {
    return this.raw;
  }
}

export interface LosslessJsonOptions {
  /** true면 `1.0`과 `1`처럼 값이 같은 숫자는 일반 number로 통일하고, 값이 달라지는 숫자만 원문으로 남긴다. */
  onlyInexact?: boolean;
}

export function parseJsonLossless(text: string, options: LosslessJsonOptions = {}): unknown {
  // 문법 오류는 원문에서 먼저 판정한다. 아래 치환은 올바른 JSON에만 적용한다.
  const parsed: unknown = JSON.parse(text);
  let changed = false;
  const marked = text.replace(STRING_OR_NUMBER, (token) => {
    if (token.charCodeAt(0) === 0x22) { return token; }
    const rendered = String(Number(token));
    if (rendered === token || (options.onlyInexact && canonicalDecimal(rendered) === canonicalDecimal(token))) {
      return token;
    }
    changed = true;
    return `"${NUMBER_MARKER}${token}"`;
  });
  if (!changed) { return parsed; }
  return JSON.parse(marked, (_key, value: unknown) =>
    typeof value === 'string' && value.startsWith(NUMBER_MARKER)
      ? new JsonNumber(value.slice(NUMBER_MARKER.length))
      : value
  );
}

export function stringifyJsonLossless(value: unknown, indent?: string | number): string {
  return JSON.stringify(value, null, indent).replace(MARKED_NUMBER, '$1');
}

function canonicalDecimal(value: string): string {
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(value);
  if (!match) { return value; }
  const fraction = match[3] ?? '';
  let digits = (match[2] + fraction).replace(/^0+/, '');
  let exponent = Number(match[4] ?? 0) - fraction.length;
  let end = digits.length;
  while (end > 0 && digits.charCodeAt(end - 1) === 0x30) { end--; }
  exponent += digits.length - end;
  digits = digits.slice(0, end);
  return digits ? `${match[1]}${digits}e${exponent}` : '0';
}
