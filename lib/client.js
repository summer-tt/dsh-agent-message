window.__ModuleLoader__.load({
  id: "dsh-agent-message",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
    const React = require("react");

    const name = "dsh-agent-message-client";
    const inject = ["slots", "sessions", "uiWorkspace", "locale"];

    function apply(ctx) {
      const senderSelector = "[data-context-relay-sender]";
      const sessionLinks = new Set();
      const subscribeLocale = function (listener) { return ctx.locale.subscribe(listener); };
      const getLocaleSnapshot = function () { return ctx.locale.getSnapshot(); };

      function useLocale() {
        React.useSyncExternalStore(subscribeLocale, getLocaleSnapshot);
      }

      function uiText(zh, en) {
        return getLocaleSnapshot().active === "zh" ? zh : en;
      }

      const h = React.createElement;
      const relaySlots = ["conversation.chat.turn-trigger.relay", "conversation.chat.context.relay"];
      const iconPaths = {
        received: "M8 4.5h8a5 5 0 0 1 5 5v2a5 5 0 0 1-5 5h-5l-5.5 3v-3.7A5 5 0 0 1 3 11.5v-2a5 5 0 0 1 5-5ZM8 10.5h.04m3.96 0h.04m3.96 0h.04",
        sent: "m3 10 18-6-5 16-5-6-8-4Zm8 4L21 4",
        link: "M7 17 17 7M8 7h9v9",
        chevron: "m7 10 5 5 5-5",
        check: "m5 12 4 4 10-10"
      };
      const subscribeSessions = (listener) => ctx.sessions.list.subscribe(listener);

      function icon(name) {
        return h("svg", { className: "agent-msg-icon", "aria-hidden": true, viewBox: "0 0 24 24",
          fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" },
          h("path", { d: iconPaths[name] }));
      }

      // Zen scopes directory IDs by Host and leaves relay and tool IDs in the journal unchanged.
      const zenScope = /^zr~[0-9a-f]{8}~(?=.+)/;
      function targetInConversation(sessionId, target) {
        if (typeof sessionId !== "string" || !sessionId || typeof target !== "string" || !target || target.startsWith("zr~")) return "";
        const scope = zenScope.exec(sessionId)?.[0];
        if (sessionId.startsWith("zr~") && !scope) return "";
        return scope ? scope + target : target;
      }

      function navigationState(sessionId) {
        if (!sessionId || typeof ctx.uiWorkspace?.openSession !== "function") return "unavailable";
        const { phase, ids } = ctx.sessions.list.getSnapshot();
        if (phase === "pending") return "loading";
        // byId can still contain a retained row after the Host has removed its listing.
        return ids.includes(sessionId) ? "available" : "unavailable";
      }

      function navigationStatus(state) {
        return state === "loading" ? uiText("正在加载会话目录", "Loading session directory")
          : uiText("无法打开此会话", "Could not open session");
      }

      function openKnownSession(sessionId) {
        const state = navigationState(sessionId);
        if (state !== "available") return state;
        try {
          ctx.uiWorkspace.openSession(sessionId);
          return "available";
        } catch {
          return "unavailable";
        }
      }

      function useSessionTitle(id, recordedTitle, rawId, outgoing, lookupTitle) {
        const row = React.useSyncExternalStore(subscribeSessions, () => {
          const { byId } = ctx.sessions.list.getSnapshot();
          return Object.hasOwn(byId, id) ? byId[id] : undefined;
        });
        const projected = React.useSyncExternalStore(subscribeSessions, () =>
          outgoing ? ctx.sessions.list.getSnapshot().projectionsBySession?.[id]?.values?.title : undefined);
        const canLookUp = React.useSyncExternalStore(subscribeSessions, () => {
          const { phase, ids } = ctx.sessions.list.getSnapshot();
          return lookupTitle && phase === "ready" && ids.includes(id);
        });
        const isTitle = (name) => typeof name === "string" && name.trim() && name !== id && name !== rawId;
        const title = outgoing ? [row?.title, projected].find(isTitle) : row?.displayTitle || row?.title || recordedTitle;
        React.useEffect(() => {
          if (!outgoing || !canLookUp || title || typeof ctx.sessions.refreshProjections !== "function") return;
          // The directory owns caching, authorization, and publication of the response.
          void ctx.sessions.refreshProjections(id).catch(() => {});
        }, [id, title, outgoing, canLookUp]);
        const fallback = [recordedTitle, row?.displayTitle].find(isTitle);
        return title || fallback || rawId || id;
      }

      function SessionName({ id, title, sender }) {
        const label = sender ? uiText("打开发送方会话", "Open sender session") : uiText("打开目标会话", "Open target session");
        const [failedId, setFailedId] = React.useState(null);
        const state = React.useSyncExternalStore(subscribeSessions, () => navigationState(id));
        if (!title) return h("span", null, uiText("目标会话", "target session"));
        function open() {
          setFailedId(openKnownSession(id) === "available" ? null : id);
        }
        const status = state === "available" && failedId !== id ? "" : navigationStatus(state);
        return h(React.Fragment, null,
          state === "available"
            ? h("button", { type: "button", role: "link", className: "agent-msg-card-link",
              title, "aria-label": `${label} ${title}`, onClick: open }, title, icon("link"))
            : h("span", { title }, title),
          status ? h("span", { role: "status", className: "agent-msg-card-navigation-error" }, status) : null);
      }

      const messageCardNativeClickSelector = [
        "button", "a[href]", "input", "select", "textarea", "label", "summary", '[role="link"]', '[role="button"]',
        "[contenteditable]", "[tabindex]", ".agent-msg-card-text", ".agent-msg-card-note", ".agent-msg-card-error",
        ".agent-msg-card-receipt code", ".agent-msg-card-receipt [role=status]", ".agent-msg-card-images"
      ].join(", ");

      function isMessageCardSurfaceClick(event) {
        if (event.defaultPrevented || event.button !== 0 || event.detail === 0 ||
            event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
        const card = event.currentTarget;
        const target = event.target;
        if (!(target instanceof Element) || !card.contains(target)) return false;
        // Preserve native activation and the selectable, scrollable message body.
        const nativeTarget = target.closest(messageCardNativeClickSelector);
        if (nativeTarget && card.contains(nativeTarget)) return false;
        const selection = card.ownerDocument.getSelection();
        if (selection && !selection.isCollapsed) {
          for (let index = 0; index < selection.rangeCount; index++) {
            if (selection.getRangeAt(index).intersectsNode(card)) return false;
          }
        }
        return true;
      }

      function MessageCard({ direction, state, target, rawTarget, recordedTitle, time, disclosure, children }) {
        const bodyId = React.useId();
        const received = direction === "received";
        const peerLabel = useSessionTitle(target, recordedTitle, rawTarget, !received, state === "accepted" || state === "failed");
        const peer = h(SessionName, { id: target, title: peerLabel, sender: received });
        const summary = received
          ? (getLocaleSnapshot().active === "zh" ? [peer, " 发来消息"] : ["Message from ", peer])
          : [state === "accepted" ? uiText("已向 ", "Sent a message to ")
            : state === "failed" ? uiText("向 ", "Could not send a message to ") : uiText("正在向 ", "Sending a message to "),
            peer, uiText(state === "failed" ? " 发送消息失败" : " 发送消息", "")];
        const date = new Date(time);
        const label = state === "failed" ? uiText("失败原因", "failure reason") : uiText("消息详情", "message details");
        const actionLabel = disclosure.expanded ? uiText("收起", "Hide ") : uiText("展开", "Show ");
        const detailLabel = actionLabel + label + (peerLabel ? ` · ${peerLabel}` : "");
        const displayTime = !Number.isFinite(time) || Number.isNaN(date.getTime()) ? null : h("time", { dateTime: date.toISOString() },
          date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }));
        return h("section", { className: "agent-msg-card", "data-direction": direction, "data-state": state,
          onClick: (event) => { if (isMessageCardSurfaceClick(event)) disclosure.toggle(); } },
          h("div", { className: "agent-msg-card-header" }, icon(direction),
            h("span", { className: "agent-msg-card-summary" }, ...summary),
            h("div", { className: "agent-msg-card-meta" },
              state === "accepted" ? h("span", { className: "agent-msg-card-status" }, icon("check"),
                uiText("收件箱已接收", "Accepted by inbox")) : null,
              state === "pending" ? h("span", { className: "agent-msg-card-status" }, uiText("发送中", "Sending")) : null,
              displayTime,
              h("button", { type: "button", className: "agent-msg-card-toggle", onClick: disclosure.toggle,
                "aria-expanded": disclosure.expanded, "aria-controls": bodyId,
                "aria-label": detailLabel },
              icon("chevron")))),
          h("div", { id: bodyId, className: "agent-msg-card-body", hidden: !disclosure.expanded },
            disclosure.expanded ? children : null));
      }

      function messageBody(text, sender) {
        return h("div", { className: "agent-msg-card-text", tabIndex: 0, role: "region",
          "aria-label": sender ? uiText("收件正文", "Received message body") : uiText("发件正文", "Sent message body") }, text);
      }

      function contentText(content) {
        return (content ?? []).filter((part) => part.type === "text").map((part) => part.text).join("\n");
      }

      // Only durable references (Core `ImageAttachmentRef`) reach the native gallery; inline bytes never do.
      function imageAttachments(content) {
        return (Array.isArray(content) ? content : [])
          .filter((part) => part?.type === "image" && typeof part.attachment?.attachmentId === "string" && part.attachment.attachmentId)
          .map((part) => ({ attachment: part.attachment }));
      }

      // The Core loader is scoped to the card's own Session and keyed by attachmentId inside
      // HistoricalImageCache, so a relay image shares the read and blob URL of the original upload.
      // uiConversation is optional and is read with ctx.get inside the expanded body only: a direct
      // property read of a service this plugin did not inject throws in cordis, and the slot error
      // boundary then blanks the whole relay row.
      function conversationLoader(sessionId) {
        const conversation = ctx.get?.("uiConversation");
        if (typeof sessionId !== "string" || !sessionId || typeof conversation?.imageUrl !== "function") return undefined;
        const loadImage = (attachment) => conversation.imageUrl(sessionId, attachment);
        if (typeof conversation.peekImageUrl === "function") {
          loadImage.peek = (attachment) => conversation.peekImageUrl(sessionId, attachment);
        }
        return loadImage;
      }

      function ImagePreview({ sessionId, images, loadImage, align, renderFactorySlot, unavailableText }) {
        if (images.length === 0 || typeof renderFactorySlot !== "function") return null;
        // The received card owns its loader; the sent card receives the Chat-owned Gateway loader.
        const loader = loadImage ?? conversationLoader(sessionId);
        if (typeof loader !== "function") return h("p", { className: "agent-msg-card-note" }, unavailableText);
        const gallery = renderFactorySlot("conversation.images.content", { images, loadImage: loader, align });
        if (gallery === null || gallery === undefined || gallery === false) return null;
        return h("div", { className: "agent-msg-card-images", "data-agent-msg-images": "", "data-agent-msg-image-count": images.length }, gallery);
      }

      // Part types this card renders itself. Malformed references and text fields are filtered by
      // imageAttachments/contentText, never here: one stale part must not send the whole relay back
      // to the plain context row. Other types (files, unknown blocks) still defer to the native row.
      function relayPartIsRenderable(part) {
        return part?.type === "text" || part?.type === "image";
      }

      function relaySender({ message }) {
        const source = message.source;
        if (source?.kind !== "dsh-agent-message" || source.form !== "relay" ||
            typeof source.senderSessionId !== "string" || !source.senderSessionId ||
            !Array.isArray(message.content) || !message.content.every(relayPartIsRenderable)) return null;
        return source;
      }

      function RelayCard({ sessionId, message, waking, matched, renderFactorySlot }) {
        useLocale();
        const [expanded, setExpanded] = React.useState(false);
        const disclosure = { expanded, toggle: () => setExpanded((current) => !current) };
        const raw = contentText(message.content);
        const images = imageAttachments(message.content);
        const rawTarget = matched.senderSessionId;
        const target = targetInConversation(sessionId, rawTarget);
        const body = relayHeader(raw)?.body ?? raw;
        return h(MessageCard, { direction: "received", target, rawTarget,
          recordedTitle: typeof matched.senderTitle === "string" ? matched.senderTitle : "", time: message.time, disclosure },
          // The loader is resolved inside the expanded body, never during the row render (see conversationLoader).
          h(ImagePreview, { sessionId, images, align: "start", renderFactorySlot,
            unavailableText: uiText("当前 Harness 未提供图片预览。", "This Harness does not provide image previews.") }),
          // An image-only relay has no text region, so it leaves no empty focusable body behind.
          body ? messageBody(body, true) : null,
          waking ? h("p", { className: "agent-msg-card-note" }, uiText("这条消息开启了本轮对话", "This message started the turn.")) : null);
      }

      function MessageReceipt({ messageId }) {
        const [status, setStatus] = React.useState("");
        async function copy() {
          try {
            await navigator.clipboard.writeText(messageId);
            setStatus("copied");
          } catch {
            setStatus("failed");
          }
        }
        return h("div", { className: "agent-msg-card-receipt" }, "messageId ", h("code", null, messageId),
          h("button", { type: "button", onClick: copy }, uiText("复制 ID", "Copy ID")),
          h("span", { role: "status" }, status === "copied" ? uiText("已复制", "Copied")
            : status === "failed" ? uiText("无法复制，请手动选择 ID", "Select the ID to copy it manually") : ""));
      }

      // `meta.imageRefs` is the Host's ordered durable reference list (ImageAttachmentRef[]); arg selections
      // ({ messageId, imageIndex }) are not references and are never previewed.
      function imageRefs(meta) {
        return (Array.isArray(meta.imageRefs) ? meta.imageRefs : [])
          .filter((ref) => typeof ref?.attachmentId === "string" && ref.attachmentId)
          .map((ref) => ({ attachment: ref }));
      }

      function SentCard({ sessionId, phase, block, inspect, useDisclosure, loadImage, renderFactorySlot }) {
        useLocale();
        const disclosure = useDisclosure();
        const settled = phase === "result";
        const state = settled ? block.isError ? "failed" : "accepted" : "pending";
        const meta = settled && block.meta && typeof block.meta === "object" ? block.meta : {};
        const toArg = block.args.complete("to") ? block.args.text("to") : undefined;
        const acceptedTarget = state === "accepted" && typeof meta.to === "string" && meta.to ? meta.to : undefined;
        const rawTarget = acceptedTarget ?? toArg ?? "";
        const target = targetInConversation(sessionId, rawTarget);
        const recordedTitle = acceptedTarget && typeof meta.targetTitle === "string" ? meta.targetTitle : undefined;
        const body = phase === "preparing" || !block.args.complete("content") ? undefined : block.args.text("content");
        const resultText = settled ? contentText(block.content) : "";
        const messageId = state !== "accepted" ? "" : typeof meta.messageId === "string" ? meta.messageId
          : resultText.match(/^messageId: ([\w-]+)$/m)?.[1] ?? "";
        const failure = state === "failed" ? resultText || block.error?.reason ||
          (block.error?.code === "interrupted" ? uiText("发送已中断", "Sending was interrupted") :
            uiText("消息发送失败", "Sending failed")) : "";
        const technicalDetails = settled && meta.mode && meta.targetRuntimeStatus &&
          h(TechnicalDetails, { mode: meta.mode, targetRuntimeStatus: meta.targetRuntimeStatus,
            recordedSetting: meta.showTechnicalDetails });
        const images = state === "accepted" ? imageRefs(meta) : [];
        return h(MessageCard, { direction: "sent", state, target, rawTarget, recordedTitle,
          time: settled ? block.callTime ?? block.time : block.time, disclosure },
          // The toolview owner supplies the Chat-owned Gateway loader bound to this Session; it is forwarded as-is.
          h(ImagePreview, { sessionId, images, loadImage, align: "end", renderFactorySlot,
            unavailableText: uiText("当前 Harness 未提供图片预览。", "This Harness does not provide image previews.") }),
          typeof body === "string" && body ? messageBody(body, false) : null,
          failure ? h("p", { className: "agent-msg-card-error" }, failure) : null,
          messageId ? h(MessageReceipt, { key: messageId, messageId }) : null,
          technicalDetails || null,
          inspect ? h("button", { type: "button", className: "agent-msg-card-inspect", onClick: inspect },
            uiText("查看工具调用", "Inspect tool call")) : null);
      }

      function TechnicalDetails({ mode, targetRuntimeStatus, recordedSetting }) {
        const form = ctx.get?.("configForms")?.get(CONFIG_NAMESPACE);
        const getValue = () => (form?.getSnapshot().value?.showTechnicalDetails ?? recordedSetting) !== false;
        const subscribe = React.useCallback((listener) => form?.subscribe(listener) ?? (() => {}), [form]);
        const enabled = React.useSyncExternalStore(subscribe, getValue);
        return enabled ? h("p", { className: "agent-msg-card-note" },
          uiText("投递模式", "Delivery mode"), " · ", mode, "　",
          uiText("目标运行状态", "Target runtime state"), " · ", targetRuntimeStatus) : null;
      }

      for (const slot of relaySlots) {
        ctx.slots.inject(slot, () => ctx.slots.register({ name: slot, select: relaySender }, RelayCard));
      }
      ctx.slots.inject("tool.call.toolview", () => ctx.slots.register({
        name: "tool.call.toolview", key: "send_agent_message"
      }, SentCard));

      function cleanupRoots(node) {
        if (!(node instanceof Element)) return;
        const links = node.matches(senderSelector)
          ? [node].concat(Array.from(node.querySelectorAll(senderSelector)))
          : Array.from(node.querySelectorAll(senderSelector));
        links.forEach(function (element) { sessionLinks.delete(element); });
      }

      function restoreSender(element) {
        if (element.dataset.agentMsgOriginalText !== undefined) {
          element.textContent = element.dataset.agentMsgOriginalText;
        }
        delete element.dataset.agentMsgOriginalText;
        delete element.dataset.agentMsgSessionId;
        element.classList.remove("agent-msg-session-link");
        ["role", "tabindex", "title", "aria-label"].forEach(function (name) { element.removeAttribute(name); });
      }

      function legacySenderTarget(element) {
        const conversation = element.closest("[data-conversation-session]");
        return targetInConversation(conversation?.getAttribute("data-conversation-session"), element.dataset.agentMsgSessionId);
      }

      function renderLegacySender(element, activationState) {
        const rawId = element.dataset.agentMsgSessionId;
        if (!rawId) return;
        const id = legacySenderTarget(element);
        const state = navigationState(id);
        const { byId } = ctx.sessions.list.getSnapshot();
        const row = Object.hasOwn(byId, id) ? byId[id] : undefined;
        const title = row?.displayTitle || row?.title || "@" + rawId;
        element.dataset.agentMsgOriginalText ??= element.textContent || "";
        sessionLinks.add(element);
        const isLink = state === "available";
        const status = isLink && activationState !== "unavailable" ? "" : navigationStatus(state);
        const text = uiText("来自会话 · ", "From Session · ") + title + (status ? ` · ${status}` : ":");
        if (element.textContent !== text) element.textContent = text;
        if (isLink) {
          element.classList.add("agent-msg-session-link");
          element.setAttribute("role", "link");
          element.setAttribute("tabindex", "0");
          element.setAttribute("title", uiText("打开发送方会话", "Open sender session"));
          element.setAttribute("aria-label", uiText("打开发送方会话：", "Open sender session: ") + title);
        } else {
          element.classList.remove("agent-msg-session-link");
          ["role", "tabindex", "title", "aria-label"].forEach((name) => element.removeAttribute(name));
        }
      }

      function prepareSenderLinks(root) {
        if (!(root instanceof Element)) return;
        if (root.matches(senderSelector)) renderLegacySender(root);
        for (const element of root.querySelectorAll(senderSelector)) renderLegacySender(element);
      }

      function prepareRelayCards(root) {
        if (!(root instanceof Element)) return;
        const bodies = root.matches('[data-context-form="relay"]')
          ? [root].concat(Array.from(root.querySelectorAll('[data-context-form="relay"]')))
          : Array.from(root.querySelectorAll('[data-context-form="relay"]'));
        bodies.forEach(function (body) {
          const text = body.querySelector("[data-context-text]");
          if (text === null) return;
          const parsed = stripRelayHeader(text);
          // A mounted row can already have been decorated by the previous Client.
          if (parsed === null && text.dataset.agentMsgRelayBody !== "true") return;
          if (body.hasAttribute("data-context-injection-body")) {
            body.setAttribute("data-agent-msg-relay-card", "true");
            if (!text.hasAttribute("tabindex")) {
              text.setAttribute("tabindex", "0");
              text.setAttribute("data-agent-msg-scroll-focus", "");
            }
          }
          if (parsed !== null) ensureRelaySender(body, parsed.senderSessionId);
        });

        // Harness 0.2.x 把 followup 投递的 relay 渲染成引发新 turn 的 turn-trigger 行：
        // 正文在展开后才挂载 data-context-text，且原生只显示来源 Session ID。
        // 展开时 MutationObserver 给到的是新挂载的正文子树，所以要连同最近的 trigger 祖先一起处理。
        const triggerSelector = "[data-turn-trigger]";
        const triggerOwner = root.closest(triggerSelector);
        const triggers = [];
        if (triggerOwner !== null) triggers.push(triggerOwner);
        for (const row of root.querySelectorAll(triggerSelector)) {
          if (!triggers.includes(row)) triggers.push(row);
        }
        triggers.forEach(function (row) {
          const text = row.querySelector("[data-context-text]");
          if (text === null) return;
          const parsed = stripRelayHeader(text);
          if (parsed === null) return;
          row.setAttribute("data-agent-msg-relay-card", "true");
          ensureRelaySender(row, parsed.senderSessionId);
        });
      }

      /**
       * 解析并剥离模型寻址用的 `<dsh-agent-message>` 协议首行。
       * @param text - 携带 data-context-text 的正文节点
       * @returns 发送方 Session ID 与剥离后的正文；不是 relay 时返回 null
       */
      function relayHeader(raw) {
        const end = raw.indexOf("</dsh-agent-message>");
        if (!raw.startsWith("<dsh-agent-message>") || end < 0) return null;
        let senderSessionId = "";
        try {
          const parsed = JSON.parse(raw.slice("<dsh-agent-message>".length, end));
          if (parsed !== null && typeof parsed === "object" && typeof parsed.senderSessionId === "string") {
            senderSessionId = parsed.senderSessionId;
          }
        } catch (_) {}
        return { senderSessionId, body: raw.slice(end + "</dsh-agent-message>".length).trimStart() };
      }

      function stripRelayHeader(text) {
        const parsed = relayHeader(String(text.textContent || ""));
        if (parsed !== null && text.dataset.agentMsgRelayBody !== "true") {
          text.textContent = parsed.body;
          text.dataset.agentMsgRelayBody = "true";
        }
        return parsed;
      }

      /**
       * 在 relay 正文上方补一行可选中的发送方。真正改文案与加键盘可达性交给 prepareSenderLinks。
       * @param container - 承载 relay 正文的节点
       * @param senderSessionId - 已解析出的发送方 Session ID
       */
      function ensureRelaySender(container, senderSessionId) {
        if (senderSessionId === "") return;
        let line = container.querySelector("[data-context-relay-sender]");
        if (line === null) {
          line = document.createElement("p");
          line.setAttribute("data-context-relay-sender", "");
          line.className = "agent-msg-relay-sender";
          const text = container.querySelector("[data-context-text]");
          if (text !== null && text.parentElement !== null) text.parentElement.insertBefore(line, text);
          else container.appendChild(line);
        }
        line.dataset.agentMsgSessionId = senderSessionId;
        renderLegacySender(line);
      }

      function prepare(root) {
        prepareRelayCards(root);
        prepareSenderLinks(root);
      }

      function refreshSenderLinks() {
        sessionLinks.forEach(function (element) {
          if (!element.isConnected) {
            sessionLinks.delete(element);
            return;
          }
          renderLegacySender(element);
        });
      }

      function openSender(event) {
        const element = event.target instanceof Element
          ? event.target.closest(".agent-msg-session-link")
          : null;
        if (!element?.dataset.agentMsgSessionId) return;
        event.preventDefault();
        event.stopPropagation();
        renderLegacySender(element, openKnownSession(legacySenderTarget(element)));
      }

      function onKeyDown(event) {
        if (event.key !== "Enter" && event.key !== " ") return;
        openSender(event);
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
              "控制发件详情是否显示投递模式和目标运行状态。投递成功后，展开卡片可查看 messageId。",
              "Controls whether delivery details include the delivery mode and target runtime state. Expand a successful send to see its messageId."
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

      ctx.inject(["configForms"], (scope) => {
        scope.slots.inject("plugins.bundle.config", () => scope.slots.register({
          name: "plugins.bundle.config",
          key: CONFIG_BUNDLE_KEY,
          inject: () => ({ liveForm: scope.configForms.get(CONFIG_NAMESPACE) })
        }, DeliveryCardConfig));
      });

      const css = `
        .agent-msg-card {
          --agent-msg-accent: var(--dsw-alias-state-business-primary);
          --agent-msg-border: color-mix(in srgb, var(--agent-msg-accent) 16%, var(--dsw-alias-border-l1));
          position: relative; min-width: 0; color: var(--dsw-alias-label-primary); cursor: pointer;
          border: 1px solid var(--agent-msg-border); border-radius: 8px;
          background: var(--dsw-alias-turn-trigger-bg, var(--dsw-alias-markdown-code-block));
        }
        .agent-msg-card[data-direction="sent"] { --agent-msg-accent: var(--dsw-alias-state-success-primary); }
        .agent-msg-card[data-state="pending"] { --agent-msg-accent: var(--dsw-alias-label-secondary); }
        .agent-msg-card[data-state="failed"] { --agent-msg-accent: var(--dsw-alias-state-error-primary); }
        .agent-msg-card::before {
          content: ""; position: absolute; inset: 7px auto 7px 0; width: 3px; border-radius: 2px;
          background: var(--agent-msg-accent); pointer-events: none;
        }
        .agent-msg-card-header {
          display: flex; align-items: center; flex-wrap: wrap; gap: 0 9px;
          min-height: 42px; padding: 3px 8px 3px 14px; font-size: 14px;
        }
        .agent-msg-icon { width: 17px; height: 17px; flex: none; vertical-align: middle; }
        .agent-msg-card-header > svg, .agent-msg-card-status, .agent-msg-card-error { color: var(--agent-msg-accent); }
        .agent-msg-card-summary { flex: 1 1 145px; min-width: 0; overflow-wrap: anywhere; font-weight: 500; }
        .agent-msg-card-link {
          display: inline; padding: 0; border: 0; background: none; color: var(--dsw-alias-state-business-primary);
          cursor: pointer; text-align: start; text-decoration: underline; text-underline-offset: 3px;
          font: inherit; font-weight: 650; overflow-wrap: anywhere; max-width: 100%;
        }
        .agent-msg-card[data-direction="sent"] .agent-msg-card-link { color: var(--dsw-alias-state-success-primary); }
        .agent-msg-card-link:hover { text-decoration-thickness: 2px; }
        .agent-msg-card-navigation-error { margin-inline-start: 6px; color: var(--dsw-alias-state-error-primary); font-size: 12px; }
        .agent-msg-card-link svg { width: 13px; height: 13px; margin-inline-start: 3px; }
        .agent-msg-card-meta { display: flex; align-items: center; justify-content: flex-end; gap: 9px; margin-inline-start: auto; }
        .agent-msg-card-meta time, .agent-msg-card-status { white-space: nowrap; font-size: 12px; }
        .agent-msg-card-status { display: inline-flex; align-items: center; gap: 4px; }
        .agent-msg-card-status svg { width: 14px; height: 14px; }
        .agent-msg-card-meta time, .agent-msg-card-note, .agent-msg-card-receipt { color: var(--dsw-alias-label-secondary); }
        .agent-msg-card-toggle {
          display: grid; place-items: center; width: 32px; height: 32px; border: 0; border-radius: 5px;
          background: transparent; padding: 0; color: var(--dsw-alias-label-secondary); cursor: pointer;
        }
        .agent-msg-card-toggle:hover { background: var(--dsw-alias-turn-trigger-bg-hover); }
        .agent-msg-card-toggle[aria-expanded="true"] svg { transform: rotate(180deg); }
        .agent-msg-card-body { margin-inline: 40px 16px; padding-block: 10px 13px; border-top: 1px solid var(--agent-msg-border); }
        /* Match the native assistant conversation body, including the content font setting. */
        .agent-msg-card-text,
        [data-agent-msg-relay-card] [data-context-text] {
          margin: 0; white-space: pre-wrap; overflow-wrap: anywhere;
          font: var(--dsw-font-markdown-base); color: var(--dsw-alias-label-primary);
        }
        .agent-msg-card-text { max-height: 240px; overflow: auto; cursor: auto; }
        .agent-msg-card-text:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, currentColor); outline-offset: 2px; }
        .agent-msg-card[data-state="failed"] { background: color-mix(in srgb, var(--agent-msg-accent) 5%, var(--dsw-alias-turn-trigger-bg)); }
        /* The native gallery (conversation.images.content) owns its tiles and lightbox; the card only seats it. */
        .agent-msg-card-images { min-width: 0; margin: 0 0 10px; cursor: default; }
        .agent-msg-card-note, .agent-msg-card-error { margin: 6px 0 0; overflow-wrap: anywhere; }
        .agent-msg-card-note, .agent-msg-card-receipt { font-size: 12px; }
        .agent-msg-card-receipt { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; margin-top: 8px; }
        .agent-msg-card-receipt code { overflow-wrap: anywhere; user-select: all; cursor: text; }
        .agent-msg-card-receipt button, .agent-msg-card-inspect {
          padding: 3px 8px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 5px;
          background: transparent; color: var(--dsw-alias-label-primary); font: inherit; cursor: pointer;
        }
        .agent-msg-card-inspect { margin-block-start: 8px; font-size: 12px; }
        .agent-msg-card button:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, currentColor); outline-offset: 2px; }
      ` +
        ".agent-msg-session-link { cursor: pointer; text-decoration: none; } " +
        ".agent-msg-config { display: flex; flex-direction: column; gap: 8px; } " +
        ".agent-msg-config-title { margin: 0; font-size: 14px; font-weight: 600; line-height: 1.5; } " +
        ".agent-msg-config-row { display: flex; align-items: center; gap: 8px; cursor: pointer; } " +
        ".agent-msg-config-row input { cursor: pointer; } " +
        ".agent-msg-config-hint { margin: 0; color: var(--dsw-alias-label-tertiary); font-size: 13px; line-height: 1.5; } " +
        ".agent-msg-config-error { margin: 0; color: var(--dsw-alias-state-error-primary); font-size: 13px; line-height: 1.5; } " +
        // Match the queued TurnTrigger card's surface and content typography.
        '[data-context-form="relay"][data-agent-msg-relay-card] { min-width: 0; max-height: none; padding: 12px 16px; overflow: visible; border: 0.5px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-xl); background: var(--dsw-alias-turn-trigger-bg, var(--dsw-alias-markdown-code-block)); font: var(--dsw-font-xxs-12); } ' +
        '[data-context-form="relay"][data-agent-msg-relay-card] > [data-context-text] { max-height: 240px; overflow: auto; } ' +
        '[data-agent-msg-scroll-focus]:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; border-radius: 2px; } ' +
        '[data-context-form="relay"][data-agent-msg-relay-card] > [data-context-relay-sender] { max-width: 100%; color: var(--dsw-alias-label-secondary); font: inherit; font-weight: 600; overflow-wrap: anywhere; text-decoration: underline; text-underline-offset: 3px; } ' +
        "[data-agent-msg-relay-card] [data-context-relay-sender] { display: block; width: fit-content; margin: 0 0 8px; color: var(--dsw-alias-state-business-primary); font-size: 13px; font-weight: 600; line-height: 1.5; } " +
        ".agent-msg-session-link:hover { text-decoration: underline; text-underline-offset: 3px; } " +
        ".agent-msg-session-link:focus-visible { outline: 2px solid currentColor; outline-offset: 3px; border-radius: 2px; }";
      const tag = document.createElement("style");
      tag.setAttribute("data-plugin", name);
      tag.textContent = css;
      document.head.appendChild(tag);
      prepare(document.body);
      const observer = new MutationObserver(function (records) {
        records.forEach(function (record) {
          record.removedNodes.forEach(cleanupRoots);
          record.addedNodes.forEach(prepare);
        });
      });
      observer.observe(document.body, { childList: true, subtree: true });
      const unsubscribeSessions = ctx.sessions.list.subscribe(refreshSenderLinks);
      const unsubscribeLocale = ctx.locale.subscribe(refreshSenderLinks);
      document.addEventListener("click", openSender);
      document.addEventListener("keydown", onKeyDown);
      ctx.effect(() => () => {
        observer.disconnect();
        unsubscribeSessions();
        unsubscribeLocale();
        document.removeEventListener("click", openSender);
        document.removeEventListener("keydown", onKeyDown);
        sessionLinks.forEach(restoreSender);
        sessionLinks.clear();
        for (const body of document.body.querySelectorAll('[data-context-form="relay"][data-agent-msg-relay-card]')) {
          body.removeAttribute("data-agent-msg-relay-card");
          for (const text of body.querySelectorAll("[data-agent-msg-scroll-focus]")) {
            text.removeAttribute("data-agent-msg-scroll-focus");
            text.removeAttribute("tabindex");
          }
        }
        tag.remove();
      });
    }

    exports.name = name;
    exports.inject = inject;
    exports.apply = apply;
    return module.exports;
  }
});
