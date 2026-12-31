export type RequestTabLayout = 'vertical' | 'horizontal';

/** 창이 이보다 좁으면 고른 값은 그대로 두고 가로로 보여 준다. 요청 칸이 500px 아래로 줄지 않게 하는 폭이다. */
export const MIN_VERTICAL_TABS_WIDTH = 680;

/** 스타일이 쓰는 폭 구간. 창이 아니라 탭 목록을 뺀 내용 칸(러너는 오버레이) 폭으로 판정한다. */
export const PANEL_WIDTH_STEPS = [460, 576, 640, 859, 900, 999] as const;

export type ResponseTone = '' | '2xx' | '3xx' | 'error' | 'other';

export interface ResponseToneSource {
  loading?: boolean;
  error?: string | null;
  websocketStatus?: string;
  response?: { status: number } | null;
  sseView?: { summary?: { state?: string; status?: number } } | null;
}

export interface TabRevealGeometry {
  /** 목록 안에서 탭이 시작하는 자리와 크기 */
  start: number;
  size: number;
  /** 스크롤 위치와 탭이 가려지지 않는 길이 */
  scroll: number;
  view: number;
  /** 양 끝에 붙어 있는 활성 탭이 가리는 길이 */
  lead?: number;
  tail?: number;
}

export function normalizeRequestTabLayout(value: unknown): RequestTabLayout {
  return value === 'horizontal' ? 'horizontal' : 'vertical';
}

export function resolveRequestTabLayout(preferred: unknown, hasRoomForVertical: boolean): RequestTabLayout {
  return hasRoomForVertical ? normalizeRequestTabLayout(preferred) : 'horizontal';
}

/** 소수 폭에서도 "N 이하"와 "N+1 이상"이 빈틈없이 갈리도록 N+1 미만으로 판정한다. */
export function getPanelWidthClasses(width: number): Record<string, boolean> {
  const classes: Record<string, boolean> = {};
  for (const step of PANEL_WIDTH_STEPS) { classes[`w-max-${step}`] = width < step + 1; }
  return classes;
}

/** 탭 하나가 다 보이는 데 필요한 만큼만 움직인 스크롤 위치 */
export function getRequestTabRevealScroll(geometry: TabRevealGeometry): number {
  const { start, size, scroll, view, lead = 0, tail = 0 } = geometry;
  if (start - lead < scroll) { return Math.max(0, start - lead); }
  if (start + size > scroll + view - tail) { return start + size - view + tail; }
  return scroll;
}

/** 배치 방향에 맞는 방향키와 Home/End만 다룬다. 해당하지 않는 키는 -1 */
export function getNextRequestTabIndex(key: string, index: number, count: number, layout: RequestTabLayout): number {
  if (count <= 0 || index < 0) { return -1; }
  if (key === 'Home') { return 0; }
  if (key === 'End') { return count - 1; }
  if (key === (layout === 'vertical' ? 'ArrowDown' : 'ArrowRight')) { return (index + 1) % count; }
  if (key === (layout === 'vertical' ? 'ArrowUp' : 'ArrowLeft')) { return (index - 1 + count) % count; }
  return -1;
}

/** 응답 영역이 그리는 순서와 같은 순서로 판의 색을 정한다. 결과가 없으면 빈 문자열 */
export function getResponseTone(tab: ResponseToneSource | null | undefined, isWebSocket: boolean): ResponseTone {
  if (!tab) { return ''; }
  if (isWebSocket) {
    return tab.websocketStatus === 'open' ? '2xx' : tab.websocketStatus === 'error' ? 'error' : '';
  }
  if (tab.sseView) {
    const { state, status = 0 } = tab.sseView.summary ?? {};
    if (state === 'error' || state === 'timeout' || status >= 400) { return 'error'; }
    // 받는 중이거나 사용자가 멈춘 스트림은 아직 결과가 아니다.
    return state === 'completed' ? getStatusTone(status) : '';
  }
  if (tab.loading) { return ''; }
  if (tab.error) { return 'error'; }
  if (!tab.response) { return ''; }
  return getStatusTone(tab.response.status);
}

function getStatusTone(status: number): ResponseTone {
  const group = Math.floor(status / 100);
  return group === 2 ? '2xx' : group === 3 ? '3xx' : group === 4 || group === 5 ? 'error' : 'other';
}
