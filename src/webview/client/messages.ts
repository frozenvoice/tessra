import type { IncomingWebviewMessage, OutgoingWebviewMessage, VsCodeWebviewApi } from './types';

export function createSessionVscodeBridge(
  rawVscode: { getState(): unknown; setState(state: unknown): void; postMessage(msg: unknown): void },
  sessionId: string
): VsCodeWebviewApi {
  return {
    getState: () => rawVscode.getState(),
    setState: (state: unknown) => rawVscode.setState(state),
    postMessage: (message: OutgoingWebviewMessage) =>
      rawVscode.postMessage(Object.assign({}, message, { sessionId })),
  };
}

export function isIncomingWebviewMessage(value: unknown): value is IncomingWebviewMessage {
  return !!value && typeof value === 'object' && typeof (value as { type?: unknown }).type === 'string';
}
