/**
 * 统一弹层组件：未保存关闭确认、全部替换确认、删除确认与外部工具设置，
 * 全部基于 `DialogFrame`（优先 DSH 原生 Modal，异常时退回 16px 圆角毛玻璃兜底弹层）。
 */

export function createDialogs(React, { DialogFrame }) {
  const h = React.createElement

  function UnsavedCloseDialog({ pending, tabs, files, controller, returnFocusRef, t }) {
    const dirtyTabs = pending.ids
      .map(id => tabs.find(tab => tab.id === id))
      .filter(tab => tab !== undefined && files[tab.id]?.dirty === true)
    const savingTabs = pending.ids
      .map(id => tabs.find(tab => tab.id === id))
      .filter(tab => tab !== undefined && files[tab.id]?.saving === true)
    const message = savingTabs.length === 1
      ? t('closeSavingSingle', { name: savingTabs[0].name })
      : savingTabs.length > 1
        ? t('closeSavingMany', { count: savingTabs.length })
        : dirtyTabs.length === 1
          ? t('closeUnsavedSingle', { name: dirtyTabs[0].name })
          : dirtyTabs.length > 1
            ? t('closeUnsavedMany', { count: dirtyTabs.length })
            : t('closingPending')
    const confirmDisabled = savingTabs.length > 0 || dirtyTabs.length === 0
    const footer = h('div', { className: 'dck-modal-actions' },
      h('button', {
        type: 'button',
        className: 'dck-btn dck-btn-lg',
        'data-modal-autofocus': '',
        onClick: () => controller.cancelCloseTabs(),
      }, t('cancel')),
      h('button', {
        type: 'button',
        className: 'dck-btn dck-btn-lg dck-btn-danger',
        disabled: confirmDisabled,
        onClick: () => controller.confirmCloseTabs(),
      }, t('closeWithoutSaving')),
    )
    return h(DialogFrame, {
      title: t('closeUnsavedTitle'),
      description: undefined,
      closeLabel: t('cancel'),
      tone: 'warning',
      returnFocusRef,
      onClose: () => controller.cancelCloseTabs(),
      footer,
    }, h('p', { className: 'dck-modal-text' }, message))
  }

  function ReplaceConfirmDialog({ confirm, replacing, controller, returnFocusRef, t }) {
    const footer = h('div', { className: 'dck-modal-actions' },
      h('button', {
        type: 'button',
        className: 'dck-btn dck-btn-lg',
        disabled: replacing === true,
        'data-modal-autofocus': '',
        onClick: () => controller.cancelReplaceAll(),
      }, t('cancel')),
      h('button', {
        type: 'button',
        className: 'dck-btn dck-btn-lg dck-btn-danger',
        disabled: replacing === true,
        onClick: () => { void controller.confirmReplaceAll() },
      }, replacing === true ? t('searchReplaceInProgress') : t('searchReplaceAll')),
    )
    return h(DialogFrame, {
      title: t('searchReplaceConfirmTitle'),
      description: undefined,
      closeLabel: t('cancel'),
      tone: 'warning',
      busy: replacing === true,
      returnFocusRef,
      onClose: () => controller.cancelReplaceAll(),
      footer,
    }, h('p', { className: 'dck-modal-text' },
      t('searchReplaceConfirmText', { files: confirm.files, matches: confirm.matches }),
    ))
  }

  function DeleteConfirmDialog({ pending, controller, t }) {
    const permanent = pending.trashSupported !== true
    const nonEmpty = pending.kind === 'folder' && pending.nonEmpty === true
    const affected = Array.isArray(pending.affectedTabIds) ? pending.affectedTabIds.length : 0
    const dirty = Number(pending.dirtyCount) || 0
    const saving = Number(pending.savingCount) || 0
    const children = h('div', { className: 'dck-dialog-content' },
      h('p', { className: 'dck-modal-text' }, t('deleteConfirmMessage', { name: pending.name })),
      nonEmpty
        ? h('p', { className: 'dck-modal-text dck-danger-text', role: 'note' }, t('deleteNonEmptyFolder', { name: pending.name, count: pending.entryCount }))
        : null,
      h('p', { className: `dck-dialog-hint${permanent ? ' dck-danger-text' : ''}` }, t(permanent ? 'deletePermanentHint' : 'deleteToTrashHint')),
      affected > 0 ? h('p', { className: 'dck-dialog-hint' }, t('deleteOpenTabsWarning', { count: affected })) : null,
      dirty > 0 ? h('p', { className: 'dck-dialog-hint dck-danger-text' }, t('deleteUnsavedTabsWarning', { dirty })) : null,
      saving > 0 ? h('p', { className: 'dck-dialog-hint dck-danger-text', role: 'alert' }, t('deleteSavingTabsWarning', { saving })) : null,
      pending.error !== null && pending.error !== undefined
        ? h('div', { className: 'dck-search-error', role: 'alert' }, pending.error)
        : null,
    )
    const footer = h('div', { className: 'dck-modal-actions' },
      h('button', {
        type: 'button',
        className: 'dck-btn dck-btn-lg',
        disabled: pending.busy === true,
        'data-modal-autofocus': '',
        onClick: () => controller.cancelDelete(),
      }, t('cancel')),
      h('button', {
        type: 'button',
        className: 'dck-btn dck-btn-lg dck-btn-danger',
        disabled: pending.busy === true || saving > 0,
        onClick: () => { void controller.confirmDelete() },
      }, pending.busy === true ? t('deleteInProgress') : t(permanent ? 'deletePermanentAction' : 'deleteTrashAction')),
    )
    return h(DialogFrame, {
      title: t('deleteConfirmTitle'),
      description: undefined,
      closeLabel: t('cancel'),
      tone: nonEmpty || permanent ? 'warning' : undefined,
      busy: pending.busy === true,
      onClose: () => controller.cancelDelete(),
      footer,
    }, children)
  }

  function EditorSettingsDialog({ settings, terminal, controller, t }) {
    const detectedIds = new Set((settings.detected ?? []).map(item => item.id))
    const config = settings.config ?? { configured: false, valid: true, error: null, label: null }
    const shells = Array.isArray(terminal?.shells) ? terminal.shells : []
    const options = [
      ['auto', t('editorAuto'), null],
      ...(config.configured === true ? [['configured', config.label ? `${t('editorConfigured')} (${config.label})` : t('editorConfigured'), config.valid === true]] : []),
      ['vscode', t('editorVSCode'), detectedIds.has('vscode')],
      ['cursor', t('editorCursor'), detectedIds.has('cursor')],
      ['vscode-insiders', t('editorVSCodeInsiders'), detectedIds.has('vscode-insiders')],
      ['system', t('editorSystem'), null],
    ]
    const body = h('div', { className: 'dck-dialog-content' },
      settings.loading === true
        ? h('div', { className: 'dck-settings-loading' }, h('span', { className: 'dck-spinner', 'aria-hidden': true }), t('editorSettingsLoading'))
        : null,
      h('div', { className: 'dck-settings-options', role: 'radiogroup', 'aria-label': t('editorSettingsTitle') },
        options.map(([value, label, found]) => {
          const active = settings.preference === value
          return h('button', {
            key: value,
            type: 'button',
            role: 'radio',
            'aria-checked': active,
            className: `dck-radio${active ? ' dck-radio-active' : ''}`,
            onClick: () => { controller.setEditorPreference(value) },
          },
          h('span', { className: 'dck-radio-dot', 'data-on': active ? 'true' : 'false' }),
          h('span', { className: 'dck-radio-label' }, label),
          found === null ? null : h('span', { className: found ? 'dck-badge-ok' : 'dck-badge-muted' },
            t(found ? 'editorDetectedBadge' : 'editorNotDetectedBadge')),
          )
        }),
      ),
      settings.error !== null && settings.error !== undefined
        ? h('div', { className: 'dck-search-error', role: 'alert' }, settings.error)
        : null,
      h('div', { className: 'dck-callout' },
        config.configured === true
          ? h('div', { className: config.valid ? undefined : 'dck-danger-text' },
            config.valid
              ? t('editorSettingsConfigValid', { label: config.label ?? 'configured' })
              : t('editorSettingsConfigInvalid', { message: config.error ?? '' }))
          : null,
        settings.loading !== true && detectedIds.size === 0
          ? h('div', null, t('editorSettingsNoneDetected'))
          : null,
        h('div', null, t(settings.desktopService === true ? 'editorSettingsDesktopOfficial' : 'editorSettingsDesktopBuiltin')),
        h('div', null, t('editorSettingsSecurityHint')),
      ),
      shells.length > 0
        ? h('label', { className: 'dck-form-field' },
          h('span', null, t('terminalDefaultShellLabel')),
          h('select', {
            className: 'dck-form-input',
            value: terminal.selectedShell || terminal.defaultShell || shells[0].id,
            onChange: event => { controller.setTerminalShell(event.target.value) },
          }, shells.map(shell => h('option', { key: shell.id, value: shell.id }, shell.label))),
          h('span', { className: 'dck-dialog-hint' }, t('terminalDefaultShellHint')),
        )
        : null,
    )
    const footer = h('div', { className: 'dck-modal-actions' },
      h('button', {
        type: 'button',
        className: 'dck-btn dck-btn-lg dck-btn-primary',
        'data-modal-autofocus': '',
        onClick: () => controller.closeEditorSettings(),
      }, t('dialogClose')),
    )
    return h(DialogFrame, {
      title: t('editorSettingsTitle'),
      description: t('editorSettingsDescription'),
      closeLabel: t('dialogClose'),
      onClose: () => controller.closeEditorSettings(),
      footer,
    }, body)
  }

  function GitActionDialog({ action, controller, t }) {
    if (action === null || action === undefined) return null
    const isSoft = action.action === 'soft'
    const isHard = action.action === 'hard'
    const isTag = action.action === 'tag'
    const title = isSoft
      ? t('gitResetSoftTitle')
      : isHard
        ? t('gitResetHardTitle')
        : isTag
          ? t('gitTagTitle', { short: action.short })
          : t('gitBranchTitle', { short: action.short })
    const confirmLabel = isSoft
      ? t('gitResetSoftAction')
      : isHard
        ? t('gitResetHardAction')
        : isTag
          ? t('gitTagConfirm')
          : t('gitBranchConfirm')
    const body = h('div', { className: 'dck-dialog-content' },
      isSoft || isHard
        ? h('p', { className: `dck-modal-text${isHard ? ' dck-danger-text' : ''}`, role: isHard ? 'alert' : undefined },
          t(isSoft ? 'gitResetSoftDesc' : 'gitResetHardDesc', { short: action.short, subject: action.subject || '' }))
        : null,
      isTag
        ? h(React.Fragment, null,
          h('label', { className: 'dck-form-field' },
            h('span', null, t('gitTagNameLabel')),
            h('input', {
              type: 'text',
              className: 'dck-form-input',
              'data-modal-autofocus': '',
              value: action.name ?? '',
              onChange: event => controller.setGitActionField('name', event.target.value),
              onKeyDown: event => {
                if (event.key === 'Enter' && !event.isComposing) {
                  event.preventDefault()
                  void controller.confirmGitAction()
                }
              },
            }),
          ),
          h('label', { className: 'dck-form-field' },
            h('span', null, t('gitTagMessageLabel')),
            h('input', {
              type: 'text',
              className: 'dck-form-input',
              value: action.message ?? '',
              onChange: event => controller.setGitActionField('message', event.target.value),
            }),
          ),
        )
        : null,
      !isSoft && !isHard && !isTag
        ? h(React.Fragment, null,
          h('label', { className: 'dck-form-field' },
            h('span', null, t('gitBranchNameLabel')),
            h('input', {
              type: 'text',
              className: 'dck-form-input',
              'data-modal-autofocus': '',
              value: action.name ?? '',
              onChange: event => controller.setGitActionField('name', event.target.value),
              onKeyDown: event => {
                if (event.key === 'Enter' && !event.isComposing) {
                  event.preventDefault()
                  void controller.confirmGitAction()
                }
              },
            }),
          ),
          h('label', { className: 'dck-search-ignore-toggle' },
            h('input', {
              type: 'checkbox',
              checked: action.checkout === true,
              onChange: event => controller.setGitActionField('checkout', event.target.checked),
            }),
            h('span', null, t('gitBranchCheckout')),
          ),
        )
        : null,
      action.error !== null && action.error !== undefined
        ? h('div', { className: 'dck-search-error', role: 'alert' }, action.error)
        : null,
    )
    const footer = h('div', { className: 'dck-modal-actions' },
      h('button', {
        type: 'button',
        className: 'dck-btn dck-btn-lg',
        disabled: action.busy === true,
        'data-modal-autofocus': isSoft || isHard ? '' : undefined,
        onClick: () => controller.cancelGitAction(),
      }, t('cancel')),
      h('button', {
        type: 'button',
        className: `dck-btn dck-btn-lg${isHard ? ' dck-btn-danger' : ' dck-btn-primary'}`,
        disabled: action.busy === true,
        onClick: () => { void controller.confirmGitAction() },
      }, confirmLabel),
    )
    return h(DialogFrame, {
      title,
      description: undefined,
      closeLabel: t('cancel'),
      tone: isSoft || isHard ? 'warning' : undefined,
      busy: action.busy === true,
      onClose: () => controller.cancelGitAction(),
      footer,
    }, body)
  }

  return {
    UnsavedCloseDialog,
    ReplaceConfirmDialog,
    DeleteConfirmDialog,
    EditorSettingsDialog,
    GitActionDialog,
  }
}
