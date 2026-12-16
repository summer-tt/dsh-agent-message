import assert from 'node:assert/strict'
import test from 'node:test'
import { previewForBody, relayDisplayContent } from '../src/message-preview.js'

function previewForRelay(message, maxGraphemes) {
  const { body, images } = relayDisplayContent(message)
  return previewForBody(body, images.length, maxGraphemes)
}

const senderSessionId = 'b7b620da-0cf4-4403-a4e6-914daf66a2c2'
const peerSource = { kind: 'dsh-agent-message', form: 'relay', protocolVersion: 1, senderSessionId }
const nativeSource = { kind: 'agent-message', form: 'relay', senderSessionId }
const text = (value) => ({ type: 'text', text: value })
const image = { type: 'image', attachment: { attachmentId: 'sha256:' + 'a1'.repeat(32) } }
const peerHeader = `<dsh-agent-message>${JSON.stringify({ senderSessionId })}</dsh-agent-message>`

function relay(source, ...content) {
  return previewForRelay({ source, content })
}

test('takes the first informative sentence and normalizes Unicode whitespace', () => {
  assert.deepEqual(previewForBody('  ??? \r\n\t请先\n 检查\u0085附件。之后发版。'), {
    text: '请先 检查 附件。', imageCount: 0,
  })
  assert.deepEqual(previewForBody('Use v1.2.3 for this test. Report the outcome.'), {
    text: 'Use v1.2.3 for this test.', imageCount: 0,
  })
  assert.deepEqual(previewForBody('“已完成。”继续发版。'), { text: '“已完成。”', imageCount: 0 })
  assert.deepEqual(previewForBody('👀! Follow up later.'), { text: '👀!', imageCount: 0 })
  assert.deepEqual(previewForBody('  无句号的正文  '), { text: '无句号的正文', imageCount: 0 })
})

test('clips at grapheme boundaries with the ellipsis inside the budget', () => {
  const sequence = 'A👩🏽‍💻e\u0301🇨🇳𠀀B'
  assert.deepEqual(previewForBody(sequence, 0, 6), { text: sequence, imageCount: 0 })
  assert.deepEqual(previewForBody(sequence, 0, 5), { text: 'A👩🏽‍💻e\u0301🇨🇳…', imageCount: 0 })
  assert.deepEqual(previewForBody(sequence, 0, 2), { text: 'A…', imageCount: 0 })
  assert.deepEqual(previewForBody(sequence, 0, 1), { text: '…', imageCount: 0 })
  assert.deepEqual(previewForBody('text here', 0, 5), { text: 'text…', imageCount: 0 })
  assert.deepEqual(previewForBody('界'.repeat(81)), { text: '界'.repeat(79) + '…', imageCount: 0 })
  assert.throws(() => previewForBody('abc', 0, 0), RangeError)
})

test('strips the peer wire header from a matching relay and preserves subsequent blocks', () => {
  for (const separator of ['\n\n', '\r\n\r\n']) {
    assert.deepEqual(relay(peerSource, text(peerHeader + separator + '  请核对'), image, text('附件。接着发版。')), {
      text: '请核对 附件。', imageCount: 1,
    })
  }
})

test('preserves unwrapped, malformed, and mismatched peer header text', () => {
  const cases = [
    '<dsh-agent-message> This is a literal tag.',
    '<dsh-agent-message>invalid</dsh-agent-message>\n\nUser prose.',
    '<dsh-agent-message>{}</dsh-agent-message>\n\nUser prose.',
    '<dsh-agent-message>{"senderSessionId":"other"}</dsh-agent-message>\n\nUser prose.',
    peerHeader + ' User prose.',
  ]
  for (const body of cases) {
    assert.deepEqual(previewForRelay({ source: peerSource, content: [text(body)] }, 200), {
      text: body.replace(/\s+/g, ' '), imageCount: 0,
    })
  }
  for (const source of [undefined, { ...peerSource, form: 'notice' }, nativeSource]) {
    const body = peerHeader + '\n\nLiteral prose.'
    assert.deepEqual(previewForRelay({ source, content: [text(body)] }, 200), {
      text: peerHeader + ' Literal prose.', imageCount: 0,
    })
  }
})

test('strips only the native relay’s first complete sender block', () => {
  for (const address of ['lead', 'reviewer/checker', senderSessionId]) {
    assert.deepEqual(relay(nativeSource, text(`Agent ${address} sent a message: `), text('Build passed. Ship next.')), {
      text: 'Build passed.', imageCount: 0,
    })
  }
  assert.deepEqual(relay(nativeSource, text(`Agent ${senderSessionId} sent a message:`), text('Old body.')), {
    text: 'Old body.', imageCount: 0,
  })
  const body = 'Agent lead sent a message: preserve this sentence.'
  assert.deepEqual(relay(nativeSource, text(body)), { text: body, imageCount: 0 })
  assert.deepEqual(relay(nativeSource, text('Agent lead sent a message: '), text(body), image), {
    text: body, imageCount: 1,
  })
  assert.deepEqual(relay(peerSource, text('Agent lead sent a message: ')), {
    text: 'Agent lead sent a message:', imageCount: 0,
  })
  const mismatchedAddress = 'Agent 52224ac7-b02b-4d25-8c6e-123456789abc sent a message: '
  assert.deepEqual(relay(nativeSource, text(mismatchedAddress)), {
    text: mismatchedAddress.trim(), imageCount: 0,
  })
})

test('recognizes only the matching native session attribution and preserves literal body text', () => {
  const prefix = `Session ${senderSessionId} sent a message: `
  const message = { source: nativeSource, content: [text(prefix), text(prefix + 'Hello')] }
  const parsed = relayDisplayContent(message)
  assert.equal(parsed.nativeSession, true)
  assert.equal(parsed.body, prefix + 'Hello')
  for (const source of [peerSource, { ...nativeSource, senderSessionId: 'other' }, { kind: 'user' }]) {
    const literal = relayDisplayContent({ ...message, source })
    assert.equal(literal.nativeSession, false)
    assert.equal(literal.body, prefix + '\n' + prefix + 'Hello')
  }
})

test('leaves parsed outbound bodies intact and keeps the caller’s image count', () => {
  const body = 'Agent lead sent a message: this is part of the body. Next.'
  assert.deepEqual(previewForBody(body, 2), { text: 'Agent lead sent a message: this is part of the body.', imageCount: 2 })
  assert.deepEqual(previewForBody(peerHeader + '\n\nLiteral prose.', 0, 200), {
    text: peerHeader + ' Literal prose.', imageCount: 0,
  })
})

test('returns no placeholder text for pure images and historical records without a body', () => {
  for (const body of [undefined, null, '', '\r\n\t', ' ... !? ']) {
    assert.deepEqual(previewForBody(body), { text: null, imageCount: 0 })
    assert.deepEqual(previewForBody(body, 2), { text: null, imageCount: 2 })
  }
  assert.deepEqual(previewForRelay({ source: peerSource }), { text: null, imageCount: 0 })
  assert.deepEqual(relay(peerSource, text(peerHeader + '\n\n')), { text: null, imageCount: 0 })
  assert.deepEqual(relay(peerSource, text(peerHeader + '\n\n'), image), { text: null, imageCount: 1 })
  assert.deepEqual(relay(nativeSource, text('Agent lead sent a message: '), image, image), {
    text: null, imageCount: 2,
  })
})

test('counts image references without reading any fields other than their attachment ID', () => {
  const attachment = { attachmentId: 'opaque-ref', get bytes() { throw new Error('must not inspect attachment bytes') } }
  assert.deepEqual(relay(peerSource, { type: 'text' }, { type: 'image', attachment }, { type: 'image' },
    { type: 'image', attachment: {} }, { type: 'file', attachment }, null), { text: null, imageCount: 1 })
})
