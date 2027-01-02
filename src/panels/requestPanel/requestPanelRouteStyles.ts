/** 요청 패널의 시각 층. 구조를 정하는 requestPanelStyles 뒤에 붙는다. */
export function getRequestPanelRouteStyles(): string {
  return /*css*/ `
/* ───────── 바탕: 읽히는 의미 색과 공통 컨트롤 ───────── */
button,select,input,textarea{font-family:inherit}
.js-url,.kv-row input[type="text"],.kv-row input[type="password"],.body-section textarea,.settings-input,.path-var-input,.auth-fields input{font-family:var(--vscode-editor-font-family,monospace)}

/* 라이트/다크 각각에서 4.5:1을 넘는 의미 색 */
body{--ink:var(--vscode-foreground);--muted:color-mix(in srgb,var(--vscode-foreground) 78%,var(--vscode-editor-background));
--ok:#5cc96b;--warn:#d7a545;--bad:#f47c7c;
--tessra-method-get:#5cc96b;--tessra-method-post:#e2b35a;--tessra-method-put:#6cb2f2;--tessra-method-patch:#dc9d66;--tessra-method-delete:#f4838b;--tessra-method-meta:#abb2bf;--tessra-method-ws:#4ec9b0;
--tessra-status-2xx:var(--ok);--tessra-status-3xx:var(--warn);--tessra-status-error:var(--bad)}
/* 라이트 테마의 기본 글자색(#616161)은 이미 옅어 비율로 흐리면 4.5:1 아래로 내려간다. 바탕을 어둡게 해서 만든다 */
body:is(.vscode-light,.vscode-high-contrast-light){--muted:color-mix(in srgb,#000 60%,var(--vscode-editor-background));--ok:#1a7f37;--warn:#8a5a00;--bad:#c4232f;
--tessra-method-get:#1a7f37;--tessra-method-post:#8a5a00;--tessra-method-put:#0a63c2;--tessra-method-patch:#a94400;--tessra-method-delete:#c4232f;--tessra-method-meta:#57606a;--tessra-method-ws:#0f6f66}

/* JSON 트리: 하드코딩된 다크 전용 색을 토큰으로, 30px 행을 20px로 */
.jt-key{color:var(--tessra-json-key,var(--vscode-debugTokenExpression-name))}
.jt-str{color:var(--tessra-json-str,var(--vscode-debugTokenExpression-string))}
.jt-num{color:var(--tessra-json-num,var(--vscode-debugTokenExpression-number))}
.jt-bool,.jt-null{color:var(--tessra-json-bool,var(--vscode-debugTokenExpression-boolean))}
.jt-row{align-items:center;min-height:20px;line-height:20px;padding:0 4px}
.jt-row:hover{background:var(--vscode-list-hoverBackground)}
.jt-toggle{height:18px}
.jt-copy-path{height:18px;min-width:0;padding:0 6px;color:var(--muted);background:transparent}

/* 활성 표시는 아래에서 한 번만 그린다 */
.tab::after{display:none}
.res-action-btn:hover:not(:disabled),.pin-response-btn:hover,.compare-btn:hover:not(:disabled),.res-action-btn:active,.pin-response-btn:active,.compare-btn:active:not(:disabled),.res-body-toolbar .tb-btn:active{transform:none}

/* 좁은 폭에서 검색창이 옆 버튼을 덮던 문제 */
.res-body-toolbar{flex-wrap:wrap}
.response-search-wrap{flex:1 1 300px;max-width:none}
.response-search-input{flex:1 1 90px;min-width:60px;max-width:220px;width:auto}

/* 러너: 이모지 대신 획이 있는 표시, 행 전체를 메서드 색으로 칠하지 않음 */
.runner-row[class*="method-"]{color:var(--ink);background:transparent;border-color:var(--vscode-panel-border)}
.runner-row::before{display:none}
.runner-row .rr-idx,.runner-row .rr-time{opacity:1;color:var(--muted);font-variant-numeric:tabular-nums}
.runner-row .rr-time{min-width:64px}
.runner-row .rr-icon{font-size:0;width:16px;height:16px;flex-shrink:0;background:var(--ok);-webkit-mask:var(--ic-check) center/16px no-repeat;mask:var(--ic-check) center/16px no-repeat}
.runner-row.fail .rr-icon{background:var(--bad);-webkit-mask-image:var(--ic-cross);mask-image:var(--ic-cross)}
.runner-row.pass .rr-status,.runner-row .rr-tests.pass,.runner-summary .pass{color:var(--ok)}
.runner-row.fail .rr-status,.runner-row .rr-tests.fail,.runner-summary .fail{color:var(--bad)}
.runner-summary .skip{color:var(--warn)}
body{--ic-check:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23000' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M3.5 8.5l3 3 6-7'/%3E%3C/svg%3E");
--ic-cross:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23000' stroke-width='1.75' stroke-linecap='round'%3E%3Cpath d='M4 4l8 8M12 4l-8 8'/%3E%3C/svg%3E");
--ic-chev:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23000' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4.5 6.5L8 10l3.5-3.5'/%3E%3C/svg%3E")}

/* 흐린 보조 글자를 투명도 대신 읽히는 색으로 */
.req-tab{opacity:1;color:var(--muted)}.req-tab.active{color:var(--ink)}
.req-tab .close-tab,.add-tab{opacity:1;color:var(--muted)}
.tab{opacity:1;color:var(--muted)}.tab.active{color:var(--ink)}
.settings-hint{opacity:1;color:var(--muted)}
.tab-count{font-size:11px;font-weight:600;background:transparent;color:var(--muted);padding:0;margin-left:4px;min-width:0;font-variant-numeric:tabular-nums;vertical-align:baseline}
.kv-row .rm{color:var(--muted);width:24px;height:24px;border-radius:4px}
.kv-row .rm:hover,.kv-row .rm:focus-visible{color:var(--bad)}
.add-btn{opacity:1}
.test-badge.pass{color:var(--ok)}.test-badge.fail{color:var(--bad)}.test-badge.log{color:var(--muted)}
.ws-status-open{color:var(--ok)}.ws-status-error{color:var(--bad)}
/* 고정 탭 표시도 이모지 대신 획으로 */
body{--ic-pin:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23000' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M5.5 2.5h5M6.5 2.5v4L4.5 9h7l-2-2.5v-4M8 9v4.5'/%3E%3C/svg%3E")}
.req-tab.pinned .pin-icon{align-self:center;flex:none;width:12px;height:12px;margin:0;font-size:0;background:var(--muted);-webkit-mask:var(--ic-pin) center/12px no-repeat;mask:var(--ic-pin) center/12px no-repeat}
.req-tab.pinned.active .pin-icon{background:currentColor}
/* 제품의 hover·고정 투명도가 글자를 흐리게 하지 않도록 */
.tab-bar .req-tab[class]{opacity:1}

/* 목록 폭: 기본 200px. 창이 넓으면 25자 이름이 다 들어가는 250px까지 늘리되 내용 칸 900px은 먼저 지킨다 */
:root{--tabs-w:clamp(200px,100vw - 900px,250px)}
@media not all and (min-width:760px){:root{--tabs-w:180px}}
/* 전환 버튼이 차지하는 폭. 숨으면 0이라 새 탭 버튼이 끝에 붙는다 */
.tab-bar{--tog:32px;overflow:auto hidden;scrollbar-width:auto;scrollbar-color:auto}
.tab-bar::-webkit-scrollbar{width:3px;height:3px}
.tab-bar::-webkit-scrollbar-button{display:none}
.tab-bar::-webkit-scrollbar-track{background:var(--tab-track,transparent)}
.tab-bar::-webkit-scrollbar-thumb{background:var(--tab-thumb,color-mix(in srgb,var(--vscode-foreground) 34%,transparent))}
.tabs-layout-btn{display:flex;align-items:center;justify-content:center;flex:none;position:sticky;right:0;z-index:2;margin-left:auto;width:32px;height:28px;padding:0;border:0;background:transparent;color:var(--muted);cursor:pointer}
/* MIN_VERTICAL_TABS_WIDTH보다 좁으면 항상 가로라 고를 것이 없다 */
@media not all and (min-width:680px){.tab-bar{--tog:0px}.tabs-layout-btn{display:none}}
.tabs-layout-btn:hover{color:var(--ink)}
.tabs-layout-btn::before{content:"";width:16px;height:16px;background:currentColor;-webkit-mask:var(--ic-layout) center/16px no-repeat;mask:var(--ic-layout) center/16px no-repeat}
[data-tab-layout="vertical"] .tabs-layout-btn{--ic-layout:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23000' stroke-width='1.2'%3E%3Crect x='2' y='2.5' width='12' height='11' rx='1.5'/%3E%3Cpath d='M2 6.2h12M6 2.5v3.7M10 2.5v3.7'/%3E%3C/svg%3E")}
[data-tab-layout="horizontal"] .tabs-layout-btn{--ic-layout:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23000' stroke-width='1.2'%3E%3Crect x='2' y='2.5' width='12' height='11' rx='1.5'/%3E%3Cpath d='M6.8 2.5v11M2 6.2h4.8M2 9.9h4.8'/%3E%3C/svg%3E")}

/* VS Code가 웹뷰 body에 넣는 좌우 20px 여백을 없애 색면이 끝까지 닿게 한다 */
body{padding:0}
[data-tab-layout="vertical"] body{padding-left:var(--tabs-w)}
[data-tab-layout="vertical"] .tab-bar{position:fixed;inset:0 auto 0 0;z-index:1;width:var(--tabs-w);height:auto;min-height:0;flex-direction:column;align-items:stretch;overflow:hidden auto;overscroll-behavior:contain;direction:rtl}
/* 스크롤 막대를 왼쪽 끝에 두어 활성 탭과 내용 칸이 맞닿은 자리를 끊지 않는다 */
[data-tab-layout="vertical"] .tab-bar>*{direction:ltr}
[data-tab-layout="vertical"] .tab-bar .req-tab{flex:none;width:auto;min-width:0}
[data-tab-layout="vertical"] .req-tab .tab-name{flex:1 1 0;min-width:0;max-width:none}
[data-tab-layout="vertical"] .req-tab .close-tab{flex:none;margin-left:-4px}
/* 메서드와 이름의 열이 흔들리지 않게 고정 핀은 닫기 버튼 자리에 놓는다 */
[data-tab-layout="vertical"] .req-tab.pinned .pin-icon{order:9;margin-right:4px}
/* 새 탭: 마지막 탭 바로 아래 한 줄. 이름은 버튼이 이미 갖고 있는 번역문을 그대로 보여 준다 */
[data-tab-layout="vertical"] .add-tab{position:sticky;bottom:32px;right:auto;z-index:4;flex:none;align-self:stretch;width:auto;justify-content:flex-start;text-align:left}
[data-tab-layout="vertical"] .add-tab::after{content:attr(aria-label);font-size:13px}
[data-tab-layout="vertical"] .tabs-layout-btn{gap:8px}
[data-tab-layout="vertical"] .tabs-layout-btn::before{flex:none}
[data-tab-layout="vertical"] .tabs-layout-btn::after{content:attr(aria-label);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px}
[data-tab-layout="vertical"] .tabs-layout-btn{position:sticky;bottom:0;right:auto;z-index:4;margin:auto 0 0;width:auto;height:32px;justify-content:flex-start}
/* 가장 긴 OPTIONS만 자간을 조금 좁혀 이름 열을 한 선에 맞춘다 */
[data-tab-layout="vertical"] .req-tab .method-badge{flex:none;min-width:44px;justify-content:flex-start}
[data-tab-layout="vertical"] .req-tab.tab-OPTIONS .method-badge{letter-spacing:-.6px}

/* 노선(Route Line)
   요청은 메서드 색 면에서 출발해 상태 색 면에 도착한다. 대담함은 이 두 면과 그 사이 선로에만 쓰고
   편집 표·도구줄·본문은 평면·중립·조밀하게 둔다. 시각 계약은 DESIGN.md. */

/* ───────── 1. 토큰 ───────── */
/* 색 전환은 다시 그려지는 DOM이 아니라 계속 살아 있는 body에서 일어난다 */
@property --line{syntax:'<color>';inherits:true;initial-value:#10539c}
@property --arrive{syntax:'<color>';inherits:true;initial-value:#4a4a4a}
@property --rail-h{syntax:'<length>';inherits:true;initial-value:4px}

body{
  /* 호스트 원래 값: 색면 안에서 --vscode-* 를 뒤집은 뒤 중립 섬에서 되돌릴 때 쓴다 */
  --n-fg:var(--vscode-foreground);--n-desc:var(--vscode-descriptionForeground);--n-focus:var(--vscode-focusBorder);
  --n-hover:var(--vscode-toolbar-hoverBackground,rgba(128,128,128,.2));--n-list:var(--vscode-list-hoverBackground);
  --n-muted:var(--muted);--n-ink:var(--ink);--bg:var(--vscode-editor-background);
  --hair:color-mix(in srgb,var(--vscode-foreground) 13%,var(--vscode-editor-background));
  --hair-strong:color-mix(in srgb,var(--vscode-foreground) 26%,var(--vscode-editor-background));
  --band:color-mix(in srgb,var(--vscode-foreground) 9%,var(--vscode-editor-background));
  --band-muted:color-mix(in srgb,var(--vscode-foreground) 86%,var(--vscode-editor-background));
  --gx:12px;--r:3px;
  --tab-plate:var(--vscode-editorGroupHeader-tabsBackground,var(--vscode-editor-background));
  --on:#fff;
  --line:var(--sf-meta);--line-ink:var(--tessra-method-meta);--arrive:var(--rail-idle);--rail-h:4px;
  --rail-idle:color-mix(in srgb,var(--vscode-foreground) 30%,var(--vscode-editor-background));
  --ease:cubic-bezier(.2,0,0,1);
  --solid-hover:color-mix(in srgb,var(--n-fg) 86%,var(--bg));--picked:color-mix(in srgb,var(--n-fg) 22%,var(--bg));
  --plate-hover:color-mix(in srgb,var(--n-fg) 12%,var(--tab-plate));--warn-hover:color-mix(in srgb,var(--bg) 88%,var(--warn));
  --btn-hover:color-mix(in srgb,var(--n-fg) 17%,var(--bg));--strip-rule:color-mix(in srgb,var(--on) 28%,var(--line));--method-rule:color-mix(in srgb,var(--line-ink) 28%,var(--field));
  --send-hover:color-mix(in srgb,#fff 86%,var(--line));--send-press:color-mix(in srgb,#fff 76%,var(--line));
  transition:--line .18s var(--ease),--arrive .18s var(--ease),--rail-h .18s var(--ease)
}
/* 다크(고대비 포함): 채도 있는 깊은 면 + 밝은 글자색 */
body:not(.vscode-light):not(.vscode-high-contrast-light){
  --sf-get:#10539c;--sf-post:#8a4a0c;--sf-put:#6c3689;--sf-patch:#066166;--sf-delete:#872465;--sf-meta:#445160;--sf-ws:#363589;
  --sf-2xx:#1e6534;--sf-3xx:#6d5c00;--sf-bad:#94221f;
  --tessra-method-get:#7db8ff;--tessra-method-post:#e8ad72;--tessra-method-put:#d2a2f0;--tessra-method-patch:#74cbd0;--tessra-method-delete:#f39bcd;--tessra-method-meta:#b0c0d1;--tessra-method-ws:#a3a9f6;
  --tessra-status-2xx:var(--ok);--tessra-status-3xx:var(--warn);--tessra-status-error:var(--bad);
  --on-hover:rgba(0,0,0,.24);--on-2:color-mix(in srgb,#fff 82%,var(--line));--on-a:color-mix(in srgb,#fff 84%,var(--arrive));
  /* 깊은 면 색은 어두운 바탕의 가는 선으로는 묻히므로 선로만 한 단 밝힌다 */
  --rail:color-mix(in srgb,var(--line) 45%,var(--line-ink));
  --field:var(--bg);--field-hint:var(--vscode-input-placeholderForeground)
}
/* 라이트: 중간 명도 면 + 흰 글자 */
body:is(.vscode-light,.vscode-high-contrast-light){
  --sf-get:#0a61b8;--sf-post:#9e4f0c;--sf-put:#853cab;--sf-patch:#046f74;--sf-delete:#ad2b81;--sf-meta:#546577;--sf-ws:#403caa;
  --sf-2xx:#1f763b;--sf-3xx:#7a6600;--sf-bad:#bd2b28;
  --tessra-method-get:#0a58ab;--tessra-method-post:#874900;--tessra-method-put:#7b32a0;--tessra-method-patch:#00666b;--tessra-method-delete:#9c1772;--tessra-method-meta:#4c5d6e;--tessra-method-ws:#4440ad;
  --tessra-status-2xx:var(--ok);--tessra-status-3xx:var(--warn);--tessra-status-error:var(--bad);
  --on-hover:rgba(0,0,0,.18);--on-2:color-mix(in srgb,#fff 92%,var(--line));--on-a:color-mix(in srgb,#fff 94%,var(--arrive));
  --rail:var(--line);--band-muted:color-mix(in srgb,#000 66%,var(--vscode-editor-background));
  /* 입력칸은 면 색을 머금고, 순백은 주 동작(Send)과 편집 중인 칸만 쓴다 */
  --field:color-mix(in srgb,var(--bg) 86%,var(--line));--field-hint:color-mix(in srgb,#000 60%,var(--field))
}
/* 고대비: 옅은 금은 바탕에 묻히므로 호스트가 정한 테두리 색을 그대로 쓴다 */
body:is(.vscode-high-contrast,.vscode-high-contrast-light){--hair:var(--vscode-contrastBorder,var(--vscode-foreground));--hair-strong:var(--vscode-contrastBorder,var(--vscode-foreground))}
/* 출발: 활성 요청 탭의 메서드 */
[data-line="GET"] body{--line:var(--sf-get);--line-ink:var(--tessra-method-get)}
[data-line="POST"] body{--line:var(--sf-post);--line-ink:var(--tessra-method-post)}
[data-line="PUT"] body{--line:var(--sf-put);--line-ink:var(--tessra-method-put)}
[data-line="PATCH"] body{--line:var(--sf-patch);--line-ink:var(--tessra-method-patch)}
[data-line="DELETE"] body{--line:var(--sf-delete);--line-ink:var(--tessra-method-delete)}
[data-line="WS"] body{--line:var(--sf-ws);--line-ink:var(--tessra-method-ws)}
/* 도착: 응답 상태 / 전송 오류 / WebSocket 연결. 도착판이 생기면 선로가 8px로 내려가 판에 붙는다 */
[data-arrival="2xx"] body{--arrive:var(--sf-2xx);--rail-h:8px}
[data-arrival="3xx"] body{--arrive:var(--sf-3xx);--rail-h:8px}
[data-arrival="error"] body{--arrive:var(--sf-bad);--rail-h:8px}
[data-arrival="other"] body{--arrive:var(--sf-meta);--rail-h:8px}

/* 중립 띠 위의 보조 글자는 바탕이 어두워진 만큼 진하게 */
.ws-summary,.sse-summary,.runner-summary{--muted:var(--band-muted)}
/* 색면 위에서는 호스트 글자·hover·포커스 색을 한꺼번에 뒤집는다 */
.status-strip,.url-bar,.path-variables,.tab-bar .req-tab.active,
.response-summary,.res-empty-shell.is-error>:is(.error-msg,.response-timing-row),
.ws-summary:is(.ws-status-open,.ws-status-error),[data-arrival]:not([data-arrival=""]) .sse-summary{
  --vscode-foreground:var(--on);--ink:var(--on);--muted:var(--on-2);--vscode-descriptionForeground:var(--on-2);
  --vscode-focusBorder:var(--on);--vscode-toolbar-hoverBackground:var(--on-hover);--vscode-list-hoverBackground:var(--on-hover);
  color:var(--on)
}
.response-summary,.res-empty-shell>.response-timing-row,.ws-summary,.sse-summary{--on-2:var(--on-a)}
.url-primary-group,.path-var-input,.actions-more-menu,.fmt-menu{
  --vscode-foreground:var(--n-fg);--ink:var(--n-ink);--muted:var(--n-muted);--vscode-descriptionForeground:var(--n-desc);
  --vscode-focusBorder:var(--n-focus);--vscode-toolbar-hoverBackground:var(--n-hover);--vscode-list-hoverBackground:var(--n-list);
  color:var(--n-fg)
}

/* ───────── 2. 공통 컨트롤 ───────── */
input[type="checkbox"]{accent-color:var(--n-fg);width:14px;height:14px;margin:0;flex:none}
select{appearance:none;-webkit-appearance:none;cursor:pointer;background-repeat:no-repeat!important;background-position:right 7px center!important;background-size:14px!important;background-image:var(--chev)!important;
  --chev:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%237f7f7f' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4.5 6.5L8 10l3.5-3.5'/%3E%3C/svg%3E")}
select option{background:var(--vscode-dropdown-background);color:var(--vscode-dropdown-foreground);font-weight:400}
.ghost-btn,.res-action-btn,.pin-response-btn,.compare-btn,.dirty-btn-discard,.dirty-btn-cancel,.empty-state-action{
  min-height:26px;padding:0 10px;border-radius:var(--r);border:1px solid var(--hair-strong);background:transparent;color:var(--vscode-foreground);font-size:12px;font-weight:400;line-height:1;transition:background-color .15s
}
.ghost-btn:hover,.empty-state-action:hover{background:var(--vscode-toolbar-hoverBackground)}
.btn,.btn-s{min-height:26px;padding:0 12px!important;border-radius:var(--r);font-size:12px!important;font-weight:600;border:1px solid transparent}
.btn-s{background:var(--band);color:var(--n-fg)}
.btn-s:hover{background:var(--btn-hover)}
.empty-state-action.primary,.dirty-btn-save,.js-runner-start{background:var(--n-fg);color:var(--bg);border-color:transparent;font-weight:600}
.empty-state-action.primary:hover,.dirty-btn-save:hover,.js-runner-start:hover{background:var(--solid-hover)}
.btn:focus-visible,.dirty-btn:focus-visible,select:focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:1px}

/* ───────── 3. 출발판: 탭 → 상태 스트립 → URL 줄이 한 면 ───────── */
.tab-bar{align-items:flex-end;height:auto;min-height:36px;padding:0;border:0;--tab-track:var(--line);--tab-thumb:rgba(255,255,255,.55)}
.req-tab{align-items:baseline;height:32px;line-height:32px;margin:4px 0 0;padding:0 7px 0 12px;gap:7px;border:0;border-radius:5px 5px 0 0;flex:0 0 auto;min-width:0;font-size:13px;transition:background-color .15s,color .15s}
.req-tab:hover{background:var(--n-hover);color:var(--n-ink);opacity:1}
/* 탭이 넘쳐 가로로 밀려도 활성 탭은 양 끝에 붙어 아래 면과 끊기지 않는다. +버튼(z 2)보다 위라 마지막 탭의 모서리도 산다 */
.tab-bar .req-tab.active[class]{position:sticky;left:0;right:32px;border:0;background:var(--line);color:var(--on);transition:none;z-index:3}
.req-tab .tab-name{min-width:0;max-width:170px;flex:1 1 auto;line-height:32px}
.req-tab .method-badge{flex:none;align-items:baseline;line-height:32px}
.req-tab.active .tab-name{font-weight:600}
.method-badge,.req-tab .method-badge{min-width:0;min-height:0;padding:0;border:0;border-radius:0;background:transparent;font-size:11px;font-weight:700;letter-spacing:0;line-height:20px;justify-content:flex-start}
.req-tab.active .method-badge{color:var(--on)}
.req-tab .close-tab{align-self:center;display:inline-grid;place-items:center;width:20px;height:20px;padding:0;border-radius:var(--r);font-size:14px;line-height:1;flex:none}
.req-tab .close-tab:hover,.req-tab.active .close-tab:hover{background:var(--vscode-toolbar-hoverBackground);color:inherit}
.req-tab.active .close-tab{color:var(--on)}
.req-tab.pinned{border-left:0;opacity:1}
.req-tab .dirty-dot{color:inherit;opacity:1;margin-left:0}
/* 비활성 탭 사이의 짧은 금 / 활성 탭이 면으로 휘어 내려가는 모서리 */
.req-tab::after{left:auto;right:0;top:9px;bottom:auto;width:1px;height:14px;background:var(--hair-strong);opacity:1}
.req-tab.is-next-to-active::after,.req-tab:hover::after{opacity:0}
.req-tab.active::before,.req-tab.active::after{content:"";position:absolute;top:auto;bottom:0;width:8px;height:8px;opacity:1;pointer-events:none}
.req-tab.active::before{right:100%;background:radial-gradient(circle at 0 0,transparent 7.5px,var(--line) 8px)}
.req-tab.active::after{left:100%;right:auto;background:radial-gradient(circle at 100% 0,transparent 7.5px,var(--line) 8px)}
.req-tab:focus-visible{outline-offset:-3px}
.add-tab{position:sticky;right:0;z-index:2;flex:none;justify-content:center;width:32px;min-width:32px;height:32px;margin:4px 0 0;padding:0;border:0;border-radius:5px 5px 0 0;background:var(--tab-plate);font-size:17px;line-height:1}
.add-tab:hover{color:var(--n-ink);background:var(--plate-hover)}
.add-tab:focus-visible{outline-offset:-3px}

.status-strip{flex:none;padding:6px 8px 2px;border:0;background:var(--line);min-height:0;
  --strip-env-fg:var(--on);--strip-info:var(--on-2);--strip-info-num:var(--on);--strip-active-cue:var(--on);--strip-warn:var(--warn)}
/* 바깥 여백은 제품과 같은 8px(좁은 폭 컨테이너 쿼리 기준이 어긋나지 않게), 12px 정렬선은 안쪽 4px로 맞춘다 */
.status-strip-line{min-height:20px;margin:0 4px;gap:8px}
.status-strip-segments{gap:6px;margin-left:-6px;font-size:12px;line-height:20px}
.status-strip-segments>.status-strip-sep{display:none}
.status-strip-seg,.status-strip-seg.is-env,.status-strip-seg.is-warn{height:20px;min-height:20px;padding:0 6px;gap:5px;border:0;border-radius:var(--r);background:transparent;line-height:20px}
.status-strip-seg.is-env{max-width:min(46%,240px);font-weight:600;letter-spacing:0;color:var(--on)}
.status-strip-seg.is-on{color:var(--on)}
.status-strip-env-count{opacity:1;color:var(--on-2);font-weight:400;margin-left:3px}
.status-strip-seg .status-strip-num{color:var(--on);font-weight:600}
.status-strip-seg.clickable:hover{background:var(--on-hover);color:var(--on)}
.status-strip-seg:focus-visible{outline-offset:-1px!important}
.status-strip .tessra-mark{width:12px;height:12px;color:var(--on);opacity:1}
.status-strip-cue{opacity:1;font-size:10px;width:10px}
/* 위험 신호만 면 위에서 중립 상자로 분리해 어떤 메서드 색에서도 같은 색으로 읽힌다 */
.status-strip-seg.is-warn,.status-strip-seg.is-off,.status-strip-seg.warning{--vscode-focusBorder:var(--n-focus);background:var(--bg);color:var(--warn);font-weight:600}
.status-strip-seg:is(.is-warn,.is-off,.warning) :is(.status-strip-num,.status-strip-cue,.status-strip-label,.tessra-mark){color:var(--warn)}
.status-strip-seg:is(.is-warn,.is-off,.warning).clickable:hover{background:var(--warn-hover);color:var(--warn)}
.status-strip-seg.is-muted,.status-strip-seg.muted{opacity:1;color:var(--on-2)}
.status-strip-toggle{width:28px;height:20px;min-height:20px;font-size:16px;color:var(--on);border-radius:var(--r)}
.status-strip-panel{margin:4px 4px 0;padding:8px 0 6px;border-top:1px solid var(--strip-rule);gap:8px}
.status-strip-detail-block{gap:4px 16px;color:var(--on-2);line-height:18px}
.status-strip-detail-block.warning,.status-strip-detail-title,.status-strip-detail-copy{color:var(--on)}
.status-strip-link{color:var(--on);text-decoration:underline;text-decoration-color:color-mix(in srgb,var(--on) 45%,transparent);text-underline-offset:3px}
.status-strip-link:hover{text-decoration-color:var(--on)}
.status-strip-panel .var-usage{gap:4px 16px}
.status-strip-panel .var-usage-title{font-size:11px;color:var(--on)}
.status-strip-panel :is(.var-usage-copy,.var-usage-card,.var-usage-scope){border:0;padding:0;background:transparent;color:var(--on-2);font-size:12px}
.status-strip-panel .var-usage-name{color:var(--on)}
.status-strip-panel .var-usage-grid{gap:4px 16px}

.url-bar{gap:8px;padding:5px var(--gx) 12px;border:0;background:var(--line)}
/* 면 위에 놓인 하나의 필드: 메서드와 주소를 가는 금으로만 나눈다 */
.url-primary-group{gap:0;height:34px;background:var(--field);border-radius:var(--r)}
.url-primary-group:focus-within{background:var(--bg)}
.url-primary-group:focus-within{outline:2px solid var(--on);outline-offset:1px}
.url-bar .url-primary-group select{width:98px;height:34px;padding:0 24px 2px 11px;border:0;border-right:1px solid var(--method-rule);border-radius:var(--r) 0 0 var(--r);background-color:transparent;color:var(--line-ink);font-size:13px;font-weight:700;transition:color .18s}
.url-bar .url-primary-group select:hover{background-color:color-mix(in srgb,var(--line-ink) 12%,transparent)}
.url-bar .url-primary-group select:focus-visible{outline:2px solid var(--n-focus);outline-offset:-3px}
.url-input-wrap{min-width:0;height:34px}
.url-bar .url-input-wrap input,.url-bar .url-input-wrap input:focus,.url-bar .url-input-wrap input.neon-active{height:34px;padding:0 11px;border:0;border-radius:0 var(--r) var(--r) 0;background:transparent;font-size:14px;line-height:34px;color:var(--vscode-input-foreground)}
.url-bar .url-input-wrap input:focus,.url-bar .url-input-wrap input.neon-active{outline:0 solid transparent;box-shadow:inset 0 0 0 1px transparent}
.url-bar input::placeholder{color:var(--field-hint)}
.var-overlay{padding:0 11px;border:0;font-size:14px;line-height:34px}
.url-action-group{gap:4px}
/* 뒤집힌 단색 버튼: 흰 바탕에 노선 색 글자 */
.btn-send,.btn-send:is(.state-ready,.state-success,.state-error,.state-canceled){height:34px;min-height:34px;padding:0 16px 0 13px;gap:8px;border-radius:var(--r);background:#fff;color:var(--line);font-weight:700;transition:background-color .15s,color .18s}
.btn-send:is(:hover,.state-ready:hover,.state-success:hover,.state-error:hover,.state-canceled:hover){background:var(--send-hover)}
.btn-send:active,.btn-send.send-click-flash,.ripple-btn.btn-flash.btn-send{background:var(--send-press)!important}
.btn-send:focus-visible,.btn-stop:focus-visible{outline:2px solid #fff;outline-offset:2px}
.btn-send .ripple-circle,.btn-stop .ripple-circle{background:color-mix(in srgb,var(--line) 26%,transparent)}
.btn-send-labels{padding-bottom:2px}
.btn-send-primary{font-size:13px;font-weight:700;line-height:15px}
.btn-send-secondary,.btn-stop .btn-send-secondary{font-size:11px;line-height:14px;margin-top:-1px;opacity:1;color:color-mix(in srgb,var(--line) 94%,#fff)}
.btn-keyhint{padding:2px 5px;font-size:11px;font-weight:400;background:color-mix(in srgb,var(--line) 12%,#fff);color:var(--line)}
.btn-stop{height:34px;min-height:34px;padding:0 16px 0 14px;gap:9px;border:0;border-radius:var(--r);background:#fff;color:#b3221f;font-weight:700}
.btn-stop:hover{filter:none;background:#f9e4e3}
.btn-stop .stop-icon{width:11px;height:11px;border-radius:1px}
.btn-stop .btn-send-labels{display:flex;flex-direction:column;align-items:flex-start;gap:0}
.btn-stop .btn-send-secondary{color:#8d3a37}
.url-bar .js-request-more-btn{width:28px;height:34px;min-height:34px;padding:0;justify-content:center;border:0;color:var(--on)}
.js-request-more-btn svg,.js-actions-more-btn svg{color:var(--on)}

/* 경로 변수도 주소의 일부라 같은 면에 둔다. 이름표는 메서드 칸 아래, 변수는 주소 글자에 맞춘다 */
/* URL 줄 아래 여백을 12px에서 5px로 줄여 붙인다 */
.path-variables{position:relative;display:flex;align-items:flex-start;margin-top:-7px;padding:0 var(--gx) 8px;border:0;background:var(--line)}
.path-variables-head{flex:0 0 109px;min-height:28px;margin:0;padding-left:11px;box-sizing:border-box}
.path-variables-title{font-size:12px;font-weight:400;letter-spacing:0;color:var(--on-2)}
.path-variables-rows{flex:1 1 auto;min-width:0;gap:4px}
/* 출처와 버튼은 값 바로 뒤에 붙인다. 값이 길면 남은 폭까지 늘어난다 */
.path-var-row{grid-template:auto/fit-content(40%) minmax(0,max-content) auto auto;grid-template-areas:"key value meta action";justify-content:start;gap:0 14px;min-height:28px}
.path-var-row:where([data-mode="request"]){grid-template-columns:fit-content(40%) minmax(0,420px) auto auto}
.path-var-key{grid-area:key}.path-var-value-wrap{grid-area:value}.path-var-meta{grid-area:meta}.path-var-action,.path-var-action-spacer{grid-area:action}
.path-var-key{color:var(--on-2);font-size:13px}
.path-var-readonly{display:block;padding:0;height:26px;line-height:24px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;font-weight:600;color:var(--on);opacity:1}
.path-var-input{height:26px;padding:0 8px;border:0;border-radius:var(--r);background:var(--field);font-size:13px}
.path-var-input:focus{background:var(--bg);outline:2px solid var(--n-focus);outline-offset:-2px}
.path-var-meta,.path-var-env-hint{font-size:12px;color:var(--on-2)}
.path-var-action{height:26px;min-height:26px;font-size:12px;border-color:color-mix(in srgb,var(--on) 45%,var(--line));color:var(--on)}

/* 환경·기본 헤더 서랍: 요청 메서드와 무관하므로 중립. 마크업은 탭 바로 아래지만 URL 줄 다음에 놓아 출발판을 가르지 않는다 */
#mainContent{display:contents}
.split,#emptyPlaceholder,#mainContent>.empty-state{order:2}
.env-editor{order:1;padding:0;border:0;border-bottom:1px solid var(--hair);background:var(--bg)}
/* 행이 많아도 URL 줄과 편집 칸을 밀어내지 않는다. 제목과 추가 버튼은 남고 행만 스크롤된다.
   환경과 기본 헤더를 함께 열면 편집 칸의 최소 높이를 남기고 둘이 나눠 줄어든다 */
.env-editor:not(.hidden){display:flex;flex-direction:column;flex:0 1 auto;max-height:min(48vh,420px);min-height:0;overflow:hidden}
.env-editor-title{flex:none}
.env-editor-body,#defaultHeaderRows{flex:0 1 auto;min-height:0;overflow:hidden auto;overscroll-behavior:contain}
.split{min-height:min(160px,25vh)}
.env-editor.linked-focus-active{outline:2px solid var(--n-focus);outline-offset:-2px}
.env-editor-title{min-height:32px;margin:0;padding:0 var(--gx);gap:8px;background:var(--band);font-size:13px;color:var(--n-ink)}
.env-editor-name,.env-editor-name.muted{font-size:13px;font-weight:600;color:var(--n-ink)}
.env-var-count{color:var(--band-muted);font-weight:400}
.env-editor-title .btn-s{min-height:24px;border-color:var(--hair-strong);background:transparent}
.env-editor-title .rm{display:inline-grid;place-items:center;width:28px;height:24px;opacity:1!important;border-radius:var(--r);color:var(--n-ink)}
.env-editor-title :is(.rm,.btn-s):hover{background:var(--n-hover)}
.env-autosave-indicator{color:var(--n-ink)}
.env-dirty-dot{background:var(--warn)}
/* 아래 2px은 서랍을 강조하는 테두리 자리다 */
.env-editor-body{margin-bottom:2px;padding:8px var(--gx) 0;scroll-padding-bottom:42px}
.env-editor-actions{position:sticky;bottom:0;z-index:1;padding:6px 0 10px;background:var(--bg)}
.env-editor-body>p{margin:0 0 6px}
#defaultHeaderRows{padding:6px var(--gx) 0}
#addDefaultHeaderBtn{flex:none;align-self:flex-start;margin:6px var(--gx) 12px 4px}

/* ───────── 4. 선로 ───────── */
/* 선 4px, 틈 4px. 왼쪽은 출발 색 선이고, 오른쪽은 도착판이 생기면 틈까지 내려가(8px) 판과 한 덩어리가 된다.
   활성 탭이 출발판으로 흘러드는 것의 거울상 */
.divider{height:12px;background:var(--bg)}
.divider::before{top:4px;height:8px;transform:none;background:
  linear-gradient(var(--arrive),var(--arrive)) 100% 0/50% var(--rail-h) no-repeat,
  linear-gradient(var(--rail),var(--rail)) 0 0/50% 4px no-repeat}
/* 환승역: 두 색이 만나는 자리에서 선로를 끊는 단단한 막대이자 크기 조절 손잡이. 세로 가운데는 오른쪽 선로 두께를 따라간다 */
.divider-grip{width:28px;height:6px;margin-top:calc(var(--rail-h) - 4px);padding:0;border:0;border-radius:var(--r);background:var(--n-fg);box-shadow:-1px 0 0 1px var(--bg),1px 0 0 1px var(--bg);transition:width .15s var(--ease)}
.divider-grip span{display:none}
/* 전송 중에는 열차만 밝게 남긴다 */
[data-busy="true"] .divider:not(:hover,.active) .divider-grip{background:var(--muted)}
.divider:is(:hover,.active) .divider-grip{width:44px;background:var(--n-ink)}
/* 전송 중: 제품의 진행 막대를 선로 위로 올려 열차로 쓴다. 역 자리를 비워 그 아래로 지나가게 한다 */
.bullet-progress{--train:clamp(120px,18%,260px);--gap:16px;height:6px;margin:-9px 0 3px;z-index:11;background:transparent;pointer-events:none;
  --tunnel:linear-gradient(90deg,#000 calc(50% - var(--gap)),transparent 0 calc(50% + var(--gap)),#000 0);-webkit-mask:var(--tunnel);mask:var(--tunnel)}
.divider:is(:hover,.active)+.bullet-progress{--gap:24px}
.bullet-progress .bullet-glow{width:var(--train);border-radius:1px;background:var(--n-fg)}
/* 제품과 같은 이름으로 다시 정의: 열차가 길어진 만큼 화면 밖에서 출발한다 */
@keyframes bullet-run{0%{left:calc(var(--train)*-1)}100%{left:100%}}

/* ───────── 5. 요청 편집 ───────── */
.split{background:var(--bg)}
.req-area{padding:0}
.tabs{min-height:34px;padding:0 3px;gap:0;align-items:stretch;border-bottom:1px solid var(--hair)}
.tab{display:flex;align-items:baseline;line-height:33px;padding:0 9px;font-size:13px;border-radius:0;transition:color .15s}
.tab:hover{opacity:1;background:transparent;color:var(--n-ink)}
.tab.active{box-shadow:none}
.tab.active::after{display:block;left:9px;right:9px;bottom:0;height:2px;opacity:1;transform:none;background:var(--n-fg)}
.tab.active.collapsed{opacity:1;color:var(--muted)}
.tab.active.collapsed::after{opacity:.35;transform:none}
.tab:focus-visible{outline-offset:-3px}
.tab-count{margin-left:5px;font-weight:400;font-size:12px}

.request-editor-panel{padding-left:var(--gx);padding-right:var(--gx)}
.kv-section{padding-top:0;padding-bottom:8px}
/* 표: 상자 없는 셀 + 가는 줄 */
.kv-column-headings{height:26px;margin:0;gap:0;font-size:12px;border-bottom:1px solid var(--hair);color:var(--muted)}
.kv-column-check{width:22px}
.kv-column-headings .kv-column-label{padding:0 8px;line-height:26px}
.kv-column-action{width:28px}
.kv-row{gap:0;margin:0;min-height:29px;border-bottom:1px solid var(--hair)}
.kv-row:hover{background:color-mix(in srgb,var(--n-fg) 4%,transparent)}
.kv-row>input[type="checkbox"]{width:14px;margin-right:8px;accent-color:var(--n-fg)}
.kv-row input[type="text"],.kv-row input[type="password"],.kv-row input[type="text"]:focus,.kv-row input[type="password"]:focus{height:28px;padding:0 8px;border:0;border-radius:0;background:transparent;font-size:13px}
.kv-row input[type="text"]:focus,.kv-row input[type="password"]:focus{outline:2px solid var(--vscode-focusBorder);outline-offset:-2px;background:var(--bg)}
.kv-row input.js-kv-value[type]{box-shadow:inset 1px 0 0 var(--hair)}
.kv-column-label+.kv-column-label{box-shadow:inset 1px 0 0 var(--hair)}
.kv-column-headings .kv-column-label:nth-child(2),.kv-row>input[type="checkbox"]+input{flex:0 1 34%}
.kv-row>input[type="checkbox"]:not(:checked)~input:not([type="checkbox"]),.kv-row>input[type="checkbox"]:not(:checked)~.formdata-meta input{color:var(--muted)}
.kv-row .rm{width:28px;height:26px;font-size:15px;border-radius:var(--r)}
.kv-row .rm:hover{background:var(--n-hover)}
.kv-reveal,.auth-reveal{min-height:22px;margin:0 4px;padding:0 8px;border:1px solid var(--hair-strong);border-radius:var(--r);background:transparent;color:var(--n-fg);font-size:12px;cursor:pointer}
.kv-reveal:hover{background:var(--n-hover)}
.env-variable-actions{align-items:center;gap:4px!important}
.env-variable-actions .ghost-btn{min-height:22px;padding:0 8px;margin-left:4px}
.secret-state{font-size:12px;color:var(--muted);padding:0 6px}
.kv-actions{gap:4px;margin:6px 0 0 -8px}
.add-btn,.kv-actions .ghost-btn,.env-editor-actions>.ghost-btn{min-height:26px;margin:0;padding:0 8px;border:0;border-radius:var(--r);font-size:13px;line-height:26px;color:var(--n-fg);background:transparent}
.add-btn{font-weight:600}
.kv-actions .ghost-btn,.env-editor-actions>.ghost-btn{color:var(--muted)}
.add-btn:hover,.kv-actions .ghost-btn:hover,.env-editor-actions>.ghost-btn:hover{color:var(--n-ink);background:var(--n-hover);text-decoration:none}
.env-editor-actions>.add-btn{margin-left:-8px}
.bulk-editor{margin:8px 0 0;padding:0;border:0;border-radius:0;background:transparent;gap:6px}
.bulk-editor-label{opacity:1;color:var(--muted);font-weight:400}
.bulk-editor-input{border-radius:var(--r);border:1px solid var(--vscode-input-border,var(--hair-strong));background:transparent}
.bulk-editor-actions{gap:6px;justify-content:flex-start}
.default-headers-banner{margin:0;padding:0;border-bottom:1px solid var(--hair)}
.default-headers-oneline{min-height:32px}
.default-headers-summary{gap:8px;color:var(--muted);line-height:20px}
.default-headers-summary .status-strip-sep{display:none}
.default-headers-banner-title{font-size:13px;opacity:1;color:var(--n-ink)}
.default-headers-banner-copy{font-size:13px;font-weight:400}
.default-headers-oneline .ghost-btn{min-height:22px;border:0;padding:0 8px;margin-right:-8px;color:var(--n-fg)}
.default-headers-expand{padding:0 0 8px}
.default-headers-key-group{margin:0;gap:2px}
.default-headers-key-label{opacity:1;color:var(--muted);font-weight:400;font-size:12px}
.default-headers-key-list{gap:4px 16px;margin:0}
.default-header-chip{padding:0;border:0;font-size:12px}
.default-header-chip.override{padding:0;border:0;background:transparent;color:var(--warn)}

/* 종류 선택은 내용 폭만큼만 */
.body-type-select,.auth-section>select{align-self:flex-start;width:auto;min-width:148px;height:26px;margin:7px 0;padding:0 26px 1px 9px;border:1px solid var(--vscode-dropdown-border,var(--hair-strong));border-radius:var(--r);background-color:transparent;color:var(--n-fg);font-size:13px}
.body-type-select:hover,.auth-section>select:hover{background-color:var(--band)}
.js-body-panel.request-editor-panel{padding:0}
.js-body-panel>.body-type-select{margin-left:var(--gx)}
.js-body-panel>:is(.js-formdata-panel,.js-binary-panel){padding:0 var(--gx) 8px}
.js-binary-panel .kv-row,.js-binary-panel .kv-row:hover{gap:8px;margin:0!important;border:0;background:transparent}
.js-binary-panel .kv-row input.js-binary-path[type]{flex:0 1 480px;height:28px;border:1px solid var(--vscode-input-border,var(--hair-strong));border-radius:var(--r)}
.js-binary-panel .btn{min-height:28px}
.js-body-panel .body-editor{border-top:1px solid var(--hair)}
.js-body-panel .js-body,.js-body-panel .js-body-highlight{padding:7px var(--gx);border:0;border-radius:0;background:transparent;line-height:19px}
.js-body-highlight .hljs-literal .hljs-keyword{color:inherit}
.js-body-panel .js-body:focus{outline:1px solid var(--vscode-focusBorder);outline-offset:-1px}
.formdata-summary{gap:4px 16px;margin:0 0 2px}
.formdata-summary .meta-stat{padding:0;border:0;background:transparent;color:var(--muted)}
.formdata-row,.formdata-row.is-file{align-items:center;flex-wrap:nowrap;margin:0;padding:0;gap:0;border:0;border-bottom:1px solid var(--hair);border-radius:0;background:transparent}
.formdata-kind,.formdata-row.is-file .formdata-kind{flex:none;width:76px!important;min-width:0;height:28px;margin:0!important;padding:0 24px 1px 9px;border:0;border-radius:0;background-color:transparent;box-shadow:inset 1px 0 0 var(--hair);color:var(--muted);font-size:13px;font-weight:400}
.formdata-meta{flex:1 1 0;flex-wrap:nowrap;align-items:center;gap:0;width:auto;min-width:0;padding:0}
.kv-row .formdata-meta input.js-formdata-value[type]{flex:1 1 120px;width:auto;min-width:0;box-shadow:inset 1px 0 0 var(--hair)}
.formdata-row .btn{min-height:22px;height:22px;padding:0 8px!important}
.js-formdata-rows:not(:empty){border-top:1px solid var(--hair)}
.js-formdata-panel .add-btn{margin-top:6px}
.js-formdata-panel .js-add-formdata-text{margin-left:-8px}
.formdata-file-chip{min-width:0;padding:0 8px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border:0;background:transparent;color:var(--muted)}

.auth-section{padding-top:0;padding-bottom:8px}
.auth-section .auth-fields{gap:6px}
.auth-row{gap:0}
/* 라벨·입력 열과 높이는 Settings와 같다 */
.auth-row label{min-width:134px;opacity:1;color:var(--n-fg)}
.auth-section .auth-fields input,.auth-section .auth-fields select{flex:0 1 480px;min-width:0;height:26px;min-height:26px;padding:0 9px;border:1px solid var(--vscode-input-border,var(--hair-strong));border-radius:var(--r);background-color:transparent}
.auth-section .auth-fields select{padding-right:26px}
.auth-row .auth-reveal{height:26px;min-height:26px;margin-left:6px;border-color:var(--hair-strong)}

.settings-section{padding-top:0;padding-bottom:12px}
.settings-grid{grid-template-columns:repeat(auto-fit,minmax(300px,1fr));column-gap:48px}
.settings-card{padding:12px 0 8px;border-bottom:0}
.settings-group-title,.script-card-label{font-size:13px;color:var(--n-ink);margin:0 0 2px}
.settings-group-note,.script-card-note{font-size:12px;line-height:17px;color:var(--muted);margin:0 0 8px}
.settings-row{display:grid;grid-template-columns:124px auto minmax(0,1fr);gap:10px;min-height:26px;margin-bottom:6px}
.settings-label{min-width:0;opacity:1;font-size:13px;font-weight:400}
.settings-input{width:96px;height:26px;padding:0 8px;border:1px solid var(--vscode-input-border,var(--hair-strong));border-radius:var(--r);background-color:transparent}
.settings-input.settings-select{width:128px;padding-right:26px;font-family:inherit}
.settings-hint,.settings-field-meta .settings-hint{font-size:12px}
.settings-toggle{gap:9px;padding:5px 0;line-height:18px;cursor:pointer}
.settings-toggle input{margin-top:2px}
.settings-toggle>span{gap:0}
.settings-inline-note{margin-left:0;line-height:17px;color:var(--muted)}
.settings-row.risk-warning .settings-label,.settings-toggle.risk-warning>span{color:var(--warn)}
.script-help-line{align-items:baseline;line-height:32px;min-height:32px;margin:0;border-bottom:1px solid var(--hair)}
.script-help-line-copy{font-weight:400;color:var(--muted)}
.script-help-line-link{color:var(--n-fg);text-decoration:underline;text-decoration-color:var(--hair-strong);text-underline-offset:3px;font-weight:400}
.script-help-line-link:hover{color:var(--n-ink);text-decoration-color:currentColor}
.script-editor-grid{column-gap:32px;row-gap:0}
.script-card{display:flex;flex-direction:column;padding:10px 0 12px;border:0}
.script-card-actions{margin-bottom:8px}
.script-card textarea,.bulk-editor-input{font-size:13px;line-height:19px}
.script-card textarea{padding:7px 9px;border:1px solid var(--vscode-input-border,var(--hair-strong));border-radius:var(--r);background:transparent}
.empty-tab-hint{opacity:1;color:var(--muted);justify-content:flex-start;padding:12px 0}

/* ───────── 6. 도착판: 상태·주소·시각을 한 줄에 ───────── */
/* 판 높이는 44px, 글자 줄은 38px: 20px 코드와 작은 글자가 기준선을 공유하면서 옆 아이콘과 가운데가 맞는다(WS·SSE·러너도 같다) */
.res-area,.split.is-response-emphasis .res-area,.res-area.is-response-emphasis{padding:0;border-top:0;background:var(--bg)}
.res-sticky-shell{display:flex;flex-wrap:wrap;align-items:stretch;background:var(--bg);border-bottom:1px solid var(--hair)}
/* 위로 열린 메뉴가 선로(z 10·11)에 가려지지 않게 */
.res-sticky-shell{z-index:12}
.res-sticky-shell>.response-summary{min-height:44px;display:flex;flex:0 0 100%;flex-flow:row wrap;align-items:baseline;gap:0 20px;min-width:0;padding:0 var(--gx);background:var(--arrive)}
.response-summary-card{display:contents}
.response-stat-inline{flex:0 0 auto;align-items:baseline;gap:14px;overflow:visible;font-size:14px;font-weight:600;color:var(--on)}
.response-stat-inline .stat-sep{display:none}
.response-stat-inline .stat-status[class]{padding:0 4px 0 0;background:transparent;color:var(--on);font-size:20px;font-weight:700;line-height:38px}
.stat-size,.stat-format{font-weight:400}
.response-context-row{flex:1 1 0;min-width:0;flex-wrap:nowrap}
.resolved-url,.resolved-url:hover{min-width:0;padding:0;font-size:13px;color:var(--on);opacity:1}
.resolved-url.copied{color:var(--on);text-decoration:underline}
.response-timing-row{width:auto;flex:0 0 auto;margin:0;padding:0;font-size:12px;letter-spacing:0;color:var(--on-2)}
.response-timing-row .timing-flow{gap:6px;flex-wrap:nowrap}
.response-timing-row .timing-arrow,.response-timing-row .timing-prefix{opacity:1;letter-spacing:0}
.response-action-cluster{order:3;align-self:center;gap:2px;margin-left:-8px}
.response-action-cluster>:is(.pin-response-btn,.compare-btn),.response-action-cluster .js-actions-more-btn{width:28px;height:28px;min-height:28px;padding:0;justify-content:center;border:0;border-radius:var(--r);color:var(--on)}
.response-action-cluster :is(.pin-response-btn,.compare-btn) svg{color:var(--on)}
.pin-response-btn:hover,.compare-btn:hover:not(:disabled),.res-action-btn:hover:not(:disabled){background:var(--vscode-toolbar-hoverBackground)}
.response-action-cluster .compare-btn:disabled{opacity:.5}
.response-action-cluster>.pin-response-btn.pinned,.response-action-cluster>.compare-btn.ready{background:#fff;color:var(--arrive)}
.response-action-cluster>.pin-response-btn.pinned svg,.response-action-cluster>.compare-btn.ready svg{color:var(--arrive)}
.compare-active-indicator{padding:0 6px 0 0;font-size:12px;color:var(--on)}
.response-summary>.response-decoding-warning{flex:0 0 100%;order:9;padding:0 0 8px!important;color:var(--on)!important}

.res-sticky-shell>.tabs{flex:0 0 auto;border:0;min-height:34px}
.res-body-toolbar{gap:2px;padding:4px var(--gx);align-items:center}
.res-sticky-shell>.res-body-toolbar{flex:1 1 100%;min-width:0}
.res-body-toolbar .toggle-group{gap:0;margin-right:6px;border:0;border-radius:var(--r);background:var(--band)}
.res-body-toolbar .toggle-btn{height:26px;padding:0 10px;border-radius:var(--r);opacity:1;font-size:12px;color:var(--band-muted)}
.res-body-toolbar .toggle-btn:hover{opacity:1;color:var(--n-ink)}
.res-body-toolbar .toggle-btn.active{background:var(--picked);color:var(--n-ink)}
.res-body-toolbar .tb-btn{height:26px;padding:0 8px;border:0;border-radius:var(--r);opacity:1;font-size:12px;color:var(--n-fg)}
.res-body-toolbar .tb-btn:hover:not(:disabled){background:var(--n-hover)}
.res-body-toolbar .tb-btn:disabled{opacity:.45;cursor:default}
.res-body-toolbar :is(.toggle-btn,.tb-btn):focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:-2px}
.response-path-hint{padding:0 8px;border:0;font-size:12px;color:var(--muted);display:block;flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.response-search-wrap{gap:0}
.response-search-input,.response-search-input:focus{height:26px;padding:0 9px;margin-right:4px;border:1px solid var(--vscode-input-border,var(--hair-strong));border-radius:var(--r);background:transparent;font-size:12px}
.response-search-input:focus{outline:1px solid var(--vscode-focusBorder);border-color:var(--vscode-focusBorder)}
.response-search-count{min-width:0;padding:0 6px;color:var(--muted)}
.response-search-count:empty{display:none}
.response-search-wrap .tb-btn{min-width:26px;padding:0 5px}
.response-search-wrap .tb-btn.js-response-search-clear{width:28px;font-size:14px}
.response-search-wrap .tb-btn.active{background:var(--n-fg);color:var(--bg)}
.response-search-hit{background:rgba(255,210,74,.34)}
.response-search-hit.active{background:#ffd24a;color:#1b1b1b;box-shadow:none}

.json-tree,.json-body,.xml-path-body{padding:6px var(--gx) 16px;border:0;border-radius:0;background:transparent;box-shadow:none}
.json-body,.xml-path-body{line-height:20px}
.jt-toggle{width:14px;margin-right:4px;opacity:1;color:var(--muted)}
.jt-toggle .jt-chevron{font-size:16px}
.jt-row{padding:0 4px 0 0;border-radius:0}
.jt-brace,.jt-comma,.jt-ellipsis{opacity:1;color:var(--muted)}
.jt-copy-path:hover{background:var(--n-hover);color:var(--n-ink)}
.xml-path-line{border-radius:0;padding-left:0}
.xml-path-line:hover{background:var(--n-list)}

.res-headers-panel,.res-cookies-panel{padding:6px var(--gx) 16px}
.res-header-table{border-spacing:0;border-collapse:collapse}
.res-header-table thead th{height:26px;padding:0 12px 0 0;font-family:var(--vscode-font-family);font-size:12px;font-weight:400;color:var(--muted);border-bottom:1px solid var(--hair)}
.res-header-table td,.res-header-table td:first-child,.res-header-table td:last-child,.res-cookie-table td{height:28px;padding:4px 12px 4px 0;line-height:19px;border:0;border-bottom:1px solid var(--hair);border-radius:0;background:transparent}
.res-header-table tbody tr:hover td{background:color-mix(in srgb,var(--n-fg) 5%,transparent)}
.res-header-key-col{width:240px}
.res-header-key{font-weight:400;color:var(--muted)}
.res-header-value{color:var(--n-ink)}
.resolved-headers-title{padding:8px 0 2px;margin:0;font-size:13px;color:var(--n-ink)}
.resolved-headers-section{margin-bottom:8px}
.cookie-badge{padding:0;background:transparent;color:var(--muted);font-size:12px;font-weight:400}
.test-summary{gap:4px 20px;margin:6px 0 8px;align-items:baseline}
.test-badge,.test-badge.pass,.test-badge.fail,.test-badge.log{padding:0;border:0;background:transparent;font-size:13px;font-weight:600}
.test-badge.log{font-weight:400}
/* 실패가 없을 때의 0은 경고색을 쓰지 않는다 */
.test-summary.is-all-passed .test-badge.fail{color:var(--muted);font-weight:400}
.test-alert,.test-alert.pass,.test-alert.fail{margin:0 0 8px;padding:0;border:0;border-radius:0;background:transparent}
.test-alert-title{margin:0;font-size:13px}
.test-alert.fail .test-alert-title,.test-row-fail :is(.res-header-key,.res-header-value){color:var(--bad)}
.test-row-pass .res-header-value{color:var(--ok)}

/* 로딩·빈 상태·전송 오류도 도착판과 같은 자리·높이를 쓴다 */
.res-empty-shell{display:flex;flex-direction:column;padding:0}
.js-loading-summary{display:flex;align-items:center;gap:10px;min-height:44px;padding:0 var(--gx)!important;background:var(--band);font-size:16px;font-weight:600;color:var(--n-ink)}
.js-loading-summary .spinner{width:12px;height:12px;margin:0}
.elapsed-timer{margin:0;opacity:1;font-size:14px;font-weight:400;color:var(--n-ink)}
.request-stage-hint{padding:12px var(--gx) 0!important;color:var(--muted)}
.skeleton-loader{padding:14px var(--gx);gap:10px}
.skeleton-line{height:10px;border-radius:2px}
.empty-state{padding:20px var(--gx);gap:4px;min-height:0;justify-content:flex-start}
.empty-state.inline{padding:14px 0}
.empty-state .tessra-mark{display:none}
.empty-state-title{font-size:16px;line-height:22px;color:var(--n-ink)}
.empty-state-copy{line-height:19px;color:var(--muted)}
.empty-state-actions{gap:8px;margin-top:10px}
.empty-state-action{min-height:28px;padding:0 12px;border-radius:var(--r);border-color:var(--hair-strong)}
.res-empty-shell>.error-msg{min-height:44px;padding:11px var(--gx);background:var(--arrive);color:var(--on);font-size:16px;font-weight:600;line-height:22px;overflow-wrap:anywhere}
.res-empty-shell.is-error>.response-timing-row{order:1;padding:0 var(--gx) 10px;background:var(--arrive)}

/* SSE */
/* 스크롤 주체는 제품처럼 이벤트/원문 칸이다. 숨은 줄이 있어도 자리가 밀리지 않게 행을 못박는다 */
.sse-view{display:grid;grid-template:repeat(5,auto) minmax(0,1fr)/auto minmax(0,1fr);padding:0;gap:0}
.sse-view>*{grid-column:1/-1;box-sizing:border-box;min-width:0}
.sse-view>.sse-summary{grid-row:1}.sse-view>.sse-counts{grid-row:2}.sse-view>.sse-loss{grid-row:3}.sse-view>.sse-error{grid-row:4;padding:6px var(--gx) 0;color:var(--bad)}
.sse-view>.sse-toolbar{grid-area:5/1}.sse-view>.sse-raw-actions{grid-area:5/2;justify-content:flex-end}
.sse-view>.res-body-toolbar{border-bottom:1px solid var(--hair)}
.sse-view>:is(.sse-events,.sse-raw){grid-row:6}
.sse-summary{align-items:baseline;gap:14px;min-height:44px;padding:0 var(--gx);background:var(--band)}
[data-arrival]:not([data-arrival=""]) .sse-summary{background:var(--arrive)}
.js-sse-http-status{font-size:20px;font-weight:700;line-height:38px}
.js-sse-state{font-size:14px;color:var(--muted)}
.sse-counts,.sse-loss{padding:6px var(--gx) 0;font-size:12px;color:var(--muted)}
.sse-events,.sse-raw{padding:0 var(--gx) 12px}
.sse-event{padding:7px 0;border-color:var(--hair)}

/* ───────── 7. WebSocket ───────── */
.ws-console{gap:0;padding:0}
.ws-summary{position:sticky;top:0;z-index:4;align-items:baseline;min-height:44px;padding:0 var(--gx);gap:20px;border:0;background:var(--band)}
.ws-summary:is(.ws-status-open,.ws-status-error){background:var(--arrive);color:var(--on)}
.ws-summary-main{gap:9px;align-items:baseline;flex:0 0 auto}
.ws-summary .method-badge{font-size:13px;line-height:38px;color:inherit}
.ws-status-label{font-size:20px;font-weight:700;line-height:38px}
.ws-summary.ws-status-connecting{color:var(--n-ink)}
.ws-status-dot{align-self:center;width:9px;height:9px}
.ws-summary-note{flex:1 1 0;min-width:0;text-align:left;font-size:13px;line-height:18px;color:var(--muted)}
.ws-summary .res-action-btn{flex:none;align-self:center;min-height:28px;border-color:color-mix(in srgb,currentColor 50%,transparent);color:inherit}
.ws-message{grid-template-columns:148px minmax(0,1fr);gap:0;padding:5px var(--gx);border-color:var(--hair)}
.ws-message-meta{flex-direction:row;align-items:baseline;gap:10px;min-width:0}
.ws-direction{width:28px;font-size:12px;font-weight:700;line-height:19px}
.ws-message.out .ws-direction{color:var(--tessra-method-ws)}
.ws-message.in .ws-direction{color:var(--ok)}
.ws-message.system{color:var(--muted)}
.ws-message.system .ws-direction,.ws-time{color:var(--muted)}
.ws-time{font-size:12px;line-height:19px;font-family:var(--vscode-editor-font-family,monospace)}
.ws-payload{font-size:13px;line-height:19px}
.ws-empty{padding:12px var(--gx)}
.ws-console>.error-msg{padding:8px var(--gx);color:var(--bad)}

/* ───────── 8. 러너: 노선표 ───────── */
.runner-header{min-height:44px;padding:0 var(--gx);gap:6px;border:0}
.runner-header h3{min-width:0;font-size:15px;color:var(--n-ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.runner-progress{padding:0 var(--gx) 8px;opacity:1;gap:10px;font-variant-numeric:tabular-nums;color:var(--muted)}
.runner-bar{border-radius:0;background:var(--rail-idle)}
.runner-bar-fill{background:var(--n-fg)}
.runner-summary{align-items:baseline;gap:2px 20px;min-height:44px;padding:0 var(--gx);border:0;background:var(--band);font-size:13px;line-height:38px;font-variant-numeric:tabular-nums;color:var(--muted)}
.runner-summary b{font-weight:600;color:var(--ink)}
.runner-summary :is(.pass,.fail,.skip){color:inherit}
/* 결과가 정해졌을 때만 요약 줄이 도착판이 된다: 실패가 하나라도 있으면 빨강, 끝났고 모두 통과면 초록 */
.runner-overlay{--sum:var(--sf-2xx)}
.runner-overlay.has-failure{--sum:var(--sf-bad)}
.runner-overlay:is(.has-failure,.is-finished) .runner-summary{--ink:#fff;color:rgba(255,255,255,.9);background:var(--sum)}
/* 결과를 말하는 수가 맨 앞에서 가장 크다: 실패가 있으면 실패, 없으면 통과 */
.runner-summary .pass{order:-1}
.runner-overlay.has-failure .runner-summary .fail{order:-2}
.runner-overlay.has-failure .runner-summary .fail b,.runner-overlay.has-results:not(.has-failure) .runner-summary .pass b{margin-left:2px;font-size:20px;font-weight:700}
.runner-live-status{padding:10px var(--gx);border-color:var(--hair);gap:2px}
.runner-live-status.is-empty{display:none}
.runner-live-title{opacity:1;font-size:13px;color:var(--n-ink)}
.runner-live-copy{color:var(--muted)}
.runner-list{padding:6px 0 12px}
.runner-row,.runner-row.active{align-items:baseline;min-height:34px;line-height:34px;padding:0 max(var(--gx),calc(100% - 760px)) 0 40px;gap:0;border:0;background:transparent}
.runner-row:hover,.runner-row[aria-expanded="true"]{background:var(--n-list)}
.runner-row:focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:-2px}
/* 통과는 정거장과 체크로 충분하다. 수치까지 색이 있는 것은 실패 행뿐이다 */
.runner-row.pass :is(.rr-status,.rr-tests){color:var(--muted)}
.runner-row.fail .rr-name{font-weight:600}
/* 선(3px)과 정거장(13px) */
.runner-row::before,.runner-row[class*="method-"]::before{display:block;left:17px;top:0;bottom:0;width:3px;border-radius:0;opacity:1;background:var(--rail-idle)}
.runner-row:first-child::before{top:50%}
.runner-row:last-child::before{bottom:50%}
.runner-row::after{content:"";position:absolute;left:12px;top:50%;width:13px;height:13px;margin-top:-6.5px;box-sizing:border-box;border:3px solid var(--ok);border-radius:50%;background:var(--bg)}
.runner-row.fail::after{border-color:var(--bad);background:var(--bad)}
.runner-row.pending{opacity:1}
.runner-row.pending::after{border-color:var(--rail-idle)}
.runner-row .rr-idx{width:18px;margin-right:16px;text-align:right}
.runner-row .method-badge{align-items:baseline;width:68px;min-width:68px;line-height:34px}
.runner-row .rr-name{color:var(--n-ink);padding-right:12px}
.runner-row .rr-tests{padding:0;border:0;font-size:13px;margin-right:22px}
.runner-row .rr-status{min-width:36px;text-align:right}
.runner-row .rr-time{min-width:76px;margin-right:12px}
.runner-row .rr-icon{align-self:center;color:transparent;margin-right:-1px}
.runner-detail{padding:4px var(--gx) 14px 74px;border:0;background:linear-gradient(var(--rail-idle),var(--rail-idle)) 17px 0/3px 100% no-repeat;gap:10px}
.runner-detail-section-title{font-size:12px;color:var(--muted)}
.runner-assertion-row{padding:2px 0;border-radius:0;background:transparent;gap:10px}
.runner-assertion-badge,.runner-assertion-badge.pass,.runner-assertion-badge.fail{min-width:34px;padding:0;font-size:12px}
.runner-assertion-badge.pass{color:var(--ok)}
.runner-assertion-badge.fail,.runner-assertion-error,.runner-detail-error{color:var(--bad)}
.runner-assertion-name{font-weight:400}
.runner-assertion-error{padding-left:44px;font-size:12px}
.runner-request-select{padding:0 var(--gx) 10px;border-color:var(--hair);gap:4px}
.runner-request-select-head>div:first-child{display:flex;align-items:baseline;gap:12px}
.runner-request-select-title{font-size:13px}
.runner-request-select-count{color:var(--muted)}
.runner-request-select-actions{gap:2px;margin-right:-8px}
.runner-request-select-actions button{min-height:26px;padding:0 8px;border-radius:var(--r);color:var(--n-fg)}
.runner-request-select-actions button:hover{text-decoration:none;background:var(--n-hover)}
.runner-request-list{gap:0;padding:0;border:0;border-top:1px solid var(--hair);border-radius:0}
.runner-request-row{align-items:center;min-height:30px;line-height:29px;padding:0;gap:10px;border-radius:0;border-bottom:1px solid var(--hair)}
.runner-request-row input[type="checkbox"]{margin:0}
.runner-request-meta{flex-direction:row;align-items:baseline;gap:12px}
.runner-request-line{align-items:baseline;gap:0;flex:1 1 auto}
.runner-request-line .method-badge{align-items:baseline;width:68px;min-width:68px;line-height:29px}
.runner-request-name{font-size:13px}
.runner-request-path{font-size:12px;color:var(--muted)}
.runner-options{padding:12px var(--gx);gap:16px;border-color:var(--hair);grid-template-columns:repeat(auto-fit,minmax(150px,220px))}
.runner-option{color:var(--muted)}
.runner-option input[type="number"]{box-sizing:border-box;height:28px;padding:0 9px;border:1px solid var(--vscode-input-border,var(--hair-strong));border-radius:var(--r);background:transparent;color:var(--n-fg);font-size:13px}
.runner-option input[type="number"]:focus{outline:1px solid var(--vscode-focusBorder);border-color:var(--vscode-focusBorder)}
.runner-option-check{padding-bottom:0;min-height:28px;gap:9px}

/* ───────── 9. 메뉴·대화상자·알림 ───────── */
.actions-more-menu,.fmt-menu,.tab-ctx-menu,.res-ctx-menu,.var-autocomplete,.var-preview-popover{border:1px solid var(--vscode-menu-border,var(--hair-strong));border-radius:4px;background:var(--vscode-menu-background,var(--bg));box-shadow:0 2px 8px rgba(0,0,0,.28)}
.actions-more-menu,.fmt-menu,.tab-ctx-menu,.res-ctx-menu{padding:4px}
.actions-more-menu .res-action-btn,.actions-more-menu .pin-response-btn,.actions-more-menu .compare-btn{width:100%;height:28px;min-height:28px;padding:0 10px;justify-content:flex-start;border:0;border-radius:2px;color:var(--vscode-menu-foreground,var(--n-fg));font-size:13px}
.actions-more-menu .res-action-btn:hover:not(:disabled),.actions-more-menu .res-action-btn:focus-visible,.fmt-menu-item:hover,.tab-ctx-menu .ctx-item:hover,.res-ctx-menu .ctx-item:hover{background:var(--vscode-menu-selectionBackground,var(--n-hover));color:var(--vscode-menu-selectionForeground,var(--vscode-menu-foreground,var(--n-fg)))}
body.vscode-high-contrast :is(.actions-more-menu .res-action-btn:is(:hover:not(:disabled),:focus-visible),.fmt-menu-item:hover,.tab-ctx-menu .ctx-item:hover,.res-ctx-menu .ctx-item:hover),
body.vscode-high-contrast-light :is(.actions-more-menu .res-action-btn:is(:hover:not(:disabled),:focus-visible),.fmt-menu-item:hover,.tab-ctx-menu .ctx-item:hover,.res-ctx-menu .ctx-item:hover){outline:1px solid var(--vscode-menu-selectionBorder,var(--vscode-focusBorder));outline-offset:-1px}
.fmt-menu-item,.tab-ctx-menu .ctx-item,.res-ctx-menu .ctx-item{min-height:26px;box-sizing:border-box;padding:0 10px;display:flex;align-items:center;border-radius:2px;color:var(--vscode-menu-foreground,var(--n-fg))}
.fmt-menu-label{padding:4px 10px;opacity:1;font-weight:400;color:var(--muted)}
.fmt-menu-item .check{order:-1;opacity:1;width:14px;height:14px}
.fmt-menu-item .check:not(:empty){font-size:0;background:currentColor;-webkit-mask:var(--ic-check) center/14px no-repeat;mask:var(--ic-check) center/14px no-repeat}
.fmt-menu-sep{border-color:var(--vscode-menu-separatorBackground);margin:4px}
.var-autocomplete{padding:4px}
.var-autocomplete-item{padding:5px 8px;border-radius:2px}
.dirty-confirm-overlay,.body-convert-overlay{backdrop-filter:none;background:rgba(0,0,0,.5)}
.dirty-confirm-dialog,.body-convert-dialog{padding:18px 20px 16px;border:1px solid var(--vscode-editorWidget-border,var(--hair-strong));border-radius:4px;background:var(--vscode-editorWidget-background,var(--bg));box-shadow:0 4px 16px rgba(0,0,0,.36)}
.dirty-confirm-msg{line-height:20px}
.dirty-btn,.body-convert-actions .dirty-btn{min-height:28px;padding:0 12px;border-radius:var(--r);font-size:13px}
.compare-settings-dialog{box-sizing:border-box;min-width:0;width:min(560px,calc(100vw - 24px))}
.compare-settings-dialog .dirty-confirm-msg{font-size:15px;font-weight:600;color:var(--n-ink)}
.compare-settings-row label,.compare-settings-note{opacity:1;color:var(--muted)}
.compare-settings-row label.compare-settings-check{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--n-fg)}
.compare-settings-actions{margin-top:16px}
.compare-settings-input{border-radius:var(--r);border:1px solid var(--vscode-input-border,var(--hair-strong));background:transparent}
.compare-mode-chip{min-height:26px;padding:0 10px;border-color:var(--hair-strong)}
.compare-mode-chip.active{border-color:var(--n-fg);background:var(--n-fg);color:var(--bg)}
.copy-toast{border:0;border-radius:var(--r);background:var(--n-fg);color:var(--bg);box-shadow:0 2px 8px rgba(0,0,0,.3)}

/* ───────── 10. 폭 ───────── */
/* 넓을 때: 응답 탭과 도구줄을 한 줄로 두고 표의 열과 같은 가는 금으로 이동과 명령을 나눈다 */
:where(html:not(.w-max-859)) .res-sticky-shell>.res-body-toolbar{flex:1 1 0;flex-wrap:nowrap;margin-left:9px;padding-left:12px;box-shadow:inset 1px 0 0 var(--hair)}
:where(html:not(.w-max-859)) .response-search-wrap{flex:1 1 0;justify-content:flex-end}
/* 자리가 모자라면 검색칸보다 안내 문구가 먼저 줄어든다 */
:where(html:not(.w-max-999)) .response-search-wrap{flex:1 0 270px}
:where(html:not(.w-max-999)) .res-body-toolbar>:not(.response-path-hint,.response-search-wrap){flex:none;white-space:nowrap}
/* 중간·좁을 때: 도착판을 상태+동작 / 주소+시각 두 줄로 */
:where(html.w-max-999) .res-sticky-shell>.response-summary{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:0;padding-bottom:7px}
:where(html.w-max-999) .response-stat-inline .stat-status[class]{line-height:36px}
:where(html.w-max-999) .response-stat-inline{grid-column:1/3;grid-row:1}
:where(html.w-max-999) .response-action-cluster{grid-column:3;grid-row:1;align-self:start;margin:4px 0 0}
:where(html.w-max-999) .response-context-row{grid-column:1;grid-row:2;line-height:18px;padding-right:16px}
:where(html.w-max-999) .response-timing-row{grid-column:2/4;grid-row:2;justify-self:end;line-height:18px}
:where(html.w-max-999) .response-summary>.response-decoding-warning{grid-column:1/-1}
:where(html.w-max-859:not(.w-max-460)) .response-search-wrap{flex-basis:226px}
/* 한 줄에 다 놓을 폭이 모자라면 안내 문구가 먼저 빠진다 */
:where(html.w-max-999) .response-path-hint{display:none}
/* 주 버튼은 Send·Send Again·Send Message·Stop 어느 상태든 같은 폭이라 URL 칸이 움직이지 않는다 */
:where(html:not(.w-max-640)) .url-hero-actions :is(.btn-send,.btn-stop){min-width:160px}
:where(html.w-max-576) .status-strip-segments{gap:2px}
:where(html.w-max-576) .status-strip-env-count{display:none}
:where(html.w-max-640) .response-context-row .resolved-url{display:block}
:where(html.w-max-640) .res-body-toolbar .toggle-btn,:where(html.w-max-640) .res-body-toolbar .tb-btn{padding:0 7px}
:where(html.w-max-640) .response-search-wrap .tb-btn{padding:0 4px}
:where(html.w-max-640) .response-stat-inline{flex-wrap:wrap;gap:0 12px}
:where(html.w-max-640) .res-header-key-col{width:42%}
:where(html.w-max-640) .res-header-key{white-space:normal;word-break:break-word}
:where(html.w-max-640) .ws-summary{flex-wrap:wrap;gap:0 12px;padding-bottom:7px}
:where(html.w-max-640) .ws-summary-main{flex:1 1 auto}
:where(html.w-max-640) .ws-summary-note{order:3;flex:1 1 100%}
:where(html.w-max-640) .ws-message{grid-template-columns:1fr}
:where(html.w-max-640) .kv-column-headings .kv-column-label:nth-child(2),:where(html.w-max-640) .kv-row>input[type="checkbox"]+input{flex:0 1 40%}
:where(.runner-overlay.w-max-640) .runner-header{flex-wrap:wrap;padding-top:8px;padding-bottom:8px}
:where(.runner-overlay.w-max-640) .runner-header h3{flex:1 1 100%}
:where(.runner-overlay.w-max-640) .runner-summary{line-height:26px;padding-top:8px;padding-bottom:8px}
:where(html.w-max-640) .formdata-row,:where(html.w-max-640) .formdata-row.is-file{flex-wrap:wrap}
:where(html.w-max-640) .formdata-row>input.js-formdata-key[type]{flex:1 1 0}
:where(html.w-max-640) .formdata-meta{order:9;flex:1 1 calc(100% - 72px);padding-left:22px}
:where(html.w-max-640) .formdata-row .js-formdata-browse{order:10}
:where(html.w-max-640) .kv-row .formdata-meta input.js-formdata-value[type]{box-shadow:none}
:where(html.w-max-640) .path-variables{display:block}
:where(html.w-max-640) .path-variables-head{min-height:20px;padding-left:0}
:where(html.w-max-640) .path-variables-title{line-height:20px}
:where(html.w-max-460) .status-strip-segments{gap:0;margin-left:-4px}
:where(html.w-max-460) .status-strip-seg,:where(html.w-max-460) .status-strip-seg.is-env,:where(html.w-max-460) .status-strip-seg.is-warn{padding:0 4px}
:where(html.w-max-460) .url-bar{gap:6px;padding-bottom:8px}
/* 한 줄에 두면 주소가 열댓 글자만 남는다. 첫 줄은 주소, 둘째 줄은 전송 버튼이 쓴다 */
:where(html.w-max-460) .url-primary-group{flex:1 0 100%}
:where(html.w-max-460) .path-variables{margin-top:-3px}
/* 값을 넣을 자리가 먼저다: 출처는 둘째 줄로 내린다 */
:where(html.w-max-460) .path-var-row{grid-template:auto auto/fit-content(40%) minmax(0,1fr) auto;grid-template-areas:"key value action" ". meta meta";gap:0 10px}
:where(html.w-max-460) .kv-column-headings{height:22px}
:where(html.w-max-460) .kv-column-headings .kv-column-label{line-height:22px}
:where(html.w-max-460) .kv-row{min-height:26px}
:where(html.w-max-460) .kv-row input[type="text"][type],:where(html.w-max-460) .kv-row input[type="password"][type]{height:25px}
:where(html.w-max-460) .kv-actions{margin-top:2px}
/* Show와 Protect가 함께 있어도 한 줄에 들어가게 */
:where(html.w-max-460) .env-variable-row>input[type="checkbox"]+input{flex-basis:26%}
:where(html.w-max-460) .auth-row label{min-width:104px}
:where(html.w-max-460) .response-context-row{display:none}
:where(html.w-max-460) .response-timing-row{grid-column:1/-1;justify-self:start}
:where(html.w-max-460) .response-stat-inline{gap:0 9px}
:where(html.w-max-460) .response-stat-inline .stat-status[class]{font-size:18px}
:where(html.w-max-460) .response-search-input{max-width:none}
:where(.runner-overlay.w-max-460) .runner-header .btn{padding:0 8px!important}
:where(html.w-max-460) .url-action-group,:where(html.w-max-460) .url-hero-actions{flex:1 1 auto}
:where(html.w-max-460) .btn-send,:where(html.w-max-460) .btn-stop{flex:1 1 auto;justify-content:center}
:where(.runner-overlay.w-max-460) .runner-row .rr-tests{margin-right:12px}
:where(.runner-overlay.w-max-460) .runner-row .rr-time{min-width:58px;margin-right:8px}
:where(.runner-overlay.w-max-460) .runner-row .method-badge{width:52px;min-width:52px}
:where(.runner-overlay.w-max-460) .runner-row .rr-idx{margin-right:10px}
:where(.runner-overlay.w-max-460) .runner-detail{padding-left:40px}

/* ───────── 11. 움직임 줄이기: 달리는 열차 대신 선로 위 정지 표시 ───────── */
@media (prefers-reduced-motion:reduce){
  body,.req-tab,.btn-send,.btn-stop,.divider-grip,.tab,.ghost-btn,.res-action-btn{transition:none!important}
  .bullet-progress.active{background:repeating-linear-gradient(90deg,var(--n-fg) 0 14px,transparent 14px 24px)}
}

/* ───────── 12. 세로 탭: 노선이 옆으로 꺾인다 ───────── */
/* 출발판에서 내려온 선이 앞 탭들의 오른쪽 가장자리를 지나 활성 탭에서 꺾여 들어온다.
   활성 탭이 몇 번째에 있든 출발판과 한 덩어리로 이어진다 */
.tabs-layout-btn{align-self:flex-end;height:32px;margin-top:4px;background:var(--tab-plate);color:var(--n-muted)}
.tabs-layout-btn:hover{color:var(--n-ink);background:var(--plate-hover)}
.tabs-layout-btn:focus-visible{outline-offset:-3px}
[data-tab-layout="horizontal"] .add-tab{right:var(--tog)}
[data-tab-layout="horizontal"] .tab-bar .req-tab.active[class]{right:calc(var(--tog) + 32px)}
[data-tab-layout="vertical"] .tab-bar{--spine:6px;padding:0;--tab-track:transparent;--tab-thumb:var(--hair-strong)}
/* 고대비는 목록과 본문의 바탕이 같아 경계선이 있어야 나뉜다 */
[data-tab-layout="vertical"] body:is(.vscode-high-contrast,.vscode-high-contrast-light) :is(.tab-bar,.add-tab,.tabs-layout-btn){box-shadow:inset -1px 0 0 var(--hair)}
[data-tab-layout="vertical"] .tab-bar .req-tab{height:32px;margin:0;padding:0 calc(var(--spine) + 6px) 0 var(--gx);gap:7px;border-radius:0}
[data-tab-layout="vertical"] .tab-bar .req-tab.active[class]{top:0;bottom:64px;left:auto;right:auto;border-radius:0}
[data-tab-layout="vertical"] .req-tab .tab-name{max-width:none}
[data-tab-layout="vertical"] .req-tab::after,[data-tab-layout="vertical"] .req-tab:hover::after{inset:0 0 0 auto;width:var(--spine);height:auto;background:transparent;opacity:1}
[data-tab-layout="vertical"] .tab-bar .req-tab.is-before-active::after{background:var(--line);opacity:1}
/* 초점 테두리가 선에 덮이지 않게 */
[data-tab-layout="vertical"] .tab-bar .req-tab:focus-visible::after{z-index:-1}
/* 선이 탭으로 꺾이는 안쪽 모서리 */
[data-tab-layout="vertical"] .req-tab.active::before{inset:auto var(--spine) 100% auto;background:radial-gradient(circle at 0 0,transparent 7.5px,var(--line) 8px)}
[data-tab-layout="vertical"] .req-tab.active::after{display:none}
[data-tab-layout="vertical"] .add-tab{height:32px;margin:0;padding:0 var(--gx);gap:8px;border-radius:0}
[data-tab-layout="vertical"] .tabs-layout-btn{align-self:stretch;margin:auto 0 0;padding:0 var(--gx)}
/* 경로 변수를 재정의하면 힌트가 붙어 줄이 높아진다. 이름·입력·버튼은 첫 줄에 맞추고 초점 테두리는 칸 안에 그린다 */
.path-var-row{align-items:start}
.path-var-key,.path-var-meta{line-height:26px}

/* ───────── 13. color-mix를 모르는 구버전 VS Code(최소 지원 1.74) ───────── */
@supports not (color:color-mix(in srgb,#000,#fff)){
  :root{--tessra-brand:var(--tessra-brand-blue);--tessra-brand-fg:var(--vscode-foreground);--tessra-brand-soft:transparent;--tessra-brand-border:var(--tessra-brand-blue);--tessra-surface-2:rgba(128,128,128,.06);--tessra-surface-3:rgba(128,128,128,.1)}
  body{--muted:var(--vscode-descriptionForeground);--hair:rgba(128,128,128,.26);--hair-strong:rgba(128,128,128,.5);--band:rgba(128,128,128,.16);--band-muted:var(--vscode-foreground);--rail-idle:#808080;
    --solid-hover:var(--n-fg);--picked:rgba(128,128,128,.4);--plate-hover:var(--tab-plate);--warn-hover:var(--bg);--btn-hover:rgba(128,128,128,.3);--strip-rule:rgba(255,255,255,.3);--method-rule:rgba(128,128,128,.5);--send-hover:#e6e9ed;--send-press:#d3d8de}
  body:not(.vscode-light):not(.vscode-high-contrast-light){--on-2:rgba(255,255,255,.84);--on-a:rgba(255,255,255,.86);--rail:var(--line-ink)}
  body:is(.vscode-light,.vscode-high-contrast-light){--muted:var(--vscode-descriptionForeground);--band-muted:var(--vscode-foreground);--on-2:rgba(255,255,255,.93);--on-a:rgba(255,255,255,.95);--field:var(--bg);--field-hint:var(--vscode-input-placeholderForeground)}
}
`;
}
