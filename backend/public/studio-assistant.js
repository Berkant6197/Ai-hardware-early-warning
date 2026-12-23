const prompts = [
  ['Genel sağlık', 'Bilgisayarımda bir sorun var mı?'],
  ['4 haftalık soğutma', 'Ekran kartım son 4 haftada aynı güçte daha mı sıcak çalışıyor? Fan devri nasıl değişti?'],
  ['Son RAM uyarısı', 'Bellek (RAM) kullanımı hakkında kaydedilen uyarıları ve ölçümleri açıkla.'],
  ['Haftalık özet', 'Son 7 günü özetle.'],
  ['Mavi ekran', 'Neden mavi ekran aldım? Öncesinde belirti var mıydı?'],
  ['Döküm analizi', 'Son mavi ekran dökümlerini açıkla.'],
  ['Disk ömrü', 'Diskimin SMART ve aşınma durumu nasıl?'],
  ['Batarya', 'Batarya sağlığım nasıl?'],
  ['Tahmin sonuçları', 'Hangi tahminler gerçekleşti?'],
  ['Kişisel profil', 'Bilgisayarım kendi normaline göre nasıl?'],
  ['Haftalık ısınma', 'Son 7 gündür bilgisayarım fazla ısınıyor mu?'],
  ['Soğutma değişimi', 'Aynı güçte eskisinden daha mı sıcak çalışıyor? Fan devri değişti mi?'],
  ['İşlemci sıcaklığı', 'İşlemcim fazla ısınıyor mu?'],
  ['Ekran kartı', 'Ekran kartımın durumu nasıl?'],
  ['Bellek kullanımı', 'RAM kullanımım neden yükseldi?'],
  ['Disk durumu', 'Diskimde bir problem var mı?'],
  ['Son uyarılar', 'Son uyarıları açıkla.'],
];
const providerNames = { gemini: 'Gemini', 'rag-local': 'Yerel asistan', openai: 'OpenAI' };
const formatTime = new Intl.DateTimeFormat('tr-TR', { hour: '2-digit', minute: '2-digit' });
const formatNumber = new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 1 });
const storageEvent = 'studio:assistant-history';
const modeKey = 'studio.assistant.localOnly';

export async function askWithFallback(ctx, body, localOnly) {
  const ask = async local => {
    const result = await ctx.api('assistant/chat', {
      body: local ? { ...body, provider: 'rag-local' } : body,
      signal: AbortSignal.timeout(local ? 12000 : 17000),
    });
    if (typeof result?.answer !== 'string' || !result.answer.trim()) throw new Error('Yanıt boş');
    return result;
  };
  if (localOnly) return ask(true);
  try {
    return await ask(false);
  } catch (error) {
    if (ctx.signal.aborted) throw error;
    return ask(true);
  }
}
const star = '<svg viewBox="0 0 32 32" fill="none" aria-hidden="true"><path d="M16 2 19.5 12.5 30 16 19.5 19.5 16 30 12.5 19.5 2 16 12.5 12.5 16 2Z" stroke="currentColor" stroke-width="1.5"/><path d="m16 9 1.8 5.2L23 16l-5.2 1.8L16 23l-1.8-5.2L9 16l5.2-1.8L16 9Z" fill="currentColor"/></svg>';

function element(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

function readHistory(key) {
  try {
    const records = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(records) ? records.filter(record => record?.id && Array.isArray(record.messages)) : [];
  } catch {
    return [];
  }
}

function summarizeWeek(weekly) {
  if (!weekly) return [];
  return [
    ['Ölçüm', weekly.sampleCount, ''],
    ['Gözlemlenen süre', weekly.observedMinutes, ' dk'],
    ['En yüksek CPU', weekly.cpuTempMax, ' °C'],
    ['En yüksek GPU', weekly.gpuTempMax, ' °C'],
  ].filter(([, value]) => Number.isFinite(value))
    .map(([label, value, unit]) => [label, formatNumber.format(value) + unit]);
}

export function mount(root, ctx) {
  const key = 'studio.chat.' + encodeURIComponent(ctx.host || 'no-device');
  let history = ctx.host ? readHistory(key) : [];
  const draft = () => ({ id: crypto.randomUUID(), messages: [] });
  let current = history[0] || draft();
  let pending = false;
  const panel = element('section', 'assistant-surface' + (ctx.compact ? ' is-compact' : ''));
  const heading = ctx.compact ? '' : '<div class="page-heading assistant-page-head"><div><h1>Donanım asistanı</h1><p>Bu bilgisayarın ölçümleri ve uyarıları hakkında soru sor.</p></div></div>';
  panel.innerHTML = heading + `
    <section class="panel assistant-console" aria-label="Donanım asistanı sohbeti">
      <div class="assistant-toolbar">
        <div class="assistant-identity"><span class="assistant-emblem">${star}</span><div><strong class="assistant-provider">Donanım asistanı</strong><small class="assistant-telemetry">Ölçüm bekleniyor</small></div></div>
        <div class="assistant-actions"><select class="assistant-history" aria-label="Sohbet geçmişi" hidden></select><button class="button quiet assistant-new" type="button">Yeni sohbet</button></div>
      </div>
      <div class="assistant-feed">
        <div class="assistant-welcome">
          <span class="assistant-hero">${star}</span>
          <h2>Neyi inceleyelim?</h2>
          <div class="assistant-prompts" aria-label="Önerilen sorular"></div>
        </div>
        <div class="assistant-messages" role="log" aria-label="Sohbet mesajları" aria-live="polite" aria-relevant="additions"></div>
      </div>
      <form class="assistant-form">
        <div class="assistant-input">
          <label class="sr-only" for="${ctx.compact ? 'drawer-question' : 'studio-question'}">Donanım asistanına sorun</label>
          <textarea id="${ctx.compact ? 'drawer-question' : 'studio-question'}" placeholder="Donanımla ilgili bir soru yaz…" rows="1" minlength="2" maxlength="1000" required></textarea>
          <button type="submit" class="button primary">Gönder <span aria-hidden="true">↑</span></button>
        </div>
        <div class="assistant-form-footer">
          <label class="assistant-local"><input type="checkbox"> Yalnızca yerel asistanı kullan</label>
          <small aria-hidden="true">Enter ↵</small>
        </div>
        <small class="assistant-privacy">Otomatik modda soru ve ilgili ölçüm özetleri Gemini’ye gönderilebilir. Kişisel bilgi yazma.</small>
        <p class="assistant-feedback" role="status" hidden></p>
      </form>
    </section>`;
  root.append(panel);
  const find = selector => panel.querySelector(selector);
  const editor = find('textarea');
  const send = find('button[type=submit]');
  const newChat = find('.assistant-new');
  const archive = find('.assistant-history');
  const feed = find('.assistant-feed');
  const list = find('.assistant-messages');
  const provider = find('.assistant-provider');
  const feedback = find('.assistant-feedback');
  const local = find('.assistant-local input');
  const readMode = () => {
    try { return localStorage.getItem(modeKey) === '1'; } catch { return false; }
  };
  const privacy = find('.assistant-privacy');
  const syncMode = () => { local.checked = readMode(); privacy.hidden = local.checked; };
  syncMode();
  local.addEventListener('change', () => {
    try {
      localStorage.setItem(modeKey, local.checked ? '1' : '0');
      dispatchEvent(new Event(modeKey));
    } catch { /* Keep the current selection for this panel. */ }
    privacy.hidden = local.checked;
    showFeedback(local.checked ? 'Sorular bu bilgisayarda yanıtlanır. İnternet gerekmez.' :
      'Otomatik modda soru ve ilgili ölçüm özetleri Gemini’ye gönderilebilir. Bağlantı yoksa yerel asistan yanıtlar.');
  });
  addEventListener(modeKey, syncMode, {signal:ctx.signal});
  addEventListener('storage', event => {
    if (event.key === modeKey) syncMode();
  }, {signal:ctx.signal});

  function resizeEditor() {
    editor.style.height = 'auto';
    editor.style.height = Math.min(editor.scrollHeight + 2, 144) + 'px';
  }

  function showFeedback(message = '') {
    feedback.textContent = message;
    feedback.hidden = !message;
  }

  function renderArchive() {
    if (!history.length) { archive.hidden = true; return; }
    const options = history.map(record => {
      const heading = record.messages.find(message => message.role === 'user')?.text || 'Sohbet';
      const option = element('option', '', heading);
      option.value = record.id;
      return option;
    });
    if (!history.some(record => record.id === current.id)) {
      const option = element('option', '', 'Yeni sohbet');
      option.value = current.id;
      options.unshift(option);
    }
    archive.replaceChildren(...options);
    archive.value = current.id;
    archive.hidden = false;
  }

  function saveConversation() {
    if (!ctx.host) return;
    history = [current, ...readHistory(key).filter(record => record.id !== current.id)].slice(0, 12);
    try { localStorage.setItem(key, JSON.stringify(history)); } catch { /* chat still works in memory */ }
    dispatchEvent(new CustomEvent(storageEvent, { detail: { key, sender: panel } }));
    renderArchive();
  }

  function line(message) {
    const block = element('article', 'assistant-line');
    block.dataset.role = message.role;
    const head = element('div', 'assistant-line-head');
    head.append(element('strong', '', message.role === 'user' ? 'Siz' :
      providerNames[message.provider] || 'Donanım asistanı'));
    if (message.timestamp) {
      const time = element('time', 'muted', formatTime.format(message.timestamp));
      time.dateTime = new Date(message.timestamp).toISOString();
      head.append(time);
    }
    if (message.role === 'assistant') {
      const copy = element('button', 'button quiet assistant-copy', 'Kopyala');
      copy.type = 'button';
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(message.text);
          showFeedback('Yanıt kopyalandı.');
        } catch {
          showFeedback('Panoya yazılamadı. Yanıtı seçerek kopyalayabilirsin.');
        }
      });
      head.append(copy);
    }
    block.append(head, element('p', 'assistant-text', message.text));
    if (message.role === 'assistant' && Array.isArray(message.caseSources)) {
      message.caseSources.forEach((source, index) => {
        if (!/^https:\/\/(forums\.tomshardware\.com|www\.technopat\.net|www\.reddit\.com|learn\.microsoft\.com)\//.test(source?.url)) return;
        const link = element('a', 'assistant-source', '[' + (index + 1) + '] ' + source.title);
        link.href = source.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        block.append(link);
      });
    }
    if (message.metrics?.length) {
      const metrics = element('dl', 'assistant-metrics');
      metrics.setAttribute('aria-label', 'Haftalık ölçüm özeti');
      for (const [label, value] of message.metrics) {
        const item = element('div');
        item.append(element('dt', '', label), element('dd', '', value));
        metrics.append(item);
      }
      block.append(metrics);
    }
    return block;
  }

  function renderConversation() {
    find('.assistant-welcome').hidden = current.messages.length > 0;
    list.replaceChildren(...current.messages.map(line));
    const lastAssistant = current.messages.findLast(message => message.role === 'assistant');
    provider.textContent = providerNames[lastAssistant?.provider] ?? 'Donanım asistanı';
    if (current.messages.length) feed.scrollTop = feed.scrollHeight;
    renderArchive();
  }

  function receiveHistory(event) {
    if (event.type === storageEvent && (event.detail.key !== key || event.detail.sender === panel)) return;
    if (event.type === 'storage' && event.key !== key) return;
    history = readHistory(key);
    if (!pending) {
      current = history.find(record => record.id === current.id) || current;
      renderConversation();
    }
  }

  function requestInProgress(busy) {
    pending = busy;
    for (const control of [send, newChat, archive, local]) control.disabled = busy;
    list.setAttribute('aria-busy', String(busy));
  }

  for (const [short, full] of prompts) {
    const button = element('button', 'assistant-prompt', short);
    button.type = 'button';
    button.title = full;
    button.append(element('span', '', '↗'));
    button.addEventListener('click', () => {
      editor.value = full;
      resizeEditor();
      editor.focus({ preventScroll: true });
    });
    find('.assistant-prompts').append(button);
  }
  const initialQuestion = ctx.params.get('question');
  let selectedAlert = Number(ctx.params.get('alertId'));
  if (initialQuestion) editor.value = initialQuestion.slice(0, 1000);
  editor.addEventListener('input', resizeEditor);
  editor.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      if (!pending) editor.form.requestSubmit();
    }
  });
  newChat.addEventListener('click', () => {
    selectedAlert = 0;
    current = draft();
    editor.value = '';
    resizeEditor();
    showFeedback();
    renderConversation();
    editor.focus();
  });
  archive.addEventListener('change', () => {
    selectedAlert = 0;
    current = history.find(record => record.id === archive.value) || current;
    showFeedback();
    renderConversation();
  });
  editor.form.addEventListener('submit', async event => {
    event.preventDefault();
    const question = editor.value.trim();
    if (pending || question.length < 2) return;
    showFeedback();
    const userMessage = { role: 'user', text: question, timestamp: Date.now() };
    current.messages.push(userMessage);
    editor.value = '';
    resizeEditor();
    requestInProgress(true);
    renderConversation();
    const typing = element('p', 'assistant-typing', 'Yanıt hazırlanıyor');
    typing.append(element('span'), element('span'), element('span'));
    list.append(typing);
    feed.scrollTop = feed.scrollHeight;
    try {
      const alertId = question === initialQuestion && selectedAlert > 0 ? selectedAlert : undefined;
      const localOnly = local.checked;
      const result = await askWithFallback(ctx,
        { question, alertId, ...(ctx.host ? {host:ctx.host} : {}) }, localOnly || navigator.onLine === false);
      selectedAlert = 0;
      if (ctx.signal.aborted) return;
      if (!localOnly && result.provider === 'rag-local') showFeedback('Bu soruyu yerel asistan yanıtladı. Sonraki soruda otomatik mod yeniden denenecek.');
      current.messages.push({
        role: 'assistant', text: result.answer, provider: result.provider, timestamp: Date.now(),
        caseSources: result.caseSources,
        metrics: summarizeWeek(result.weeklySummary),
      });
      current.messages = current.messages.slice(-40);
      saveConversation();
    } catch {
      if (ctx.signal.aborted) return;
      current.messages.pop();
      if (!editor.value) editor.value = question;
      showFeedback('Asistana ulaşılamadı. Soruyu yeniden gönderebilirsin.');
    } finally {
      if (!ctx.signal.aborted) {
        requestInProgress(false);
        renderConversation();
        resizeEditor();
      }
    }
  });
  ctx.subscribe(({ latest, connected }) => {
    const time = Date.parse(latest?.timestampIso || '');
    const status = find('.assistant-telemetry');
    const text = connected === false ? 'Yerel API’ye ulaşılamıyor' : Number.isFinite(time) ?
      (latest.dataStatus === 'CURRENT' ? 'Son ölçüm · ' : 'Son kayıt · ') + formatTime.format(time) : 'Ölçüm bekleniyor';
    if (status.textContent !== text) status.textContent = text;
  });
  addEventListener(storageEvent, receiveHistory, { signal: ctx.signal });
  addEventListener('storage', receiveHistory, { signal: ctx.signal });
  resizeEditor();
  renderConversation();
}
