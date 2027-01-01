import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

test('fork Client 只注入配置页所需服务，文案跟随 Harness locale', () => {
  assert.match(source, /const inject = \["slots", "locale"\]/)
  assert.match(source, /ctx\.locale\.getSnapshot\(\)/)
  assert.match(source, /React\.useSyncExternalStore/)
  assert.doesNotMatch(source, /document\.documentElement\.lang|navigator\.language/)
})

test('0.2.2 插件详情页注册 Host Config 表单，不再自建设置卡片', () => {
  assert.doesNotMatch(source, /settingsScope/)
  assert.doesNotMatch(source, /settings\.plugin\.item/)
  assert.doesNotMatch(source, /AgentMessageSettingsCard/)
  assert.doesNotMatch(source, /AGENT_MESSAGE_SETTINGS_NAMESPACE/)
  assert.match(source, /plugins\.bundle\.config/)
  assert.match(source, /CONFIG_BUNDLE_KEY = "dsh-agent-message"/)
  assert.match(source, /ctx\.inject\(\["configForms"\]/)
  assert.match(source, /configForms\.get\(CONFIG_NAMESPACE\)/)
  assert.match(source, /CONFIG_NAMESPACE = "agent-message"/)
  assert.match(source, /showTechnicalDetails/)
})

test('@会话引用完全复用 Harness 原生 source', () => {
  assert.doesNotMatch(source, /registerSource/)
  assert.doesNotMatch(source, /inputTriggers/)
  assert.doesNotMatch(source, /session\.prompt/)
  assert.doesNotMatch(source, /agent-message-session/)
})

test('fork Client 不再包含展示 Slot、卡片渲染、DOM 兜底或内置预览生成源', () => {
  assert.doesNotMatch(source, /conversation\.chat\.turn-trigger\.relay|conversation\.chat\.context\.relay/)
  assert.doesNotMatch(source, /conversation\.input\.queue\./)
  assert.doesNotMatch(source, /tool\.call\.toolview/)
  assert.doesNotMatch(source, /conversation\.images\.content/)
  assert.doesNotMatch(source, /MutationObserver/)
  assert.doesNotMatch(source, /data-context-relay-sender|data-agent-msg-relay-card|data-turn-trigger|data-context-injection-body/)
  assert.doesNotMatch(source, /agent-msg-card|agent-msg-queue|agent-msg-tooltip|agent-msg-session-link/)
  assert.doesNotMatch(source, /BEGIN GENERATED MESSAGE PREVIEW|previewForBody|relayDisplayContent|peerRelayBody/)
  assert.doesNotMatch(source, /registerFactory|ImageGallery|<img/)
})
