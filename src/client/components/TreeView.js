/**
 * 资源管理器文件树与内联新建/重命名行组件。
 */

export function createTreeComponents(React, { Icons, FileIcon }) {
  const h = React.createElement

  function EmptyState({ icon, title, hint, action }) {
    return h('div', { className: 'dck-empty' },
      h('span', { className: 'dck-empty-icon' }, icon),
      h('div', { className: 'dck-empty-title' }, title),
      hint === undefined ? null : h('div', { className: 'dck-empty-hint' }, hint),
      action ?? null,
    )
  }

  function TreeInlineRow({ inlineEdit, depth, kind, controller, t, inputRef }) {
    const busy = inlineEdit.busy === true
    const paddingLeft = `${8 + depth * 14}px`
    const isFolderIcon = kind === 'folder'
    return h('div', { className: 'dck-inline-wrap' },
      h('div', { className: 'dck-inline-row', style: { paddingLeft } },
        h('span', { className: 'dck-chev dck-chev-file', 'aria-hidden': true }),
        isFolderIcon
          ? h('span', { className: 'dck-folder' }, Icons.folder(false, 15))
          : h(FileIcon, { name: inlineEdit.value || 'file.txt', size: 15 }),
        h('input', {
          ref: inputRef,
          type: 'text',
          className: 'dck-inline-input',
          value: inlineEdit.value,
          placeholder: inlineEdit.mode === 'newFile' ? 'utils/format.ts' : t('inlineNameLabel'),
          'aria-label': t('inlineNameLabel'),
          'aria-invalid': inlineEdit.error !== null && inlineEdit.error !== undefined ? 'true' : undefined,
          title: t('inlineNameHint'),
          autoComplete: 'off',
          spellCheck: false,
          disabled: busy,
          onChange: event => controller.setInlineEditValue(event.target.value),
          onKeyDown: event => {
            if (event.isComposing === true || event.keyCode === 229) return
            if (event.key === 'Enter') {
              event.preventDefault()
              void controller.confirmInlineEdit()
            } else if (event.key === 'Escape') {
              event.preventDefault()
              controller.cancelInlineEdit()
            }
          },
        }),
      ),
      inlineEdit.error !== null && inlineEdit.error !== undefined
        ? h('div', {
          className: 'dck-inline-error',
          role: 'alert',
          style: { paddingLeft: `${8 + (depth + 1) * 14 + 14}px` },
        }, inlineEdit.error)
        : null,
    )
  }

  function TreeNode({ node, state, controller, t, activeTab, onTreeContextMenu, inlineInputRef }) {
    const isFile = node.kind === 'file'
    const isRoot = node.kind === 'workspace'
    const isFolder = !isFile
    const isActive = isFile && activeTab !== null
      && activeTab.workspaceId === node.workspaceId
      && activeTab.path === node.path
    const rawChildren = node.children === null
      ? []
      : node.children.map(key => state.nodes[key]).filter(Boolean)
    const children = rawChildren.filter(child => state.showIgnored || !child.ignored)
    const workspace = isRoot
      ? state.workspaces.find(item => item.id === node.workspaceId)
      : null
    const rowTitle = isRoot && workspace !== null ? workspace.path : node.path
    const contextTarget = state.contextMenu !== null
      && state.contextMenu !== undefined
      && state.contextMenu.workspaceId === node.workspaceId
      && state.contextMenu.relativePath === node.path
    const isRenamingThis = state.inlineEdit !== null
      && state.inlineEdit !== undefined
      && state.inlineEdit.mode === 'rename'
      && state.inlineEdit.workspaceId === node.workspaceId
      && state.inlineEdit.targetPath === node.path
    const isCreatingHere = state.inlineEdit !== null
      && state.inlineEdit !== undefined
      && (state.inlineEdit.mode === 'newFile' || state.inlineEdit.mode === 'newFolder')
      && state.inlineEdit.workspaceId === node.workspaceId
      && state.inlineEdit.parentPath === node.path
    const nodeClass = `dck-node${isRoot ? ' dck-node-root' : ' dck-node-nested'}`
    const guideStyle = isRoot ? undefined : { '--dck-guide-x': `${14 + (node.depth - 1) * 14}px` }
    let subtree = null
    const inlineRow = isCreatingHere
      ? h(TreeInlineRow, {
        inlineEdit: state.inlineEdit,
        depth: node.depth + 1,
        kind: state.inlineEdit.mode === 'newFolder' ? 'folder' : 'file',
        controller,
        t,
        inputRef: inlineInputRef,
      })
      : null
    if (isFolder && node.expanded) {
      if (node.error !== null) {
        subtree = h('div', {
          className: 'dck-tree-message dck-tree-error',
          style: { paddingLeft: `${8 + (node.depth + 1) * 14}px` },
        },
        h('span', { className: 'dck-tree-error-text' }, node.error),
        h('button', {
          type: 'button',
          className: 'dck-link',
          onClick: () => { void controller.retryNode(node.key) },
        }, t('retry')),
        )
      } else if (node.children === null) {
        subtree = h('div', {
          className: 'dck-tree-message',
          style: { paddingLeft: `${8 + (node.depth + 1) * 14}px` },
        },
        h('span', { className: 'dck-spinner', 'aria-hidden': true }),
        h('span', null, t('loadingFolder')),
        )
      } else if (inlineRow !== null) {
        subtree = h('div', { className: 'dck-children' },
          inlineRow,
          children.map(child => h(TreeNode, {
            key: child.key,
            node: child,
            state,
            controller,
            t,
            activeTab,
            onTreeContextMenu,
            inlineInputRef,
          })),
        )
      } else if (children.length === 0) {
        const label = rawChildren.length > 0
          ? t('onlyIgnored')
          : (isRoot ? t('emptyWorkspace') : t('emptyFolder'))
        subtree = h('div', {
          className: 'dck-tree-message',
          style: { paddingLeft: `${8 + (node.depth + 1) * 14}px` },
        }, label)
      } else {
        subtree = h('div', { className: 'dck-children' },
          children.map(child => h(TreeNode, {
            key: child.key,
            node: child,
            state,
            controller,
            t,
            activeTab,
            onTreeContextMenu,
            inlineInputRef,
          })),
        )
      }
    }
    if (isRenamingThis) {
      return h('div', { className: nodeClass, style: guideStyle },
        h(TreeInlineRow, {
          inlineEdit: state.inlineEdit,
          depth: node.depth,
          kind: isFile ? 'file' : 'folder',
          controller,
          t,
          inputRef: inlineInputRef,
        }),
        subtree,
      )
    }
    return h('div', { className: nodeClass, style: guideStyle },
      h('button', {
        type: 'button',
        className: `dck-row${isRoot ? ' dck-row-root' : ''}${isActive ? ' dck-row-active' : ''}${contextTarget ? ' dck-row-context' : ''}${node.ignored ? ' dck-row-ignored' : ''}`,
        style: { paddingLeft: `${8 + node.depth * 14}px` },
        title: rowTitle,
        'data-dck-workspace': node.workspaceId,
        'data-dck-path': node.path,
        'aria-haspopup': 'menu',
        'aria-expanded': isFolder ? Boolean(node.expanded) : undefined,
        'aria-current': isActive ? 'true' : undefined,
        onClick: () => {
          if (isFile) void controller.openFile(node)
          else controller.toggleDirectory(node.key)
        },
        onContextMenu: event => {
          event.preventDefault()
          event.stopPropagation()
          onTreeContextMenu?.(node, event)
        },
        onKeyDown: event => {
          if (event.isComposing === true || event.keyCode === 229) return
          if (event.key === 'ContextMenu' || (event.shiftKey === true && event.key === 'F10')) {
            event.preventDefault()
            event.stopPropagation()
            const rect = typeof event.currentTarget?.getBoundingClientRect === 'function'
              ? event.currentTarget.getBoundingClientRect()
              : null
            onTreeContextMenu?.(node, {
              clientX: rect?.left ?? 0,
              clientY: rect?.bottom ?? 0,
            })
          } else if (event.key === 'F2' && !isRoot) {
            event.preventDefault()
            event.stopPropagation()
            controller.beginRenameInline(node)
          } else if (event.key === 'Delete' && !isRoot) {
            event.preventDefault()
            event.stopPropagation()
            void controller.requestDeleteEntry(node)
          }
        },
      },
      h('span', { className: `dck-chev${node.expanded ? ' dck-chev-open' : ''}${isFile ? ' dck-chev-file' : ''}`, 'aria-hidden': true },
        isFolder ? Icons.chevron(12) : null,
      ),
      isFile
        ? h(FileIcon, { name: node.name, size: 15 })
        : h('span', { className: `dck-folder${isRoot ? ' dck-folder-root' : ''}${node.ignored ? ' dck-folder-ignored' : ''}` },
          Icons.folder(Boolean(node.expanded), 15),
        ),
      h('span', { className: 'dck-name' }, node.name),
      node.ignored
        ? h('span', { className: 'dck-ignored-badge', title: t('ignored') }, t('ignored'))
        : null,
      node.loading
        ? h('span', { className: 'dck-spinner dck-row-spinner', 'aria-hidden': true })
        : null,
      ),
      subtree,
    )
  }

  return { EmptyState, TreeNode }
}
