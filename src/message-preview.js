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
export function previewForBody(body, imageCount = 0, maxGraphemes = defaultMaxGraphemes) {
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
export function relayDisplayContent({ source, content }) {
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
