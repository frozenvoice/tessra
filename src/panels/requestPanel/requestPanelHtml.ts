import * as vscode from 'vscode';
import { LocalizationService } from '../../services/LocalizationService';
import { getRequestPanelClientScript } from './requestPanelClientScript';
import { getRequestPanelMarkup } from './requestPanelMarkup';
import { getRequestPanelStyles } from './requestPanelStyles';
import { getConfiguredRequestTabLayout } from './requestTabLayoutSetting';

export interface RequestPanelHtmlInput {
  webview: vscode.Webview;
  extensionUri: vscode.Uri;
  nonce: string;
  sessionId?: string;
  profileName?: string;
  /** 사용자 설정으로 인증서 검증이 꺼진 상태인지 여부. 상태 스트립 경고에 쓴다. */
  allowInsecureCertificates?: boolean;
}

/**
 * Request panel webview HTML composition.
 * Styles / markup / client script live in sibling modules; this file only assembles CSP + HTML shell.
 */
export function getRequestPanelHtml(input: RequestPanelHtmlInput): string {
  const { webview, extensionUri, nonce } = input;
  const hljsUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, 'dist', 'hljs.js')
  );
  const bodyConversionUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, 'dist', 'bodyConversion.js')
  );
  const htmlPreviewUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, 'dist', 'htmlPreview.js')
  );
  const clientRuntimeUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, 'dist', 'requestPanelClient.js')
  );
  const displayLanguage = LocalizationService.getDisplayLanguage();
  const requestTabLayout = getConfiguredRequestTabLayout();
  const localizedStrings = JSON.stringify(LocalizationService.getStrings(displayLanguage)).replace(/</g, '\\u003c');
  const dateLocale = LocalizationService.getDateLocale(displayLanguage);
  const csp = [
    "default-src 'none'",
    `img-src ${webview.cspSource} data:`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `script-src ${webview.cspSource} 'nonce-${nonce}'`,
    `font-src ${webview.cspSource}`,
  ].join('; ');

  const styles = getRequestPanelStyles();
  const markup = getRequestPanelMarkup({ displayLanguage });
  const clientScript = getRequestPanelClientScript({
    localizedStrings,
    dateLocale,
    displayLanguage,
    requestTabLayout,
    sessionId: input.sessionId ?? '',
    profileName: input.profileName ?? 'default',
    allowInsecureCertificates: input.allowInsecureCertificates === true,
  });

  return /*html*/ `<!DOCTYPE html>
<html lang="${displayLanguage}" data-tab-layout="${requestTabLayout}">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1.0"/>
<meta http-equiv="Content-Security-Policy" content="${csp}"/>
<title>Tessra</title>
<style nonce="${nonce}">
${styles}
</style>
</head>
<body>
${markup}

<script nonce="${nonce}" src="${clientRuntimeUri}"></script>
<script nonce="${nonce}" src="${htmlPreviewUri}"></script>
<script nonce="${nonce}">
${clientScript}
</script>
<script nonce="${nonce}" src="${bodyConversionUri}"></script>
<script nonce="${nonce}" src="${hljsUri}"></script>
</body>
</html>`;
}
