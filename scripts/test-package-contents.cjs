// 실행: npm exec --package=@vscode/vsce -- node scripts/test-package-contents.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'tessra-vsix-'));
try {
  for (const file of ['package.json', '.vscodeignore', 'README.md', 'LICENSE']) {
    fs.copyFileSync(path.join(root, file), path.join(fixture, file));
  }
  const included = ['dist/extension.js', 'dist/requestPanelClient.js', 'images/icon.png', 'docs/secret-variables.md'];
  const excluded = ['.env', '.env.local', 'debug.log', '.codex/settings.json', 'dist/client.test.js', 'e2e/output.log'];
  for (const file of [...included, ...excluded]) {
    const target = path.join(fixture, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, 'synthetic package content');
  }
  // npm exec의 PATH에서 vsce를 찾는다. 인수와 명령은 고정값만 사용한다.
  const output = execSync('vsce ls --no-dependencies', { cwd: fixture, encoding: 'utf8' });
  const files = new Set(output.split(/\r?\n/).map(file => file.replaceAll('\\', '/').trim()));
  for (const file of included) { assert.ok(files.has(file), `Missing package file: ${file}`); }
  for (const file of excluded) { assert.ok(!files.has(file), `Unexpected package file: ${file}`); }
  console.log('Verified required bundles and documentation, and exclusion of synthetic local files.');
} finally {
  fs.rmSync(fixture, { recursive: true, force: true });
}
