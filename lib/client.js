window.__ModuleLoader__.load({
  id: "dsh-agent-message",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
    const React = require("react");

    const name = "dsh-agent-message-client";
    const inject = ["slots", "locale"];

    /**
     * dsh-agent-message 的 Client 半区只保留插件配置页。
     * 消息卡片、队列展示与工具时间线由独立的 dsh-agent-message-ui 插件通过公开 Slot 渲染；
     * 本插件不注册任何展示位置，也不扫描或改写页面 DOM。
     */
    function apply(ctx) {
      const subscribeLocale = function (listener) { return ctx.locale.subscribe(listener); };
      const getLocaleSnapshot = function () { return ctx.locale.getSnapshot(); };

      function useLocale() {
        React.useSyncExternalStore(subscribeLocale, getLocaleSnapshot);
      }

      function uiText(zh, en) {
        return getLocaleSnapshot().active === "zh" ? zh : en;
      }

      /**
       * Host Config 表单（0.2.2 起由插件自己挂到插件页）。
       *
       * Harness 0.2.2 的插件管理页按 `plugins.bundle.config` 槽（key = 包名）在插件详情页
       * 「详细介绍」与「包含的组件」之间渲染插件包自己的配置区；配置值仍由 Harness
       * settings 文档持有，这里只负责渲染 `showTechnicalDetails` 开关并调用
       * `configForms` 的写入队列。
       */
      const CONFIG_NAMESPACE = "agent-message";
      const CONFIG_BUNDLE_KEY = "dsh-agent-message";

      function ConfigFormBody(props) {
        useLocale();
        const form = props.form;
        const subscribe = React.useCallback(function (listener) { return form.subscribe(listener); }, [form]);
        const getSnapshot = React.useCallback(function () { return form.getSnapshot(); }, [form]);
        const state = React.useSyncExternalStore(subscribe, getSnapshot);
        const [busy, setBusy] = React.useState(false);
        const [failure, setFailure] = React.useState("");

        if (state.status === "loading") {
          return React.createElement("p", { className: "agent-msg-config-hint" },
            uiText("正在读取插件配置…", "Reading plugin configuration…"));
        }
        if (state.status === "unavailable") {
          return React.createElement("p", { className: "agent-msg-config-hint" },
            uiText("当前 Harness 未向客户端暴露本插件的配置。", "This Harness does not expose this plugin's configuration to the client."));
        }

        const value = state.value ?? {};
        const checked = value.showTechnicalDetails !== false;
        const disabled = busy || state.writable === false;
        async function onChange(event) {
          const next = event.target.checked;
          setBusy(true);
          setFailure("");
          try {
            const accepted = await form.set("showTechnicalDetails", next);
            if (!accepted) setFailure(uiText("保存失败：配置文档当前不可写。", "Save failed: the settings document is not writable."));
          } catch (error) {
            setFailure(String(error?.message ?? error));
          } finally {
            setBusy(false);
          }
        }

        return React.createElement("div", { className: "agent-msg-config" }, [
          React.createElement("label", { className: "agent-msg-config-row", key: "toggle" }, [
            React.createElement("input", {
              type: "checkbox",
              checked: checked,
              disabled: disabled,
              onChange: onChange,
              key: "input"
            }),
            React.createElement("span", { key: "label" },
              uiText("在投递结果卡片中显示技术细节", "Show technical details on delivery result cards"))
          ]),
          React.createElement("p", { className: "agent-msg-config-hint", key: "hint" },
            uiText(
              "控制投递详情是否显示投递模式和目标运行状态。投递成功后，在投递详情中可查看 messageId。",
              "Show delivery mode and target runtime state in delivery details. Inbox receipts always include the message ID."
            )),
          failure === "" ? null : React.createElement("p", {
            className: "agent-msg-config-error",
            role: "alert",
            key: "error"
          }, failure)
        ]);
      }

      function DeliveryCardConfig(props) {
        useLocale();
        if (props.view !== "page") return null;
        return React.createElement("div", { className: "agent-msg-config" }, [
          React.createElement("h4", { className: "agent-msg-config-title", key: "title" },
            uiText("投递卡片", "Delivery card")),
          props.liveForm === undefined
            ? React.createElement("p", { className: "agent-msg-config-hint", key: "hint" },
              uiText("插件配置入口暂不可用。", "Plugin configuration is not available yet."))
            : React.createElement(ConfigFormBody, { form: props.liveForm, key: "form" })
        ]);
      }

      const css = `
        .agent-msg-config { display: flex; flex-direction: column; gap: 8px; }
        .agent-msg-config-title { margin: 0; font-size: 14px; font-weight: 600; line-height: 1.5; }
        .agent-msg-config-row { display: flex; align-items: center; gap: 8px; cursor: pointer; }
        .agent-msg-config-row input { cursor: pointer; }
        .agent-msg-config-hint { margin: 0; color: var(--dsw-alias-label-tertiary); font-size: 13px; line-height: 1.5; }
        .agent-msg-config-error { margin: 0; color: var(--dsw-alias-state-error-primary); font-size: 13px; line-height: 1.5; }
      `;
      let styleTag = null;
      function ensureConfigStyle() {
        if (styleTag !== null) return;
        styleTag = document.createElement("style");
        styleTag.setAttribute("data-plugin", name);
        styleTag.textContent = css;
        document.head.appendChild(styleTag);
      }
      ctx.effect(() => () => {
        if (styleTag !== null) {
          styleTag.remove();
          styleTag = null;
        }
      });
      ctx.inject(["configForms"], (scope) => {
        ensureConfigStyle();
        scope.slots.inject("plugins.bundle.config", () => scope.slots.register({
          name: "plugins.bundle.config",
          key: CONFIG_BUNDLE_KEY,
          inject: () => ({ liveForm: scope.configForms.get(CONFIG_NAMESPACE) })
        }, DeliveryCardConfig));
      });
    }

    exports.name = name;
    exports.inject = inject;
    exports.apply = apply;
    return module.exports;
  }
});
