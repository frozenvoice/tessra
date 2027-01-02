/** 요청 탭 배치(세로/가로), 탭 노출·키보드 이동, 판 색과 폭 구간 동기화 조각. */
export function getRequestPanelTabsClientScript(): string {
  return /*js*/ `
var tabsLayoutBtn = document.getElementById('tabsLayoutBtn');
var revealedTabKey = '';
var lastInputWasKeyboard = false;

document.addEventListener('keydown', function() { lastInputWasKeyboard = true; }, true);
document.addEventListener('pointerdown', function() { lastInputWasKeyboard = false; }, true);

function hasRoomForVerticalTabs() {
  return window.matchMedia('(min-width:' + TessraClientRuntime.MIN_VERTICAL_TABS_WIDTH + 'px)').matches;
}

function getShownRequestTabLayout() {
  return document.documentElement.dataset.tabLayout === 'vertical' ? 'vertical' : 'horizontal';
}

/** 고른 배치와 창 폭으로 실제 배치를 정하고, 그 결과 폭에 맞는 구간 클래스를 붙인다. */
function syncRequestTabLayout() {
  var root = document.documentElement;
  var layout = TessraClientRuntime.resolveRequestTabLayout(preferredRequestTabLayout, hasRoomForVerticalTabs());
  root.dataset.tabLayout = layout;
  tabBar.setAttribute('aria-orientation', layout);
  var label = tr(layout === 'vertical' ? 'webview.useHorizontalTabs' : 'webview.useVerticalTabs');
  tabsLayoutBtn.title = label;
  tabsLayoutBtn.setAttribute('aria-label', label);
  syncPanelWidthClasses();
}

function toggleWidthClasses(element, width) {
  var classes = TessraClientRuntime.getPanelWidthClasses(width);
  Object.keys(classes).forEach(function(name) { element.classList.toggle(name, classes[name]); });
}

function syncPanelWidthClasses() {
  var rail = parseFloat(getComputedStyle(document.body).paddingLeft) || 0;
  toggleWidthClasses(document.documentElement, document.body.clientWidth - rail);
  // 러너는 탭 목록까지 덮으므로 자기 폭으로 따로 판정한다.
  if (runnerOverlay) toggleWidthClasses(runnerOverlay, runnerOverlay.clientWidth);
}

/** 입력 요소는 그대로 두고 배치만 바꾼다. 다시 그리면 포커스와 undo, 한글 조합이 사라진다. */
function applyRequestTabLayout(layout) {
  preferredRequestTabLayout = TessraClientRuntime.normalizeRequestTabLayout(layout);
  closeTabContextMenu();
  syncRequestTabLayout();
  refreshRequestEditorLayout();
  revealActiveRequestTab(true);
}

tabsLayoutBtn.addEventListener('click', function() {
  var next = getShownRequestTabLayout() === 'vertical' ? 'horizontal' : 'vertical';
  applyRequestTabLayout(next);
  vscode.postMessage({ type: 'setRequestTabLayout', layout: next });
});

/** 활성 탭의 메서드 색을 URL 면까지 잇는다. 색 전환이 끊기지 않도록 다시 그리지 않는 루트에 둔다. */
function syncRequestLineColor(method) {
  document.documentElement.dataset.line = method || '';
}

function syncResponseTone() {
  var tab = tabs.find(function(item) { return item.id === activeTabId; });
  document.documentElement.dataset.arrival = TessraClientRuntime.getResponseTone(tab, !!tab && isWebSocketTab(tab));
  document.documentElement.dataset.busy = String(!!tab && isRequestActivityPending(tab));
}

function getRequestTabAxis() {
  return getShownRequestTabLayout() === 'vertical'
    ? { scroll: 'scrollTop', size: 'offsetHeight', edge: 'top', pad: 'paddingTop' }
    : { scroll: 'scrollLeft', size: 'offsetWidth', edge: 'left', pad: 'paddingLeft' };
}

/** 고정된 활성 탭과 새 탭 버튼이 목록 끝을 덮으므로 화면 좌표 대신 앞 탭들의 크기를 더해 자리를 구한다. */
function revealRequestTab(target) {
  var axis = getRequestTabAxis();
  var start = 0;
  for (var item = tabBar.firstElementChild; item && item !== target; item = item.nextElementSibling) start += item[axis.size];
  var active = tabBar.querySelector('.req-tab.active');
  var covered = active && active !== target ? active[axis.size] : 0;
  var follows = covered && !!(active.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING);
  tabBar[axis.scroll] = TessraClientRuntime.getRequestTabRevealScroll({
    start: start,
    size: target[axis.size],
    scroll: tabBar[axis.scroll],
    view: addTabBtn.getBoundingClientRect()[axis.edge] - tabBar.getBoundingClientRect()[axis.edge],
    lead: follows ? covered : 0,
    tail: follows ? 0 : covered
  });
}

/** 활성 탭이 바뀌었을 때만 보이는 자리로 옮긴다. 이름이나 수정 표시만 바뀌면 사용자가 둔 스크롤을 지킨다. */
function revealActiveRequestTab(force) {
  var active = tabBar.querySelector('.req-tab.active');
  if (!active) { revealedTabKey = ''; return; }
  var key = activeTabId + (active.classList.contains('pinned') ? '|pinned' : '');
  if (!force && key === revealedTabKey) return;
  revealedTabKey = key;
  revealRequestTab(active);
}

/** 복원은 탭을 하나씩 열어 목록 끝까지 밀리므로, 처음부터 활성 탭이 보이는 데까지만 다시 옮긴다. */
function revealRestoredRequestTab() {
  tabBar[getRequestTabAxis().scroll] = 0;
  revealActiveRequestTab(true);
}

/** 탭을 모두 새로 그리는 동안 목록 길이가 0이 되어 스크롤과 초점이 사라지므로, 그리기 전 상태를 돌려준다.
    다른 VS Code 영역에서 일하는 중이면 초점을 되돌리지 않는다. */
function captureRequestTabBarState() {
  var axis = getRequestTabAxis();
  return {
    axis: axis,
    scroll: tabBar[axis.scroll],
    hadKeyboardFocus: document.hasFocus() && lastInputWasKeyboard && !!document.activeElement?.closest?.('.req-tab')
  };
}

function restoreRequestTabBarState(state) {
  tabBar[state.axis.scroll] = state.scroll;
  revealActiveRequestTab(false);
  if (state.hadKeyboardFocus) tabBar.querySelector('.req-tab.active')?.focus({ preventScroll: true });
}

tabBar.addEventListener('keydown', function(e) {
  if (!e.target.classList.contains('req-tab') || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
  var items = Array.from(tabBar.querySelectorAll('.req-tab'));
  var next = TessraClientRuntime.getNextRequestTabIndex(e.key, items.indexOf(e.target), items.length, getShownRequestTabLayout());
  if (next < 0) return;
  e.preventDefault();
  items[next].focus({ preventScroll: true });
  revealRequestTab(items[next]);
});

/** 환경·기본 헤더 서랍은 마크업보다 아래(URL 줄 다음)에 그려지므로 Tab 순서도 화면 순서로 잇는다. */
document.addEventListener('keydown', function(e) {
  if (e.key !== 'Tab' || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
  if (!document.querySelector('.env-editor:not(.hidden)')) return;
  var zoneOf = function(el) {
    if (el.closest('.tab-bar')) return 0;
    if (el.closest('.env-editor')) return 2;
    if (!mainContent.contains(el)) return 4;
    return el.closest('.split,#emptyPlaceholder,#mainContent>.empty-state') ? 3 : 1;
  };
  var markup = Array.from(document.querySelectorAll('button,input,select,textarea,a[href],[tabindex]')).filter(function(el) {
    return el.tabIndex >= 0 && !el.disabled && el.getClientRects().length > 0;
  });
  var shown = markup.slice().sort(function(a, b) { return zoneOf(a) - zoneOf(b); });
  var step = e.shiftKey ? -1 : 1;
  var index = shown.indexOf(document.activeElement);
  var next = index < 0 ? null : shown[index + step];
  if (!next || next === markup[markup.indexOf(document.activeElement) + step]) return;
  next.focus();
  // 초점을 받지 못하는 요소였으면 브라우저의 기본 이동에 맡긴다.
  if (document.activeElement !== next) return;
  e.preventDefault();
  if (next.tagName === 'INPUT') next.select();
});

syncRequestTabLayout();
`;
}
