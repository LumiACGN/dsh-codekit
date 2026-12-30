/**
 * 统一样式表（零重复选择器、三级表面明度差、对齐 DSH 原生浅/暗色阶与 Linear/Cursor/Zed 极简质感）。
 *
 * 布局层级：
 * - `--dck-bg`（L0 铬面）：顶栏（34px）、侧边栏（默认 300px）、Tab 栏、终端标题栏
 * - `--dck-surface`（L1 主舞台）：代码编辑区、激活 Tab、面包屑、终端正文
 * - `--dck-surface-2`（L2 浅层控件）：Quick Open 胶囊、分段切换轨道、输入框
 * - `--dck-elevated`（L3 浮层卡片）：Quick Open 面板、工具浮窗、菜单、悬浮卡（不透明 + 柔和多层阴影）
 */

export const STYLES = `
.dck-root,.dck-dialog-scope{color-scheme:light;--dck-bg:var(--dsw-alias-bg-base,#f6f7f9);--dck-surface:var(--dsw-alias-bg-base,#ffffff);--dck-surface-2:var(--dsw-alias-interactive-bg-hover,rgba(15,23,42,.045));--dck-surface-3:var(--dsw-alias-interactive-bg-active,rgba(15,23,42,.075));--dck-elevated:var(--dsw-specific-menu,var(--dsw-alias-bg-layer-2,#ffffff));--dck-border:var(--dsw-alias-border-l1,rgba(15,23,42,.06));--dck-border-strong:var(--dsw-alias-border-l2,rgba(15,23,42,.11));--dck-text:var(--dsw-alias-label-primary,#0f1115);--dck-dim:var(--dsw-alias-label-secondary,#61666b);--dck-faint:var(--dsw-alias-label-tertiary,#868c98);--dck-accent:var(--dsw-alias-state-business-primary,#4176e6);--dck-accent-soft:rgba(65,118,230,.12);--dck-on-primary:#ffffff;--dck-ok:var(--dsw-alias-state-success-primary,#1a7f37);--dck-warn:var(--dsw-alias-state-warn-primary,#9a6700);--dck-danger:var(--dsw-alias-state-error-primary,#cf222e);--dck-error:var(--dck-danger);--dck-hover:var(--dsw-alias-interactive-bg-hover,rgba(15,23,42,.045));--dck-active:var(--dsw-alias-interactive-bg-active,rgba(15,23,42,.075));--dck-active-line:rgba(15,23,42,.028);--dck-mask:rgba(15,23,42,.12);--dck-shadow-float:0 12px 32px rgba(15,23,42,.10),0 2px 6px rgba(15,23,42,.05);--dck-scroll-thumb:rgba(15,23,42,.14);--dck-scroll-thumb-hover:rgba(15,23,42,.28);--dck-mono:"SF Mono","JetBrains Mono",Menlo,Consolas,"Liberation Mono",monospace;--dck-radius:var(--dsw-radius-md,8px);--dck-syn-keyword:#0000ff;--dck-syn-control:#af00db;--dck-syn-string:#a31515;--dck-syn-comment:#008000;--dck-syn-number:#098658;--dck-syn-variable:#001080;--dck-syn-property:#0451a5;--dck-syn-function:#795e26;--dck-syn-type:#267f99;--dck-syn-tag:#800000;--dck-syn-attribute:#e50000;--dck-syn-operator:#383a42;--dck-syn-regexp:#811f3f;--dck-syn-meta:#9a6700;--dck-syn-invalid:#cd3131;--dck-syn-link:#0451a5;--dck-syn-inserted:#098658;--dck-syn-deleted:#cd3131;--dck-syn-heading:#0451a5;--dck-indent-guide:rgba(15,23,42,.04);--dck-indent-guide-active:rgba(15,23,42,.10)}
body[data-ds-dark-theme] .dck-root,body[data-ds-dark-theme] .dck-dialog-scope,.dck-root.dck-dark,.dck-dialog-scope.dck-dark{color-scheme:dark;--dck-bg:var(--dsw-alias-bg-base,#1b1b1e);--dck-surface:var(--dsw-alias-bg-base,#151517);--dck-surface-2:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06));--dck-surface-3:var(--dsw-alias-interactive-bg-active,rgba(255,255,255,.10));--dck-elevated:var(--dsw-specific-menu,var(--dsw-alias-bg-layer-2,#222327));--dck-border:var(--dsw-alias-border-l1,rgba(255,255,255,.07));--dck-border-strong:var(--dsw-alias-border-l2,rgba(255,255,255,.13));--dck-text:var(--dsw-alias-label-primary,#eceef2);--dck-dim:var(--dsw-alias-label-secondary,#a1a7b3);--dck-faint:var(--dsw-alias-label-tertiary,#6f7582);--dck-accent:var(--dsw-alias-state-business-primary,#7aaaff);--dck-accent-soft:rgba(122,170,255,.16);--dck-on-primary:#0f1115;--dck-ok:var(--dsw-alias-state-success-primary,#4ade80);--dck-warn:var(--dsw-alias-state-warn-primary,#fbbf24);--dck-danger:var(--dsw-alias-state-error-primary,#f87171);--dck-hover:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.055));--dck-active:var(--dsw-alias-interactive-bg-active,rgba(255,255,255,.095));--dck-active-line:rgba(255,255,255,.032);--dck-mask:rgba(0,0,0,.42);--dck-shadow-float:0 16px 40px rgba(0,0,0,.45),0 2px 8px rgba(0,0,0,.25);--dck-scroll-thumb:rgba(255,255,255,.14);--dck-scroll-thumb-hover:rgba(255,255,255,.28);--dck-syn-keyword:#569cd6;--dck-syn-control:#c586c0;--dck-syn-string:#ce9178;--dck-syn-comment:#6a9955;--dck-syn-number:#b5cea8;--dck-syn-variable:#9cdcfe;--dck-syn-property:#4fc1ff;--dck-syn-function:#dcdcaa;--dck-syn-type:#4ec9b0;--dck-syn-tag:#569cd6;--dck-syn-attribute:#9cdcfe;--dck-syn-operator:#d4d4d4;--dck-syn-regexp:#d16969;--dck-syn-meta:#d7ba7d;--dck-syn-invalid:#f44747;--dck-syn-link:#3794ff;--dck-syn-inserted:#b5cea8;--dck-syn-deleted:#f44747;--dck-syn-heading:#569cd6;--dck-indent-guide:rgba(255,255,255,.045);--dck-indent-guide-active:rgba(255,255,255,.11)}
.dck-root{position:relative;display:flex;flex-direction:column;height:100%;min-height:0;background:var(--dck-bg);color:var(--dck-text);font-size:12px;line-height:1.5;overflow:hidden;container-type:inline-size}
.dck-root,.dck-root *,.dck-dialog-scope,.dck-dialog-scope *{box-sizing:border-box}
.dck-root button,.dck-dialog-scope button{font-family:inherit}
.dck-root button:focus-visible,.dck-root [role="tab"]:focus-visible,.dck-root .dck-resizer:focus-visible,.dck-dialog-scope button:focus-visible{outline:2px solid var(--dck-accent);outline-offset:1px}
.dck-root ::selection{background:var(--dck-accent-soft)}
.dck-header{flex:none;display:flex;align-items:center;gap:8px;height:34px;padding:0 10px;border-bottom:1px solid var(--dck-border);background:var(--dck-bg)}
.dck-brand{flex:none;display:flex;align-items:center;gap:6px;min-width:0}
.dck-brand-mark{display:inline-flex;align-items:center;justify-content:center;flex:none}
.dck-brand-name{font-size:12px;font-weight:500;color:var(--dck-dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dck-quick{flex:1 1 auto;max-width:420px;min-width:110px;margin:0 auto;display:flex;align-items:center;gap:7px;height:24px;padding:0 8px;border:1px solid transparent;border-radius:7px;background:var(--dck-surface-2);color:var(--dck-dim);font:inherit;text-align:left;cursor:text;transition:border-color .12s,background .12s}
.dck-quick:hover{border-color:var(--dck-border-strong)}
.dck-quick:focus-within{border-color:var(--dck-accent);background:var(--dck-elevated)}
.dck-quick-icon{display:inline-flex;flex:none;color:var(--dck-faint)}
.dck-quick-placeholder{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dck-faint);font-size:11.5px}
.dck-kbd{flex:none;height:16px;padding:0 4px;border:1px solid var(--dck-border-strong);border-radius:4px;background:var(--dck-elevated);color:var(--dck-faint);font-family:var(--dck-mono);font-size:10px;line-height:14px;white-space:nowrap}
.dck-header-tail{flex:none;display:flex;align-items:center;gap:2px}
.dck-header .dck-tool{width:24px;height:24px}
.dck-body{flex:1;min-height:0;min-width:0;display:flex;align-items:stretch;position:relative;overflow:hidden}
.dck-unbound{justify-content:center;align-items:center}
.dck-narrow .dck-header{gap:6px;padding:0 8px}
.dck-narrow .dck-brand-name{display:none}
.dck-drawer-backdrop{position:absolute;inset:0;left:0;z-index:20;background:var(--dck-mask)}
.dck-sidebar-drawer{position:absolute;top:0;bottom:0;left:0;z-index:25;max-width:calc(100% - 16px);box-shadow:var(--dck-shadow-float)}
.dck-selection-capsule{position:fixed;z-index:45;display:inline-flex;align-items:center;gap:2px;height:26px;padding:0 4px;border:1px solid var(--dck-accent);border-radius:999px;background:var(--dck-elevated);color:var(--dck-accent);font-size:11px;font-weight:500;white-space:nowrap;box-shadow:var(--dck-shadow-float)}
.dck-capsule-btn{display:inline-flex;align-items:center;gap:4px;height:20px;padding:0 6px;border:0;border-radius:999px;background:transparent;color:inherit;font:inherit;cursor:pointer;white-space:nowrap}
.dck-capsule-btn:hover{background:var(--dck-active)}
.dck-capsule-sep{width:1px;height:13px;background:var(--dck-border-strong);flex:none}
.dck-capsule-preview{color:var(--dck-text);font-family:var(--dck-mono);font-size:10.5px}
.dck-capsule-parse{color:var(--dck-accent)}
.dck-sidebar{flex:none;display:flex;flex-direction:column;min-width:0;min-height:0;border-right:1px solid var(--dck-border);background:var(--dck-bg);overflow:hidden}
.dck-sidebar-head{flex:none;display:flex;align-items:center;gap:6px;height:34px;padding:0 8px;border-bottom:1px solid var(--dck-border);background:var(--dck-bg)}
.dck-seg{flex:none;display:inline-flex;align-items:center;gap:2px;padding:2px;border-radius:7px;background:var(--dck-surface-2)}
.dck-seg-btn{display:inline-flex;align-items:center;gap:4px;height:22px;padding:0 6px;border:0;border-radius:5px;background:transparent;color:var(--dck-dim);font:inherit;font-size:11.5px;font-weight:500;line-height:1;white-space:nowrap;cursor:pointer;transition:background .12s,color .12s}
.dck-seg-btn:hover{color:var(--dck-text)}
.dck-seg-active{background:var(--dck-elevated);color:var(--dck-text);box-shadow:0 1px 2px rgba(0,0,0,.06)}
.dck-sidebar-actions{display:flex;align-items:center;gap:2px;margin-left:auto;flex:none}
.dck-tool{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dck-dim);cursor:pointer;transition:background .1s,color .1s}
.dck-tool:hover:not(:disabled){background:var(--dck-hover);color:var(--dck-text)}
.dck-tool:disabled{opacity:.4;cursor:default}
.dck-tool.dck-on{background:var(--dck-hover);color:var(--dck-accent)}
.dck-spinning{display:inline-flex;animation:dck-spin .9s linear infinite}
.dck-sidebar-body{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.dck-resizer{flex:none;width:5px;margin-left:-3px;margin-right:-2px;position:relative;z-index:3;cursor:col-resize;background:transparent;transition:background .12s}
.dck-resizer:hover,.dck-resizer:active{background:var(--dck-border-strong)}
.dck-tree{flex:1;min-height:0;overflow:auto;padding:6px 8px 14px}
.dck-tree-inner{min-width:max-content;display:flex;flex-direction:column;gap:1px}
.dck-node{position:relative;display:block}
.dck-node-top{margin:0}
.dck-node-nested::before{content:'';position:absolute;top:0;bottom:0;left:var(--dck-guide-x,12px);width:1px;background:transparent;pointer-events:none;transition:background .15s}
.dck-tree:hover .dck-node-nested::before{background:var(--dck-indent-guide)}
.dck-row{display:flex;align-items:center;gap:6px;width:100%;height:26px;padding-top:0;padding-bottom:0;padding-right:8px;border:0;border-radius:6px;background:transparent;color:var(--dck-text);font:inherit;font-size:12px;line-height:26px;text-align:left;cursor:pointer;user-select:none;white-space:nowrap}
.dck-row:hover{background:var(--dck-hover)}
.dck-row-root{font-weight:600}
.dck-row-active{background:var(--dck-active);color:var(--dck-text)}
.dck-row-context{background:var(--dck-active);box-shadow:inset 2px 0 0 var(--dck-accent)}
.dck-row-ignored .dck-name{color:var(--dck-faint)}
.dck-inline-wrap{display:flex;flex-direction:column;padding:2px 4px}
.dck-inline-row{display:flex;align-items:center;gap:6px;height:26px;min-width:0;padding-right:6px}
.dck-inline-input{flex:1;min-width:120px;height:24px;padding:0 7px;border:1px solid var(--dck-accent);border-radius:6px;background:var(--dck-elevated);color:var(--dck-text);font:inherit;font-size:12px;outline:none;box-shadow:0 0 0 2px var(--dck-accent-soft)}
.dck-inline-input[aria-invalid="true"]{border-color:var(--dck-danger);box-shadow:0 0 0 2px rgba(207,34,46,.16)}
.dck-inline-input::placeholder{color:var(--dck-faint)}
.dck-inline-error{padding:2px 6px 2px;color:var(--dck-danger);font-size:11px;line-height:1.4;white-space:normal;word-break:break-word}
.dck-chev{flex:none;display:inline-flex;align-items:center;justify-content:center;width:12px;height:14px;color:var(--dck-faint);transition:transform .12s ease}
.dck-chev-open{transform:rotate(90deg)}
.dck-chev-file{visibility:hidden}
.dck-folder{flex:none;display:inline-flex;align-items:center;justify-content:center;color:var(--dck-dim)}
.dck-folder-root{color:var(--dck-accent)}
.dck-folder-ignored{opacity:.65}
.dck-ficon{flex:none;display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px}
.dck-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dck-ignored-badge{flex:none;padding:0 5px;border:1px solid var(--dck-border);border-radius:4px;color:var(--dck-faint);font-size:11px;line-height:16px;white-space:nowrap}
.dck-spinner{flex:none;width:12px;height:12px;border:1.5px solid var(--dck-border-strong);border-top-color:var(--dck-accent);border-radius:50%;animation:dck-spin .8s linear infinite}
.dck-row-spinner{margin-left:2px}
.dck-children{display:flex;flex-direction:column;gap:1px}
.dck-tree-message{display:flex;align-items:center;gap:6px;min-height:24px;padding-right:8px;color:var(--dck-faint);font-size:11px;line-height:1.45;white-space:normal;word-break:break-word}
.dck-tree-error{align-items:flex-start;padding-top:3px;padding-bottom:3px;color:var(--dck-danger)}
.dck-tree-error-text{flex:1;min-width:0}
.dck-link{flex:none;padding:0;border:0;background:transparent;color:var(--dck-accent);font:inherit;font-size:11px;line-height:inherit;text-decoration:underline;cursor:pointer}
.dck-link:disabled{opacity:.45;cursor:not-allowed}
.dck-banner{flex:none;display:flex;align-items:flex-start;gap:6px;margin:8px 8px 0;padding:7px 9px;border:1px solid var(--dck-danger);border-radius:7px;background:var(--dsw-alias-interactive-bg-hover-danger,rgba(207,34,46,.08));color:var(--dck-danger);font-size:11px;line-height:1.45}
.dck-banner-text{flex:1;min-width:0;word-break:break-word}
.dck-banner .dck-link{color:var(--dck-danger)}
.dck-empty{flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:24px 16px;text-align:center;color:var(--dck-dim);overflow:auto}
.dck-empty-icon{display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px;margin-bottom:2px;border:1px solid var(--dck-border);border-radius:12px;background:var(--dck-surface);color:var(--dck-dim);box-shadow:0 2px 8px rgba(0,0,0,.04)}
.dck-empty-title{font-size:13px;font-weight:600;color:var(--dck-text)}
.dck-empty-hint{max-width:240px;font-size:12px;line-height:1.55}
.dck-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:28px;padding:0 12px;border:1px solid var(--dck-border-strong);border-radius:7px;background:var(--dck-surface-2);color:var(--dck-text);font:inherit;font-size:12px;white-space:nowrap;cursor:pointer;transition:background .1s}
.dck-btn:hover:not(:disabled){background:var(--dck-hover)}
.dck-btn.dck-btn-lg{height:32px;padding:0 14px;border-radius:8px;font-weight:500}
.dck-btn.dck-btn-primary{border-color:transparent;background:var(--dsw-alias-button-primary-fill,var(--dck-accent));color:var(--dck-on-primary)}
.dck-btn.dck-btn-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,var(--dck-accent))}
.dck-btn.dck-btn-danger{border-color:var(--dck-danger);color:var(--dck-danger)}
.dck-btn.dck-btn-danger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger,rgba(207,34,46,.12))}
.dck-btn:disabled{opacity:.5;cursor:not-allowed}
.dck-editor{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;background:var(--dck-surface);overflow:hidden}
.dck-tabs{flex:none;display:flex;align-items:flex-end;gap:2px;height:34px;padding:4px 6px 0;overflow-x:auto;overflow-y:hidden;border-bottom:1px solid var(--dck-border);background:var(--dck-bg);scrollbar-width:none}
.dck-tabs::-webkit-scrollbar{display:none}
.dck-tab{position:relative;flex:none;display:inline-flex;align-items:center;gap:6px;min-width:96px;max-width:220px;height:30px;padding:0 6px 0 10px;border:0;border-radius:6px 6px 0 0;background:transparent;color:var(--dck-dim);font-size:12px;white-space:nowrap;cursor:pointer;user-select:none;transition:background .1s,color .1s}
.dck-tab:hover{background:var(--dck-hover);color:var(--dck-text)}
.dck-tab-active{background:var(--dck-elevated);color:var(--dck-text);font-weight:500;box-shadow:0 1px 0 var(--dck-elevated)}
.dck-tab-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
.dck-tab-action{position:relative;flex:none;display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px}
.dck-dirty-dot{position:absolute;width:7px;height:7px;border-radius:50%;background:var(--dck-accent);pointer-events:none;transition:opacity .12s}
.dck-tab-close{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;padding:0;border:0;border-radius:5px;background:transparent;color:var(--dck-faint);cursor:pointer;opacity:0;transition:opacity .12s,background .1s,color .1s}
.dck-tab-active .dck-tab-close,.dck-tab:hover .dck-tab-close,.dck-tab:focus-within .dck-tab-close{opacity:1}
.dck-tab-dirty .dck-tab-close{opacity:0}
.dck-tab-dirty:hover .dck-dirty-dot,.dck-tab-dirty:focus-within .dck-dirty-dot{opacity:0}
.dck-tab-dirty:hover .dck-tab-close,.dck-tab-dirty:focus-within .dck-tab-close{opacity:1}
.dck-tab-close:hover{background:var(--dck-hover);color:var(--dck-text)}
.dck-crumbs{flex:none;display:flex;align-items:center;gap:6px;height:26px;padding:0 12px;overflow:hidden;border-bottom:1px solid var(--dck-border);background:var(--dck-surface);color:var(--dck-dim);font-size:11.5px;white-space:nowrap}
.dck-crumbs-list{flex:1;min-width:0;display:flex;align-items:center;gap:3px;overflow:hidden}
.dck-crumb{flex:0 1 auto;min-width:0;max-width:220px;overflow:hidden;text-overflow:ellipsis;color:var(--dck-faint)}
.dck-crumb-last{flex:0 0 auto;max-width:none;color:var(--dck-dim);font-weight:500}
.dck-crumb-sep{flex:none;display:inline-flex;align-items:center;color:var(--dck-faint);opacity:.7}
.dck-readonly{flex:none;padding:0 2px;color:var(--dck-faint);font-size:11px;line-height:18px;font-variant-numeric:tabular-nums}
.dck-crumbs .dck-tool{width:22px;height:22px}
.dck-save-btn{flex:none}
.dck-save-btn.dck-save-dirty{color:var(--dck-accent)}
.dck-editor-body{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.dck-editor-host{flex:1;min-width:0;min-height:0;display:flex;overflow:hidden}
.dck-editor-host > div{flex:1;min-width:0;min-height:0}
.dck-editor-banner{flex:none;display:flex;align-items:center;gap:8px;padding:6px 12px;border-bottom:1px solid var(--dck-border);background:var(--dck-surface-2);color:var(--dck-dim);font-size:11px;line-height:1.45}
.dck-editor-banner.dck-warn{color:var(--dck-warn);background:var(--dsw-alias-state-warn-tertiary,var(--dck-surface-2))}
.dck-editor-banner.dck-error{color:var(--dck-danger);background:var(--dsw-alias-interactive-bg-hover-danger,rgba(207,34,46,.08));border-bottom-color:var(--dck-danger)}
.dck-editor-banner-text{flex:1;min-width:0;word-break:break-word}
.dck-welcome{flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:28px;background:var(--dck-surface);color:var(--dck-dim);text-align:center}
.dck-welcome-icon{display:inline-flex;align-items:center;justify-content:center;width:52px;height:52px;margin-bottom:2px;border:1px solid var(--dck-border);border-radius:14px;background:var(--dck-surface-2);color:var(--dck-accent);box-shadow:0 2px 8px rgba(0,0,0,.04)}
.dck-welcome-title{margin:0;font-size:15px;font-weight:600;color:var(--dck-text)}
.dck-welcome-hint{max-width:420px;margin:0;font-size:12px;line-height:1.6}
.dck-welcome-shortcut{display:inline-flex;align-items:center;gap:6px;margin-top:4px;color:var(--dck-faint);font-size:11px}
.dck-code-scroll{flex:1;min-height:0;overflow:auto;background:var(--dck-surface)}
.dck-code{width:max-content;min-width:100%;margin:0;padding:12px 16px 36px;background:var(--dck-surface);color:var(--dck-text);font-family:var(--dck-mono);font-size:12.5px;line-height:1.6;tab-size:4;white-space:pre}
.dck-code code{font:inherit}
.dck-scroll{scrollbar-width:thin;scrollbar-color:var(--dck-scroll-thumb) transparent}
.dck-scroll::-webkit-scrollbar{width:6px;height:6px}
.dck-scroll::-webkit-scrollbar-track{background:transparent}
.dck-scroll::-webkit-scrollbar-thumb{border:0;border-radius:999px;background:var(--dck-scroll-thumb)}
.dck-scroll::-webkit-scrollbar-thumb:hover{background:var(--dck-scroll-thumb-hover)}
.dck-scroll::-webkit-scrollbar-corner{background:transparent}
.dck-message{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;padding:32px 24px;overflow:auto;background:var(--dck-surface)}
.dck-message-card{display:flex;flex-direction:column;align-items:center;gap:10px;max-width:480px;text-align:center}
.dck-message-icon{display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px;margin-bottom:2px;border:1px solid var(--dck-border);border-radius:12px;background:var(--dck-surface-2);color:var(--dck-accent)}
.dck-message-icon.dck-tone-warn{color:var(--dck-warn)}
.dck-message-icon.dck-tone-error{color:var(--dck-danger)}
.dck-message-title{margin:0;font-size:13px;font-weight:600;color:var(--dck-text)}
.dck-message-detail{margin:0;font-size:12px;line-height:1.6;color:var(--dck-dim);word-break:break-word}
.dck-quick-mask{position:absolute;inset:0;z-index:60;display:flex;align-items:flex-start;justify-content:center;padding:56px 16px 16px;background:var(--dck-mask)}
.dck-quick-panel{width:min(620px,100%);max-height:min(70vh,520px);display:flex;flex-direction:column;overflow:hidden;border:1px solid var(--dck-border-strong);border-radius:12px;background:var(--dck-elevated);box-shadow:var(--dck-shadow-float)}
.dck-quick-search{display:flex;align-items:center;gap:10px;padding:12px 14px;border-bottom:1px solid var(--dck-border)}
.dck-quick-search .dck-quick-icon{color:var(--dck-dim)}
.dck-quick-search:focus-within .dck-quick-icon{color:var(--dck-accent)}
.dck-quick-input{flex:1;min-width:0;height:26px;padding:0;border:0;outline:none;background:transparent;color:var(--dck-text);font:inherit;font-size:13.5px}
.dck-quick-input::placeholder{color:var(--dck-faint)}
.dck-quick-refresh{display:inline-flex;align-items:center;justify-content:center;flex:none;width:24px;height:24px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dck-dim);cursor:pointer}
.dck-quick-refresh:hover:not(:disabled){background:var(--dck-hover);color:var(--dck-text)}
.dck-quick-refresh:disabled{opacity:.45;cursor:default}
.dck-quick-results{flex:1;min-height:56px;overflow:auto;padding:6px}
.dck-quick-results.dck-searching{opacity:.65}
.dck-quick-linehint{padding:6px 14px;border-bottom:1px solid var(--dck-border);background:var(--dck-bg);color:var(--dck-accent);font-size:11px}
.dck-quick-result{display:flex;align-items:center;gap:9px;width:100%;min-width:0;padding:7px 10px;border:0;border-radius:6px;background:transparent;color:var(--dck-text);font:inherit;text-align:left;cursor:pointer}
.dck-quick-result:hover,.dck-quick-result.dck-quick-selected{background:var(--dck-active)}
.dck-quick-result-icon{display:inline-flex;flex:none}
.dck-quick-result-main{display:flex;flex:1;flex-direction:column;gap:2px;min-width:0}
.dck-quick-result-name{display:flex;align-items:center;gap:6px;min-width:0;font-size:12.5px;font-weight:600}
.dck-quick-result-filename{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dck-quick-result-path{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dck-faint);font-size:11px}
.dck-quick-result-badge{flex:none;margin-left:auto;padding:1px 6px;border-radius:4px;background:var(--dck-hover);color:var(--dck-faint);font-size:10.5px;font-weight:400;white-space:nowrap}
.dck-quick-match{padding:0;background:transparent;color:var(--dck-accent);font-weight:700}
.dck-quick-empty{display:flex;align-items:center;justify-content:center;min-height:88px;padding:14px;color:var(--dck-dim);font-size:12px;text-align:center;word-break:break-word}
.dck-quick-empty.dck-quick-error{color:var(--dck-danger)}
.dck-quick-footer{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:7px 14px;border-top:1px solid var(--dck-border);background:var(--dck-bg);color:var(--dck-faint);font-size:11px}
.dck-quick-status{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dck-quick-keys{display:inline-flex;align-items:center;gap:8px;flex:none;white-space:nowrap}
.dck-quick-key-item{display:inline-flex;align-items:center;gap:4px}
.dck-kbd-mini{display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:17px;padding:0 4px;border:1px solid var(--dck-border-strong);border-radius:4px;background:var(--dck-elevated);color:var(--dck-dim);font-family:var(--dck-mono);font-size:10px;line-height:1}
.dck-menu-surface{position:fixed;z-index:1000;min-width:210px;max-width:min(320px,calc(100vw - 16px));max-height:calc(100vh - 16px);overflow:auto;padding:5px;border:1px solid var(--dck-border-strong);border-radius:10px;background:var(--dck-elevated);box-shadow:var(--dck-shadow-float)}
.dck-menu-item{display:flex;align-items:center;gap:9px;width:100%;height:30px;padding:0 9px;border:0;border-radius:6px;background:transparent;color:var(--dck-text);font:inherit;font-size:12.5px;line-height:20px;text-align:left;cursor:pointer;white-space:nowrap}
.dck-menu-item:hover:not(:disabled),.dck-menu-item:focus-visible{background:var(--dck-hover);outline:none}
.dck-menu-item:disabled{opacity:.45;cursor:default}
.dck-menu-icon{flex:none;display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;color:var(--dck-dim)}
.dck-menu-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
.dck-menu-shortcut{flex:none;margin-left:auto;color:var(--dck-faint);font-size:11px;line-height:16px;white-space:nowrap}
.dck-menu-sep{height:1px;margin:4px 6px;background:var(--dck-border)}
.dck-menu-danger{color:var(--dck-danger)}
.dck-menu-danger .dck-menu-icon{color:currentColor}
.dck-menu-danger:hover:not(:disabled),.dck-menu-danger:focus-visible{background:rgba(207,34,46,.08)}
.dck-mask{position:absolute;inset:0;z-index:90;display:flex;align-items:center;justify-content:center;padding:20px;background:var(--dck-mask)}
.dck-modal{width:min(460px,92%);max-height:84%;display:flex;flex-direction:column;overflow:auto;padding:20px;border:1px solid var(--dck-border-strong);border-radius:12px;background:var(--dck-elevated);box-shadow:var(--dck-shadow-float)}
.dck-modal-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px}
.dck-modal-title{margin:0;font-size:15px;font-weight:600;letter-spacing:-.01em;color:var(--dck-text)}
.dck-modal-text{margin:0 0 10px;font-size:12px;line-height:1.6;color:var(--dck-dim);word-break:break-word}
.dck-modal-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:16px;padding-top:12px;border-top:1px solid var(--dck-border)}
.dck-dialog-content{display:flex;flex-direction:column;gap:8px}
.dck-dialog-hint{margin:0;color:var(--dck-dim);font-size:12px;line-height:1.55;word-break:break-word}
.dck-danger-text{color:var(--dck-danger)}
.dck-settings-options{display:flex;flex-direction:column;gap:6px}
.dck-radio{display:flex;align-items:center;gap:10px;width:100%;padding:9px 12px;border:1px solid var(--dck-border);border-radius:10px;background:var(--dck-surface-2);color:var(--dck-text);font:inherit;font-size:12px;text-align:left;cursor:pointer;transition:background .12s,border-color .12s}
.dck-radio:hover{background:var(--dck-hover);border-color:var(--dck-border-strong)}
.dck-radio.dck-radio-active{background:var(--dck-active);border-color:var(--dck-accent)}
.dck-radio-dot{flex:none;width:14px;height:14px;border-radius:50%;border:1.5px solid var(--dck-border-strong)}
.dck-radio-dot[data-on='true']{border-color:var(--dck-accent);background:var(--dck-accent);box-shadow:inset 0 0 0 3px var(--dck-surface)}
.dck-radio-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dck-badge-ok{flex:none;font-size:11px;font-weight:500;padding:1px 7px;border-radius:999px;background:var(--dsw-alias-state-success-tertiary,rgba(26,127,55,.12));color:var(--dck-ok)}
.dck-badge-muted{flex:none;font-size:11px;font-weight:500;padding:1px 7px;border-radius:999px;background:var(--dck-surface-3);color:var(--dck-faint)}
.dck-callout{display:flex;flex-direction:column;gap:4px;padding:10px 12px;margin-top:4px;border:1px solid var(--dck-border);border-radius:10px;background:var(--dck-surface-2);color:var(--dck-dim);font-size:11px;line-height:1.55;word-break:break-word}
.dck-settings-loading{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--dck-dim)}
.dck-toasts{position:absolute;left:50%;bottom:16px;transform:translateX(-50%);z-index:80;display:flex;flex-direction:column;gap:6px;align-items:center;pointer-events:none;max-width:min(520px,90%)}
.dck-toast{pointer-events:auto;display:flex;align-items:center;gap:8px;padding:7px 12px;border-radius:8px;font-size:12px;color:var(--dsw-alias-toast-label,light-dark(#1f2328,#eef1f4));background:var(--dsw-alias-toast-bg,light-dark(#ffffff,#24292f));border:1px solid var(--dck-border-strong);box-shadow:0 8px 24px rgba(0,0,0,.2);word-break:break-word}
.dck-toast.dck-toast-success{background:light-dark(#eef8f0,#16301f);color:light-dark(#0f5c25,#b7f7c1);border-color:light-dark(#9ad3a9,#2f6b3a)}
.dck-toast.dck-toast-error{background:light-dark(#fdecec,#4a1d1f);color:light-dark(#8f1d1d,#ffd7d5);border-color:light-dark(#f0a8a4,#a33a3a)}
.dck-toast-close{flex:none;display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;padding:0;border:0;border-radius:4px;background:transparent;color:inherit;opacity:.7;cursor:pointer}
.dck-toast-close:hover{opacity:1;background:var(--dck-hover)}
.dck-search-match-temp{background:var(--dsw-alias-bg-document-selection,var(--dsw-alias-bg-multi-select,rgba(59,130,246,.22)));box-shadow:inset 0 0 0 1px var(--dck-accent);border-radius:2px}
.dck-search-pane{flex:1;min-height:0;display:flex;flex-direction:column}
.dck-search-form{flex:none;display:flex;flex-direction:column;gap:6px;padding:10px 10px 8px;border-bottom:1px solid var(--dck-border)}
.dck-search-row{display:flex;align-items:center;gap:4px;min-width:0}
.dck-search-toggle{flex:none;display:inline-flex;align-items:center;justify-content:center;width:20px;height:28px;padding:0;border:0;border-radius:5px;background:transparent;color:var(--dck-faint);cursor:pointer}
.dck-search-toggle:hover{background:var(--dck-hover);color:var(--dck-text)}
.dck-search-field{flex:1;min-width:0;display:flex;align-items:center;height:28px;padding:0 8px;border:1px solid var(--dck-border);border-radius:7px;background:var(--dsw-specific-input-major,var(--dck-surface-2))}
.dck-search-field:focus-within{border-color:var(--dck-accent);box-shadow:0 0 0 2px var(--dsw-alias-bg-multi-select,rgba(59,130,246,.16))}
.dck-search-field input{flex:1;min-width:0;height:26px;padding:0;border:0;outline:none;background:transparent;color:var(--dck-text);font:inherit;font-size:12px}
.dck-search-field input::placeholder{color:var(--dck-faint)}
.dck-search-options{display:flex;align-items:center;gap:4px;padding-left:24px;flex-wrap:wrap}
.dck-search-opt{display:inline-flex;align-items:center;justify-content:center;min-width:26px;height:22px;padding:0 6px;border:1px solid var(--dck-border);border-radius:6px;background:var(--dck-surface-2);color:var(--dck-dim);font-family:var(--dck-mono);font-size:11px;font-weight:500;line-height:20px;cursor:pointer;transition:background .1s,border-color .1s,color .1s}
.dck-search-opt:hover:not(:disabled){background:var(--dck-hover);color:var(--dck-text)}
.dck-search-opt[aria-pressed="true"],.dck-search-opt[aria-expanded="true"]{border-color:var(--dck-accent);background:var(--dck-active);color:var(--dck-accent)}
.dck-search-opt:disabled{opacity:.45;cursor:not-allowed}
.dck-search-opt-filter{margin-left:auto}
.dck-search-replace-row{padding-left:24px}
.dck-search-replace-all{flex:none;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:1px solid var(--dck-border);border-radius:7px;background:var(--dck-surface-2);color:var(--dck-accent);cursor:pointer}
.dck-search-replace-all:hover:not(:disabled){background:var(--dck-hover);border-color:var(--dck-border-strong)}
.dck-search-replace-all:disabled{opacity:.4;cursor:not-allowed}
.dck-search-filters{display:flex;flex-direction:column;gap:6px;padding:4px 0 2px 24px}
.dck-search-filter{display:flex;flex-direction:column;gap:3px;color:var(--dck-dim);font-size:11px}
.dck-search-filter .dck-search-field{height:26px}
.dck-search-filter input{height:24px;font-size:11px}
.dck-search-ignore-toggle{display:inline-flex;align-items:center;gap:6px;margin-top:2px;color:var(--dck-dim);font-size:11px;cursor:pointer}
.dck-search-ignore-toggle input{margin:0;accent-color:var(--dck-accent)}
.dck-search-notice,.dck-search-warning{margin:8px 10px 0;padding:6px 9px;border:1px solid var(--dck-border);border-radius:7px;font-size:11px;line-height:1.45;word-break:break-word;background:var(--dck-surface-2);color:var(--dck-dim)}
.dck-search-notice{border-color:var(--dck-accent);color:var(--dck-text)}
.dck-search-warning{border-color:var(--dck-warn);color:var(--dck-warn)}
.dck-search-error{margin:8px 10px 0;padding:6px 9px;border:1px solid var(--dck-danger);border-radius:7px;background:var(--dsw-alias-interactive-bg-hover-danger,rgba(207,34,46,.08));color:var(--dck-danger);font-size:11px;line-height:1.45;word-break:break-word}
.dck-search-summary{flex:none;display:flex;align-items:center;gap:6px;padding:6px 10px;border-bottom:1px solid var(--dck-border);color:var(--dck-dim);font-size:11px}
.dck-search-summary-meta{margin-left:auto;color:var(--dck-faint);font-size:11px;white-space:nowrap}
.dck-search-scope{flex:none;display:flex;align-items:center;gap:6px;margin:8px 10px 0;padding:5px 9px;border:1px solid var(--dck-border);border-radius:7px;background:var(--dck-surface-2);color:var(--dck-dim);font-size:11px;line-height:1.45}
.dck-search-scope-label{flex:1;min-width:0;word-break:break-word}
.dck-search-results{flex:1;min-height:0;overflow:auto;padding:4px 6px 14px}
.dck-search-workspace{margin-top:4px}
.dck-search-workspace-toggle{display:flex;align-items:center;gap:6px;width:100%;height:26px;padding:0 6px;border:0;border-radius:6px;background:transparent;color:var(--dck-text);font:inherit;font-size:12px;font-weight:600;text-align:left;cursor:pointer}
.dck-search-workspace-toggle:hover{background:var(--dck-hover)}
.dck-search-workspace-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dck-search-badge{flex:none;min-width:18px;padding:0 5px;border-radius:999px;background:var(--dck-surface-3);color:var(--dck-dim);font-family:var(--dck-mono);font-size:11px;line-height:16px;text-align:center;font-variant-numeric:tabular-nums}
.dck-search-file{margin-left:10px}
.dck-search-file-head{display:flex;align-items:center;gap:2px;min-width:0;border-radius:6px}
.dck-search-file-head:hover{background:var(--dck-hover)}
.dck-search-file-toggle{flex:1;min-width:0;display:flex;align-items:center;gap:6px;height:25px;padding:0 5px;border:0;border-radius:6px;background:transparent;color:var(--dck-text);font:inherit;font-size:12px;text-align:left;cursor:pointer}
.dck-search-file-name{flex:none;max-width:56%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}
.dck-search-file-path{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dck-faint);font-size:11px}
.dck-search-file-action{display:none;flex:none;align-items:center;justify-content:center;width:22px;height:22px;margin-right:2px;padding:0;border:0;border-radius:5px;background:transparent;color:var(--dck-dim);cursor:pointer}
.dck-search-file-action:hover:not(:disabled){background:var(--dck-active);color:var(--dck-accent)}
.dck-search-file-action:disabled{cursor:not-allowed;opacity:.4}
.dck-search-file-head:hover .dck-search-file-action,.dck-search-file-head:focus-within .dck-search-file-action{display:inline-flex}
.dck-search-file-matches{display:flex;flex-direction:column;margin-left:14px}
.dck-search-match-row{display:flex;align-items:center;gap:2px;min-width:0;border-radius:5px}
.dck-search-match-row:hover{background:var(--dck-hover)}
.dck-search-match{flex:1;min-width:0;display:flex;align-items:center;gap:6px;height:23px;padding:0 5px;border:0;border-radius:5px;background:transparent;color:var(--dck-text);font:inherit;font-size:11px;text-align:left;cursor:pointer}
.dck-search-line{flex:none;min-width:24px;color:var(--dck-faint);font-family:var(--dck-mono);font-size:11px;text-align:right;font-variant-numeric:tabular-nums}
.dck-search-snippet{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:pre;font-family:var(--dck-mono);font-size:11px}
.dck-search-hit{padding:0 1px;border-radius:2px;background:var(--dsw-alias-bg-document-selection,var(--dsw-alias-bg-multi-select,rgba(59,130,246,.22)));color:inherit;font-weight:700}
.dck-search-match-actions{display:none;flex:none;align-items:center;gap:1px;margin-right:2px}
.dck-search-match-row:hover .dck-search-match-actions,.dck-search-match-row:focus-within .dck-search-match-actions{display:inline-flex}
.dck-search-match-action{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;padding:0;border:0;border-radius:4px;background:transparent;color:var(--dck-dim);cursor:pointer}
.dck-search-match-action:hover:not(:disabled){background:var(--dck-active);color:var(--dck-accent)}
.dck-search-match-action:disabled{opacity:.35;cursor:not-allowed}
.dck-search-empty{display:flex;align-items:center;flex-direction:column;justify-content:center;gap:6px;min-height:140px;padding:18px 14px;color:var(--dck-dim);font-size:12px;line-height:1.55;text-align:center}
.dck-search-active-filters{max-width:100%;color:var(--dck-faint);font-size:11px;word-break:break-word}
.dck-blame-toggle{flex:none}
.dck-blame-card{position:fixed;z-index:46;width:min(360px,calc(100vw - 24px));padding:10px 12px;border:1px solid var(--dck-border-strong);border-radius:10px;background:var(--dck-elevated);color:var(--dck-text);box-shadow:var(--dck-shadow-float);font-size:12px;line-height:1.5;display:flex;flex-direction:column;gap:6px}
.dck-blame-card-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dck-blame-hash{display:inline-flex;align-items:center;gap:4px;padding:1px 6px;border:1px solid var(--dck-border-strong);border-radius:5px;background:var(--dck-surface-2);color:var(--dck-accent);font-family:var(--dck-mono);font-size:11px;cursor:pointer;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dck-blame-hash:hover{background:var(--dck-hover)}
.dck-blame-meta{color:var(--dck-dim);font-size:11px}
.dck-blame-msg{color:var(--dck-text);font-size:12px;white-space:pre-wrap;word-break:break-word;max-height:140px;overflow:auto}
.dck-blame-actions{display:flex;align-items:center;gap:6px;padding-top:4px;border-top:1px solid var(--dck-border)}
.dck-history{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;background:var(--dck-surface);overflow:hidden}
.dck-history-bar{flex:none;display:flex;align-items:center;gap:6px;padding:7px 10px;border-bottom:1px solid var(--dck-border);background:var(--dck-bg);flex-wrap:wrap}
.dck-history-search{flex:1 1 180px;min-width:120px;display:flex;align-items:center;gap:4px;height:26px;padding:0 8px;border:1px solid var(--dck-border);border-radius:6px;background:var(--dsw-specific-input-major,var(--dck-surface))}
.dck-history-search:focus-within{border-color:var(--dck-accent)}
.dck-history-search input{flex:1;min-width:0;height:24px;border:0;outline:none;background:transparent;color:var(--dck-text);font:inherit;font-size:12px}
.dck-history-select{height:26px;max-width:160px;padding:0 6px;border:1px solid var(--dck-border);border-radius:6px;background:var(--dck-surface);color:var(--dck-text);font:inherit;font-size:12px}
.dck-history-body{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.dck-history-list{flex:1 1 52%;min-height:120px;overflow:auto;display:flex;flex-direction:column}
.dck-history-row{display:flex;align-items:center;gap:10px;padding:8px 12px;border-bottom:1px solid var(--dck-border);cursor:pointer;min-width:0;transition:background .1s}
.dck-history-row:hover{background:var(--dck-hover)}
.dck-history-row-active{background:var(--dck-active);box-shadow:inset 2px 0 0 var(--dck-accent)}
.dck-history-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.dck-history-subject{font-size:12px;font-weight:500;color:var(--dck-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dck-history-meta{font-size:11px;color:var(--dck-dim);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dck-history-ops{flex:none;display:flex;align-items:center;gap:4px;flex-wrap:wrap;justify-content:flex-end}
.dck-hash-pill{display:inline-flex;align-items:center;gap:3px;height:22px;padding:0 6px;border:1px solid var(--dck-border);border-radius:5px;background:var(--dck-surface-2);color:var(--dck-dim);font-family:var(--dck-mono);font-size:11px;cursor:pointer}
.dck-hash-pill:hover{background:var(--dck-hover);color:var(--dck-text)}
.dck-hist-btn{display:inline-flex;align-items:center;justify-content:center;height:22px;padding:0 7px;border:1px solid var(--dck-border);border-radius:5px;background:var(--dck-surface);color:var(--dck-dim);font:inherit;font-size:11px;white-space:nowrap;cursor:pointer}
.dck-hist-btn:hover:not(:disabled){background:var(--dck-hover);color:var(--dck-text);border-color:var(--dck-border-strong)}
.dck-hist-btn:disabled{opacity:.45;cursor:not-allowed}
.dck-hist-btn.dck-on{border-color:var(--dck-accent);background:var(--dck-accent-soft);color:var(--dck-accent)}
.dck-hist-btn-danger{color:var(--dck-danger)}
.dck-hist-btn-danger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger,rgba(207,34,46,.1));border-color:var(--dck-danger);color:var(--dck-danger)}
.dck-history-foot{flex:none;display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:6px 12px;border-top:1px solid var(--dck-border);background:var(--dck-bg);font-size:11px;color:var(--dck-dim)}
.dck-history-page{margin-right:auto;font-variant-numeric:tabular-nums}
.dck-diff-pane{flex:1 1 48%;min-height:140px;display:flex;flex-direction:column;border-top:2px solid var(--dck-border-strong);background:var(--dck-surface);overflow:hidden}
.dck-diff-head{flex:none;display:flex;align-items:center;gap:6px;padding:5px 10px;border-bottom:1px solid var(--dck-border);background:var(--dck-bg);font-size:11px;flex-wrap:wrap}
.dck-diff-title{font-family:var(--dck-mono);color:var(--dck-text);font-weight:600;margin-right:4px}
.dck-diff-stats{color:var(--dck-faint);font-family:var(--dck-mono);margin-right:auto;font-variant-numeric:tabular-nums}
.dck-diff-scroll{flex:1;min-height:0;overflow:auto;font-family:var(--dck-mono);font-size:12px;line-height:1.55;padding:6px 0}
.dck-diff-line{padding:0 12px;white-space:pre;min-width:max-content}
.dck-diff-add{background:light-dark(rgba(26,127,55,.12),rgba(63,185,80,.16));color:light-dark(#116329,#aff5b4)}
.dck-diff-del{background:light-dark(rgba(207,34,46,.12),rgba(248,81,73,.16));color:light-dark(#82071e,#ffdcd7)}
.dck-diff-hunk{background:light-dark(rgba(9,105,218,.08),rgba(56,139,253,.14));color:var(--dck-accent)}
.dck-diff-meta{color:var(--dck-faint)}
.dck-form-field{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--dck-dim)}
.dck-form-input{height:30px;padding:0 9px;border:1px solid var(--dck-border-strong);border-radius:7px;background:var(--dsw-specific-input-major,var(--dck-surface));color:var(--dck-text);font:inherit;font-size:12px;outline:none}
.dck-form-input:focus{border-color:var(--dck-accent);box-shadow:0 0 0 2px var(--dsw-alias-bg-multi-select,rgba(59,130,246,.16))}
.dck-term-resizer{flex:none;height:5px;margin-top:-2px;margin-bottom:-3px;position:relative;z-index:4;cursor:row-resize;background:transparent;transition:background .12s}
.dck-term-resizer:hover,.dck-term-resizer:active{background:var(--dck-border-strong)}
.dck-term-drawer{flex:none;display:flex;flex-direction:column;min-height:0;max-height:calc(100% - 96px);border-top:1px solid var(--dck-border);background:var(--dck-surface);overflow:hidden}
.dck-term-drawer-hidden{display:none}
.dck-term-head{flex:none;display:flex;align-items:center;gap:6px;height:30px;padding:0 8px 0 12px;border-bottom:1px solid var(--dck-border);background:var(--dck-bg)}
.dck-term-label{flex:none;font-size:11px;font-weight:600;color:var(--dck-dim);letter-spacing:.03em}
.dck-term-tabs{flex:1;min-width:0;display:flex;align-items:center;gap:3px;overflow-x:auto;scrollbar-width:none}
.dck-term-tabs::-webkit-scrollbar{display:none}
.dck-term-tab{flex:none;display:inline-flex;align-items:center;gap:4px;height:22px;padding:0 4px 0 8px;border:1px solid transparent;border-radius:5px;background:transparent;color:var(--dck-dim);font-size:11px;cursor:pointer;white-space:nowrap}
.dck-term-tab:hover{background:var(--dck-hover);color:var(--dck-text)}
.dck-term-tab-active{border-color:transparent;background:var(--dck-elevated);color:var(--dck-text);box-shadow:0 1px 2px rgba(0,0,0,.06)}
.dck-term-tab-close{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;padding:0;border:0;border-radius:4px;background:transparent;color:var(--dck-faint);cursor:pointer}
.dck-term-tab-close:hover{background:var(--dck-hover);color:var(--dck-text)}
.dck-term-actions{flex:none;display:flex;align-items:center;gap:2px}
.dck-term-notice{flex:none;padding:3px 12px;border-bottom:1px solid var(--dck-border);background:var(--dck-surface-2);color:var(--dck-warn);font-size:11px}
.dck-term-body{flex:1;min-height:0;position:relative;overflow:hidden;padding:8px 12px;background:var(--dck-surface)}
.dck-term-host{width:100%;height:100%;overflow:hidden;background:var(--dck-surface)}
.dck-term-host .xterm-viewport{background-color:var(--dck-surface)!important}
.dck-term-host-hidden{display:none}
.dck-term-empty{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;color:var(--dck-dim);font-size:12px}
.dck-menu-sub-wrap{position:relative}
.dck-menu-sub{z-index:1001;min-width:168px}
@media (hover:none){.dck-search-file-action,.dck-search-match-actions{display:inline-flex}}
@keyframes dck-spin{to{transform:rotate(360deg)}}
@container (max-width:680px){.dck-brand-name,.dck-kbd{display:none}}
@media (prefers-reduced-motion:reduce){.dck-spinner,.dck-spinning{animation:none}.dck-chev{transition:none}}
`
