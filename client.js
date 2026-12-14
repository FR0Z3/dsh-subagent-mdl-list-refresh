/**
 * Browser half of the subagent model-route refresh.
 *
 * One settings page under Settings → Subagent model refresh, plus a card on the
 * bundle's own Plugins page. Both render the same panel, which reads and writes
 * nothing itself: it asks the Host half over the shared `/api` channel, so the
 * Session log stays the only place the decision lives.
 *
 * The bundle is a browser artifact: it registers itself through the module
 * loader and has no `export` statements of its own.
 */
window.__ModuleLoader__.load({
  id: 'dsh-subagent-models-refresh',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'dsh-subagent-models-refresh'

    /** Strings duplicated verbatim into `locale/<lang>.json`; check-locale keeps them in step. */
    const zh = {
      "title": "子代理模型刷新",
      "description": "会话在创建时记下可用的子代理模型，并在此后一直沿用这份清单。这个页面用当前的子代理设置刷新正在运行的会话。",
      "enabled": "启用",
      "enabledHint": "关闭后所有刷新都停止，包括会话恢复时的自动刷新。",
      "auto": "恢复时自动刷新",
      "autoHint": "会话再次打开时重新读取设置，只在记录的白名单过期时才写入。",
      "tool": "向模型提供刷新工具",
      "toolHint": "让模型在委派前自行比对并刷新它所在的会话。",
      "scope": "刷新范围",
      "scopeAll": "本窗口中所有已打开的会话",
      "scopeAllHint": "只刷新当前窗口里加载的会话；已关闭的会话会在下次打开时自动纠正。",
      "refresh": "刷新已打开的会话",
      "refreshHint": "只为记录的白名单与设置不一致的会话写入。",
      "refreshDry": "预览",
      "refreshDryHint": "只报告会有什么变化，不写入任何内容。",
      "busy": "处理中…",
      "resultTitle": "结果",
      "resultNone": "没有已打开的会话需要改动。",
      "resultChanged": "已更新 {count} 个会话",
      "resultCurrent": "{count} 个已是最新",
      "resultSkipped": "{count} 个已跳过",
      "resultFailed": "{count} 个失败",
      "resultTotal": "共 {count} 个已打开的会话",
      "resultDry": "预览：{count} 个会话将会变化",
      "settingAvailable": "设置授权：{routes}",
      "settingUnavailable": "子代理模型设置不可用（{reason}），无法刷新。",
      "projectionCompat": "兼容模式：较新的策略会覆盖已记录的那份。",
      "projectionDegraded": "降级运行：{reason}。只能为没有记录过白名单的会话写入。",
      "failures": "失败项",
      "commandHint": "/subagent-models 查看本会话可用的路线；/subagent-models refresh 重新读取设置。",
      "unavailable": "本窗口没有加载刷新能力。"
    }

    const en = {
      "title": "Subagent model refresh",
      "description": "A conversation records the subagent models it may use when it is created, and keeps that list for its whole life. This page refreshes the list of a running conversation from the current subagent setting.",
      "enabled": "Enabled",
      "enabledHint": "Turning this off stops every refresh, including the automatic one when a conversation resumes.",
      "auto": "Refresh on resume",
      "autoHint": "Re-read the setting when a conversation is opened again, and write only when its recorded list is out of date.",
      "tool": "Expose the refresh tool to the model",
      "toolHint": "Lets the model compare and refresh its own conversation before delegating.",
      "scope": "Refresh scope",
      "scopeAll": "Every open conversation in this window",
      "scopeAllHint": "Only conversations loaded in this window are refreshed; a closed one is corrected the next time it is opened.",
      "refresh": "Refresh open conversations",
      "refreshHint": "Writes only for conversations whose recorded list differs from the setting.",
      "refreshDry": "Preview",
      "refreshDryHint": "Report what would change without writing anything.",
      "busy": "Working…",
      "resultTitle": "Result",
      "resultNone": "No open conversation needed a change.",
      "resultChanged": "{count} conversation(s) updated",
      "resultCurrent": "{count} already current",
      "resultSkipped": "{count} skipped",
      "resultFailed": "{count} failed",
      "resultTotal": "{count} open conversation(s)",
      "resultDry": "Preview: {count} conversation(s) would change",
      "settingAvailable": "Setting authorizes: {routes}",
      "settingUnavailable": "The subagent model setting is unavailable ({reason}); nothing can be refreshed.",
      "projectionCompat": "Compatibility mode: a newer policy now wins over the recorded one.",
      "projectionDegraded": "Degraded: {reason}. Only conversations with no recorded list can be written.",
      "failures": "Failures",
      "commandHint": "/subagent-models shows what this conversation may use; /subagent-models refresh re-reads the setting.",
      "unavailable": "The refresh capability is not loaded in this window."
    }

    /** Inline styles keep the panel independent of any build pipeline. */
    const styles = {
      section: { display: 'flex', flexDirection: 'column', gap: '12px', padding: '16px 0' },
      title: { fontSize: '14px', lineHeight: '20px', fontWeight: 600, margin: 0 },
      description: { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', lineHeight: '18px', margin: 0 },
      row: {
        display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between',
        gap: '24px', padding: '12px 0', borderBottom: '0.5px solid var(--dsw-alias-border-l2)',
      },
      rowTitle: { fontSize: '14px', lineHeight: '20px' },
      rowHint: { marginTop: '4px', color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', lineHeight: '18px' },
      actions: { display: 'flex', gap: '8px', flexWrap: 'wrap' },
      button: {
        font: 'inherit', fontSize: '13px', lineHeight: '20px', padding: '4px 12px', borderRadius: '6px',
        border: '0.5px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-l1)',
        color: 'var(--dsw-alias-label-primary)', cursor: 'pointer',
      },
      buttonPrimary: {
        font: 'inherit', fontSize: '13px', lineHeight: '20px', padding: '4px 12px', borderRadius: '6px',
        border: '0.5px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-l2)',
        color: 'var(--dsw-alias-label-primary)', cursor: 'pointer', fontWeight: 600,
      },
      result: {
        marginTop: '4px', padding: '10px 12px', borderRadius: '8px',
        background: 'var(--dsw-alias-bg-l1)', border: '0.5px solid var(--dsw-alias-border-l2)',
        fontSize: '12px', lineHeight: '18px', whiteSpace: 'pre-wrap',
      },
      error: { color: 'var(--dsw-alias-label-error, #c0392b)', fontSize: '12px', lineHeight: '18px' },
      muted: { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', lineHeight: '18px' },
    }

    /** Substitute `{name}` placeholders; the locale service does not format numbers here. */
    function format(template, values) {
      return String(template).replace(/\{(\w+)\}/g, (match, key) => (
        values[key] === undefined ? match : String(values[key])
      ))
    }

    /** Read an optional service without declaring a hard injection. */
    function optional(ctx, key) {
      try {
        return ctx.get?.(key)
      } catch {
        return undefined
      }
    }

    /** Stable identities so an absent form cannot spin `useSyncExternalStore`. */
    const EMPTY_SNAPSHOT = { status: 'unavailable', writable: false }
    const NO_SUBSCRIBE = () => () => {}

    /** Subscribe to one config form store. */
    function useStore(store) {
      const subscribe = React.useCallback(listener => (store ? store.subscribe(listener) : NO_SUBSCRIBE()), [store])
      const snapshot = React.useCallback(() => (store ? store.getSnapshot() : EMPTY_SNAPSHOT), [store])
      return React.useSyncExternalStore(subscribe, snapshot)
    }

    /**
     * Read the live config form for this plugin's own row.
     *
     * `configForms.get()` takes the **Host plugin entry id**, not the package
     * name: the loader prefixes an inserted row with `include:`. Both spellings
     * are tried so the page still works if a future composition mounts the
     * package at the root instead of through an insert.
     *
     * A `plugins.bundle.config` page already owns a read/write fence and passes
     * it as `form`, which keeps both halves on one revision queue.
     */
    const NAMESPACES = [`include:${NS}`, NS]

    function useConfig(ctx, pageForm) {
      const forms = optional(ctx, 'configForms')
      const first = forms?.get?.(NAMESPACES[0])
      const second = forms?.get?.(NAMESPACES[1])
      const firstSnapshot = useStore(first)
      const secondSnapshot = useStore(second)
      const useFirst = firstSnapshot.status === 'ready'
        || (firstSnapshot.status === 'loading' && secondSnapshot.status !== 'ready')
      const store = useFirst ? first : second
      const snapshot = pageForm?.state ?? (useFirst ? firstSnapshot : secondSnapshot)
      return {
        target: pageForm ?? store,
        value: snapshot?.value ?? {},
        writable: snapshot?.writable === true,
      }
    }

    /**
     * Call the Host half over the shared API channel.
     * @param ctx - client plugin context.
     * @param payload - request body.
     * @returns the Host result value.
     */
    async function callHost(ctx, payload) {
      const connection = optional(ctx, 'connection')
      const rpc = connection?.rpc ?? optional(ctx, 'rpc')
      if (typeof rpc?.call !== 'function') throw new Error('connection is unavailable')
      const result = await rpc.call('/api', 'subagent-models-refresh/status', payload)
      if (result?.ok !== true) throw new Error(result?.error?.message ?? 'the Host refused the request')
      return result.value
    }

    /** A checkbox that matches the host's row rhythm. */
    function Toggle({ checked, disabled, label, onChange }) {
      return h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': checked === true,
        'aria-label': label,
        disabled: disabled === true,
        onClick: () => { onChange(checked !== true) },
        style: {
          flex: '0 0 auto', width: '36px', height: '20px', padding: 0, borderRadius: '999px',
          border: '0.5px solid var(--dsw-alias-border-l2)', cursor: disabled ? 'default' : 'pointer',
          background: checked === true ? 'var(--dsw-alias-brand-primary, #4a6fa5)' : 'var(--dsw-alias-bg-l2)',
          position: 'relative', transition: 'background 120ms ease',
        },
      }, h('span', {
        'aria-hidden': 'true',
        style: {
          position: 'absolute', top: '2px', left: checked === true ? '18px' : '2px',
          width: '14px', height: '14px', borderRadius: '999px', background: '#fff',
          transition: 'left 120ms ease',
        },
      }))
    }

    /** One labelled switch row. */
    function SwitchRow({ t, titleKey, hintKey, checked, disabled, onChange }) {
      return h('div', { style: styles.row },
        h('div', null,
          h('div', { style: styles.rowTitle }, t(titleKey)),
          h('div', { style: styles.rowHint }, t(hintKey)),
        ),
        h(Toggle, { checked, disabled, label: t(titleKey), onChange }),
      )
    }

    /**
     * Render the settings panel.
     * @param props - locale binding, runtime context, and the optional config fence.
     * @returns the panel element.
     */
    function Panel({ t, ctx, form }) {
      const config = useConfig(ctx, form)
      const [busy, setBusy] = React.useState(false)
      const [saving, setSaving] = React.useState(false)
      const [saveError, setSaveError] = React.useState(undefined)
      const [result, setResult] = React.useState(undefined)
      const [failure, setFailure] = React.useState(undefined)
      const [unavailable, setUnavailable] = React.useState(false)

      /** Write one field through the form's own queue. */
      const write = React.useCallback(async (key, next) => {
        if (config.target === undefined || !config.writable) {
          setSaveError(t('notWritable'))
          return
        }
        setSaving(true)
        setSaveError(undefined)
        try {
          const accepted = await config.target.mutate([{ op: 'set', path: [key], value: next }])
          if (accepted !== true) setSaveError(t('saveFailed'))
        } catch (error) {
          setSaveError(`${t('saveFailed')}: ${String(error?.message ?? error)}`)
        } finally {
          setSaving(false)
        }
      }, [config, t])

      const run = React.useCallback(async (dryRun) => {
        setBusy(true)
        setFailure(undefined)
        try {
          const value = await callHost(ctx, { dryRun })
          setResult(value)
          setUnavailable(false)
        } catch (error) {
          setUnavailable(true)
          setFailure(String(error?.message ?? error))
        } finally {
          setBusy(false)
        }
      }, [ctx])

      const controls = h('div', { style: styles.actions },
        h('button', {
          type: 'button', style: styles.buttonPrimary, disabled: busy,
          onClick: () => { void run(false) },
        }, busy ? t('busy') : t('refresh')),
        h('button', {
          type: 'button', style: styles.button, disabled: busy,
          onClick: () => { void run(true) },
        }, t('refreshDry')),
      )

      const lines = []
      if (result !== undefined) {
        const counts = result.counts ?? {}
        const changed = Array.isArray(result.changed) ? result.changed.length : 0
        lines.push(format(t('resultTotal'), { count: result.total ?? 0 }))
        if (result.dryRun === true) lines.push(format(t('resultDry'), { count: changed }))
        else if (changed === 0) lines.push(t('resultNone'))
        else lines.push(format(t('resultChanged'), { count: changed }))
        if ((counts.current ?? 0) > 0) lines.push(format(t('resultCurrent'), { count: counts.current }))
        if ((counts.skipped ?? 0) > 0) lines.push(format(t('resultSkipped'), { count: counts.skipped }))
        if ((counts.failed ?? 0) > 0) lines.push(format(t('resultFailed'), { count: counts.failed }))
        if (result.setting?.available === true) {
          lines.push(format(t('settingAvailable'), { routes: result.setting.routes }))
        } else {
          lines.push(format(t('settingUnavailable'), { reason: result.setting?.reason ?? 'unknown' }))
        }
        if (result.projection?.mode === 'compat') lines.push(t('projectionCompat'))
        else if (result.projection?.mode !== undefined) {
          lines.push(format(t('projectionDegraded'), { reason: result.projection.reason }))
        }
        for (const item of result.failures ?? []) lines.push(`· ${item.sessionId}: ${item.reason}`)
      }

      const disabled = saving || !config.writable

      return h('div', { style: styles.section },
        h('h3', { style: styles.title }, t('title')),
        h('p', { style: styles.description }, t('description')),
        h(SwitchRow, {
          t, titleKey: 'enabled', hintKey: 'enabledHint',
          checked: config.value.enabled !== false, disabled,
          onChange: (next) => { void write('enabled', next) },
        }),
        h(SwitchRow, {
          t, titleKey: 'auto', hintKey: 'autoHint',
          checked: config.value.autoRefreshOnAgentStart !== false, disabled,
          onChange: (next) => { void write('autoRefreshOnAgentStart', next) },
        }),
        h(SwitchRow, {
          t, titleKey: 'tool', hintKey: 'toolHint',
          checked: config.value.exposeTool !== false, disabled,
          onChange: (next) => { void write('exposeTool', next) },
        }),
        h('div', { style: styles.row },
          h('div', null,
            h('div', { style: styles.rowTitle }, t('scope')),
            h('div', { style: styles.rowHint }, t('scopeAllHint')),
          ),
          controls,
        ),
        h('div', { style: styles.muted }, t('refreshHint')),
        saveError === undefined ? null : h('div', { style: styles.error }, saveError),
        unavailable ? h('div', { style: styles.error }, `${t('unavailable')} ${failure ?? ''}`) : null,
        lines.length > 0
          ? h('div', { style: styles.result },
            h('div', { style: styles.rowTitle }, t('resultTitle')),
            lines.map((line, index) => h('div', { key: String(index) }, line)),
          )
          : null,
        h('div', { style: styles.muted }, t('commandHint')),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), `${NS}: dictionaries`)
        const t = ctx.locale.bind(NS)

        // Its own page in Settings, beside the other feature sections.
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: NS,
          order: 210,
          label: () => t('title'),
          locale: NS,
        }, () => h(Panel, { t, ctx })))

        // The Plugins page shows the same panel on the bundle's config tab, where
        // the owner passes a read/write config fence as `form`.
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          key: NS,
          locale: NS,
        }, props => h(Panel, { t, ctx, form: props?.form })))
      },
    }
  },
})
