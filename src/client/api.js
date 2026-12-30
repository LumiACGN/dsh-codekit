/**
 * 同源 HTTP / NDJSON 接口封装：统一携带 `content-type: application/json`
 * 与自定义 CSRF 校验头 `x-dsh-codekit: 1`。
 */

import { API_HEADER, API_PATH } from './utils.js'

function requestHeaders() {
  return {
    'content-type': 'application/json',
    [API_HEADER]: '1',
  }
}

export async function apiRequest(action, payload, options = {}) {
  let response
  try {
    response = await fetch(`${API_PATH}/${action}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: requestHeaders(),
      body: JSON.stringify(payload ?? {}),
      signal: options.signal,
    })
  } catch (error) {
    if (error?.name === 'AbortError') throw error
    throw new Error('无法连接代码工作台接口，请刷新页面后重试')
  }
  let envelope = null
  try {
    envelope = await response.json()
  } catch {
    envelope = null
  }
  if (!response.ok || envelope?.ok !== true) {
    const message = typeof envelope?.error?.message === 'string' && envelope.error.message.length > 0
      ? envelope.error.message
      : `代码工作台接口请求失败（HTTP ${response.status}）`
    const error = new Error(message)
    error.code = envelope?.error?.code
    throw error
  }
  return envelope.value
}

export async function apiStreamRequest(action, payload, options = {}) {
  let response
  try {
    response = await fetch(`${API_PATH}/${action}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: requestHeaders(),
      body: JSON.stringify(payload ?? {}),
      signal: options.signal,
    })
  } catch (error) {
    if (error?.name === 'AbortError') throw error
    throw new Error('无法连接代码工作台接口，请刷新页面后重试')
  }
  if (!response.ok) {
    let envelope = null
    try { envelope = await response.json() } catch { envelope = null }
    const message = typeof envelope?.error?.message === 'string' && envelope.error.message.length > 0
      ? envelope.error.message
      : `代码工作台接口请求失败（HTTP ${response.status}）`
    const error = new Error(message)
    error.code = envelope?.error?.code
    throw error
  }
  const decoder = new TextDecoder()
  let pending = ''
  const consume = async text => {
    pending += text
    let newlineIndex
    while ((newlineIndex = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, newlineIndex).replace(/\r$/u, '')
      pending = pending.slice(newlineIndex + 1)
      if (line.trim().length === 0) continue
      const event = JSON.parse(line)
      if (typeof options.onEvent === 'function') await options.onEvent(event)
    }
  }
  if (response.body !== null && response.body !== undefined && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader()
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        await consume(decoder.decode(value, { stream: true }))
      }
    } finally {
      try { await reader.cancel?.() } catch { /* 忽略已关闭流 */ }
      try { reader.releaseLock?.() } catch { /* 忽略 */ }
    }
  } else {
    const text = await response.text()
    await consume(decoder.decode())
    await consume(text)
  }
  pending += decoder.decode()
  if (pending.trim().length > 0) {
    const event = JSON.parse(pending)
    if (typeof options.onEvent === 'function') await options.onEvent(event)
  }
}
