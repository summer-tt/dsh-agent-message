window.__ModuleLoader__.load({
  id: "dsh-agent-message",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
    const React = require("react");

    const name = "dsh-agent-message-client";
    const inject = ["slots", "sessions", "uiWorkspace", "locale"];

    // BEGIN GENERATED MESSAGE PREVIEW
    const sentences = new Intl.Segmenter('en', { granularity: 'sentence' })
    const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' })
    const hasContent = /[\p{L}\p{N}\p{S}]/u
    const nativeSenderBlock = /^Agent (\S+) sent a message: $/u
    const nativeAgentPath = /^[a-z][a-z0-9-]{0,31}(?:\/[a-z][a-z0-9-]{0,31})*$/u
    const peerHeaderOpen = '<dsh-agent-message>'
    const peerHeaderClose = '</dsh-agent-message>'
    const defaultMaxGraphemes = 80

    function peerRelayBody(text, senderSessionId) {
      if (!text.startsWith(peerHeaderOpen)) return text
      const headerEnd = text.indexOf(peerHeaderClose, peerHeaderOpen.length)
      if (headerEnd === -1) return text
      const afterHeader = text.slice(headerEnd + peerHeaderClose.length)
      const separator = /^\r?\n\r?\n/u.exec(afterHeader)
      if (separator === null) return text

      let header
      try {
        header = JSON.parse(text.slice(peerHeaderOpen.length, headerEnd))
      } catch {
        // Unrecognized envelopes may be literal body text in historical records.
        return text
      }
      return header?.senderSessionId === senderSessionId && Object.keys(header).length === 1
        ? afterHeader.slice(separator[0].length)
        : text
    }

    function nativeSenderAddress(text, senderSessionId) {
      // Older Core relays used the Session ID and omitted the trailing space.
      if (text === `Agent ${senderSessionId} sent a message:`) return senderSessionId
      const address = nativeSenderBlock.exec(text)?.[1]
      return address !== undefined && (address === senderSessionId || nativeAgentPath.test(address)) ? address : undefined
    }

    function clipSentence(sentence, maxGraphemes) {
      let ellipsisAt = 0
      let count = 0
      for (const { index } of graphemes.segment(sentence)) {
        count += 1
        if (count === maxGraphemes) ellipsisAt = index
        if (count > maxGraphemes) return `${sentence.slice(0, ellipsisAt).trimEnd()}…`
      }
      return sentence
    }

    /**
     * Summarize an already-parsed body, such as a sent tool's content/message argument.
     * UI callers use the image count to localize pure-image and mixed previews.
     * @param {string | null | undefined} body
     * @param {number} imageCount - Number of displayable image references in the message.
     * @param {number} maxGraphemes - Positive display budget, including the truncation ellipsis.
     * @returns {{ text: string | null, imageCount: number }} Null text means there is no text preview.
     */
    function previewForBody(body, imageCount = 0, maxGraphemes = defaultMaxGraphemes) {
      if (!Number.isSafeInteger(maxGraphemes) || maxGraphemes < 1) {
        throw new RangeError('maxGraphemes must be a positive safe integer')
      }
      const normalized = typeof body === 'string' ? body.replace(/[\s\p{White_Space}]+/gu, ' ').trim() : ''
      for (const { segment } of sentences.segment(normalized)) {
        if (hasContent.test(segment)) return { text: clipSentence(segment.trim(), maxGraphemes), imageCount }
      }
      return { text: null, imageCount }
    }

    /**
     * Read the durable content of a relay for display. The native sender address is a label.
     * @param {{ source?: { kind?: string, form?: string, senderSessionId?: string }, content?: readonly object[] }} message
     * @returns {{ body: string, images: object[], senderAddress: string | undefined, nativeSession: boolean }}
     */
    function relayDisplayContent({ source, content }) {
      const parts = Array.isArray(content) ? content : []
      const senderSessionId = source?.senderSessionId
      const kind = source?.form === 'relay' && typeof senderSessionId === 'string' && senderSessionId
        ? source.kind : undefined
      const text = []
      const images = []
      let senderAddress
      // session_send_message shares the subagent source kind. Only its exact,
      // separately encoded attribution block identifies a native peer relay.
      const nativeSession = kind === 'agent-message' && parts[0]?.type === 'text' &&
        parts[0].text === `Session ${senderSessionId} sent a message: `
      for (const [index, part] of parts.entries()) {
        if (part?.type === 'image' && typeof part.attachment?.attachmentId === 'string' && part.attachment.attachmentId) {
          images.push({ attachment: part.attachment })
        }
        if (part?.type !== 'text' || typeof part.text !== 'string') continue
        // Core's native sender attribution occupies its own first text block.
        if (index === 0 && kind === 'agent-message') {
          if (nativeSession) continue
          senderAddress = nativeSenderAddress(part.text, senderSessionId)
          if (senderAddress !== undefined) continue
        }
        text.push(index === 0 && kind === 'dsh-agent-message' ? peerRelayBody(part.text, senderSessionId) : part.text)
      }
      return { body: text.join('\n'), images, senderAddress, nativeSession }
    }
    // END GENERATED MESSAGE PREVIEW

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
        check: "m5 12 4 4 10-10",
        subagent: "M6 4v12a3 3 0 0 0 3 3h8M6 10h11m-3-3 3 3-3 3m0 3 3 3-3 3"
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

      function sameHostSession(id, scope) {
        return typeof id === "string" && id !== "" && zenScope.exec(id)?.[0] === scope &&
          (!id.startsWith("zr~") || scope !== undefined);
      }

      function nativeDirectoryTarget(snapshot, ownerId, name, senderId) {
        const { byId, projectionsBySession, ids } = snapshot;
        const scope = zenScope.exec(ownerId)?.[0];
        const rowOf = (id) => Object.hasOwn(byId, id) ? byId[id] : undefined;
        function treeRoot(id) {
          const visited = new Set();
          while (sameHostSession(id, scope) && !visited.has(id)) {
            visited.add(id);
            const address = ctx.sessions.subagentAddress?.(id);
            const row = rowOf(id);
            if (address) id = address.parentSessionId;
            else if (row?.origin === "subagent") id = row.parentId;
            else return ids.includes(id) ? id : undefined;
          }
          return undefined;
        }
        const root = treeRoot(ownerId);
        if (!root) return {};
        if (!senderId && name === "lead") return { id: root };

        function destination(id, address = ctx.sessions.subagentAddress?.(id)) {
          if (id === root) return { id };
          if (!address || address.childSessionId !== id || !sameHostSession(address.parentSessionId, scope) ||
              treeRoot(address.parentSessionId) !== root) return {};
          return { id, address };
        }
        const recordedId = senderId || name;
        const exact = sameHostSession(recordedId, scope) ? recordedId : targetInConversation(ownerId, recordedId);
        const namedPath = nativeAgentPath.test(name);
        const known = exact && destination(exact);
        if (known?.id && (senderId || !namedPath)) return known;
        if (!namedPath || name === "lead") return {};

        // Catalog IDs are already canonical, including Zen's host prefix.
        let parent = root;
        let address;
        for (const segment of name.split("/")) {
          const projections = projectionsBySession?.[parent];
          const catalog = projections?.values?.subagentCatalog ?? rowOf(parent)?.projectionValues?.subagentCatalog;
          const child = catalog?.find((entry) => entry.name === segment && entry.mode !== "external");
          if (!child) {
            if (known?.id) return known;
            return { lookup: projections === undefined || projections.state === "idle" ? parent : undefined };
          }
          if (!sameHostSession(child.id, scope)) return {};
          address = { parentSessionId: parent, childSessionId: child.id, mode: child.mode };
          parent = child.id;
        }
        // A received name may prepare the catalog, but only its recorded ID can identify the sender.
        return address && (!senderId || parent === exact) ? { id: parent, address } : {};
      }

      function peerEndpoint(rawId, recordedHostId, fingerprint) {
        const match = /^zr~([a-f0-9]{8})~([a-zA-Z0-9_.:-]{1,255})$/u.exec(rawId);
        if (!match) return undefined;
        const [, hostId, nativeId] = match;
        if ((recordedHostId !== undefined && recordedHostId !== hostId) || nativeId === "." || nativeId === "..") return undefined;
        if (fingerprint !== undefined && (typeof fingerprint !== "string" ||
            !/^[a-f0-9]{64}$/u.test(fingerprint) || !fingerprint.startsWith(hostId))) return undefined;
        return { hostId, nativeId, fingerprint };
      }

      const zenTargets = () => ctx.get?.("zenSessionTargets");
      function subscribePeerDirectory(listener) {
        const stopSessions = subscribeSessions(listener);
        const stopZen = zenTargets()?.subscribe?.(listener);
        return () => { stopSessions(); stopZen?.(); };
      }

      function peerDirectoryAddress(peer) {
        if (!peer) return "";
        const { phase, ids } = ctx.sessions.list.getSnapshot();
        if (phase !== "ready") return "";
        const id = zenTargets()?.openAddress?.(peer.hostId, peer.nativeId, peer.fingerprint);
        return typeof id === "string" && ids.includes(id) ? id : "";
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

      function SessionName({ id, title, sender, peerMessage, peer }) {
        const label = sender ? uiText("打开发送方会话", "Open sender session") : uiText("打开目标会话", "Open target session");
        const [failedId, setFailedId] = React.useState(null);
        const state = React.useSyncExternalStore(subscribeSessions, () => navigationState(id));
        if (!title) return h("span", null, uiText("目标会话", "target session"));
        function open() {
          if (peerMessage && peerDirectoryAddress(peer) !== id) return;
          setFailedId(openKnownSession(id) === "available" ? null : id);
        }
        const status = failedId === id || (!peerMessage && state !== "available") ? navigationStatus(state) : "";
        return h(React.Fragment, null,
          state === "available"
            ? h("button", { type: "button", role: "link", className: "agent-msg-card-link",
              title, "aria-label": `${label} ${title}`, onClick: open }, title, icon("link"))
            : h("span", { title }, title),
          status ? h("span", { role: "status", className: peerMessage ? "agent-msg-card-navigation-note" : "agent-msg-card-navigation-error" }, status) : null);
      }

      const subagentChatKind = "subagentchat";
      function subscribeNativeNavigation(listener) {
        const tabs = ctx.get?.("sidebarRightTabs");
        const mounted = ctx.get?.("sidebarRight")?.mounted;
        const stopTabs = tabs?.subscribe?.(listener);
        const stopMounted = mounted?.subscribe?.(listener);
        return () => { stopTabs?.(); stopMounted?.(); };
      }

      function childIsReadable(snapshot, { childSessionId, mode }) {
        const projection = snapshot.projectionsBySession?.[childSessionId];
        const identity = projection?.state === "ready" || projection?.values?.subagent !== undefined
          ? projection.values?.subagent : snapshot.byId[childSessionId]?.projectionValues?.subagent;
        return projection?.state !== "error" && projection?.state !== "migration-required" &&
          (identity?.mode === "continuable" || identity?.mode === "one-shot") &&
          (mode === "unknown" || identity.mode === mode);
      }

      function nativeSidebar() {
        const sidebar = ctx.get?.("sidebarRight");
        return typeof sidebar?.openResource === "function" && ctx.get?.("sidebarRightTabs")?.get?.(subagentChatKind)
          ? sidebar : undefined;
      }

      function NativeAgentName({ ownerId, name, senderId, sender }) {
        const [failedTarget, setFailedTarget] = React.useState("");
        const attempt = React.useRef(null);
        React.useEffect(() => {
          setFailedTarget("");
          return () => attempt.current?.abort();
        }, [ownerId, name, senderId]);
        const snapshot = React.useSyncExternalStore(subscribeSessions, () => ctx.sessions.list.getSnapshot());
        const target = nativeDirectoryTarget(snapshot, ownerId, name, senderId);
        const hasSidebar = React.useSyncExternalStore(subscribeNativeNavigation, () =>
          nativeSidebar()?.mounted?.getSnapshot() !== undefined);
        const projectionState = snapshot.projectionsBySession?.[target.id]?.state;
        const lookup = target.lookup ?? (target.address && (projectionState === undefined || projectionState === "idle") &&
          !childIsReadable(snapshot, target.address) ? target.id : undefined);
        React.useEffect(() => {
          if (lookup && typeof ctx.sessions.refreshProjections === "function") {
            void ctx.sessions.refreshProjections(lookup).catch(() => {});
          }
        }, [lookup, snapshot.phase]);
        const available = target.id && (target.address ? hasSidebar && typeof ctx.sessions.using === "function" && childIsReadable(snapshot, target.address)
          : navigationState(target.id) === "available");
        const title = name || uiText("目标 Agent", "target agent");
        if (!available || failedTarget === target.id) return h("span", { title }, title);
        async function open() {
          const latest = ctx.sessions.list.getSnapshot();
          const next = nativeDirectoryTarget(latest, ownerId, name, senderId);
          if (next.id !== target.id) return;
          if (!next.address) {
            if (openKnownSession(next.id) !== "available") setFailedTarget(next.id);
            return;
          }
          const sidebar = nativeSidebar();
          if (!sidebar || sidebar.mounted?.getSnapshot() === undefined || !childIsReadable(latest, next.address)) return;
          attempt.current?.abort();
          const controller = new AbortController();
          attempt.current = controller;
          const sidebarOwner = sidebar.mounted.getSnapshot();
          try {
            // Keep one reference until native sidebar opening owns its own. History follows the Core address.
            await ctx.sessions.using(next.address, { source: "sidebarChat", signal: controller.signal }, (reference) => {
              const { openState, removed } = reference.binding.session.getSnapshot();
              if (controller.signal.aborted) return;
              if (openState !== "open" || removed) {
                setFailedTarget(next.id);
                return;
              }
              if (sidebar.mounted.getSnapshot() !== sidebarOwner) return;
              const { parentSessionId, childSessionId, mode } = next.address;
              const query = new URLSearchParams({ parent: parentSessionId, mode });
              sidebar.openResource(`dsh-resource://subagentchat/session/${encodeURIComponent(childSessionId)}?${query}`,
                { kind: subagentChatKind, preferNewPane: true });
            });
          } catch {
            if (!controller.signal.aborted) setFailedTarget(next.id);
          } finally {
            if (attempt.current === controller) attempt.current = null;
          }
        }
        const label = sender ? uiText("打开发送方 Agent", "Open sender agent") : uiText("打开目标 Agent", "Open target agent");
        return h("button", { type: "button", role: "link", className: "agent-msg-card-link", title,
          "aria-label": `${label} ${title}`, onClick: open }, title, icon("link"));
      }

      const messageCardNativeClickSelector = [
        "button", "a[href]", "input", "select", "textarea", "label", "summary", '[role="link"]', '[role="button"]',
        "[contenteditable]", // The clipped preview is focusable only to surface its tooltip; clicking it still toggles the card.
        "[tabindex]:not(.agent-msg-card-preview-text)", ".agent-msg-card-text", ".agent-msg-card-note", ".agent-msg-card-error",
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

      // A component-owned popover keeps the tooltip above the chat scroll container's clipping.
      // Fall back to one shared input tracker on Hosts without the document's input-modality marker.
      const pointerInput = { fallback: false };
      const trackPointerInput = () => { pointerInput.fallback = true; };
      const trackKeyboardInput = () => { pointerInput.fallback = false; };
      function focusCameFromPointer() {
        const published = document.documentElement?.dataset?.inputModality;
        return published === undefined ? pointerInput.fallback : published === "pointer";
      }

      function placePreviewBubble(anchor, width, height, gap) {
        const margin = 12;
        width = Math.min(width, Math.max(0, window.innerWidth - margin * 2));
        height = Math.min(height, Math.max(0, window.innerHeight - margin * 2));
        const clampX = (x) => Math.max(margin, Math.min(x, window.innerWidth - margin - width));
        const clampY = (y) => Math.max(margin, Math.min(y, window.innerHeight - margin - height));
        const centeredX = (anchor.left + anchor.right - width) / 2;
        const middleY = (anchor.top + anchor.bottom - height) / 2;
        // Every candidate is the bubble's top-left corner, so no CSS transform offsets it a second time.
        const candidates = [
          ["top", centeredX, anchor.top - gap - height],
          ["bottom", centeredX, anchor.bottom + gap],
          ["right", anchor.right + 10, middleY],
          ["left", anchor.left - 10 - width, middleY],
        ];
        const fits = (x, y) => x >= margin && y >= margin
          && x + width <= window.innerWidth - margin && y + height <= window.innerHeight - margin;
        const [side, x, y] = candidates.find(([, cx, cy]) => fits(cx, cy)) ?? candidates[0];
        return { side, left: clampX(x), top: clampY(y) };
      }

      function PreviewText({ label }) {
        const id = React.useId();
        const anchor = React.useRef(null);
        const bubble = React.useRef(null);
        // Hover and focus are independent triggers: the bubble leaves only after both clear.
        const triggers = React.useRef({ hover: false, focus: false });
        const timer = React.useRef(null);
        const [clipped, setClipped] = React.useState(false);
        const [position, setPosition] = React.useState(null);
        const isClipped = (el) => el.scrollWidth > el.clientWidth;
        const cancelShow = () => { clearTimeout(timer.current); timer.current = null; };
        const withdraw = () => { cancelShow(); triggers.current = { hover: false, focus: false }; setPosition(null); };
        const hide = () => { if (!triggers.current.hover && !triggers.current.focus) withdraw(); };
        const show = () => {
          const el = anchor.current;
          if (el !== null && isClipped(el)) setPosition(el.getBoundingClientRect());
        };
        const showAfter = (delay) => {
          cancelShow();
          if (delay <= 0) { show(); return; }
          timer.current = setTimeout(show, delay);
        };
        // Tab 停靠只留给实际截断的锚点；容器变宽或文案变化后重测。
        React.useEffect(() => {
          const el = anchor.current;
          if (el === null) return;
          const measure = () => setClipped(isClipped(el));
          measure();
          if (typeof ResizeObserver === "undefined") return;
          const observer = new ResizeObserver(measure);
          observer.observe(el);
          return () => observer.disconnect();
        }, [label]);
        // A card unmounted mid-hover (scroll paging, disclosure) must not fire the pending show.
        React.useEffect(() => cancelShow, []);
        React.useEffect(() => {
          if (position === null) return;
          const el = bubble.current;
          const source = anchor.current;
          if (el === null || source === null) return;
          const popover = typeof el.showPopover === "function" ? el : null;
          if (popover !== null && !popover.matches(":popover-open")) popover.showPopover();
          const fit = () => {
            const rect = source.getBoundingClientRect();
            // 滚动后锚点离开视口，或放宽后不再截断：撤回，而不是悬在视口边缘。
            if (!isClipped(source) || rect.bottom <= 0 || rect.top >= window.innerHeight
              || rect.right <= 0 || rect.left >= window.innerWidth) { withdraw(); return; }
            const size = el.getBoundingClientRect();
            const { side, left, top } = placePreviewBubble(rect, size.width, size.height, 8);
            el.style.left = `${left}px`;
            el.style.top = `${top}px`;
            el.dataset.side = side;
            el.style.visibility = "visible";
          };
          const onKeyDown = (event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            withdraw();
          };
          fit();
          window.addEventListener("resize", fit);
          document.addEventListener("scroll", fit, true);
          document.addEventListener("keydown", onKeyDown, true);
          return () => {
            window.removeEventListener("resize", fit);
            document.removeEventListener("scroll", fit, true);
            document.removeEventListener("keydown", onKeyDown, true);
            if (popover !== null && popover.isConnected && popover.matches(":popover-open")) popover.hidePopover();
          };
        }, [position, label]);
        // The bubble is the anchor's sibling, never a child: the anchor's textContent and accessible
        // name stay the single visible summary, and aria-describedby links the two by id.
        return h(React.Fragment, null,
          h("span", {
            ref: anchor, className: "agent-msg-card-preview-text", tabIndex: clipped ? 0 : undefined,
            "data-agent-msg-clipped": clipped ? "" : undefined, "aria-describedby": position === null ? undefined : id,
            onPointerEnter: (event) => {
              if (event.pointerType === "touch") return;
              if (event.pointerType === "mouse" && typeof window.matchMedia === "function"
                && !window.matchMedia("(any-hover: hover)").matches) return;
              triggers.current.hover = true;
              showAfter(200);
            },
            onPointerLeave: () => { triggers.current.hover = false; cancelShow(); hide(); },
            onFocus: () => { if (focusCameFromPointer()) return; triggers.current.focus = true; showAfter(0); },
            onBlur: () => { triggers.current.focus = false; cancelShow(); hide(); },
          }, label),
          position === null ? null : h("span", { ref: bubble, id, className: "agent-msg-tooltip", role: "tooltip",
            popover: "manual", "data-agent-msg-tooltip": "", "data-side": "top", style: { visibility: "hidden" } }, label));
      }

      function previewContent({ text, imageCount }) {
        if (text === null && imageCount === 0) return null;
        const active = getLocaleSnapshot().active;
        const number = new Intl.NumberFormat(active).format(imageCount);
        const images = imageCount > 0
          ? uiText(`${number} 张图片`, imageCount === 1 ? `${number} image` : `${number} images`) : null;
        return h("span", { className: "agent-msg-card-preview" },
          h(PreviewText, { label: `· ${text ?? images}` }),
          text !== null && images !== null ? h("span", { className: "agent-msg-card-preview-images" }, `· ${images}`) : null);
      }

      function localCalendarDay() {
        return new Date(Date.now()).setHours(0, 0, 0, 0);
      }

      const clockListeners = new Set();
      let midnightTimer;
      // One timer serves all mounted clocks, even on 23- and 25-hour local days.
      function scheduleMidnight() {
        const now = Date.now();
        const next = new Date(now).setHours(24, 0, 0, 0);
        midnightTimer = setTimeout(() => {
          scheduleMidnight();
          clockListeners.forEach((listener) => listener());
        }, Math.max(next - now, 1));
      }
      function subscribeCalendarDay(listener) {
        if (clockListeners.size === 0) scheduleMidnight();
        clockListeners.add(listener);
        return () => {
          clockListeners.delete(listener);
          if (clockListeners.size === 0) clearTimeout(midnightTimer);
        };
      }

      // Match Chat's formatMessageClock and use its locale templates where available.
      function messageClock(date, today) {
        const pad = (n) => String(n).padStart(2, "0");
        const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
        const y = date.getFullYear(), m = date.getMonth() + 1, d = date.getDate();
        const sameYear = y === today.getFullYear();
        if (sameYear && m === today.getMonth() + 1 && d === today.getDate()) return clock;
        const key = sameYear ? "clock.md" : "clock.ymd";
        const localized = ctx.locale.bind?.("chat")(key, { y, m, d });
        const dateLabel = localized && localized !== key ? localized
          : sameYear ? uiText(`${m}月${d}日`, `${m}/${d}`)
          : uiText(`${y}年${m}月${d}日`, `${y}-${m}-${d}`);
        return `${dateLabel} ${clock}`;
      }

      function MessageTime({ time }) {
        const day = React.useSyncExternalStore(subscribeCalendarDay, localCalendarDay);
        const date = new Date(time);
        if (!Number.isFinite(time) || Number.isNaN(date.getTime())) return null;
        return h("time", { dateTime: date.toISOString() }, messageClock(date, new Date(day)));
      }

      function MessageCard({ direction, state, ownerId, rawTarget, recordedTitle, subagent, peerHostId, peerFingerprint, preview, time, disclosure, children }) {
        const bodyId = React.useId();
        const received = direction === "received";
        const peerMessage = !subagent && (peerHostId !== undefined || rawTarget.startsWith("zr~"));
        const peer = peerMessage && (!received || peerHostId !== undefined)
          ? peerEndpoint(rawTarget, peerHostId, peerFingerprint) : undefined;
        const target = React.useSyncExternalStore(peerMessage ? subscribePeerDirectory : subscribeSessions, () =>
          peerMessage ? peerDirectoryAddress(peer) : subagent ? "" : targetInConversation(ownerId, rawTarget));
        const hostLabel = React.useSyncExternalStore(peerMessage ? subscribePeerDirectory : subscribeSessions, () =>
          peerMessage && target ? zenTargets()?.hostLabel?.(target) : undefined);
        const hostBadge = peerMessage && typeof peerHostId === "string" && /^[a-f0-9]{8}$/u.test(peerHostId)
          ? hostLabel || peerHostId : undefined;
        React.useEffect(() => {
          if (peer) void zenTargets()?.refresh?.().catch(() => {});
        }, [peer?.hostId]);
        const peerTitle = useSessionTitle(target, recordedTitle, rawTarget, !received, !subagent && (peerMessage || state === "accepted" || state === "failed"));
        const sessionLabel = subagent ? recordedTitle || rawTarget : peerTitle;
        const sessionName = subagent
          ? h(NativeAgentName, { ownerId, name: sessionLabel, senderId: received ? rawTarget : undefined, sender: received })
          : h(SessionName, { id: target, title: sessionLabel, sender: received, peerMessage, peer });
        const summary = received
          ? (getLocaleSnapshot().active === "zh" ? [sessionName, " 发来消息"] : ["Message from ", sessionName])
          : [state === "accepted" ? uiText("已向 ", "Sent a message to ")
            : state === "failed" ? uiText("向 ", "Could not send a message to ") : uiText("正在向 ", "Sending a message to "),
            sessionName, uiText(state === "failed" ? " 发送消息失败" : " 发送消息", "")];
        const label = state === "failed" ? uiText("失败原因", "failure reason") : uiText("消息详情", "message details");
        const actionLabel = disclosure.expanded ? uiText("收起", "Hide ") : uiText("展开", "Show ");
        const detailLabel = actionLabel + label + (sessionLabel ? ` · ${sessionLabel}` : "");
        const displayTime = Number.isFinite(time) ? h(MessageTime, { time }) : null;
        return h("section", { className: "agent-msg-card", "data-direction": direction, "data-state": state,
          onClick: (event) => { if (isMessageCardSurfaceClick(event)) disclosure.toggle(); } },
          h("div", { className: "agent-msg-card-header" }, icon(direction),
            h("div", { className: "agent-msg-card-summary" },
              h("span", { className: "agent-msg-card-title" }, ...summary,
                subagent ? h("span", { className: "agent-msg-card-type" }, icon("subagent"), uiText("子 Agent", "Subagent")) : null,
                hostBadge ? h("span", { className: "agent-msg-card-type", title: peerHostId }, "Host ", hostBadge) : null),
              previewContent(preview)),
            h("div", { className: "agent-msg-card-meta" },
              state === "accepted" ? h("span", { className: "agent-msg-card-status" }, icon("check"),
                uiText("收件箱已接收", "Accepted by inbox")) : null,
              state === "pending" ? h("span", { className: "agent-msg-card-status" }, uiText("发送中", "Sending")) : null,
              h("div", { className: "agent-msg-card-clock" }, displayTime,
                h("button", { type: "button", className: "agent-msg-card-toggle", onClick: disclosure.toggle,
                  "aria-expanded": disclosure.expanded, "aria-controls": bodyId,
                  "aria-label": detailLabel },
                icon("chevron"))))),
          h("div", { id: bodyId, className: "agent-msg-card-body", hidden: !disclosure.expanded },
            disclosure.expanded ? children : null));
      }

      function messageBody(text, sender) {
        return h("div", { className: "agent-msg-card-text", tabIndex: 0, role: "region",
          "aria-label": sender ? uiText("收件正文", "Received message body") : uiText("发件正文", "Sent message body") }, text);
      }

      function contentText(content) {
        return (Array.isArray(content) ? content : [])
          .filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("\n");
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
        if ((source?.kind !== "dsh-agent-message" && source?.kind !== "agent-message") || source.form !== "relay" ||
            typeof source.senderSessionId !== "string" || !source.senderSessionId ||
            (message.content != null && (!Array.isArray(message.content) || !message.content.every(relayPartIsRenderable)))) return null;
        return source;
      }

      function RelayCard({ sessionId, message, waking, matched, renderFactorySlot }) {
        useLocale();
        const [expanded, setExpanded] = React.useState(false);
        const disclosure = { expanded, toggle: () => setExpanded((current) => !current) };
        const { body, images, senderAddress, nativeSession } = React.useMemo(() => relayDisplayContent(message), [message]);
        const preview = React.useMemo(() => previewForBody(body, images.length), [body, images.length]);
        const subagent = matched.kind === "agent-message" && !nativeSession;
        const rawTarget = matched.senderSessionId;
        const peerHostId = matched.senderHostId;
        const recordedTitle = subagent ? senderAddress
          : typeof matched.senderTitle === "string" ? matched.senderTitle : "";
        return h(MessageCard, { direction: "received", ownerId: sessionId, rawTarget, subagent, preview,
          recordedTitle, peerHostId, peerFingerprint: matched.senderHostFingerprint, time: message.time, disclosure },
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

      function toolText(args, key) {
        return args?.complete(key) ? args.text(key) : undefined;
      }

      function legacyNativeReceipt(text) {
        if (!text.startsWith("{")) return undefined;
        try {
          const receipt = JSON.parse(text);
          if (receipt?.status === "accepted" && typeof receipt.messageId === "string") return receipt.messageId;
        } catch {
          // Native results may contain ordinary text instead of a structured receipt.
        }
        return undefined;
      }

      function SentCard({ sessionId, toolName, phase, block, inspect, useDisclosure, loadImage, renderFactorySlot }) {
        useLocale();
        const disclosure = useDisclosure();
        const subagent = toolName === "send_message";
        const settled = phase === "result";
        const state = settled ? block.isError ? "failed" : "accepted" : "pending";
        const meta = settled && block.meta && typeof block.meta === "object" ? block.meta : {};
        const resultText = settled ? contentText(block.content) : "";
        const nativeAddress = subagent ? toolText(block.args, "agent") ?? toolText(block.args, "agent_id") ??
          toolText(block.args, "subagent_id") ?? toolText(block.args, "target") ??
          (state === "accepted" ? /^message delivered to (?:agent|subagent) (\S+)$/u.exec(resultText)?.[1] : undefined) : undefined;
        const acceptedTarget = !subagent && state === "accepted" && typeof meta.to === "string" && meta.to ? meta.to : undefined;
        const rawTarget = subagent ? nativeAddress ?? "" : acceptedTarget ?? toolText(block.args, "to") ?? "";
        const peerHostId = !subagent ? meta.targetHostId ?? zenScope.exec(rawTarget)?.[0].slice(3, -1) : undefined;
        const recordedTitle = subagent ? nativeAddress : acceptedTarget && typeof meta.targetTitle === "string" ? meta.targetTitle : undefined;
        const body = phase === "preparing" ? undefined : toolText(block.args, subagent ? "message" : "content");
        const messageId = state !== "accepted" ? "" : typeof meta.messageId === "string" ? meta.messageId
          : subagent ? legacyNativeReceipt(resultText) : resultText.match(/^messageId: ([\w-]+)$/m)?.[1];
        const failure = state === "failed" ? resultText || block.error?.reason ||
          (block.error?.code === "interrupted" ? uiText("发送已中断", "Sending was interrupted") :
            uiText("消息发送失败", "Sending failed")) : "";
        const technicalDetails = !subagent && settled && meta.mode && meta.targetRuntimeStatus &&
          h(TechnicalDetails, { mode: meta.mode, targetRuntimeStatus: meta.targetRuntimeStatus,
            recordedSetting: meta.showTechnicalDetails });
        const images = !subagent && state === "accepted" ? imageRefs(meta) : [];
        const preview = React.useMemo(() => previewForBody(body, images.length), [body, images.length]);
        return h(MessageCard, { direction: "sent", state, ownerId: sessionId, rawTarget, recordedTitle, subagent, peerHostId,
          peerFingerprint: meta.targetHostFingerprint, preview,
          time: settled ? block.callTime ?? block.time : block.time, disclosure },
          // The toolview owner supplies the Chat-owned Gateway loader bound to this Session; it is forwarded as-is.
          h(ImagePreview, { sessionId, images, loadImage, align: "end", renderFactorySlot,
            unavailableText: uiText("当前 Harness 未提供图片预览。", "This Harness does not provide image previews.") }),
          typeof body === "string" && body ? messageBody(body, false) : null,
          failure ? h("p", { className: "agent-msg-card-error" }, failure) : null,
          subagent && state === "accepted" && resultText && !messageId ? h("p", { className: "agent-msg-card-note" }, resultText) : null,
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
      ctx.slots.inject("tool.call.toolview", () => ctx.slots.register({
        name: "tool.call.toolview", key: "send_message", priority: -10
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
        .agent-msg-card-summary {
          display: flex; align-items: baseline; flex-wrap: wrap; gap: 0 6px;
          flex: 1 1 145px; min-width: 0; overflow-wrap: anywhere; font-weight: 500;
        }
        .agent-msg-card-title { min-width: 0; max-width: 100%; }
        .agent-msg-card-type {
          display: inline-flex; align-items: center; gap: 3px; margin-inline-start: 6px;
          color: var(--dsw-alias-label-secondary); white-space: nowrap; font-size: 11px; font-weight: 500;
        }
        .agent-msg-card-type svg { width: 12px; height: 12px; }
        .agent-msg-card-preview {
          display: flex; align-items: baseline; gap: 5px; flex: 1 1 52px; min-width: 0;
          color: var(--dsw-alias-label-secondary); font-size: 12px;
        }
        .agent-msg-card-preview-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .agent-msg-card-preview-text:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, currentColor); outline-offset: 2px; border-radius: 2px; }
        .agent-msg-card-preview-images { flex: none; white-space: nowrap; }
        .agent-msg-card-preview:has(.agent-msg-card-preview-images) { flex-basis: 102px; }
        /* 截断摘要的完整文本气泡：与 Core Tooltip 气泡同形（ui-primitives Tooltip.module.css），
           经 Popover top layer 展示。UA 的 [popover] 自带 inset:0 / margin:auto / border / padding / Canvas 配色，
           这里全部改写，否则 left/top 会被自动外边距二次偏移。不支持 Popover 的浏览器里停留在卡片内。 */
        .agent-msg-tooltip {
          position: fixed; inset: auto; z-index: 1100; width: max-content; height: auto; box-sizing: border-box;
          max-width: min(50vw, calc(100vw - 24px)); max-height: calc(100vh - 24px); overflow: auto;
          margin: 0; padding: 3px 7px; border: 0; border-radius: var(--dsw-radius-sm);
          background: var(--dsw-alias-tooltip-bg); color: var(--dsw-alias-tooltip-label);
          font-size: 13px; line-height: 20px; font-weight: 400; white-space: pre-line; overflow-wrap: break-word;
          pointer-events: none; animation: agent-msg-tooltip-in 150ms var(--ds-ease-in-out, ease-in-out);
        }
        @keyframes agent-msg-tooltip-in { from { opacity: 0; } }
        @media (prefers-reduced-motion: reduce) { .agent-msg-tooltip { animation: none; } }
        .agent-msg-card-link {
          display: inline; padding: 0; border: 0; background: none; color: var(--dsw-alias-state-business-primary);
          cursor: pointer; text-align: start; text-decoration: underline; text-underline-offset: 3px;
          font: inherit; font-weight: 650; overflow-wrap: anywhere; max-width: 100%;
        }
        .agent-msg-card[data-direction="sent"] .agent-msg-card-link { color: var(--dsw-alias-state-success-primary); }
        .agent-msg-card-link:hover { text-decoration-thickness: 2px; }
        .agent-msg-card-navigation-error, .agent-msg-card-navigation-note { margin-inline-start: 6px; font-size: 12px; }
        .agent-msg-card-navigation-error { color: var(--dsw-alias-state-error-primary); }
        .agent-msg-card-link svg { width: 13px; height: 13px; margin-inline-start: 3px; }
        .agent-msg-card-meta {
          display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 0 9px;
          min-width: 0; max-width: 100%; margin-inline-start: auto;
        }
        .agent-msg-card-meta time { white-space: nowrap; font-size: 12px; }
        .agent-msg-card-status { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; }
        .agent-msg-card-status svg { width: 14px; height: 14px; }
        .agent-msg-card-clock { display: flex; flex: none; align-items: center; gap: 9px; }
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
      // One plugin-wide fallback input tracker; each card shares it instead of adding its own listeners.
      document.addEventListener("pointerdown", trackPointerInput, true);
      document.addEventListener("keydown", trackKeyboardInput, true);
      document.addEventListener("click", openSender);
      document.addEventListener("keydown", onKeyDown);
      ctx.effect(() => () => {
        observer.disconnect();
        unsubscribeSessions();
        unsubscribeLocale();
        document.removeEventListener("click", openSender);
        document.removeEventListener("keydown", onKeyDown);
        document.removeEventListener("pointerdown", trackPointerInput, true);
        document.removeEventListener("keydown", trackKeyboardInput, true);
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
