import { DEMO_TEXT } from './demo-text.js';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const elements = {
  scriptInput: $('#scriptInput'), charCount: $('#charCount'), durationEstimate: $('#durationEstimate'),
  paraCount: $('#paraCount'), saveState: $('#saveState'), sampleBtn: $('#sampleBtn'), clearBtn: $('#clearBtn'),
  fileInput: $('#fileInput'), startBtn: $('#startBtn'), installBtn: $('#installBtn'), netBadge: $('#netBadge'),
  stage: $('#stage'), scriptViewport: $('#scriptViewport'), scriptArticle: $('#scriptArticle'),
  stageBackBtn: $('#stageBackBtn'), modeBadge: $('#modeBadge'), modeBadgeText: $('#modeBadgeText'),
  progressText: $('#progressText'), orientationBtn: $('#orientationBtn'), fullscreenBtn: $('#fullscreenBtn'),
  focusRail: $('.focus-rail'), focusHint: $('#focusHint'), countdown: $('#countdown'),
  permissionCard: $('#permissionCard'), permissionBtn: $('#permissionBtn'), stageTip: $('#stageTip'),
  followModeBtn: $('#followModeBtn'), manualModeBtn: $('#manualModeBtn'), fontDownBtn: $('#fontDownBtn'),
  fontUpBtn: $('#fontUpBtn'), primaryControlBtn: $('#primaryControlBtn'), primaryControlText: $('#primaryControlText'),
  settingsBtn: $('#settingsBtn'), sheetBackdrop: $('#sheetBackdrop'), settingsSheet: $('#settingsSheet'),
  closeSettingsBtn: $('#closeSettingsBtn'), doneSettingsBtn: $('#doneSettingsBtn'), restartBtn: $('#restartBtn'),
  fontSizeRange: $('#fontSizeRange'), fontSizeValue: $('#fontSizeValue'), lineHeightRange: $('#lineHeightRange'),
  lineHeightValue: $('#lineHeightValue'), followStrengthRange: $('#followStrengthRange'), followStrengthValue: $('#followStrengthValue'),
  scrollSpeedRange: $('#scrollSpeedRange'), scrollSpeedValue: $('#scrollSpeedValue'), focusPositionRange: $('#focusPositionRange'),
  focusPositionValue: $('#focusPositionValue'), languageSelect: $('#languageSelect'), countdownSelect: $('#countdownSelect'),
  voiceEngineSelect: $('#voiceEngineSelect'), voiceDiag: $('#voiceDiag'), cloudKeyInput: $('#cloudKeyInput'),
  mirrorHBtn: $('#mirrorHBtn'), mirrorVBtn: $('#mirrorVBtn'), toast: $('#toast')
};

const CLOUD_ASR_URL = 'https://api.xiaomimimo.com/v1/chat/completions';
const CLOUD_ASR_MODEL = 'mimo-v2.5-asr';
const CLOUD_CHUNK_SECONDS = 1.4;
const CLOUD_OVERLAP_SECONDS = 0.3;

const defaults = {
  text: DEMO_TEXT, fontSize: 52, lineHeight: 1.7, followStrength: 2, scrollSpeed: 45,
  focusPosition: 38, language: 'zh-CN', countdown: 3, voiceEngine: 'auto',
  mirrorH: false, mirrorV: false, theme: 'midnight', progress: 0
};

function readStore(key, fallback) {
  try { const value = localStorage.getItem(key); return value === null ? fallback : JSON.parse(value); }
  catch { return fallback; }
}

const savedSettings = readStore('suisheng.settings.v1', {});
const state = {
  text: localStorage.getItem('suisheng.text.v1') ?? defaults.text,
  settings: { ...defaults, ...savedSettings },
  stageOpen: false, mode: 'follow', running: false, following: false,
  progress: clamp(Number(savedSettings.progress) || 0, 0, 1), progressNorm: 0,
  paragraphs: [], spans: [], fullNorm: '', modelReady: false,
  recognition: null, recognitionWanted: false, recognitionRunning: false,
  voiceEngineActive: null, srGotResult: false, srWatchdog: 0, diagText: '',
  vad: { stream: null, ctx: null, analyser: null, source: null, buf: null, active: false, speaking: false, ramp: 0, noiseFloor: 0.015, loudMs: 0, quietMs: 0, calibrateUntil: 0 },
  cloudKey: (() => { try { return localStorage.getItem('suisheng.cloud.key.v1') || ''; } catch { return ''; } })(),
  cloud: { active: false, runId: 0, stream: null, ctx: null, source: null, processor: null, raw: [], rawLen: 0, inflight: false, queue: [], failCount: 0, overlap: null, sampleRate: 0 },
  cloudLaunchNote: '',
  countdownTimer: 0, raf: 0, lastFrame: 0,
  sleepTimer: 0, saveTimer: 0, installPrompt: null, wakeLock: null,
  session: 0, lastSpeechAt: 0
};

const SpeechRecognitionCtor = window.SpeechRecognition || window.webkitSpeechRecognition;
const isAppleMobile = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

function normalizeText(value) {
  return value.toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
}
function countScriptChars(value) { return value.replace(/\s/g, '').length; }

function updateEditorStats() {
  const text = elements.scriptInput.value;
  state.text = text;
  const count = countScriptChars(text);
  elements.charCount.textContent = count.toLocaleString('zh-CN');
  const minutes = count / 235;
  elements.durationEstimate.textContent = minutes < 1 && count ? '< 1 分钟' : `${Math.max(1, Math.round(minutes))} 分钟`;
  const paragraphs = text.split(/\n+/).filter(p => p.trim()).length;
  elements.paraCount.textContent = `${paragraphs} 段`;
  elements.saveState.textContent = '正在保存…';
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(() => {
    try { localStorage.setItem('suisheng.text.v1', state.text); elements.saveState.textContent = '已自动保存'; }
    catch { elements.saveState.textContent = '本地空间不足'; }
  }, 350);
}

function setScriptText(value, showMessage = '') {
  elements.scriptInput.value = value;
  updateEditorStats();
  clearTimeout(state.saveTimer);
  try { localStorage.setItem('suisheng.text.v1', state.text); elements.saveState.textContent = '已自动保存'; } catch { /* handled by stats */ }
  if (showMessage) showToast(showMessage);
}

function saveSettings() {
  state.settings.progress = state.progress;
  try { localStorage.setItem('suisheng.settings.v1', JSON.stringify(state.settings)); } catch { /* app still works in memory */ }
}

let toastTimer;
function showToast(message, duration = 2600) {
  elements.toast.textContent = message;
  elements.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => elements.toast.classList.remove('show'), duration);
}

function strengthLabel(value) { return ({ 1: '稳健', 2: '标准', 3: '灵敏' })[value] || '标准'; }

function applySettings({ rebuild = false } = {}) {
  const s = state.settings;
  s.fontSize = clamp(Number(s.fontSize) || defaults.fontSize, 28, 104);
  s.lineHeight = clamp(Number(s.lineHeight) || defaults.lineHeight, 1.3, 2.4);
  s.followStrength = clamp(Number(s.followStrength) || 2, 1, 3);
  s.scrollSpeed = clamp(Number(s.scrollSpeed) || 45, 20, 120);
  s.focusPosition = clamp(Number(s.focusPosition) || 38, 24, 58);
  s.countdown = [0, 3, 5].includes(Number(s.countdown)) ? Number(s.countdown) : 3;
  if (!['auto', 'sr', 'vad', 'cloud'].includes(s.voiceEngine)) s.voiceEngine = 'auto';
  const stageStyle = elements.stage.style;
  stageStyle.setProperty('--script-font', `${s.fontSize}px`);
  stageStyle.setProperty('--script-leading', s.lineHeight);
  stageStyle.setProperty('--focus-y', `${s.focusPosition}%`);
  elements.stage.dataset.theme = s.theme;
  elements.scriptArticle.classList.toggle('mirror-h', !!s.mirrorH);
  elements.scriptArticle.classList.toggle('mirror-v', !!s.mirrorV);
  elements.fontSizeRange.value = s.fontSize;
  elements.fontSizeValue.textContent = `${s.fontSize} px`;
  elements.lineHeightRange.value = s.lineHeight;
  elements.lineHeightValue.textContent = Number(s.lineHeight).toFixed(1);
  elements.followStrengthRange.value = s.followStrength;
  elements.followStrengthValue.textContent = strengthLabel(s.followStrength);
  elements.scrollSpeedRange.value = s.scrollSpeed;
  elements.scrollSpeedValue.textContent = `${s.scrollSpeed} px/s`;
  elements.focusPositionRange.value = s.focusPosition;
  elements.focusPositionValue.textContent = `${s.focusPosition}%`;
  elements.languageSelect.value = s.language;
  elements.countdownSelect.value = String(s.countdown);
  if (elements.voiceEngineSelect) elements.voiceEngineSelect.value = s.voiceEngine;
  if (elements.cloudKeyInput) elements.cloudKeyInput.value = state.cloudKey || '';
  elements.mirrorHBtn.setAttribute('aria-pressed', String(!!s.mirrorH));
  elements.mirrorVBtn.setAttribute('aria-pressed', String(!!s.mirrorV));
  $$('.theme-option').forEach(btn => {
    const active = btn.dataset.theme === s.theme;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-checked', String(active));
  });
  if (rebuild && state.stageOpen) rebuildScript(false);
  saveSettings();
}

/* Script model and rendering */
function splitIntoSentences(paragraph) {
  const rawSentences = paragraph.match(/[^。！？!?…；;]+[。！？!?…；;]*/g) || [paragraph];
  const result = [];
  for (const sentence of rawSentences) {
    if (sentence.length <= 76) { result.push(sentence); continue; }
    const parts = sentence.match(/[^，,、：:]+[，,、：:]*/g) || [sentence];
    let buffer = '';
    for (const part of parts) {
      if (buffer && buffer.length + part.length > 52) { result.push(buffer); buffer = ''; }
      buffer += part;
      while (buffer.length > 76) { result.push(buffer.slice(0, 64)); buffer = buffer.slice(64); }
    }
    if (buffer) result.push(buffer);
  }
  return result;
}

function rebuildScript() {
  if (!state.stageOpen) return;
  const keepProgress = state.progress;
  elements.scriptArticle.replaceChildren();
  state.paragraphs = [];
  state.spans = [];
  let normOffset = 0;
  const paragraphs = state.text.split(/\n+/).map(p => p.trim()).filter(Boolean);
  if (!paragraphs.length) {
    const empty = document.createElement('div');
    empty.className = 'script-empty';
    empty.textContent = '稿件还是空的，请返回添加内容';
    elements.scriptArticle.append(empty);
    state.fullNorm = ''; state.modelReady = false; updateStageStatus();
    return;
  }
  paragraphs.forEach((paragraphText, paragraphIndex) => {
    const p = document.createElement('p');
    p.className = 'script-paragraph';
    splitIntoSentences(paragraphText).forEach(sentenceText => {
      const span = document.createElement('span');
      span.className = 'script-sentence';
      span.dataset.index = String(state.spans.length);
      span.textContent = sentenceText;
      p.append(span);
      const normalized = normalizeText(sentenceText);
      state.spans.push({ el: span, raw: sentenceText, norm: normalized, normStart: normOffset, paragraphIndex });
      normOffset += normalized.length;
    });
    state.paragraphs.push(p);
    elements.scriptArticle.append(p);
  });
  state.fullNorm = state.spans.map(item => item.norm).join('');
  state.modelReady = true;
  state.progressNorm = Math.round(clamp(keepProgress, 0, 1) * state.fullNorm.length);
  paintProgress(state.progressNorm, false);
  requestAnimationFrame(() => {
    elements.scriptViewport.scrollTop = targetScrollForProgress(state.progressNorm);
    updateProgressFromScroll();
  });
}

function rawOffsetForNorm(raw, normalizedPosition) {
  if (normalizedPosition <= 0) return 0;
  let seen = 0;
  for (let i = 0; i < raw.length; i++) {
    const piece = normalizeText(raw[i]);
    if (piece) seen += piece.length;
    if (seen >= normalizedPosition) return i + 1;
  }
  return raw.length;
}

function findSpanIndex(progress) {
  if (!state.spans.length) return -1;
  let low = 0, high = state.spans.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (state.spans[mid].normStart <= progress) low = mid + 1; else high = mid - 1;
  }
  return clamp(high, 0, state.spans.length - 1);
}

function ensureSentenceNodes(span) {
  if (span._spoken) return span._spoken;
  span.el.replaceChildren();
  span._spoken = document.createTextNode('');
  span._rest = document.createTextNode(span.raw);
  span.el.append(span._spoken, span._rest);
  return span._spoken;
}

function paintProgress(normalizedPosition, shouldScroll = true) {
  if (!state.modelReady) return;
  const total = state.fullNorm.length;
  state.progressNorm = Math.round(clamp(normalizedPosition, 0, total));
  state.progress = total ? state.progressNorm / total : 0;
  const activeIndex = findSpanIndex(state.progressNorm);
  state.spans.forEach((span, index) => {
    const el = span.el;
    el.classList.toggle('passed', index < activeIndex);
    el.classList.toggle('active', index === activeIndex);
    el.classList.toggle('upcoming', index > activeIndex);
    if (index === activeIndex) {
      const localNorm = clamp(state.progressNorm - span.normStart, 0, span.norm.length);
      const rawOffset = rawOffsetForNorm(span.raw, localNorm);
      const spoken = ensureSentenceNodes(span);
      spoken.data = span.raw.slice(0, rawOffset);
      span._rest.data = span.raw.slice(rawOffset);
    } else {
      span._spoken = null; span._rest = null;
      if (el.childNodes.length !== 1 || el.firstChild.nodeType !== Node.TEXT_NODE) el.textContent = span.raw;
      else el.firstChild.data = span.raw;
    }
  });
  if (shouldScroll) elements.scriptViewport.scrollTop = targetScrollForProgress(state.progressNorm);
  updateStageStatus();
}

function targetScrollForProgress(progress) {
  if (!state.modelReady || !state.spans.length) return 0;
  const index = findSpanIndex(progress);
  const span = state.spans[index];
  const localNorm = clamp(progress - span.normStart, 0, span.norm.length);
  const rawOffset = rawOffsetForNorm(span.raw, localNorm);
  const spokenNode = ensureSentenceNodes(span);
  let rect;
  try {
    // A collapsed range has an empty client rect in Chromium (all zeros), so
    // measure the single character next to the caret instead.
    const range = document.createRange();
    if (rawOffset > 0) {
      range.setStart(spokenNode, rawOffset - 1); range.setEnd(spokenNode, rawOffset);
    } else if (span._rest && span._rest.data.length) {
      range.setStart(span._rest, 0); range.setEnd(span._rest, 1);
    } else {
      throw new Error('empty span');
    }
    rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0 && rect.top === 0 && rect.left === 0)) rect = span.el.getBoundingClientRect();
  } catch { rect = span.el.getBoundingClientRect(); }
  const viewportRect = elements.scriptViewport.getBoundingClientRect();
  const lineTop = rect.top - viewportRect.top + elements.scriptViewport.scrollTop;
  const lineHeight = parseFloat(getComputedStyle(span.el).lineHeight) || 70;
  return Math.max(0, lineTop - viewportRect.height * (state.settings.focusPosition / 100) + lineHeight * 0.42);
}

function updateProgressFromScroll() {
  if (!state.modelReady || !state.spans.length) return;
  const viewportRect = elements.scriptViewport.getBoundingClientRect();
  const focusY = viewportRect.top + viewportRect.height * (state.settings.focusPosition / 100);
  let best = 0;
  for (let i = 0; i < state.spans.length; i++) {
    const rect = state.spans[i].el.getBoundingClientRect();
    if (rect.top <= focusY + 2) best = i; else break;
  }
  const span = state.spans[best];
  const rect = span.el.getBoundingClientRect();
  const ratio = clamp((focusY - rect.top) / Math.max(rect.height, 1), 0, 1);
  paintProgress(span.normStart + Math.round(span.norm.length * ratio), false);
}

/* Speech recognition and fuzzy matching */
function levenshteinSimilarity(a, b) {
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;
  const previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = previous[0];
    previous[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const old = previous[j];
      previous[j] = Math.min(previous[j] + 1, previous[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = old;
    }
  }
  return 1 - previous[b.length] / Math.max(a.length, b.length);
}

function matchSpokenTranscript(transcript) {
  if (!state.modelReady) return false;
  const heard = normalizeText(transcript);
  const script = state.fullNorm;
  if (heard.length < 2 || !script.length) return false;
  const strength = state.settings.followStrength;
  const forwardWindow = strength === 3 ? 820 : strength === 2 ? 560 : 360;
  const windowStart = Math.max(0, state.progressNorm - 18);
  const windowEnd = Math.min(script.length, state.progressNorm + forwardWindow);
  const minimumLength = state.settings.language.startsWith('en') ? 5 : (strength === 1 ? 4 : 3);
  let target = null;

  for (let length = Math.min(18, heard.length); length >= minimumLength; length--) {
    const suffix = heard.slice(-length);
    const first = script.indexOf(suffix, windowStart);
    if (first === -1) continue;
    const candidates = [];
    let cursor = first;
    while (cursor !== -1 && cursor + length <= windowEnd) {
      const end = cursor + length;
      if (end >= state.progressNorm - (strength === 3 ? 9 : 5)) candidates.push(end);
      cursor = script.indexOf(suffix, cursor + 1);
    }
    if (candidates.length) {
      const forward = candidates.filter(end => end >= state.progressNorm);
      target = forward.length ? Math.min(...forward) : Math.min(...candidates);
      break;
    }
  }

  // Tolerate a few recognition errors when no exact suffix was found.
  if (target === null && heard.length >= 6 && strength >= 2) {
    const sample = heard.slice(-Math.min(11, heard.length));
    const from = Math.max(0, state.progressNorm - 5);
    const to = Math.min(script.length - sample.length, state.progressNorm + Math.min(280, forwardWindow));
    let bestScore = 0;
    for (let pos = from; pos <= to; pos++) {
      const similarity = levenshteinSimilarity(sample, script.slice(pos, pos + sample.length));
      const score = similarity + (pos >= state.progressNorm ? 0.015 : 0);
      if (similarity >= 0.56 && pos + sample.length >= state.progressNorm - 4 && score > bestScore) {
        bestScore = score; target = pos + sample.length;
      }
    }
  }

  if (target === null || target < state.progressNorm - 12) return false;
  const bounded = clamp(target, 0, script.length);
  state.lastSpeechAt = performance.now();
  paintProgress(bounded, false);
  elements.permissionCard.hidden = true;
  wakeControls();
  return true;
}

function configureRecognition() {
  if (!SpeechRecognitionCtor) return null;
  if (state.recognition) { state.recognition.lang = state.settings.language; return state.recognition; }
  const recognition = new SpeechRecognitionCtor();
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.maxAlternatives = 3;
  recognition.lang = state.settings.language;
  recognition.onstart = () => {
    if (state.session < 1) return;
    state.recognitionRunning = true;
    state.following = true;
    state.running = true;
    elements.permissionCard.hidden = true;
    updateControls();
    wakeControls();
    requestWakeLock();
  };
  recognition.onresult = event => {
    if (!elements.countdown.hidden) return; // still counting down
    state.srGotResult = true;
    clearSrWatchdog();
    const results = event.results;
    let transcript = '';
    const start = Math.max(0, results.length - 3);
    for (let i = start; i < results.length; i++) transcript += results[i][0]?.transcript || '';
    // Combining the tail covers both cumulative and current-result mobile engines.
    if (matchSpokenTranscript(transcript) && state.progress >= 0.999) finishAtEnd();
    if (transcript) setDiag(`语音识别正常：${transcript.slice(-12)}`);
  };
  recognition.onerror = event => {
    state.recognitionRunning = false;
    if (event.error === 'not-allowed') {
      pauseSpeaking(false);
      elements.permissionCard.hidden = false;
      setDiag('麦克风权限被拒绝');
      showToast('需要麦克风权限才能使用 AI 跟随', 3500);
    } else if (event.error === 'network' || event.error === 'service-not-allowed' || event.error === 'audio-capture' || event.error === 'language-not-supported') {
      if (state.settings.voiceEngine === 'auto' && state.running) {
        fallbackFromSr(event.error);
      } else {
        pauseSpeaking(false);
        setDiag(`语音识别不可用：${event.error}`);
        showToast('语音服务暂不可用，可改用音量跟随或匀速滚动', 3500);
        setMode('manual');
      }
    } else if (event.error !== 'no-speech' && event.error !== 'aborted') {
      setDiag(`语音识别中断：${event.error}`);
      showToast('语音识别暂时中断，正在重连…');
    }
  };
  recognition.onend = () => {
    state.recognitionRunning = false;
    if (state.recognitionWanted && state.running && state.mode === 'follow' && state.stageOpen) {
      setTimeout(() => {
        if (!state.recognitionWanted || !state.running || state.mode !== 'follow' || state.recognitionRunning) return;
        try { recognition.lang = state.settings.language; recognition.start(); state.recognitionRunning = true; }
        catch { /* Another onend cycle will retry. */ }
      }, 420);
    }
  };
  state.recognition = recognition;
  return recognition;
}

function setDiag(text) {
  state.diagText = text;
  if (elements.voiceDiag) elements.voiceDiag.textContent = `最近状态：${text}`;
}

function clearSrWatchdog() { clearTimeout(state.srWatchdog); state.srWatchdog = 0; }

/* Auto mode watchdog: some Android browsers report the speech service as
   started but never return a result (e.g. Google speech servers unreachable).
   Fall back to local volume following instead of hanging in "following". */
function armSrWatchdog() {
  clearSrWatchdog();
  if (state.settings.voiceEngine !== 'auto' || state.voiceEngineActive !== 'sr' || state.srGotResult) return;
  state.srWatchdog = setTimeout(() => {
    if (state.voiceEngineActive === 'sr' && state.running && state.mode === 'follow' && !state.srGotResult) {
      fallbackFromSr('4.5 秒无识别结果');
    }
  }, 4500);
}

function fallbackFromSr(reason) {
  clearSrWatchdog();
  state.session += 1;
  stopRecognition();
  state.voiceEngineActive = null;
  state.following = false;
  if ((state.cloudKey || '').trim()) {
    state.cloudLaunchNote = `浏览器语音识别不可用（${reason}）→ 已切换为云端语音识别`;
    setDiag(state.cloudLaunchNote);
    showToast('浏览器语音识别不可用，已切换为云端语音识别', 4200);
    startCloud();
  } else {
    state.vadLaunchNote = `语音识别不可用（${reason}）→ 已自动切换为音量跟随`;
    setDiag(state.vadLaunchNote);
    showToast('语音识别无响应，已自动切换为音量跟随', 4200);
    startVad();
  }
}

function startRecognition() {
  const recognition = configureRecognition();
  if (!recognition) {
    if (state.settings.voiceEngine === 'auto') { startVad(); return; }
    setMode('manual');
    showToast('此浏览器不支持语音识别，已切换到匀速滚动', 3600);
    beginRunning();
    return;
  }
  state.recognitionWanted = true;
  state.recognitionRunning = false;
  state.srGotResult = false;
  recognition.lang = state.settings.language;
  setDiag('语音识别启动中…');
  try {
    recognition.start();
    state.recognitionRunning = true;
    state.voiceEngineActive = 'sr';
  } catch (error) {
    if (String(error).includes('already started')) { state.recognitionRunning = true; state.voiceEngineActive = 'sr'; return; }
    state.recognitionWanted = false; state.running = false; updateControls();
    setDiag('语音识别启动失败');
    showToast('无法启动麦克风，请检查浏览器权限', 3500);
  }
}

function stopRecognition() {
  clearSrWatchdog();
  state.recognitionWanted = false;
  clearTimeout(state.countdownTimer);
  elements.countdown.hidden = true;
  if (state.recognition) { try { state.recognition.abort(); } catch { /* already stopped */ } }
  state.recognitionRunning = false;
  state.following = false;
}

/* Local volume following (VAD): works without any speech service, only needs
   the microphone. Scrolling advances while the speaker's voice is detected and
   eases to a stop on pauses. */
function stopVad() {
  const v = state.vad;
  if (v.stream) { try { v.stream.getTracks().forEach(track => track.stop()); } catch { /* ignore */ } }
  if (v.ctx) { try { v.ctx.close().catch(() => {}); } catch { /* ignore */ } }
  v.stream = v.ctx = v.analyser = v.source = v.buf = null;
  v.active = false; v.speaking = false; v.ramp = 0; v.loudMs = 0; v.quietMs = 0;
  if (state.voiceEngineActive === 'vad') state.voiceEngineActive = null;
  state.following = false;
}

async function startVad() {
  if (state.vad.active) return;
  const session = state.session;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    setDiag('浏览器不支持麦克风采集');
    showToast('此浏览器无法使用麦克风，已切换到匀速滚动', 3600);
    setMode('manual'); beginRunning();
    return;
  }
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) {
    showToast('此浏览器无法使用音频分析，已切换到匀速滚动', 3600);
    setMode('manual'); beginRunning();
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (session !== state.session || !state.running || !state.stageOpen || state.mode !== 'follow') {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    const ctx = new AudioCtx();
    if (ctx.state === 'suspended' && ctx.resume) { try { await ctx.resume(); } catch { /* ignore */ } }
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.5;
    source.connect(analyser);
    Object.assign(state.vad, {
      stream, ctx, analyser, source, buf: new Float32Array(analyser.fftSize),
      active: true, speaking: false, ramp: 0, noiseFloor: 0.015, loudMs: 0, quietMs: 0,
      calibrateUntil: performance.now() + 350
    });
    state.voiceEngineActive = 'vad';
    state.following = true;
    state.running = true;
    elements.permissionCard.hidden = true;
    setDiag(state.vadLaunchNote || '音量跟随已启动，等待声音');
    state.vadLaunchNote = '';
    updateControls();
    wakeControls();
    requestWakeLock();
  } catch (error) {
    if (session !== state.session) return;
    state.voiceEngineActive = null; state.following = false;
    if (error && (error.name === 'NotAllowedError' || error.name === 'SecurityError')) {
      state.running = false;
      elements.permissionCard.hidden = false;
      setDiag('麦克风权限被拒绝');
      showToast('需要麦克风权限才能使用音量跟随', 3600);
    } else {
      setDiag('麦克风不可用：' + (error && error.name || 'unknown'));
      showToast('麦克风不可用，已切换到匀速滚动', 3600);
      setMode('manual'); beginRunning();
    }
    updateControls();
  }
}

function vadTick(dt) {
  const v = state.vad;
  if (!v.active || !v.analyser || !v.buf) return;
  if (v.analyser.getFloatTimeDomainData) {
    v.analyser.getFloatTimeDomainData(v.buf);
  } else {
    const bytes = new Uint8Array(v.buf.length);
    v.analyser.getByteTimeDomainData(bytes);
    for (let i = 0; i < bytes.length; i++) v.buf[i] = (bytes[i] - 128) / 128;
  }
  let sum = 0;
  for (let i = 0; i < v.buf.length; i++) sum += v.buf[i] * v.buf[i];
  const rms = Math.sqrt(sum / v.buf.length);
  const now = performance.now();
  if (now < v.calibrateUntil) {
    if (rms < v.noiseFloor) v.noiseFloor = Math.max(0.003, rms);
    v.speaking = false; v.loudMs = 0; v.quietMs = 0; v.ramp = 0;
    return;
  }
  // Adapt the noise floor: quickly toward quieter frames, slowly upward.
  if (rms < v.noiseFloor) v.noiseFloor += (rms - v.noiseFloor) * 0.08;
  else v.noiseFloor += (rms - v.noiseFloor) * 0.0007;
  v.noiseFloor = clamp(v.noiseFloor, 0.003, 0.06);
  const threshold = Math.max(0.012, v.noiseFloor * 2.4);
  if (rms > threshold) { v.loudMs += dt; v.quietMs = 0; } else { v.quietMs += dt; v.loudMs = 0; }
  let changed = false;
  if (!v.speaking && v.loudMs >= 60) { v.speaking = true; changed = true; }
  else if (v.speaking && v.quietMs >= 420) { v.speaking = false; changed = true; }
  const target = (v.speaking && elements.countdown.hidden) ? 1 : 0;
  const tau = target > v.ramp ? 120 : 240;
  v.ramp += (target - v.ramp) * (1 - Math.exp(-dt / tau));
  if (v.ramp < 0.005) v.ramp = 0;
  if (changed) {
    setDiag(v.speaking ? '音量跟随：检测到说话' : '音量跟随：等待声音');
    updateControls();
    wakeControls();
  }
}

/* Cloud speech recognition (Xiaomi MiMo ASR): records short PCM chunks in the
   browser, uploads them as WAV over HTTPS, and feeds the recognized text into
   the same transcript matcher used by the browser speech engine. Works in
   mainland China where Google's speech service is unreachable. */
function mergeFloat32(list, total) {
  const out = new Float32Array(total);
  let offset = 0;
  for (const part of list) { out.set(part, offset); offset += part.length; }
  return out;
}

function resampleTo16k(input, sampleRate) {
  const outLen = Math.floor(input.length * 16000 / sampleRate);
  const out = new Int16Array(outLen);
  const ratio = sampleRate / 16000;
  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
    let acc = 0;
    for (let j = start; j < end; j++) acc += input[j];
    const v = acc / (end - start);
    out[i] = Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
  }
  return out;
}

function concatPcm16(a, b) {
  if (!a) return b;
  const out = new Int16Array(a.length + b.length);
  out.set(a, 0); out.set(b, a.length);
  return out;
}

function pcm16Rms(pcm) {
  let sum = 0;
  for (let i = 0; i < pcm.length; i++) { const v = pcm[i] / 32768; sum += v * v; }
  return Math.sqrt(sum / Math.max(1, pcm.length));
}

function encodeWav16k(pcm) {
  const dataLen = pcm.length * 2;
  const buf = new ArrayBuffer(44 + dataLen);
  const dv = new DataView(buf);
  const writeStr = (off, str) => { for (let i = 0; i < str.length; i++) dv.setUint8(off + i, str.charCodeAt(i)); };
  writeStr(0, 'RIFF'); dv.setUint32(4, 36 + dataLen, true); writeStr(8, 'WAVE');
  writeStr(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, 16000, true); dv.setUint32(28, 32000, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  writeStr(36, 'data'); dv.setUint32(40, dataLen, true);
  new Int16Array(buf, 44).set(pcm);
  return new Uint8Array(buf);
}

function bytesToBase64(bytes) {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  return btoa(binary);
}

function stopCloud() {
  const c = state.cloud;
  c.runId += 1;
  if (c.processor) { try { c.processor.onaudioprocess = null; c.processor.disconnect(); } catch { /* ignore */ } }
  if (c.source) { try { c.source.disconnect(); } catch { /* ignore */ } }
  if (c.stream) { try { c.stream.getTracks().forEach(track => track.stop()); } catch { /* ignore */ } }
  if (c.ctx) { try { c.ctx.close().catch(() => {}); } catch { /* ignore */ } }
  c.processor = c.source = c.stream = c.ctx = null;
  c.active = false; c.raw = []; c.rawLen = 0; c.inflight = false; c.queue = []; c.failCount = 0; c.overlap = null;
  if (state.voiceEngineActive === 'cloud') state.voiceEngineActive = null;
  state.following = false;
}

function cloudFailHard(reason) {
  if (!state.cloud.active) return;
  state.session += 1;
  stopCloud();
  state.voiceEngineActive = null;
  state.vadLaunchNote = `云端识别不可用（${reason}）→ 已自动切换为音量跟随`;
  setDiag(state.vadLaunchNote);
  showToast('云端语音识别不可用，已切换为音量跟随', 4200);
  startVad();
}

async function pumpCloudQueue() {
  const c = state.cloud;
  if (c.inflight || !c.queue.length || !c.active) return;
  const runId = c.runId;
  const session = state.session;
  const pcm = c.queue.shift();
  c.inflight = true;
  try {
    const body = {
      model: CLOUD_ASR_MODEL,
      messages: [{ role: 'user', content: [{ type: 'input_audio', input_audio: { data: 'data:audio/wav;base64,' + bytesToBase64(encodeWav16k(pcm)) } }] }]
    };
    const res = await fetch(CLOUD_ASR_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + (state.cloudKey || '').trim() },
      body: JSON.stringify(body)
    });
    if (!res.ok) {
      const status = res.status;
      if (status === 401 || status === 403) { if (c.runId === runId) cloudFailHard('API Key 无效或无权限'); return; }
      throw new Error('HTTP ' + status);
    }
    const data = await res.json();
    if (c.runId !== runId || !c.active) return;
    c.failCount = 0;
    const text = String(data?.choices?.[0]?.message?.content || '').trim();
    if (text && session === state.session && state.running) {
      setDiag(`云端识别：${text.slice(-14)}`);
      if (matchSpokenTranscript(text) && state.progress >= 0.999) finishAtEnd();
    }
  } catch (error) {
    if (c.runId !== runId || !c.active) return;
    c.failCount += 1;
    setDiag(`云端识别重试中（${error && error.message || '网络错误'}）`);
    if (c.failCount >= 3) { cloudFailHard('网络错误'); return; }
  } finally {
    if (c.runId === runId) {
      c.inflight = false;
      if (c.active && c.queue.length) setTimeout(pumpCloudQueue, 0);
    }
  }
}

function handleCloudAudio(input) {
  const c = state.cloud;
  if (!c.active || !c.sampleRate) return;
  const copy = new Float32Array(input.length);
  copy.set(input);
  c.raw.push(copy);
  c.rawLen += copy.length;
  const need = Math.floor(c.sampleRate * CLOUD_CHUNK_SECONDS);
  if (c.rawLen < need) return;
  const floats = mergeFloat32(c.raw, c.rawLen);
  c.raw = []; c.rawLen = 0;
  const pcm = resampleTo16k(floats, c.sampleRate);
  const withOverlap = concatPcm16(c.overlap, pcm);
  c.overlap = pcm.slice(Math.max(0, pcm.length - Math.floor(16000 * CLOUD_OVERLAP_SECONDS)));
  // Skip near-silent chunks to save requests and avoid hallucinated text.
  if (pcm16Rms(pcm) < 0.008) return;
  if (elements.countdown.hidden === false) return; // still counting down
  c.queue.push(withOverlap);
  if (c.queue.length > 3) c.queue.shift();
  pumpCloudQueue();
}

async function startCloud() {
  if (state.cloud.active) return;
  const session = state.session;
  const key = (state.cloudKey || '').trim();
  if (!key) {
    setDiag('未配置云端识别 API Key');
    showToast('请先在设置中填入云端识别 API Key，已切换为音量跟随', 4200);
    state.vadLaunchNote = '未配置云端识别 API Key → 音量跟随';
    startVad();
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    fallbackFromCloud('浏览器不支持麦克风采集'); return;
  }
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) { fallbackFromCloud('浏览器不支持音频处理'); return; }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    if (session !== state.session || !state.running || !state.stageOpen || state.mode !== 'follow') {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    const ctx = new AudioCtx();
    if (ctx.state === 'suspended' && ctx.resume) { try { await ctx.resume(); } catch { /* ignore */ } }
    const source = ctx.createMediaStreamSource(stream);
    const processor = ctx.createScriptProcessor(4096, 1, 1);
    const c = state.cloud;
    c.runId += 1;
    Object.assign(c, { stream, ctx, source, processor, active: true, raw: [], rawLen: 0, inflight: false, queue: [], failCount: 0, overlap: null, sampleRate: ctx.sampleRate || 48000 });
    processor.onaudioprocess = event => handleCloudAudio(event.inputBuffer.getChannelData(0));
    source.connect(processor);
    processor.connect(ctx.destination); // required for the processor callback to fire; output is silent
    state.voiceEngineActive = 'cloud';
    state.following = true;
    state.running = true;
    elements.permissionCard.hidden = true;
    setDiag(state.cloudLaunchNote || '云端识别已启动，等待说话…');
    state.cloudLaunchNote = '';
    updateControls();
    wakeControls();
    requestWakeLock();
  } catch (error) {
    if (session !== state.session) return;
    if (error && (error.name === 'NotAllowedError' || error.name === 'SecurityError')) {
      state.running = false;
      elements.permissionCard.hidden = false;
      setDiag('麦克风权限被拒绝');
      showToast('需要麦克风权限才能使用云端识别', 3600);
      updateControls();
    } else {
      fallbackFromCloud('麦克风不可用');
    }
  }
}

function fallbackFromCloud(reason) {
  if (!state.running) return;
  state.session += 1;
  stopCloud();
  state.voiceEngineActive = null;
  state.vadLaunchNote = `云端识别不可用（${reason}）→ 已切换为音量跟随`;
  setDiag(state.vadLaunchNote);
  showToast('云端语音识别不可用，已切换为音量跟随', 4200);
  startVad();
}

function startFollowEngine() {
  const pref = state.settings.voiceEngine;
  const hasKey = !!(state.cloudKey || '').trim();
  if (pref === 'vad') { setDiag('使用音量跟随'); startVad(); return; }
  if (pref === 'cloud') { setDiag('使用云端语音识别'); startCloud(); return; }
  if (pref === 'auto' && hasKey) { setDiag('自动：云端语音识别'); startCloud(); return; }
  if (!SpeechRecognitionCtor) {
    if (pref === 'sr') {
      setMode('manual');
      showToast('此浏览器不支持语音识别，已切换到匀速滚动', 3600);
      beginRunning();
      return;
    }
    if (hasKey) {
      state.cloudLaunchNote = '浏览器不支持语音识别 → 云端语音识别';
      setDiag(state.cloudLaunchNote);
      startCloud();
      return;
    }
    setDiag('浏览器不支持语音识别 → 音量跟随');
    showToast('此浏览器不支持语音识别，已切换为音量跟随', 3600);
    startVad();
    return;
  }
  startRecognition();
  if (pref === 'auto' && elements.countdown.hidden) armSrWatchdog();
}

function showCountdown(seconds, session) {
  clearTimeout(state.countdownTimer);
  elements.countdown.hidden = false;
  let remaining = seconds;
  const countEl = $('span', elements.countdown);
  const render = () => {
    countEl.textContent = String(remaining);
    countEl.style.animation = 'none'; void countEl.offsetWidth; countEl.style.animation = '';
  };
  render();
  const tick = () => {
    if (session !== state.session) return;
    remaining -= 1;
    if (remaining <= 0) {
      elements.countdown.hidden = true;
      updateControls();
      if (state.settings.voiceEngine === 'auto' && state.voiceEngineActive === 'sr' && !state.srGotResult) armSrWatchdog();
      return;
    }
    render();
    state.countdownTimer = setTimeout(tick, 1000);
  };
  state.countdownTimer = setTimeout(tick, 1000);
}

/* Run controls */
function beginRunning() {
  if (!state.modelReady) { showToast('请先返回添加稿件'); return; }
  if (state.progress >= 0.998) paintProgress(0, true);
  state.running = true;
  elements.stageTip.classList.add('tip-hidden');
  elements.stageTip.hidden = true;
  updateControls();
  requestWakeLock();
  wakeControls();
}

function startOrResume() {
  if (state.running || elements.countdown.hidden === false) return;
  if (state.mode === 'manual') { beginRunning(); return; }
  elements.permissionCard.hidden = true;
  state.running = true;
  state.voiceEngineActive = null;
  updateControls();
  elements.stageTip.classList.add('tip-hidden');
  elements.stageTip.hidden = true;
  state.session += 1;
  const session = state.session;
  if (state.settings.countdown > 0) showCountdown(state.settings.countdown, session);
  // Start the engine synchronously inside the tap/click gesture: iOS Safari
  // requires a user gesture for speech recognition and audio capture.
  startFollowEngine();
}

function pauseSpeaking(releaseLock = true) {
  state.session += 1;
  state.running = false;
  clearSrWatchdog();
  stopRecognition();
  stopVad();
  stopCloud();
  state.voiceEngineActive = null;
  updateControls();
  elements.countdown.hidden = true;
  elements.stageTip.hidden = false;
  if (releaseLock) releaseWakeLock();
  wakeControls();
}

function finishAtEnd() {
  pauseSpeaking(false);
  elements.stageTip.classList.remove('tip-hidden');
  elements.stageTip.hidden = false;
  elements.stageTip.firstElementChild.textContent = '已到稿末，点击“重新开始”可再读一遍';
  state.progress = 1;
  updateControls();
}

function togglePrimary() {
  if (state.running || !elements.countdown.hidden) pauseSpeaking(); else startOrResume();
}

function setMode(mode) {
  const next = mode === 'manual' ? 'manual' : 'follow';
  if (state.mode === next && !state.running) { updateControls(); return; }
  if (state.running) pauseSpeaking();
  state.mode = next;
  elements.stageTip.classList.remove('tip-hidden');
  elements.stageTip.hidden = false;
  elements.stageTip.firstElementChild.textContent = state.mode === 'follow'
    ? '点击下方按钮开始，也可以直接手动滚动稿件'
    : '匀速滚动已就绪，可先用两侧按钮调整字号';
  updateControls();
}

function updateControls() {
  const follow = state.mode === 'follow';
  elements.followModeBtn.classList.toggle('active', follow);
  elements.manualModeBtn.classList.toggle('active', !follow);
  elements.followModeBtn.setAttribute('aria-selected', String(follow));
  elements.manualModeBtn.setAttribute('aria-selected', String(!follow));
  const btn = elements.primaryControlBtn;
  const vadMode = follow && state.voiceEngineActive === 'vad';
  const vadSpeaking = vadMode && state.vad.speaking;
  btn.classList.toggle('running', state.running && (!follow || vadMode));
  btn.classList.toggle('following', state.running && follow);
  if (state.running) {
    if (!follow) elements.primaryControlText.textContent = '暂停滚动';
    else if (vadMode) elements.primaryControlText.textContent = vadSpeaking ? '正在跟随 · 暂停' : '等待声音 · 暂停';
    else elements.primaryControlText.textContent = state.following ? '正在跟随 · 暂停' : '正在聆听…';
  }
  else if (!elements.countdown.hidden) elements.primaryControlText.textContent = '准备开始…';
  else if (follow) elements.primaryControlText.textContent = state.progress >= 0.998 ? '重新开始' : (state.progress > 0.002 ? '继续跟随' : '开始跟随');
  else elements.primaryControlText.textContent = state.progress >= 0.998 ? '重新开始' : (state.progress > 0.002 ? '继续滚动' : '开始滚动');
  elements.modeBadge.classList.toggle('listening', state.running);
  elements.modeBadge.classList.toggle('manual', !follow);
  if (state.running) {
    if (!follow) elements.modeBadgeText.textContent = '匀速滚动中';
    else if (vadMode) elements.modeBadgeText.textContent = vadSpeaking ? '音量跟随中' : '正在聆听';
    else if (follow && state.voiceEngineActive === 'cloud') elements.modeBadgeText.textContent = '云端识别中';
    else elements.modeBadgeText.textContent = state.following ? 'AI 正在跟随' : '正在启动语音';
  }
  else elements.modeBadgeText.textContent = state.progress >= 0.998 ? '已到稿末' : '已暂停';
  updateStageStatus();
}

function updateStageStatus() {
  const percent = clamp(state.progress * 100, 0, 100);
  elements.progressText.textContent = `${Math.round(percent)}%`;
}

function wakeControls() {
  clearTimeout(state.sleepTimer);
  elements.stage.classList.remove('controls-asleep');
  if (state.running) state.sleepTimer = setTimeout(() => elements.stage.classList.add('controls-asleep'), 5200);
}

/* Animation frame: manual scroll and voice follow easing */
function animationFrame(now) {
  const dt = Math.min(50, now - (state.lastFrame || now));
  state.lastFrame = now;
  if (state.stageOpen && state.running && document.visibilityState !== 'hidden') {
    const viewport = elements.scriptViewport;
    if (state.mode === 'manual') {
      const before = viewport.scrollTop;
      viewport.scrollTop = before + state.settings.scrollSpeed * dt / 1000;
      updateProgressFromScroll();
      if (viewport.scrollTop === before && state.progress >= 0.995) finishAtEnd();
    } else if (state.voiceEngineActive === 'vad') {
      vadTick(dt);
      if (state.vad.ramp > 0.001) {
        const before = viewport.scrollTop;
        viewport.scrollTop = before + state.settings.scrollSpeed * state.vad.ramp * dt / 1000;
        updateProgressFromScroll();
        if (viewport.scrollTop === before && state.progress >= 0.995) finishAtEnd();
      }
    } else if (state.following && state.modelReady) {
      const target = targetScrollForProgress(state.progressNorm);
      const difference = target - viewport.scrollTop;
      const response = [2.6, 4.3, 6.8][state.settings.followStrength - 1] || 4.3;
      const amount = 1 - Math.exp(-dt / 1000 * response);
      if (Math.abs(difference) < .35) viewport.scrollTop = target; else viewport.scrollTop += difference * amount;
    }
  }
  state.raf = requestAnimationFrame(animationFrame);
}

function resetToStart() {
  pauseSpeaking();
  paintProgress(0, true);
  elements.stageTip.firstElementChild.textContent = '已回到稿首，点击下方按钮重新开始';
  elements.stageTip.classList.remove('tip-hidden');
  elements.stageTip.hidden = false;
  showToast('已回到稿首');
}

/* Stage lifecycle */
function openStage() {
  state.text = elements.scriptInput.value;
  if (!countScriptChars(state.text)) { showToast('先粘贴或输入你的演讲稿'); elements.scriptInput.focus(); return; }
  state.stageOpen = true;
  state.progress = clamp(Number(state.settings.progress) || 0, 0, 1);
  elements.stage.classList.add('open');
  elements.stage.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';
  elements.permissionCard.hidden = true;
  elements.stageTip.firstElementChild.textContent = '点击下方按钮开始，也可以直接手动滚动稿件';
  elements.stageTip.classList.remove('tip-hidden');
  elements.stage.classList.remove('controls-asleep');
  rebuildScript();
  setMode('follow');
  requestAnimationFrame(() => {
    elements.scriptViewport.scrollTop = targetScrollForProgress(state.progressNorm);
    tryFullscreen();
  });
}

async function tryFullscreen() {
  // Fullscreen the document root rather than #stage: the settings sheet and toast
  // are siblings of #stage and would otherwise be hidden behind the fullscreen
  // top layer (Android Chrome).
  const root = document.documentElement;
  if (!document.fullscreenElement && root.requestFullscreen) {
    try { await root.requestFullscreen({ navigationUI: 'hide' }); } catch { /* iPhone Safari uses page fullscreen only. */ }
  }
}

function closeStage() {
  pauseSpeaking();
  state.stageOpen = false;
  elements.permissionCard.hidden = true;
  elements.stage.classList.remove('open');
  elements.stage.setAttribute('aria-hidden', 'true');
  document.body.style.overflow = '';
  saveSettings();
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  else tryFullscreen();
}

async function toggleOrientation() {
  await tryFullscreen();
  const target = window.innerWidth > window.innerHeight ? 'portrait' : 'landscape';
  try {
    if (screen.orientation?.lock) { await screen.orientation.lock(target); showToast(target === 'landscape' ? '已切换为横屏' : '已切换为竖屏'); }
    else showToast('请旋转手机切换横竖屏，画面会自动适配', 3000);
  } catch { showToast('请旋转手机切换横竖屏，画面会自动适配', 3000); }
}

/* Wake lock */
async function requestWakeLock() {
  if (!('wakeLock' in navigator) || state.wakeLock || !state.running) return;
  try {
    state.wakeLock = await navigator.wakeLock.request('screen');
    state.wakeLock.addEventListener('release', () => { state.wakeLock = null; });
  } catch { state.wakeLock = null; }
}
function releaseWakeLock() {
  if (state.wakeLock) state.wakeLock.release().catch(() => {});
  state.wakeLock = null;
}

/* Settings sheet */
function openSettings() {
  elements.sheetBackdrop.hidden = false;
  requestAnimationFrame(() => elements.sheetBackdrop.classList.add('show'));
  elements.settingsSheet.classList.add('open');
  elements.settingsSheet.setAttribute('aria-hidden', 'false');
  wakeControls();
}
function closeSettings() {
  elements.settingsSheet.classList.remove('open');
  elements.settingsSheet.setAttribute('aria-hidden', 'true');
  elements.sheetBackdrop.classList.remove('show');
  setTimeout(() => { elements.sheetBackdrop.hidden = true; }, 260);
  wakeControls();
}

function nudgeFont(delta) {
  state.settings.fontSize = clamp(state.settings.fontSize + delta, 28, 104);
  applySettings();
  if (state.stageOpen && state.modelReady) requestAnimationFrame(() => { elements.scriptViewport.scrollTop = targetScrollForProgress(state.progressNorm); });
  showToast(`字号 ${state.settings.fontSize} px`, 1100);
  wakeControls();
}

/* Events */
elements.scriptInput.addEventListener('input', updateEditorStats);
elements.sampleBtn.addEventListener('click', () => setScriptText(DEMO_TEXT, '已载入 3268 字示例演讲稿'));
elements.clearBtn.addEventListener('click', () => { setScriptText('', '稿件已清空'); elements.scriptInput.focus(); });
elements.fileInput.addEventListener('change', async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    setScriptText(text, `已导入 ${countScriptChars(text).toLocaleString('zh-CN')} 字`);
  } catch { showToast('文件读取失败，请确认是 UTF-8 文本文件'); }
  event.target.value = '';
});

elements.startBtn.addEventListener('click', openStage);
elements.stageBackBtn.addEventListener('click', closeStage);
elements.primaryControlBtn.addEventListener('click', togglePrimary);
elements.followModeBtn.addEventListener('click', () => { setMode('follow'); wakeControls(); });
elements.manualModeBtn.addEventListener('click', () => { setMode('manual'); wakeControls(); });
elements.fontDownBtn.addEventListener('click', () => nudgeFont(-2));
elements.fontUpBtn.addEventListener('click', () => nudgeFont(2));
elements.settingsBtn.addEventListener('click', openSettings);
elements.closeSettingsBtn.addEventListener('click', closeSettings);
elements.doneSettingsBtn.addEventListener('click', closeSettings);
elements.sheetBackdrop.addEventListener('click', closeSettings);
elements.restartBtn.addEventListener('click', () => { resetToStart(); closeSettings(); });
elements.fullscreenBtn.addEventListener('click', toggleFullscreen);
elements.orientationBtn.addEventListener('click', toggleOrientation);
elements.permissionBtn.addEventListener('click', () => { elements.permissionCard.hidden = true; showToast('请在弹出的提示中允许麦克风'); startOrResume(); });

elements.fontSizeRange.addEventListener('input', event => { state.settings.fontSize = Number(event.target.value); applySettings(); });
elements.lineHeightRange.addEventListener('input', event => { state.settings.lineHeight = Number(event.target.value); applySettings(); });
elements.followStrengthRange.addEventListener('input', event => { state.settings.followStrength = Number(event.target.value); applySettings(); });
elements.scrollSpeedRange.addEventListener('input', event => { state.settings.scrollSpeed = Number(event.target.value); applySettings(); });
elements.focusPositionRange.addEventListener('input', event => { state.settings.focusPosition = Number(event.target.value); applySettings(); });
[ elements.fontSizeRange, elements.lineHeightRange, elements.focusPositionRange ].forEach(range => range.addEventListener('change', () => {
  if (state.stageOpen) requestAnimationFrame(() => { elements.scriptViewport.scrollTop = targetScrollForProgress(state.progressNorm); });
}));
elements.languageSelect.addEventListener('change', event => { state.settings.language = event.target.value; applySettings(); });
elements.countdownSelect.addEventListener('change', event => { state.settings.countdown = Number(event.target.value); applySettings(); });
if (elements.voiceEngineSelect) elements.voiceEngineSelect.addEventListener('change', event => { state.settings.voiceEngine = event.target.value; applySettings(); });
if (elements.cloudKeyInput) elements.cloudKeyInput.addEventListener('input', event => {
  state.cloudKey = event.target.value.trim();
  try { localStorage.setItem('suisheng.cloud.key.v1', state.cloudKey); } catch { /* ignore */ }
});
elements.mirrorHBtn.addEventListener('click', () => { state.settings.mirrorH = !state.settings.mirrorH; applySettings(); });
elements.mirrorVBtn.addEventListener('click', () => { state.settings.mirrorV = !state.settings.mirrorV; applySettings(); });
$$('.theme-option').forEach(button => button.addEventListener('click', () => { state.settings.theme = button.dataset.theme; applySettings(); }));

let scrollDebounce = 0;
elements.scriptViewport.addEventListener('scroll', () => {
  if (!state.stageOpen || !state.modelReady) return;
  if (state.mode === 'manual' || !state.running) {
    clearTimeout(scrollDebounce);
    scrollDebounce = setTimeout(updateProgressFromScroll, 35);
  }
  wakeControls();
}, { passive: true });
elements.stage.addEventListener('pointerdown', wakeControls, { passive: true });
elements.stage.addEventListener('touchstart', wakeControls, { passive: true });
window.addEventListener('resize', () => {
  if (state.stageOpen && state.modelReady) requestAnimationFrame(() => { elements.scriptViewport.scrollTop = targetScrollForProgress(state.progressNorm); });
});
window.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    if (elements.settingsSheet.classList.contains('open')) closeSettings();
    else if (state.stageOpen) closeStage();
  }
  if (state.stageOpen && !elements.settingsSheet.classList.contains('open') && event.code === 'Space') {
    event.preventDefault(); togglePrimary();
  }
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.running) requestWakeLock();
});

/* Network, installation and offline shell */
function updateNetworkBadge() {
  const online = navigator.onLine;
  elements.netBadge.classList.toggle('offline', !online);
  $('span', elements.netBadge).textContent = online ? '可在离线使用' : '当前离线 · 已启用本地模式';
}
window.addEventListener('online', () => { updateNetworkBadge(); showToast('网络已恢复'); });
window.addEventListener('offline', () => { updateNetworkBadge(); showToast('已离线，提词功能仍可使用'); });

const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
window.addEventListener('beforeinstallprompt', event => { event.preventDefault(); state.installPrompt = event; elements.installBtn.hidden = false; });
window.addEventListener('appinstalled', () => { elements.installBtn.hidden = true; showToast('已安装到主屏幕'); });
elements.installBtn.addEventListener('click', async () => {
  if (state.installPrompt) {
    state.installPrompt.prompt();
    await state.installPrompt.userChoice;
    state.installPrompt = null; elements.installBtn.hidden = true;
  } else if (isAppleMobile) showToast('Safari：点“分享” → “添加到主屏幕”', 5000);
  else showToast('请在浏览器菜单中选择“安装应用”或“添加到主屏幕”', 4200);
});

if (!standalone && isAppleMobile) elements.installBtn.hidden = false;

function registerServiceWorker() {
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
  }
}

/* One-time key import via URL fragment (#mimo=<key>): fragments are never sent
   to the server, so the key stays on the device and is stored in localStorage. */
function importCloudKeyFromHash() {
  const match = location.hash.match(/mimo=([^&]+)/);
  if (!match) return;
  try {
    const key = decodeURIComponent(match[1]).trim();
    if (/^sk-[A-Za-z0-9._-]{8,}$/.test(key)) {
      state.cloudKey = key;
      try { localStorage.setItem('suisheng.cloud.key.v1', key); } catch { /* ignore */ }
      if (elements.cloudKeyInput) elements.cloudKeyInput.value = key;
      state.settings.voiceEngine = 'cloud';
      saveSettings();
      applySettings();
      showToast('已导入云端语音识别密钥，跟随引擎已设为云端识别', 4200);
    }
  } catch { /* ignore invalid fragment */ }
  try { history.replaceState(null, '', location.pathname + location.search); } catch { /* ignore */ }
}

/* Init */
elements.scriptInput.value = state.text || '';
updateEditorStats();
clearTimeout(state.saveTimer);
elements.saveState.textContent = '已自动保存';
applySettings();
importCloudKeyFromHash();
updateNetworkBadge();
updateControls();
registerServiceWorker();
state.raf = requestAnimationFrame(animationFrame);

