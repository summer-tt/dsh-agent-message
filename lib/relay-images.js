export const MAX_RELAY_IMAGES = 20
const CURRENT_TURN = 'current-turn'
const DISCOVERY_PAGE_SIZE = 20
const SAFE_STORAGE_ERROR_CODES = new Set(['ATTACHMENT_CORRUPT', 'ATTACHMENT_READ_FAILED', 'INVALID_ATTACHMENT_REF'])

function ownImageMessages(events, scope, turnStart, beforeSeq) {
  if (scope === CURRENT_TURN && turnStart === null) return []
  const messages = []
  for (const event of events) {
    if (event.type !== 'user/message' || event.surfaceOp !== 'append' ||
      !Number.isSafeInteger(event.seq) || event.seq >= beforeSeq) continue
    if (scope === CURRENT_TURN && event.seq <= turnStart) continue
    const message = event.data
    if (message?.role !== 'user' || message.source?.kind !== 'user' || message.source.form !== undefined ||
      typeof message.id !== 'string' || !message.id) continue
    if (!Array.isArray(message.content)) continue
    const images = message.content.filter((block) => block?.type === 'image')
    if (images.length > 0) messages.push({ messageId: message.id, seq: event.seq, time: event.time, images })
  }
  return messages
}

export function currentTurnStart(agents, session) {
  const start = agents.turnBoundaryOf?.(session)?.openTurnStartSeq
  if (start !== null && !Number.isSafeInteger(start)) {
    throw new Error('当前 Harness 无法确定本轮边界，请用历史列表提供的 messageId 精确选图')
  }
  return start
}

export function listRelayImages(events, { scope, turnStart, beforeSeq }) {
  const messages = ownImageMessages(events, scope, turnStart, beforeSeq ?? Infinity)
  // Keep current-turn ordinals tied to the full turn across pages.
  const turnOffsets = new Map()
  if (scope === CURRENT_TURN) {
    let currentTurnIndex = 0
    for (const message of messages) {
      turnOffsets.set(message.seq, currentTurnIndex)
      currentTurnIndex += message.images.length
    }
  }
  const page = messages.slice(-DISCOVERY_PAGE_SIZE).reverse()
  return {
    scope,
    ...(scope === CURRENT_TURN ? { turnStartSeq: turnStart } : {}),
    messages: page.map(({ messageId, seq, time, images }) => ({
      messageId,
      seq,
      time,
      images: images.map(({ attachment }, index) => ({
        imageIndex: index + 1,
        ...(scope === CURRENT_TURN ? { currentTurnIndex: turnOffsets.get(seq) + index + 1 } : {}),
        ...(typeof attachment?.name === 'string' ? { name: attachment.name } : {}),
        ...(positiveInteger(attachment?.width) && positiveInteger(attachment?.height)
          ? { width: attachment.width, height: attachment.height }
          : {}),
      })),
    })),
    ...(messages.length > page.length ? { nextBeforeSeq: page.at(-1).seq } : {}),
  }
}

export function parseImageSelections(images) {
  if (images === undefined) return []
  if (!Array.isArray(images)) throw new Error('images 必须是按投递顺序排列的图片选择列表')
  if (images.length > MAX_RELAY_IMAGES) throw new Error(`每条消息最多可转发 ${MAX_RELAY_IMAGES} 张图片`)
  for (const [index, choice] of images.entries()) {
    if (choice === null || typeof choice !== 'object' || Object.keys(choice).length !== 2 ||
      !Object.hasOwn(choice, 'messageId') || typeof choice.messageId !== 'string' || !choice.messageId ||
      !Object.hasOwn(choice, 'imageIndex') || !Number.isSafeInteger(choice.imageIndex) || choice.imageIndex < 1) {
      throw new Error(`第 ${index + 1} 个图片选择需要 messageId 和从 1 开始的 imageIndex`)
    }
  }
  return images
}

function selectImageRefs(events, turnStart, choices) {
  const messages = ownImageMessages(events, 'history', null, Infinity)
  const byId = new Map(messages.map((message) => [message.messageId, message.images]))
  const turnImages = turnStart === null ? [] : messages.filter((message) => message.seq > turnStart)
    .flatMap((message) => message.images)
  return choices.map(({ messageId, imageIndex }, index) => {
    const images = messageId === CURRENT_TURN ? turnImages : byId.get(messageId)
    if (images === undefined) {
      throw new Error(`第 ${index + 1} 个图片选择未对应当前会话自有的已提交用户图片消息`)
    }
    const block = images[imageIndex - 1]
    if (block === undefined) throw new Error(`第 ${index + 1} 个图片选择的序号超出该消息或本轮的图片数量`)
    if (block.attachment === undefined) throw new Error(`第 ${index + 1} 张图片缺少持久化引用`)
    return block.attachment
  })
}

function positiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0
}

function imageLimits(attachments) {
  const limits = attachments?.imageLimits
  if (typeof attachments?.readImage !== 'function' || !limits || !Array.isArray(limits.mediaTypes) ||
    ![limits.maxImagesPerMessage, limits.maxImageBytes, limits.maxMessageImageBytes,
      limits.maxImagePixels, limits.maxImageDimension].every(positiveInteger)) {
    throw new Error('当前 Host 未提供可验证图片及其限制的附件服务')
  }
  return limits
}

export async function resolveRelayImages(attachments, events, turnStart, choices, signal) {
  const limits = imageLimits(attachments)
  if (choices.length > limits.maxImagesPerMessage) {
    throw new Error(`当前 Host 每条消息最多允许 ${limits.maxImagesPerMessage} 张图片`)
  }
  const refs = selectImageRefs(events, turnStart, choices)
  let total = 0
  for (const [index, ref] of refs.entries()) {
    if (!ref || typeof ref.attachmentId !== 'string' || !ref.attachmentId ||
      ![ref.bytes, ref.width, ref.height].every(positiveInteger)) {
      throw new Error(`第 ${index + 1} 张图片的持久化引用无效`)
    }
    if (!limits.mediaTypes.includes(ref.mediaType)) {
      throw new Error(`第 ${index + 1} 张图片的格式不在当前 Host 允许范围内`)
    }
    if (ref.bytes > limits.maxImageBytes) {
      throw new Error(`第 ${index + 1} 张图片超过当前 Host 的单图上限 ${limits.maxImageBytes} 字节`)
    }
    if (Math.max(ref.width, ref.height) > limits.maxImageDimension || ref.width * ref.height > limits.maxImagePixels) {
      throw new Error(`第 ${index + 1} 张图片超过当前 Host 的尺寸或像素上限`)
    }
    total += ref.bytes
  }
  if (total > limits.maxMessageImageBytes) {
    throw new Error(`图片总大小 ${total} 字节超过当前 Host 的上限 ${limits.maxMessageImageBytes} 字节`)
  }
  for (const [index, ref] of refs.entries()) {
    signal?.throwIfAborted()
    try {
      await attachments.readImage(ref, signal)
    } catch (error) {
      signal?.throwIfAborted()
      let reason = '附件服务无法确认完整性'
      if (error?.code === 'ATTACHMENT_NOT_FOUND') reason = '存储中找不到图片'
      else if (SAFE_STORAGE_ERROR_CODES.has(error?.code)) reason = `附件验证失败（${error.code}）`
      throw new Error(`第 ${index + 1} 张图片无法转发：${reason}`)
    }
  }
  return refs
}

export function imagePresentationRef({ attachmentId, mediaType, bytes, width, height }) {
  return { attachmentId, mediaType, bytes, width, height }
}

export function imageSelectionTurnStart(agents, session, choices) {
  if (!choices.some(({ messageId }) => messageId === CURRENT_TURN)) return null
  const start = currentTurnStart(agents, session)
  if (start === null) throw new Error('当前没有执行中的轮次，请使用已提交用户消息的完整 messageId 选图')
  return start
}
