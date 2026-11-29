import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { getRequestPanelClientScript } from '../../panels/requestPanel/requestPanelClientScript';
import { TessraClientRuntime } from '../../webview/requestPanelClientEntry';

const repoRoot = path.resolve(__dirname, '../../../..');

function extractBraceLevelFunctionNames(source: string): string[] {
  const names: string[] = [];
  let braceDepth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  let escaped = false;

  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];

    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (escaped) {
      escaped = false;
      continue;
    }
    if ((inSingle || inDouble || inTemplate) && ch === '\\') {
      escaped = true;
      continue;
    }
    if (!inDouble && !inTemplate && ch === "'") {
      inSingle = !inSingle;
      continue;
    }
    if (!inSingle && !inTemplate && ch === '"') {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble && ch === '`') {
      inTemplate = !inTemplate;
      continue;
    }
    if (inSingle || inDouble || inTemplate) {
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i++;
      continue;
    }
    if (ch === '{') {
      braceDepth++;
      continue;
    }
    if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
      continue;
    }

    if (braceDepth === 0 && source.startsWith('function ', i)) {
      const prev = i > 0 ? source[i - 1] : '\n';
      if (/[\s;{}]/.test(prev)) {
        const match = source.slice(i).match(/^function\s+([A-Za-z_$][\w$]*)\s*\(/);
        if (match) {
          names.push(match[1]);
        }
      }
    }
  }

  return names;
}

describe('Webview TypeScript modularization & composed script integrity', () => {
  it('ships all typed modules in src/webview/client and bundles dist/requestPanelClient.js', () => {
    const expectedFiles = [
      'src/webview/requestPanelClientEntry.ts',
      'src/webview/client/types.ts',
      'src/webview/client/serialization.ts',
      'src/webview/client/bodyState.ts',
      'src/webview/client/tabState.ts',
      'src/webview/client/requestLifecycle.ts',
      'src/webview/client/messages.ts',
      'src/webview/client/responseFormatting.ts',
      'src/webview/client/utils.ts',
    ];
    for (const rel of expectedFiles) {
      assert.ok(fs.existsSync(path.join(repoRoot, rel)), `Missing typed webview module: ${rel}`);
    }

    const htmlSource = fs.readFileSync(path.join(repoRoot, 'src/panels/requestPanel/requestPanelHtml.ts'), 'utf8');
    assert.match(htmlSource, /dist', 'requestPanelClient\.js'/);
    assert.ok(
      htmlSource.indexOf('clientRuntimeUri') < htmlSource.indexOf('<script nonce="${nonce}">'),
      'requestPanelClient.js bundle must load before the inline client script'
    );
  });

  it('parses the composed Webview client script without JS syntax errors or duplicate top-level functions', () => {
    const composed = getRequestPanelClientScript({
      localizedStrings: '{}',
      dateLocale: 'en-US',
      displayLanguage: 'en',
      requestPanelTheme: 'default',
      sessionId: 'syntax-check',
      profileName: 'default',
    });

    assert.doesNotThrow(() => {
      new vm.Script(composed, { filename: 'requestPanelClientComposed.js' });
    });

    const topLevelFns = extractBraceLevelFunctionNames(composed);
    assert.ok(topLevelFns.length > 40, 'expected composed script to declare top-level adapter functions');

    const counts = new Map<string, number>();
    for (const fn of topLevelFns) {
      counts.set(fn, (counts.get(fn) || 0) + 1);
    }
    const duplicates = [...counts.entries()].filter(([, count]) => count > 1);
    assert.deepStrictEqual(
      duplicates,
      [],
      `Duplicate top-level function declarations detected in composed Webview script: ${JSON.stringify(duplicates)}`
    );
  });

  it('exercises typed Webview runtime helpers directly', () => {
    assert.strictEqual(TessraClientRuntime.formatSize(1536), '1.5 KB');
    assert.strictEqual(TessraClientRuntime.isBinaryContentType('application/pdf'), true);
    assert.strictEqual(TessraClientRuntime.isBinaryContentType('application/json'), false);
    assert.strictEqual(TessraClientRuntime.detectLang('text/plain', '{"ok":true}'), 'json');
    assert.strictEqual(TessraClientRuntime.formatXml('<a><b>1</b></a>', 'inline', '  '), '<a><b>1</b></a>');
    assert.strictEqual(TessraClientRuntime.formatXml('<a><b>1</b></a>', 'pretty', '  '), '<a>\n  <b>\n    1\n  </b>\n</a>');
    assert.strictEqual(
      TessraClientRuntime.composeUrlWithParams('https://example.com/{{id}}?old=1', [
        { key: 'q', value: '{{term}}', enabled: true },
      ]),
      'https://example.com/{{id}}?q={{term}}'
    );
    assert.strictEqual(TessraClientRuntime.isSensitiveKeyName('X-API-Key'), true);
    assert.strictEqual(TessraClientRuntime.isSensitiveKeyName('Accept'), false);
  });
});
