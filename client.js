/**
 * CodeKit 浏览器端极轻入口壳（< 7 KiB）。
 * 启动时仅注册侧栏入口与 main 槽位占位；用户首次打开「代码浏览」时才按需加载
 * `client.panel.js`，编辑器、Quick Open、搜索与语言解析器继续逐级懒加载。
 */

window.__ModuleLoader__.load({
  id: '@lumiacgn/dsh-codekit',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const PANEL_ID = 'codekit'
    const NS = 'codekit'

    const SHELL_DICTIONARIES = {
      zh: {
        panel: '代码浏览',
        loadingPanel: '正在加载 CodeKit…',
        loadPanelError: '无法加载 CodeKit 面板：{message}',
        retry: '重试',
      },
      en: {
        panel: 'Code browsing',
        loadingPanel: 'Loading CodeKit…',
        loadPanelError: 'Failed to load CodeKit panel: {message}',
        retry: 'Retry',
      },
    }

    const PRIMITIVES = (() => {
      try {
        const loaded = require('@deepseek-ai/dsh-client-ui-primitives/client')
        return loaded !== null && typeof loaded === 'object' ? loaded : null
      } catch {
        return null
      }
    })()

    function PanelIcon({ size = 20 } = {}) {
      return h('span', {
        style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: size, height: size },
      },
      h('svg', { width: size, height: size, viewBox: '0 0 20 20', 'aria-hidden': true, focusable: 'false' },
        h('rect', { key: 'b', x: 1, y: 1, width: 18, height: 18, rx: 5, fill: 'var(--dsw-alias-brand-primary,#3b82f6)' }),
        h('path', { key: 'l', d: 'M8.1 6.4 4.9 10l3.2 3.6', fill: 'none', stroke: '#fff', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' }),
        h('path', { key: 'r', d: 'm11.9 6.4 3.2 3.6-3.2 3.6', fill: 'none', stroke: '#fff', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' }),
        h('path', { key: 's', d: 'm11.2 5.4-2.4 9.2', fill: 'none', stroke: '#fff', strokeWidth: 1.35, strokeLinecap: 'round' }),
      ))
    }

    function LazyCodekitPanel(props) {
      const loader = props.codekitLoader
      const [loaded, setLoaded] = React.useState(() => loader.current())
      const [error, setError] = React.useState(null)
      const [attempt, setAttempt] = React.useState(0)

      React.useEffect(() => {
        if (loaded !== null) return undefined
        let cancelled = false
        setError(null)
        loader.ensure()
          .then(runtime => { if (!cancelled) setLoaded(runtime) })
          .catch(reason => {
            if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason))
          })
        return () => { cancelled = true }
      }, [loader, loaded, attempt])

      if (loaded !== null) {
        return h(loaded.CodekitPanel, {
          codekit: loaded.controller,
          codekitLocale: loader.locale,
        })
      }
      const boxStyle = {
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '10px',
        height: '100%',
        padding: '24px',
        background: 'var(--dsw-alias-bg-base,#fafafa)',
        color: 'var(--dsw-alias-label-secondary,#57606a)',
        fontSize: '12px',
        textAlign: 'center',
      }
      if (error !== null) {
        return h('div', { style: boxStyle, role: 'alert' },
          h('div', { style: { color: 'var(--dsw-alias-state-error-primary,#cf222e)' } },
            loader.t('loadPanelError', { message: error })),
          h('button', {
            type: 'button',
            style: {
              height: '28px',
              padding: '0 12px',
              borderRadius: '7px',
              border: '1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.16))',
              background: 'var(--dsw-alias-bg-layer-2,#f4f4f5)',
              color: 'var(--dsw-alias-label-primary,#1f2328)',
              font: 'inherit',
              cursor: 'pointer',
            },
            onClick: () => setAttempt(value => value + 1),
          }, loader.t('retry')),
        )
      }
      return h('div', { style: boxStyle, role: 'status' }, loader.t('loadingPanel'))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, SHELL_DICTIONARIES), 'codekit: shell dictionaries')
        const shellT = ctx.locale.bind(NS)
        let disposed = false
        let runtime = null
        let pending = null

        const notify = (text, success) => {
          try {
            const menus = ctx.get?.('contextMenus')
            if (menus !== null && menus !== undefined && typeof menus.notify === 'function') {
              menus.notify(text, success)
              return true
            }
          } catch {
            // 原生通知不可用时退回面板悬浮 Toast。
          }
          return false
        }

        const loader = {
          locale: ctx.locale,
          t: (key, params) => shellT(key, params),
          current: () => runtime,
          ensure() {
            if (runtime !== null) return Promise.resolve(runtime)
            if (pending !== null) return pending
            if (typeof require?.async !== 'function') {
              return Promise.reject(new Error('panel chunk loader unavailable'))
            }
            pending = Promise.resolve()
              .then(() => require.async('./client.panel.js'))
              .then(panelModule => {
                if (disposed) throw new Error('codekit disposed')
                if (typeof panelModule?.createPanelRuntime !== 'function') {
                  throw new Error('invalid client.panel.js chunk')
                }
                runtime = panelModule.createPanelRuntime({
                  React,
                  primitives: PRIMITIVES,
                  requireAsync: specifier => require.async(specifier),
                  locale: ctx.locale,
                  notify,
                })
                return runtime
              })
              .catch(error => {
                pending = null
                throw error
              })
            return pending
          },
        }

        ctx.effect(() => () => {
          disposed = true
          if (runtime !== null) {
            runtime.dispose()
            runtime = null
          }
          pending = null
        }, 'codekit: runtime')

        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 21,
          locale: NS,
          label: () => shellT('panel'),
        }, PanelIcon))

        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
          inject: () => ({ codekitLoader: loader }),
        }, LazyCodekitPanel))
      },
    }
  },
})
