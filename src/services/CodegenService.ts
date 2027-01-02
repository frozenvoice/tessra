import * as path from 'path';
import { AuthConfig, CodegenTarget, FormDataField, KeyValue, RequestBodyType } from '../models/types';
import { buildUrl, coalesceQueryParams } from '../panels/requestPanel/requestUtils';
import { AuthService } from './AuthService';

export interface CodegenRequest {
  method: string;
  url: string;
  headers: KeyValue[];
  params: KeyValue[];
  body: string;
  bodyType: RequestBodyType;
  formData: FormDataField[];
  binaryFilePath: string;
  auth: AuthConfig;
}

// cURL 외 코드 생성기
export class CodegenService {
  // java.net.http.HttpClient가 직접 관리하며 setHeader()로 지정하면 예외가 나는 헤더다.
  private static readonly JAVA_HTTP_CLIENT_RESTRICTED_HEADERS = new Set([
    'connection', 'content-length', 'expect', 'host', 'upgrade',
  ]);

  static generate(target: CodegenTarget, request: CodegenRequest): string {
    switch (target) {
      case 'fetch':
        return this.generateFetch(request);
      case 'axios':
        return this.generateAxios(request);
      case 'java':
        return this.generateJava(request);
      case 'python':
        return this.generatePython(request);
      case 'go':
        return this.generateGo(request);
      case 'powershell':
        return this.generatePowerShell(request);
      case 'curl':
      default:
        throw new Error('Unsupported code generation target.');
    }
  }

  private static generateFetch(request: CodegenRequest): string {
    const prepared = this.prepareRequest(request);
    const lines: string[] = [];
    const hasFormData = prepared.bodyType === 'formdata';
    const hasBinary = prepared.bodyType === 'binary';

    if (hasBinary) {
      lines.push(`const fs = require('fs');`);
      lines.push(``);
    }

    if (hasFormData) {
      lines.push(`const fs = require('fs');`);
      lines.push(`const path = require('path');`);
      lines.push(``);
      lines.push(`const form = new FormData();`);
      for (const field of prepared.formData) {
        this.validateMultipartHeaderToken('field name', field.key);
        if (field.type === 'file') {
          this.validateMultipartHeaderToken('filename', path.basename(field.value));
          lines.push(
            `form.append(${JSON.stringify(field.key)}, new Blob([fs.readFileSync(${JSON.stringify(field.value)})]), path.basename(${JSON.stringify(field.value)}));`
          );
        } else {
          lines.push(`form.append(${JSON.stringify(field.key)}, ${JSON.stringify(field.value)});`);
        }
      }
      lines.push(``);
    }

    lines.push(`fetch(${JSON.stringify(prepared.url)}, {`);
    lines.push(`  method: ${JSON.stringify(prepared.method)},`);
    if (prepared.headers.length > 0) {
      // FormData가 boundary와 Content-Length를 직접 계산하도록 해당 헤더만 생략한다.
      // 인증 및 사용자 지정 헤더까지 제거하면 생성 코드가 원본 요청과 달라진다.
      const headers = hasFormData
        ? this.stripAutoMultipartHeaders(prepared.headers)
        : prepared.headers;
      if (headers.length > 0) {
        lines.push(`  headers: ${JSON.stringify(this.toHeaderObject(headers), null, 2).replace(/\n/g, '\n  ')},`);
      }
    }
    if (prepared.bodyType !== 'none') {
      if (hasFormData) {
        lines.push(`  body: form,`);
      } else if (hasBinary) {
        lines.push(`  body: fs.readFileSync(${JSON.stringify(prepared.binaryFilePath)}),`);
      } else {
        lines.push(`  body: ${JSON.stringify(prepared.body)},`);
      }
    }
    lines.push(`})`);
    lines.push(`  .then(async (response) => ({`);
    lines.push(`    status: response.status,`);
    lines.push(`    headers: Object.fromEntries(response.headers.entries()),`);
    lines.push(`    body: await response.text(),`);
    lines.push(`  }))`);
    lines.push(`  .then(console.log)`);
    lines.push(`  .catch(console.error);`);
    return lines.join('\n');
  }

  private static generateAxios(request: CodegenRequest): string {
    const prepared = this.prepareRequest(request);
    const lines: string[] = [`const axios = require('axios');`];
    const hasFormData = prepared.bodyType === 'formdata';
    const hasBinary = prepared.bodyType === 'binary';

    if (hasFormData) {
      lines.push(`const FormData = require('form-data');`);
      lines.push(`const fs = require('fs');`);
      lines.push(``);
      lines.push(`const form = new FormData();`);
      for (const field of prepared.formData) {
        this.validateMultipartHeaderToken('field name', field.key);
        if (field.type === 'file') {
          this.validateMultipartHeaderToken('filename', path.basename(field.value));
          lines.push(`form.append(${JSON.stringify(field.key)}, fs.createReadStream(${JSON.stringify(field.value)}));`);
        } else {
          lines.push(`form.append(${JSON.stringify(field.key)}, ${JSON.stringify(field.value)});`);
        }
      }
    } else if (hasBinary) {
      lines.push(`const fs = require('fs');`);
    }

    lines.push(``);
    lines.push(`axios({`);
    lines.push(`  method: ${JSON.stringify(prepared.method.toLowerCase())},`);
    lines.push(`  url: ${JSON.stringify(prepared.url)},`);
    if (hasFormData) {
      // form.getHeaders()의 boundary가 덮어써지지 않도록 Content-Type/Content-Length를 제외한다.
      const extraHeaders = this.stripAutoMultipartHeaders(prepared.headers);
      lines.push(`  headers: {`);
      lines.push(`    ...form.getHeaders(),`);
      for (const [key, value] of Object.entries(this.toHeaderObject(extraHeaders))) {
        lines.push(`    ${JSON.stringify(key)}: ${JSON.stringify(value)},`);
      }
      lines.push(`  },`);
      lines.push(`  data: form,`);
    } else {
      if (prepared.headers.length > 0) {
        lines.push(`  headers: ${JSON.stringify(this.toHeaderObject(prepared.headers), null, 2).replace(/\n/g, '\n  ')},`);
      }
      if (prepared.bodyType !== 'none') {
        if (hasBinary) {
          lines.push(`  data: fs.readFileSync(${JSON.stringify(prepared.binaryFilePath)}),`);
        } else {
          lines.push(`  data: ${JSON.stringify(prepared.body)},`);
        }
      }
    }
    lines.push(`})`);
    lines.push(`  .then((response) => console.log(response.status, response.data))`);
    lines.push(`  .catch((error) => console.error(error.response?.status, error.response?.data ?? error.message));`);
    return lines.join('\n');
  }

  private static generateJava(request: CodegenRequest): string {
    const prepared = this.prepareRequest(request);
    const filteredHeaders = prepared.bodyType === 'formdata'
      ? this.stripAutoMultipartHeaders(prepared.headers)
      : prepared.headers;
    // HttpURLConnection은 PATCH를 거부하고, 본문이 있는 GET을 POST로 바꿔 보낸다.
    const method = prepared.method.toUpperCase();
    if (method === 'PATCH' || (method === 'GET' && prepared.bodyType !== 'none')) {
      return this.generateJavaHttpClient(prepared, filteredHeaders);
    }
    const headerLines = filteredHeaders
      .map((header) => `        connection.setRequestProperty(${JSON.stringify(header.key)}, ${JSON.stringify(header.value)});`)
      .join('\n');
    const bodyWrite = this.generateJavaBodyWriter(prepared);

    return [
      `import java.io.BufferedReader;`,
      `import java.io.InputStream;`,
      `import java.io.InputStreamReader;`,
      `import java.io.OutputStream;`,
      `import java.net.HttpURLConnection;`,
      `import java.net.URL;`,
      prepared.bodyType === 'binary' || prepared.bodyType === 'formdata' ? `import java.nio.file.Files;` : ``,
      prepared.bodyType === 'binary' || prepared.bodyType === 'formdata' ? `import java.nio.file.Paths;` : ``,
      `import java.nio.charset.StandardCharsets;`,
      ``,
      `public class TessraClientExample {`,
      `    public static void main(String[] args) throws Exception {`,
      `        URL url = new URL(${JSON.stringify(prepared.url)});`,
      `        HttpURLConnection connection = (HttpURLConnection) url.openConnection();`,
      `        connection.setRequestMethod(${JSON.stringify(prepared.method)});`,
      headerLines,
      prepared.bodyType !== 'none' ? `        connection.setDoOutput(true);` : ``,
      bodyWrite,
      `        int status = connection.getResponseCode();`,
      `        InputStream stream = status >= 400 ? connection.getErrorStream() : connection.getInputStream();`,
      `        BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8));`,
      `        StringBuilder body = new StringBuilder();`,
      `        String line;`,
      `        while ((line = reader.readLine()) != null) {`,
      `            body.append(line).append("\\n");`,
      `        }`,
      `        reader.close();`,
      `        System.out.println(status);`,
      `        System.out.println(body.toString());`,
      `    }`,
      `}`,
    ]
      .filter(Boolean)
      .join('\n');
  }

  /** 표준 라이브러리만으로 PATCH와 본문이 있는 GET을 보낼 수 있는 Java 11+ HttpClient 코드를 만든다. */
  private static generateJavaHttpClient(
    prepared: ReturnType<typeof CodegenService.prepareRequest>,
    headers: KeyValue[]
  ): string {
    const isRestricted = (header: KeyValue) => this.JAVA_HTTP_CLIENT_RESTRICTED_HEADERS.has(header.key.toLowerCase());
    const skipped = headers.filter(isRestricted).map((header) => header.key);
    const isFormData = prepared.bodyType === 'formdata';
    const readsFiles = prepared.bodyType === 'binary' || (isFormData && prepared.formData.some((field) => field.type === 'file'));

    const setup: string[] = [];
    let publisher = 'HttpRequest.BodyPublishers.noBody()';
    if (isFormData) {
      setup.push(
        `        String boundary = "----TessraClientBoundary";`,
        `        ByteArrayOutputStream os = new ByteArrayOutputStream();`,
        ...this.generateJavaMultipartLines(prepared.formData, '        ')
      );
      publisher = 'HttpRequest.BodyPublishers.ofByteArray(os.toByteArray())';
    } else if (prepared.bodyType === 'binary') {
      publisher = `HttpRequest.BodyPublishers.ofFile(Paths.get(${JSON.stringify(prepared.binaryFilePath)}))`;
    } else if (prepared.bodyType !== 'none') {
      publisher = `HttpRequest.BodyPublishers.ofString(${JSON.stringify(prepared.body)}, StandardCharsets.UTF_8)`;
    }

    return [
      ...(isFormData ? [`import java.io.ByteArrayOutputStream;`] : []),
      `import java.net.URI;`,
      `import java.net.http.HttpClient;`,
      `import java.net.http.HttpRequest;`,
      `import java.net.http.HttpResponse;`,
      `import java.nio.charset.StandardCharsets;`,
      ...(isFormData && readsFiles ? [`import java.nio.file.Files;`] : []),
      ...(readsFiles ? [`import java.nio.file.Paths;`] : []),
      ``,
      `// Requires Java 11+: HttpURLConnection cannot send ${prepared.method.toUpperCase() === 'PATCH' ? 'PATCH' : 'GET with a body'}.`,
      `public class TessraClientExample {`,
      `    public static void main(String[] args) throws Exception {`,
      ...setup,
      `        HttpClient client = HttpClient.newBuilder()`,
      `            .version(HttpClient.Version.HTTP_1_1)`,
      `            .followRedirects(HttpClient.Redirect.NORMAL)`,
      `            .build();`,
      ...(skipped.length > 0 ? [`        // Managed by HttpClient, not set here: ${skipped.join(', ')}`] : []),
      `        HttpRequest request = HttpRequest.newBuilder(URI.create(${JSON.stringify(this.toJavaUri(prepared.url))}))`,
      `            .method(${JSON.stringify(prepared.method)}, ${publisher})`,
      ...headers
        .filter((header) => !isRestricted(header))
        .map((header) => `            .setHeader(${JSON.stringify(header.key)}, ${JSON.stringify(header.value)})`),
      ...(isFormData ? [`            .setHeader("Content-Type", "multipart/form-data; boundary=" + boundary)`] : []),
      `            .build();`,
      `        HttpResponse<String> response = client.send(request, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));`,
      `        System.out.println(response.statusCode());`,
      `        System.out.println(response.body());`,
      `    }`,
      `}`,
    ].join('\n');
  }

  /** URI.create()가 거부하는 문자만 퍼센트 인코딩한다. 올바른 %XX와 authority는 유지한다. */
  private static toJavaUri(url: string): string {
    const [withoutFragment] = url.split('#');
    const match = /^([a-z][a-z0-9+.-]*:\/\/[^/?]*)([\s\S]*)$/i.exec(withoutFragment);
    if (!match) { return withoutFragment; }
    const rest = match[2]
      .replace(/%(?![0-9A-Fa-f]{2})/g, '%25')
      .replace(/[^A-Za-z0-9\-._~:/?@!$&'()*+,;=%]/gu, (char) => /[\uD800-\uDFFF]/.test(char) && char.length === 1
        ? '%EF%BF%BD'
        : encodeURIComponent(char));
    return match[1] + rest;
  }

  /** multipart 본문을 `os`에 쓰는 문장을 만든다. 파일 이름 변수는 필드마다 다른 이름을 쓴다. Path.of()는 Java 11부터 있어 쓰지 않는다. */
  private static generateJavaMultipartLines(formData: FormDataField[], indent: string): string[] {
    const lines: string[] = [];
    formData.forEach((field, index) => {
      this.validateMultipartHeaderToken('field name', field.key);
      const escapedKey = this.escapeMultipartQuotedParam(field.key);
      if (field.type === 'file') {
        this.validateMultipartHeaderToken('filename', path.basename(field.value));
        const fileName = `fileName${index}`;
        lines.push(
          `${indent}String ${fileName} = Paths.get(${JSON.stringify(field.value)}).getFileName().toString().replace("\\\\", "\\\\\\\\").replace("\\"", "\\\\\\"");`,
          `${indent}os.write(("--" + boundary + "\\r\\nContent-Disposition: form-data; name=\\"" + ${JSON.stringify(escapedKey)} + "\\"; filename=\\"" + ${fileName} + "\\"\\r\\n\\r\\n").getBytes(StandardCharsets.UTF_8));`,
          `${indent}os.write(Files.readAllBytes(Paths.get(${JSON.stringify(field.value)})));`,
          `${indent}os.write("\\r\\n".getBytes(StandardCharsets.UTF_8));`
        );
      } else {
        lines.push(
          `${indent}os.write(("--" + boundary + "\\r\\nContent-Disposition: form-data; name=\\"" + ${JSON.stringify(escapedKey)} + "\\"\\r\\n\\r\\n" + ${JSON.stringify(field.value)} + "\\r\\n").getBytes(StandardCharsets.UTF_8));`
        );
      }
    });
    lines.push(`${indent}os.write(("--" + boundary + "--\\r\\n").getBytes(StandardCharsets.UTF_8));`);
    return lines;
  }

  private static generateJavaBodyWriter(request: ReturnType<typeof CodegenService.prepareRequest>): string {
    if (request.bodyType === 'none') {
      return '';
    }

    if (request.bodyType === 'binary') {
      return [
        `        byte[] bodyBytes = Files.readAllBytes(Paths.get(${JSON.stringify(request.binaryFilePath)}));`,
        `        try (OutputStream os = connection.getOutputStream()) {`,
        `            os.write(bodyBytes);`,
        `        }`,
      ].join('\n');
    }

    if (request.bodyType === 'formdata') {
      return [
        `        String boundary = "----TessraClientBoundary";`,
        `        connection.setRequestProperty("Content-Type", "multipart/form-data; boundary=" + boundary);`,
        `        try (OutputStream os = connection.getOutputStream()) {`,
        ...this.generateJavaMultipartLines(request.formData, '            '),
        `        }`,
      ].join('\n');
    }

    return [
      `        byte[] bodyBytes = ${JSON.stringify(request.body)}.getBytes(StandardCharsets.UTF_8);`,
      `        try (OutputStream os = connection.getOutputStream()) {`,
      `            os.write(bodyBytes);`,
      `        }`,
    ].join('\n');
  }

  private static prepareRequest(request: CodegenRequest) {
    const headers = request.headers.filter((header) => header.enabled !== false && header.key).map((header) => ({ ...header }));
    const params = request.params
      .filter((param) => param.enabled !== false && param.key)
      .map((param) => ({ ...param }));
    const formData = request.formData.filter((field) => field.enabled !== false && field.key).map((field) => ({ ...field }));
    AuthService.applyAuth(request.auth, headers, params, []);

    return {
      method: request.method,
      url: buildUrl(request.url, coalesceQueryParams(request.url, params)),
      headers,
      body: request.body ?? '',
      bodyType: request.bodyType,
      formData,
      binaryFilePath: request.binaryFilePath ?? '',
    };
  }

  private static stripAutoMultipartHeaders(headers: KeyValue[]): KeyValue[] {
    return headers.filter((header) => {
      const lower = header.key.toLowerCase();
      return lower !== 'content-type' && lower !== 'content-length';
    });
  }

  private static validateMultipartHeaderToken(label: string, value: string): void {
    if (/[\x00-\x1F\x7F]/.test(value)) {
      throw new Error(`Invalid form-data ${label}: control characters including CR/LF are not allowed.`);
    }
  }

  private static escapeMultipartQuotedParam(value: string): string {
    return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  }

  private static generatePython(request: CodegenRequest): string {
    const prepared = this.prepareRequest(request);
    const hasFormData = prepared.bodyType === 'formdata';
    const hasBinary = prepared.bodyType === 'binary';
    const hasFiles = hasFormData && prepared.formData.some((field) => field.type === 'file');
    const headers = hasFormData ? this.stripAutoMultipartHeaders(prepared.headers) : prepared.headers;

    const lines: string[] = [];
    if (hasFiles) {
      lines.push('from contextlib import ExitStack');
      lines.push('import os');
    }
    lines.push('import requests');
    lines.push('');
    lines.push(`url = ${this.pyString(prepared.url)}`);
    lines.push(`method = ${this.pyString(prepared.method)}`);

    if (headers.length > 0) {
      lines.push('headers = {');
      for (const [k, v] of Object.entries(this.toHeaderObject(headers))) {
        lines.push(`    ${this.pyString(k)}: ${this.pyString(v)},`);
      }
      lines.push('}');
    }

    if (hasFormData) {
      lines.push('');
      if (hasFiles) {
        lines.push('with ExitStack() as stack:');
        lines.push('    files = [');
        for (const field of prepared.formData) {
          this.validateMultipartHeaderToken('field name', field.key);
          if (field.type === 'file') {
            this.validateMultipartHeaderToken('filename', path.basename(field.value));
            lines.push(
              `        (${this.pyString(field.key)}, (os.path.basename(${this.pyString(field.value)}), stack.enter_context(open(${this.pyString(field.value)}, "rb")), "application/octet-stream")),`
            );
          } else {
            lines.push(`        (${this.pyString(field.key)}, (None, ${this.pyString(field.value)})),`);
          }
        }
        lines.push('    ]');
        lines.push(
          `    response = requests.request(method, url${headers.length > 0 ? ', headers=headers' : ''}, files=files)`
        );
      } else {
        lines.push('files = [');
        for (const field of prepared.formData) {
          this.validateMultipartHeaderToken('field name', field.key);
          lines.push(`    (${this.pyString(field.key)}, (None, ${this.pyString(field.value)})),`);
        }
        lines.push(']');
        lines.push(
          `response = requests.request(method, url${headers.length > 0 ? ', headers=headers' : ''}, files=files)`
        );
      }
    } else if (hasBinary) {
      lines.push('');
      lines.push(`with open(${this.pyString(prepared.binaryFilePath)}, "rb") as body_file:`);
      lines.push('    payload = body_file.read()');
      lines.push(
        `response = requests.request(method, url${headers.length > 0 ? ', headers=headers' : ''}, data=payload)`
      );
    } else if (prepared.bodyType !== 'none') {
      lines.push('');
      lines.push(`payload = ${this.pyString(prepared.body)}.encode("utf-8")`);
      lines.push(
        `response = requests.request(method, url${headers.length > 0 ? ', headers=headers' : ''}, data=payload)`
      );
    } else {
      lines.push('');
      lines.push(`response = requests.request(method, url${headers.length > 0 ? ', headers=headers' : ''})`);
    }

    lines.push('print(response.status_code)');
    lines.push('print(response.text)');
    return lines.join('\n');
  }

  private static generateGo(request: CodegenRequest): string {
    const prepared = this.prepareRequest(request);
    const hasFormData = prepared.bodyType === 'formdata';
    const hasBinary = prepared.bodyType === 'binary';
    const hasTextBody = !hasFormData && !hasBinary && prepared.bodyType !== 'none';
    const hasFormFiles = hasFormData && prepared.formData.some((field) => field.type === 'file');
    const headers = hasFormData ? this.stripAutoMultipartHeaders(prepared.headers) : prepared.headers;

    const imports = new Set<string>(['fmt', 'io', 'net/http']);
    if (hasFormData) {
      imports.add('bytes');
      imports.add('mime/multipart');
      if (hasFormFiles) {
        imports.add('os');
        imports.add('path/filepath');
      }
    } else if (hasBinary) {
      imports.add('bytes');
      imports.add('os');
    } else if (hasTextBody) {
      imports.add('strings');
    }

    const lines: string[] = [
      'package main',
      '',
      'import (',
      ...Array.from(imports).sort().map((pkg) => `	"${pkg}"`),
      ')',
      '',
      'func main() {',
    ];

    let bodyExpr = 'nil';
    if (hasFormData) {
      lines.push('	var bodyBuf bytes.Buffer');
      lines.push('	writer := multipart.NewWriter(&bodyBuf)');
      for (const field of prepared.formData) {
        this.validateMultipartHeaderToken('field name', field.key);
        if (field.type === 'file') {
          this.validateMultipartHeaderToken('filename', path.basename(field.value));
          lines.push('	if err := func() error {');
          lines.push(`		f, err := os.Open(${JSON.stringify(field.value)})`);
          lines.push('		if err != nil {');
          lines.push('			return err');
          lines.push('		}');
          lines.push('		defer f.Close()');
          lines.push(`		part, err := writer.CreateFormFile(${JSON.stringify(field.key)}, filepath.Base(${JSON.stringify(field.value)}))`);
          lines.push('		if err != nil {');
          lines.push('			return err');
          lines.push('		}');
          lines.push('		_, err = io.Copy(part, f)');
          lines.push('		return err');
          lines.push('	}(); err != nil {');
          lines.push('		panic(err)');
          lines.push('	}');
        } else {
          lines.push(`	if err := writer.WriteField(${JSON.stringify(field.key)}, ${JSON.stringify(field.value)}); err != nil {`);
          lines.push('		panic(err)');
          lines.push('	}');
        }
      }
      lines.push('	if err := writer.Close(); err != nil {');
      lines.push('		panic(err)');
      lines.push('	}');
      bodyExpr = '&bodyBuf';
    } else if (hasBinary) {
      lines.push(`	bodyBytes, err := os.ReadFile(${JSON.stringify(prepared.binaryFilePath)})`);
      lines.push('	if err != nil {');
      lines.push('		panic(err)');
      lines.push('	}');
      bodyExpr = 'bytes.NewReader(bodyBytes)';
    } else if (hasTextBody) {
      lines.push(`	bodyReader := strings.NewReader(${JSON.stringify(prepared.body)})`);
      bodyExpr = 'bodyReader';
    }

    lines.push(`	req, err := http.NewRequest(${JSON.stringify(prepared.method)}, ${JSON.stringify(prepared.url)}, ${bodyExpr})`);
    lines.push('	if err != nil {');
    lines.push('		panic(err)');
    lines.push('	}');
    if (hasFormData) {
      lines.push('	req.Header.Set("Content-Type", writer.FormDataContentType())');
    }
    for (const [k, v] of Object.entries(this.toHeaderObject(headers))) {
      lines.push(`	req.Header.Set(${JSON.stringify(k)}, ${JSON.stringify(v)})`);
    }
    lines.push('');
    lines.push('	resp, err := http.DefaultClient.Do(req)');
    lines.push('	if err != nil {');
    lines.push('		panic(err)');
    lines.push('	}');
    lines.push('	defer resp.Body.Close()');
    lines.push('');
    lines.push('	respBody, err := io.ReadAll(resp.Body)');
    lines.push('	if err != nil {');
    lines.push('		panic(err)');
    lines.push('	}');
    lines.push('	fmt.Println(resp.StatusCode)');
    lines.push('	fmt.Println(string(respBody))');
    lines.push('}');
    return lines.join('\n');
  }

  private static generatePowerShell(request: CodegenRequest): string {
    const prepared = this.prepareRequest(request);
    const hasFormData = prepared.bodyType === 'formdata';
    const hasBinary = prepared.bodyType === 'binary';

    if (hasFormData) {
      const headers = this.stripAutoMultipartHeaders(prepared.headers);
      const lines: string[] = [
        'Add-Type -AssemblyName System.Net.Http',
        '$client = New-Object System.Net.Http.HttpClient',
        `$method = New-Object System.Net.Http.HttpMethod(${this.psString(prepared.method)})`,
        `$requestMessage = New-Object System.Net.Http.HttpRequestMessage($method, ${this.psString(prepared.url)})`,
        '$multipart = New-Object System.Net.Http.MultipartFormDataContent',
      ];
      for (const [k, v] of Object.entries(this.toHeaderObject(headers))) {
        lines.push(`[void]$requestMessage.Headers.TryAddWithoutValidation(${this.psString(k)}, ${this.psString(v)})`);
      }
      prepared.formData.forEach((field, idx) => {
        this.validateMultipartHeaderToken('field name', field.key);
        if (field.type === 'file') {
          this.validateMultipartHeaderToken('filename', path.basename(field.value));
          lines.push(`$filePath${idx} = ${this.psString(field.value)}`);
          lines.push(`$fileBytes${idx} = [System.IO.File]::ReadAllBytes($filePath${idx})`);
          lines.push(`$fileContent${idx} = New-Object System.Net.Http.ByteArrayContent -ArgumentList (,$fileBytes${idx})`);
          lines.push(`$multipart.Add($fileContent${idx}, ${this.psString(field.key)}, [System.IO.Path]::GetFileName($filePath${idx}))`);
        } else {
          lines.push(`$textContent${idx} = New-Object System.Net.Http.StringContent(${this.psString(field.value)}, [System.Text.Encoding]::UTF8)`);
          lines.push(`$multipart.Add($textContent${idx}, ${this.psString(field.key)})`);
        }
      });
      lines.push('$requestMessage.Content = $multipart');
      lines.push('try {');
      lines.push('  $response = $client.SendAsync($requestMessage).GetAwaiter().GetResult()');
      lines.push('  $responseBody = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()');
      lines.push('  Write-Output ([int]$response.StatusCode)');
      lines.push('  Write-Output $responseBody');
      lines.push('} finally {');
      lines.push('  $multipart.Dispose()');
      lines.push('  $requestMessage.Dispose()');
      lines.push('  $client.Dispose()');
      lines.push('}');
      return lines.join('\n');
    }

    const headerMap = this.toHeaderObject(prepared.headers);
    let contentType: string | undefined;
    const filteredHeaders: Array<[string, string]> = [];
    for (const [k, v] of Object.entries(headerMap)) {
      if (k.toLowerCase() === 'content-type') {
        contentType = v;
      } else {
        filteredHeaders.push([k, v]);
      }
    }

    const lines: string[] = [];
    if (filteredHeaders.length > 0) {
      lines.push('$headers = @{');
      for (const [k, v] of filteredHeaders) {
        lines.push(`  ${this.psString(k)} = ${this.psString(v)}`);
      }
      lines.push('}');
    }
    lines.push('$params = @{');
    lines.push(`  Uri = ${this.psString(prepared.url)}`);
    lines.push(`  Method = ${this.psString(prepared.method)}`);
    if (filteredHeaders.length > 0) {
      lines.push('  Headers = $headers');
    }
    if (contentType !== undefined) {
      lines.push(`  ContentType = ${this.psString(contentType)}`);
    }
    if (hasBinary) {
      lines.push(`  InFile = ${this.psString(prepared.binaryFilePath)}`);
    } else if (prepared.bodyType !== 'none') {
      lines.push(`  Body = ([System.Text.Encoding]::UTF8.GetBytes(${this.psString(prepared.body)}))`);
    }
    lines.push('}');
    lines.push('$response = Invoke-RestMethod @params');
    lines.push('$response');
    return lines.join('\n');
  }

  private static pyString(value: string): string {
    return JSON.stringify(value)
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');
  }

  private static psString(value: string): string {
    const escaped = String(value)
      .replace(/`/g, '``')
      // PowerShell은 “ ” „도 큰따옴표로 해석하므로 함께 이스케이프한다. ‘ ’ ‚ ‛는 큰따옴표 문자열 안에서 일반 문자다.
      .replace(/["\u201C\u201D\u201E]/g, '`$&')
      .replace(/\$/g, '`$$')
      .replace(/\r/g, '`r')
      .replace(/\n/g, '`n')
      .replace(/\t/g, '`t');
    return `"${escaped}"`;
  }

  private static toHeaderObject(headers: KeyValue[]): Record<string, string> {
    return headers.reduce<Record<string, string>>((acc, header) => {
      acc[header.key] = header.value;
      return acc;
    }, {});
  }
}
