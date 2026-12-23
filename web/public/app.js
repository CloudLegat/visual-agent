import { format, texts } from './i18n.js'

const STORAGE_KEY = 'visual-agent:v1'
const POLL_MS = 1500
const MAX_STYLES = 3
const ACCEPTED = new Set(['image/jpeg', 'image/png'])
const REFUSALS = {
  changed_meanwhile: 'refusedChanged',
  could_not_apply: 'refusedCouldNot',
  not_found: 'refusedNotFound',
  not_understood: 'refusedNotUnderstood',
  took_too_long: 'refusedTooLong',
  unavailable: 'refusedUnavailable',
}

const $ = (selector, root = document) => root.querySelector(selector)
const app = $('#app')

const stored = readStorage()
const state = {
  current: 1,
  job: stored.job ?? null,
  lang: stored.lang ?? (navigator.language.toLowerCase().startsWith('ru') ? 'ru' : 'en'),
  maxUploadBytes: 10 * 1024 * 1024,
  messages: stored.messages ?? [],
  project: stored.project ?? null,
  size: '1080x1080',
  slotErrors: {},
  slots: { logo: null, product: null, style: [] },
  versions: [],
  viewing: null,
}
let pollTimer = null
let progressTimer = null

function uuid() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function readStorage() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') ?? {}
  } catch {
    return {}
  }
}

function persist() {
  const { job, lang, messages, project } = state
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ job, lang, messages, project }))
  } catch {
    localStorage.removeItem(STORAGE_KEY)
  }
}

function t(key, values) {
  const value = texts[state.lang][key] ?? texts.en[key] ?? key
  return typeof value === 'string' ? format(value, values) : value
}

function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag)
  for (const [name, value] of Object.entries(attributes)) {
    if (value === false || value === null || value === undefined) continue
    if (name === 'class') node.className = value
    else if (name === 'style') node.style.cssText = value
    else if (name === 'text') node.textContent = value
    else if (name.startsWith('on')) node.addEventListener(name.slice(2), value)
    else node.setAttribute(name, value === true ? '' : value)
  }
  node.append(...children.filter((child) => child !== null && child !== undefined && child !== false))
  return node
}

function icon(path, viewBox = '0 0 20 20') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', viewBox)
  svg.setAttribute('aria-hidden', 'true')
  svg.innerHTML = path
  return svg
}

const ICONS = {
  check: '<path d="M5 10.5l3.2 3L15 6.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  close: '<path d="M6 6l8 8M14 6l-8 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  image: '<rect x="3" y="4" width="14" height="12" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="7.5" cy="8.5" r="1.5" fill="currentColor"/><path d="M4 14l4-3.5 3 2.5 2.5-2 3.5 3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>',
  info: '<circle cx="10" cy="10" r="7.25" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10 9v4.5M10 6.5v.01" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  plus: '<path d="M10 5v10M5 10h10" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  question: '<circle cx="10" cy="10" r="7.25" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 8a2 2 0 1 1 2.8 1.8c-.5.3-.8.7-.8 1.2v.5M10 14v.01" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  undo: '<path d="M7.5 5.5L4 9l3.5 3.5M4.5 9H12a4 4 0 0 1 0 8H9" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>',
  warn: '<path d="M10 3.5l7 12.5H3z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M10 8.5v3.5M10 14.2v.01" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
}

async function api(path, { body, method = 'GET' } = {}) {
  try {
    const response = await fetch(`api/${path}`, {
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      method,
    })
    const text = await response.text()
    const data = text === '' ? {} : JSON.parse(text)
    if (response.status === 401 && path !== 'access') signedOut(true)
    return { data, ok: response.ok, status: response.status }
  } catch {
    return { data: {}, ok: false, status: 0 }
  }
}

function uploadFile(file, onProgress) {
  return new Promise((resolve) => {
    const request = new XMLHttpRequest()
    request.open('POST', 'api/uploads')
    request.setRequestHeader('Content-Type', file.type)
    request.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total)
    })
    request.addEventListener('load', () => {
      let data = {}
      try {
        data = JSON.parse(request.responseText || '{}')
      } catch {
        data = {}
      }
      resolve({ data, status: request.status })
    })
    request.addEventListener('error', () => resolve({ data: {}, status: 0 }))
    request.send(file)
  })
}

function setScreen(screen) {
  app.dataset.screen = screen
  document.body.dataset.screen = screen
  window.scrollTo({ top: 0 })
}

function toast(message, tone = 'warn') {
  const node = $('#toast')
  node.textContent = message
  node.dataset.tone = tone
  node.hidden = false
  clearTimeout(toast.timer)
  toast.timer = setTimeout(() => {
    node.hidden = true
  }, 5200)
}

function applyLanguage() {
  document.documentElement.lang = state.lang
  for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n)
  for (const node of document.querySelectorAll('[data-i18n-placeholder]')) node.placeholder = t(node.dataset.i18nPlaceholder)
  for (const node of document.querySelectorAll('[data-i18n-title]')) {
    node.title = t(node.dataset.i18nTitle)
    node.setAttribute('aria-label', t(node.dataset.i18nTitle))
  }
  for (const button of document.querySelectorAll('[data-lang]')) button.setAttribute('aria-pressed', String(button.dataset.lang === state.lang))
  renderSlots()
  renderFormats()
  renderChips()
  renderStudio()
  if (state.job !== null) renderProgress()
}

function sizeText(bytes) {
  const ru = state.lang === 'ru'
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} ${ru ? 'КБ' : 'KB'}`
  const mb = (bytes / (1024 * 1024)).toFixed(1)
  return ru ? `${mb.replace('.', ',')} МБ` : `${mb} MB`
}

function limitMb() {
  return Math.round(state.maxUploadBytes / (1024 * 1024))
}

function checkFile(file) {
  if (!ACCEPTED.has(file.type)) return t('errType')
  if (file.size > state.maxUploadBytes) return t('errTooLarge', { mb: limitMb(), size: sizeText(file.size) })
  return null
}

function chooseFiles({ multiple, onFiles }) {
  const input = el('input', { accept: 'image/png,image/jpeg', multiple, type: 'file' })
  input.addEventListener('change', () => onFiles([...input.files]))
  input.click()
}

function dropZone({ compact = false, multiple = false, onFiles }) {
  const zone = el('button', { class: `drop${compact ? ' drop-compact' : ''}`, type: 'button' },
    el('span', { class: 'drop-icon' }, icon(compact ? ICONS.plus : ICONS.image)),
    compact ? el('span', { class: 'drop-title', text: t('addExample') }) : el('span', { class: 'drop-title', text: t('dropTitle') }),
    compact ? null : el('span', { class: 'drop-formats', text: t('dropFormats', { mb: limitMb() }) }),
  )
  zone.addEventListener('click', () => chooseFiles({ multiple, onFiles }))
  zone.addEventListener('dragover', (event) => {
    event.preventDefault()
    zone.classList.add('is-over')
  })
  zone.addEventListener('dragleave', () => zone.classList.remove('is-over'))
  zone.addEventListener('drop', (event) => {
    event.preventDefault()
    zone.classList.remove('is-over')
    onFiles([...event.dataTransfer.files])
  })
  return zone
}

function previewTile(item, { onRemove, onReplace }) {
  const busy = item.status === 'uploading'
  return el('div', { class: `preview${busy ? ' is-busy' : ''}` },
    el('div', { class: 'preview-image' },
      el('img', { alt: '', src: item.url }),
      busy ? el('div', { class: 'preview-progress' },
        el('span', { text: t('uploading', { pct: Math.round(item.progress * 100) }) }),
        el('div', { class: 'progress-track' }, el('span', { style: `width:${Math.round(item.progress * 100)}%` })),
      ) : el('span', { class: 'preview-ok' }, icon(ICONS.check)),
    ),
    el('div', { class: 'preview-meta' },
      el('span', { class: 'preview-name', text: item.file.name }),
      el('span', { class: 'preview-size', text: sizeText(item.file.size) }),
    ),
    el('div', { class: 'preview-actions' },
      onReplace === null ? null : el('button', { class: 'link', disabled: busy, onclick: onReplace, text: t('replace'), type: 'button' }),
      el('button', { 'aria-label': t('remove'), class: 'icon-btn', disabled: busy, onclick: onRemove, title: t('remove'), type: 'button' }, icon(ICONS.close)),
    ),
  )
}

function slotError(slot) {
  const message = state.slotErrors?.[slot]
  return message ? el('p', { class: 'slot-error', role: 'alert' }, icon(ICONS.warn), el('span', { text: message })) : null
}

function renderSingleSlot(slot) {
  const body = $(`[data-slot="${slot}"] .slot-body`)
  const item = state.slots[slot]
  const pick = (files) => takeSingle(slot, files)
  body.replaceChildren(...[
    item === null ? dropZone({ onFiles: pick }) : previewTile(item, {
      onRemove: () => {
        state.slots[slot] = null
        renderSlots()
      },
      onReplace: () => chooseFiles({ multiple: false, onFiles: pick }),
    }),
    slotError(slot),
  ].filter(Boolean))
  $(`[data-slot="${slot}"]`).classList.toggle('has-error', Boolean(state.slotErrors?.[slot]))
}

function renderStyleSlot() {
  const body = $('[data-slot="style"] .slot-body')
  const tiles = state.slots.style.map((item) => el('div', { class: `style-tile${item.status === 'uploading' ? ' is-busy' : ''}` },
    el('img', { alt: '', src: item.url }),
    item.status === 'uploading'
      ? el('div', { class: 'tile-progress' }, el('div', { class: 'progress-track' }, el('span', { style: `width:${Math.round(item.progress * 100)}%` })))
      : el('button', {
        'aria-label': t('remove'),
        class: 'icon-btn icon-btn-float',
        onclick: () => {
          state.slots.style = state.slots.style.filter((other) => other !== item)
          renderSlots()
        },
        title: t('remove'),
        type: 'button',
      }, icon(ICONS.close)),
  ))
  const grid = el('div', { class: `style-grid${tiles.length === 0 ? ' is-empty' : ''}` }, ...tiles)
  if (tiles.length === 0) grid.append(dropZone({ multiple: true, onFiles: takeStyles }))
  else if (tiles.length < MAX_STYLES) grid.append(dropZone({ compact: true, multiple: true, onFiles: takeStyles }))
  body.replaceChildren(...[grid, slotError('style')].filter(Boolean))
  $('[data-slot="style"]').classList.toggle('has-error', Boolean(state.slotErrors?.style))
}

function renderSlots() {
  renderSingleSlot('product')
  renderSingleSlot('logo')
  renderStyleSlot()
}

function setSlotError(slot, message) {
  state.slotErrors = { ...state.slotErrors, [slot]: message }
}

async function takeSingle(slot, files) {
  const [file] = files
  if (file === undefined) return
  const problem = checkFile(file)
  setSlotError(slot, problem)
  if (problem !== null) {
    renderSlots()
    return
  }
  const item = { file, id: null, progress: 0, status: 'uploading', url: URL.createObjectURL(file) }
  state.slots[slot] = item
  renderSlots()
  const result = await uploadFile(file, (progress) => {
    item.progress = progress
    if (state.slots[slot] === item) renderSingleSlot(slot)
  })
  if (state.slots[slot] !== item) return
  if (result.status === 201) {
    Object.assign(item, { id: result.data.id, status: 'done' })
  } else {
    state.slots[slot] = null
    setSlotError(slot, uploadError(result, file))
  }
  renderSlots()
}

function uploadError(result, file) {
  if (result.status === 413) return t('errTooLarge', { mb: limitMb(), size: sizeText(file.size) })
  if (result.status === 415) return t('errType')
  return t('errUpload')
}

async function takeStyles(files) {
  const room = MAX_STYLES - state.slots.style.length
  let problem = files.length > room ? t('errTooMany', { max: MAX_STYLES }) : null
  const accepted = []
  for (const file of files.slice(0, room)) {
    const issue = checkFile(file)
    if (issue === null) accepted.push({ file, id: null, progress: 0, status: 'uploading', url: URL.createObjectURL(file) })
    else problem = issue
  }
  setSlotError('style', problem)
  state.slots.style.push(...accepted)
  renderSlots()
  await Promise.all(accepted.map(uploadStyle))
}

async function uploadStyle(item) {
  const result = await uploadFile(item.file, (progress) => {
    item.progress = progress
    if (state.slots.style.includes(item)) renderStyleSlot()
  })
  if (!state.slots.style.includes(item)) return
  if (result.status === 201) {
    Object.assign(item, { id: result.data.id, status: 'done' })
  } else {
    state.slots.style = state.slots.style.filter((other) => other !== item)
    setSlotError('style', uploadError(result, item.file))
  }
  renderSlots()
}

function renderFormats() {
  $('#format-options').replaceChildren(...t('formats').map(([value, name, pixels]) => {
    const [width, height] = value.split('x').map(Number)
    const selected = state.size === value
    return el('button', {
      'aria-checked': String(selected),
      class: `format${selected ? ' is-selected' : ''}`,
      onclick: () => {
        state.size = value
        renderFormats()
      },
      role: 'radio',
      type: 'button',
    },
    el('span', { class: 'format-shape-box' }, el('span', { class: 'format-shape', style: `width:${Math.round(26 * Math.min(1, width / height))}px;height:${Math.round(26 * Math.min(1, height / width))}px` })),
    el('span', { class: 'format-text' }, el('strong', { text: name }), el('small', { text: pixels })),
    )
  }))
}

function renderChips() {
  const fill = (target) => (text) => () => {
    const input = $(target)
    input.value = text
    input.dispatchEvent(new Event('input'))
    input.focus()
  }
  $('#brief-chips').replaceChildren(...t('chipsBrief').map((text) => el('button', { class: 'chip', onclick: fill('#brief-text')(text), text, type: 'button' })))
  $('#composer-chips').replaceChildren(...t('chipsEdit').map((text) => el('button', { class: 'chip', onclick: fill('#composer-text')(text), text, type: 'button' })))
}

function showError(selector, message) {
  const node = $(selector)
  node.hidden = message === null
  node.textContent = message ?? ''
}

async function createAd(event) {
  event.preventDefault()
  const { logo, product, style } = state.slots
  const text = $('#brief-text').value.trim()
  if (product === null || logo === null || style.length === 0) return showError('#brief-error', t('briefMissing'))
  if ([product, logo, ...style].some(({ status }) => status !== 'done')) return showError('#brief-error', t('briefWaitUploads'))
  if (text === '') return showError('#brief-error', t('briefNoText'))
  if (text.length > 900) return showError('#brief-error', t('briefTooLong'))
  showError('#brief-error', null)
  $('#brief-submit').disabled = true
  state.project = { id: product.id, logoId: logo.id, size: state.size, styleIds: style.map(({ id }) => id) }
  state.messages = []
  state.versions = []
  state.current = 1
  state.viewing = null
  const sent = await sendMessage({ kind: 'first', text })
  $('#brief-submit').disabled = false
  if (!sent) {
    state.project = null
    return
  }
  $('#brief-text').value = ''
  enterStudio()
}

async function sendMessage({ kind, text }) {
  const { project } = state
  const body = { logo_id: project.logoId, request_id: uuid(), size: project.size, style_ids: project.styleIds, text, version: state.current }
  const result = await api(`projects/${project.id}/messages`, { body, method: 'POST' })
  if (result.status === 202) {
    state.messages.push({ role: 'user', text })
    startJob({ id: result.data.job_id, kind })
    return true
  }
  handleSendFailure(result, kind)
  return false
}

function handleSendFailure(result, kind) {
  if (result.status === 401) return
  const error = result.data.error
  if (result.status === 409 && error === 'outdated') {
    toast(t('outdated'), 'info')
    void refreshProject()
    return
  }
  const message = { busy: t('busy'), not_available: t('notAvailable') }[error] ?? (result.status === 0 ? t('offline') : t('genericError'))
  if (kind === 'first') showError('#brief-error', message)
  else toast(message)
}

function startJob({ id, kind, target = null }) {
  state.job = { id, kind, started: Date.now(), status: 'queued', target }
  persist()
  renderStudio()
  startProgress()
  schedulePoll(400)
}

function schedulePoll(delay = POLL_MS) {
  clearTimeout(pollTimer)
  pollTimer = setTimeout(pollJob, delay)
}

async function pollJob() {
  const { job } = state
  if (job === null) return
  const result = await api(`jobs/${job.id}`)
  if (state.job !== job) return
  if (result.status === 401) return
  if (!result.ok) {
    if (result.status === 404) return finishJob({ kind: 'refused', reason: 'unavailable' })
    return schedulePoll(POLL_MS * 2)
  }
  if (result.data.state !== 'done') {
    job.status = result.data.state
    renderProgress()
    return schedulePoll()
  }
  await finishJob(result.data.result)
}

async function finishJob(result) {
  const { job } = state
  state.job = null
  stopProgress()
  const kept = state.current
  await refreshProject()
  state.messages.push(assistantMessage(result, { job, kept }))
  if (result.kind === 'version') state.viewing = null
  persist()
  renderStudio()
  revealResult(result)
}

function assistantMessage(result, { job, kept }) {
  if (result.kind === 'version') {
    return { key: job.kind === 'first' || kept === 1 ? 'resultFirst' : 'resultVersion', revision: result.version, role: 'assistant', tone: 'ok' }
  }
  if (result.kind === 'refused') {
    return { key: REFUSALS[result.reason] ?? 'refusedCouldNot', kept: kept > 1 ? kept : null, role: 'assistant', tone: 'warn' }
  }
  if (result.kind === 'question') return { key: 'askRephrase', role: 'assistant', tone: 'question' }
  return { role: 'assistant', text: result.text, tone: 'info' }
}

function revealResult(result) {
  if (!window.matchMedia('(max-width: 860px)').matches) return
  const target = result.kind === 'version' ? $('#canvas') : $('#messages').lastElementChild
  target?.scrollIntoView({ behavior: 'smooth', block: result.kind === 'version' ? 'start' : 'end' })
}

async function refreshProject() {
  if (state.project === null) return false
  const result = await api(`projects/${state.project.id}`)
  if (result.status === 404) {
    resetProject()
    return false
  }
  if (!result.ok) return false
  state.versions = result.data.versions
  state.current = result.data.current
  if (state.viewing !== null && !state.versions.some(({ number }) => number === state.viewing)) state.viewing = null
  if (result.data.pending_job && state.job === null) startJob({ id: result.data.pending_job, kind: 'edit' })
  return true
}

function creativeVersions() {
  return state.versions.filter(({ number }) => number > 1)
}

function label(revision) {
  return creativeVersions().findIndex(({ number }) => number === revision) + 1
}

function lineage() {
  const parents = new Map(state.versions.map(({ number, parent }) => [number, parent]))
  const path = new Set()
  for (let current = state.current; current !== null && current !== undefined; current = parents.get(current)) path.add(current)
  return path
}

function imageUrl(revision, download = false) {
  return `api/projects/${state.project.id}/versions/${revision}/image${download ? '?download=1' : ''}`
}

function shown() {
  return state.viewing ?? state.current
}

function renderStudio() {
  if (state.project === null) return
  renderStage()
  renderVersions()
  renderMessages()
  renderBriefSummary()
  const busy = state.job !== null
  $('#composer-send').disabled = busy
  $('#composer-text').disabled = busy
  app.classList.toggle('is-working', busy)
}

function renderStage() {
  const revision = shown()
  const hasCreative = revision > 1
  const canvas = $('#canvas')
  canvas.classList.toggle('is-empty', !hasCreative)
  canvas.classList.toggle('is-working', state.job !== null)
  const image = $('#canvas-image')
  if (!hasCreative || image.getAttribute('src') !== imageUrl(revision)) setRatio(state.project.size ?? '1080x1080')
  if (hasCreative) {
    const src = imageUrl(revision)
    if (image.getAttribute('src') !== src) image.src = src
    image.alt = t('version', { n: label(revision) })
  } else {
    image.removeAttribute('src')
  }
  $('#stage-title').textContent = hasCreative ? t('version', { n: label(revision) }) : t('firstTitle')
  const badge = $('#stage-badge')
  const path = lineage()
  const isCurrent = revision === state.current
  badge.hidden = !hasCreative
  badge.textContent = isCurrent ? t('current') : (path.has(revision) ? '' : t('setAside'))
  badge.hidden = !hasCreative || badge.textContent === ''
  badge.dataset.tone = isCurrent ? 'ok' : 'muted'
  const download = $('#download')
  download.classList.toggle('is-disabled', !hasCreative)
  download.setAttribute('aria-disabled', String(!hasCreative))
  download.href = hasCreative ? imageUrl(revision, true) : '#'
  download.setAttribute('download', hasCreative ? `ad-creative-v${label(revision)}.png` : '')
  const notice = $('#viewing-notice')
  notice.hidden = state.viewing === null || state.viewing === state.current
  if (!notice.hidden) {
    const reachable = path.has(state.viewing)
    notice.dataset.tone = reachable ? 'info' : 'muted'
    $('#viewing-text').textContent = reachable
      ? t('viewingOld', { current: label(state.current) || 1, n: label(state.viewing) })
      : t('viewingSetAside', { n: label(state.viewing) })
    $('#continue-here').hidden = !reachable
    $('#continue-here').disabled = state.job !== null
  }
}

function setRatio(size) {
  const [width, height] = size.split('x').map(Number)
  $('#canvas').style.setProperty('--ratio', String(width / height))
}

function renderVersions() {
  const versions = creativeVersions()
  const path = lineage()
  $('#versions-count').textContent = versions.length === 0 ? '' : t('versionsCount', { n: versions.length })
  const strip = $('#version-strip')
  const items = versions.map(({ number }, index) => {
    const classes = ['version']
    if (number === shown()) classes.push('is-selected')
    if (number === state.current) classes.push('is-current')
    if (!path.has(number)) classes.push('is-aside')
    return el('li', {},
      el('button', {
        'aria-current': number === shown() ? 'true' : null,
        'aria-label': t('version', { n: index + 1 }),
        class: classes.join(' '),
        onclick: () => {
          state.viewing = number === state.current ? null : number
          renderStudio()
        },
        type: 'button',
      },
      el('img', { alt: '', loading: 'lazy', src: imageUrl(number) }),
      el('span', { class: 'version-label', text: `v${index + 1}` }),
      number === state.current ? el('span', { class: 'version-dot', title: t('current') }) : null,
      ),
    )
  })
  if (state.job !== null && state.job.kind !== 'restore') items.push(el('li', {}, el('div', { class: 'version is-pending' }, el('span', { class: 'spinner spinner-sm' }))))
  if (items.length === 0) items.push(el('li', { class: 'version-empty' }, el('span', { class: 'muted', text: '—' })))
  strip.replaceChildren(...items)
}

function messageText(message) {
  if (message.text !== undefined) return message.text
  const main = t(message.key, { n: label(message.revision ?? 0) })
  return message.kept ? `${main} ${t('keptVersion', { n: label(message.kept) })}` : main
}

const TONE_ICONS = { info: ICONS.info, ok: ICONS.check, question: ICONS.question, undo: ICONS.undo, warn: ICONS.warn }

function renderMessages() {
  const list = $('#messages')
  if (state.messages.length === 0 && state.job === null) {
    list.replaceChildren(el('li', { class: 'messages-empty', text: t('emptyChat') }))
    return
  }
  const items = state.messages.map((message) => {
    if (message.role === 'user') return el('li', { class: 'msg msg-user' }, el('p', { text: message.text }))
    const thumb = message.revision && message.tone === 'ok'
      ? el('button', {
        class: 'msg-thumb',
        onclick: () => {
          state.viewing = message.revision === state.current ? null : message.revision
          renderStudio()
        },
        type: 'button',
      }, el('img', { alt: '', loading: 'lazy', src: imageUrl(message.revision) }), el('span', { text: `v${label(message.revision)}` }))
      : null
    return el('li', { class: `msg msg-agent tone-${message.tone}` },
      el('span', { class: 'msg-icon' }, icon(TONE_ICONS[message.tone] ?? ICONS.info)),
      el('div', { class: 'msg-body' }, el('p', { text: messageText(message) }), thumb),
    )
  })
  if (state.job !== null) {
    items.push(el('li', { class: 'msg msg-agent tone-typing' },
      el('span', { class: 'msg-icon' }, el('span', { class: 'spinner spinner-sm' })),
      el('div', { class: 'msg-body' }, el('p', { class: 'typing', text: progressTitle() })),
    ))
  }
  list.replaceChildren(...items)
  list.scrollTop = list.scrollHeight
}

function renderBriefSummary() {
  const { project } = state
  const node = $('#brief-summary')
  const thumbs = (project.styleIds ?? []).map((id) => el('img', { alt: '', src: `api/projects/${id}/versions/1/image` }))
  node.replaceChildren(...[
    el('div', { class: 'summary-item' }, el('img', { alt: '', src: `api/projects/${project.id}/versions/1/image` }), el('span', { text: t('briefProduct') })),
    el('div', { class: 'summary-item' }, el('img', { alt: '', class: 'contain', src: `api/projects/${project.logoId}/versions/1/image` }), el('span', { text: t('briefLogo') })),
    thumbs.length === 0 ? null : el('div', { class: 'summary-item summary-style' },
      el('div', { class: 'summary-stack' }, ...thumbs),
      el('span', { text: t('briefStyle') }),
    ),
  ].filter(Boolean))
}

function progressTitle() {
  const { job } = state
  if (job === null) return ''
  if (job.kind === 'restore') return t('workingRestore', { n: label(job.target) })
  if (job.status === 'queued' && Date.now() - job.started > 4000) return t('workingQueued')
  return job.kind === 'first' || state.current === 1 ? t('workingFirst') : t('workingEdit')
}

function renderProgress() {
  const { job } = state
  if (job === null) return
  const elapsed = (Date.now() - job.started) / 1000
  const fraction = Math.min(0.95, 1 - Math.exp(-elapsed / 110))
  $('#progress-fill').style.width = `${Math.round(4 + fraction * 96)}%`
  $('#progress-title').textContent = progressTitle()
  $('#progress-hint').textContent = progressHint(elapsed)
  const typing = $('.msg.tone-typing .typing')
  if (typing) typing.textContent = progressTitle()
}

function progressHint(elapsed) {
  const time = t('workingElapsed', { time: clock(elapsed) })
  if (elapsed > 480) return `${t('workingVeryLong')} ${time}`
  if (elapsed > 150) return `${t('workingLong')} ${time}`
  return elapsed > 20 ? `${t('workingHint')} ${time}` : t('workingHint')
}

function clock(seconds) {
  const whole = Math.floor(seconds)
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}

function startProgress() {
  clearInterval(progressTimer)
  renderProgress()
  progressTimer = setInterval(renderProgress, 500)
}

function stopProgress() {
  clearInterval(progressTimer)
  progressTimer = null
}

async function sendEdit(event) {
  event.preventDefault()
  const input = $('#composer-text')
  const text = input.value.trim()
  if (text === '' || state.job !== null) return
  if (state.viewing !== null && lineage().has(state.viewing)) {
    const restored = await restoreTo(state.viewing, { quiet: true })
    if (!restored) return
  }
  input.value = ''
  autosize()
  const sent = await sendMessage({ kind: 'edit', text })
  if (!sent) input.value = text
  persist()
  renderStudio()
}

async function restoreTo(revision, { quiet = false } = {}) {
  const result = await api(`projects/${state.project.id}/restore`, { body: { request_id: uuid(), version: revision }, method: 'POST' })
  if (!result.ok) {
    handleSendFailure(result, 'restore')
    return false
  }
  state.versions = result.data.versions
  state.current = result.data.current
  state.viewing = null
  if (!quiet) state.messages.push({ key: 'restored', revision, role: 'assistant', tone: 'undo' })
  persist()
  renderStudio()
  return true
}

function autosize() {
  const input = $('#composer-text')
  input.style.height = 'auto'
  input.style.height = `${Math.min(input.scrollHeight, 160)}px`
}

function enterStudio() {
  setScreen('studio')
  renderStudio()
  if (state.job !== null) {
    startProgress()
    schedulePoll(300)
  }
}

function enterBrief() {
  showError('#brief-error', null)
  setScreen('brief')
  renderSlots()
}

function resetProject() {
  clearTimeout(pollTimer)
  stopProgress()
  Object.assign(state, { current: 1, job: null, messages: [], project: null, versions: [], viewing: null })
  state.slots = { logo: null, product: null, style: [] }
  state.slotErrors = {}
  persist()
}

function signedOut(expired) {
  if (app.dataset.screen === 'gate') return
  clearTimeout(pollTimer)
  stopProgress()
  setScreen('gate')
  if (expired) showError('#gate-error', t('sessionExpired'))
  $('#access-code').focus()
}

async function submitCode(event) {
  event.preventDefault()
  const input = $('#access-code')
  const code = input.value.trim()
  const form = $('#gate-form')
  if (code === '') return gateError(t('gateEmpty'))
  $('#gate-submit').disabled = true
  const result = await api('access', { body: { code }, method: 'POST' })
  $('#gate-submit').disabled = false
  if (result.status === 204) {
    input.value = ''
    form.classList.remove('has-error')
    showError('#gate-error', null)
    return enterApp()
  }
  if (result.status === 429) return gateError(t('gateLocked', { min: Math.max(1, Math.ceil((result.data.retry_after_s ?? 60) / 60)) }))
  if (result.status === 401) return gateError(t('gateInvalid'))
  gateError(t('gateOffline'))
}

function gateError(message) {
  const form = $('#gate-form')
  form.classList.remove('shake')
  void form.offsetWidth
  form.classList.add('has-error', 'shake')
  showError('#gate-error', message)
  $('#access-code').select()
}

async function enterApp() {
  if (state.project !== null && await refreshProject()) return enterStudio()
  enterBrief()
}

async function boot() {
  applyLanguage()
  const health = await api('health')
  if (health.ok && health.data.max_upload_bytes) state.maxUploadBytes = health.data.max_upload_bytes
  applyLanguage()
  const access = await api('access')
  if (access.status === 204) return enterApp()
  setScreen('gate')
  if (access.status === 0) showError('#gate-error', t('gateOffline'))
}

$('#canvas-image').addEventListener('load', (event) => {
  const { naturalHeight, naturalWidth } = event.target
  if (naturalWidth > 0 && naturalHeight > 0) setRatio(`${naturalWidth}x${naturalHeight}`)
})
$('#gate-form').addEventListener('submit', submitCode)
$('#access-code').addEventListener('input', () => {
  $('#gate-form').classList.remove('has-error')
  showError('#gate-error', null)
})
$('#brief-form').addEventListener('submit', createAd)
$('#brief-text').addEventListener('input', () => showError('#brief-error', null))
$('#composer').addEventListener('submit', sendEdit)
$('#composer-text').addEventListener('input', autosize)
$('#composer-text').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    $('#composer').requestSubmit()
  }
})
$('#back-current').addEventListener('click', () => {
  state.viewing = null
  renderStudio()
})
$('#continue-here').addEventListener('click', async () => {
  const target = state.viewing
  if (target !== null && state.job === null) await restoreTo(target)
})
$('#download').addEventListener('click', (event) => {
  if ($('#download').classList.contains('is-disabled')) event.preventDefault()
})
$('#new-ad').addEventListener('click', () => {
  resetProject()
  $('#brief-text').value = ''
  enterBrief()
})
$('#sign-out').addEventListener('click', async () => {
  await api('access', { method: 'DELETE' })
  clearTimeout(pollTimer)
  stopProgress()
  setScreen('gate')
})
for (const button of document.querySelectorAll('[data-lang]')) {
  button.addEventListener('click', () => {
    state.lang = button.dataset.lang
    persist()
    applyLanguage()
  })
}

void boot()
