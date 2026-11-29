/* JARVIS app: UI, voice, storage, AI calls. Pure logic lives in lib.js */
(function () {
  'use strict';
  var L = window.JLib;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  /* ---------------- storage (falls back to memory if the browser blocks it) ---------------- */
  var memStore = {};
  var Store = {
    get: function (k, d) {
      try { var v = localStorage.getItem('jarvis.' + k); return v === null ? (k in memStore ? memStore[k] : d) : JSON.parse(v); }
      catch (e) { return k in memStore ? memStore[k] : d; }
    },
    set: function (k, v) { memStore[k] = v; try { localStorage.setItem('jarvis.' + k, JSON.stringify(v)); } catch (e) { /* blocked */ } },
    wipe: function () {
      memStore = {};
      try { Object.keys(localStorage).filter(function (k) { return k.indexOf('jarvis.') === 0; }).forEach(function (k) { localStorage.removeItem(k); }); } catch (e) { /* ignore */ }
    }
  };
  var uid = function () { return Math.random().toString(36).slice(2, 9) + Date.now().toString(36); };

  var DEFAULTS = {
    provider: 'gemini', keys: {}, models: {}, bases: {}, temperature: 0.7,
    speak: true, wake: false, memoryOn: true, saveChat: true, listenLang: 'en-IN',
    voices: { en: '', hi: '', gu: '' }, rate: 1, pitch: 0.85, userName: '', assistantName: 'JARVIS'
  };
  var S = Object.assign({}, DEFAULTS, Store.get('settings', {}));
  S.keys = S.keys || {}; S.models = S.models || {}; S.bases = S.bases || {}; S.voices = Object.assign({ en: '', hi: '', gu: '' }, S.voices || {});
  var memories = Store.get('memories', []);
  var notes = Store.get('notes', []);
  var tasks = Store.get('tasks', []);
  var reminders = Store.get('reminders', []);
  var chat = Store.get('chat', []);
  var library = Store.get('library', []);
  var saveSettings = function () { Store.set('settings', S); };

  /* ---------------- helpers ---------------- */
  var toastTimer;
  function toast(msg, ms) {
    var t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.classList.remove('show'); }, ms || 2400);
  }
  function download(name, text, type) {
    var blob = new Blob([text], { type: type || 'text/plain' });
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
  }
  function fmtWhen(ts) { return new Date(ts).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }); }
  function todayStr(d) { d = d || new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function nowText() { return new Date().toLocaleString('en-IN', { dateStyle: 'full', timeStyle: 'short' }) + ' (' + Intl.DateTimeFormat().resolvedOptions().timeZone + ')'; }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function copyText(t) {
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(function () { toast('Copied'); }, function () { toast('Copy failed'); });
    else toast('Copy not supported here');
  }
  function shareText(title, t) {
    if (navigator.share) navigator.share({ title: title, text: t }).catch(function () {});
    else copyText(t);
  }

  /* ---------------- navigation ---------------- */
  function showView(name) {
    $$('.view').forEach(function (v) { v.classList.toggle('active', v.id === 'view-' + name); });
    $$('.bottom button').forEach(function (b) { b.classList.toggle('sel', b.dataset.view === name); });
    if (name === 'settings') renderSettings();
  }
  $$('.bottom button').forEach(function (b) { b.addEventListener('click', function () { showView(b.dataset.view); }); });
  $$('[data-goto]').forEach(function (b) { b.addEventListener('click', function () { showView(b.dataset.goto); }); });

  /* ---------------- state / status ---------------- */
  var STATUS = { idle: 'STANDBY', listening: 'LISTENING', thinking: 'THINKING', speaking: 'SPEAKING' };
  var state = 'idle';
  function setState(s) {
    state = s; document.body.dataset.state = s;
    $('#statusText').textContent = STATUS[s] || s.toUpperCase();
    $('#micBtn').classList.toggle('on', s === 'listening');
  }
  function updateNet() { var n = $('#netBadge'); n.textContent = navigator.onLine ? 'ONLINE' : 'OFFLINE'; n.classList.toggle('off', !navigator.onLine); }
  window.addEventListener('online', updateNet); window.addEventListener('offline', updateNet); updateNet();

  /* ---------------- waveform (animation; not a real mic meter) ---------------- */
  (function () {
    var c = $('#wave'), g = c.getContext('2d'), t = 0;
    function draw() {
      var w = c.width, h = c.height, bars = 48, bw = w / bars;
      g.clearRect(0, 0, w, h);
      var amp = { idle: 0.08, listening: 0.55, thinking: 0.22, speaking: 0.7 }[state] || 0.08;
      var col = state === 'listening' ? '255,180,58' : '25,227,255';
      for (var i = 0; i < bars; i++) {
        var env = Math.sin((i / bars) * Math.PI);
        var v = (Math.sin(t * (state === 'thinking' ? 4 : 2.2) + i * 0.55) * 0.5 + 0.5) * 0.6 + Math.random() * (state === 'idle' ? 0.05 : 0.4);
        var bh = Math.max(2, v * amp * env * h);
        g.fillStyle = 'rgba(' + col + ',' + (0.35 + 0.65 * env) + ')';
        g.fillRect(i * bw + 1, (h - bh) / 2, bw - 2, bh);
      }
      t += 0.06; requestAnimationFrame(draw);
    }
    draw();
  })();

  /* ---------------- AI ---------------- */
  function cfg() {
    var p = S.provider, pre = L.PRESETS[p] || {};
    return { provider: p, apiKey: (S.keys[p] || '').trim(), model: (S.models[p] || pre.model || '').trim(), baseUrl: (S.bases[p] || pre.base || '').trim(), temperature: S.temperature };
  }
  function hasKey() { return !!cfg().apiKey; }
  function updateBanner() { $('#setupBanner').classList.toggle('hidden', hasKey()); }

  function callAI(messages, system, opts) {
    var c = cfg();
    if (!c.apiKey) return Promise.reject(new Error('No API key yet. Open Settings and paste your free key.'));
    if (!c.model) return Promise.reject(new Error('No model name set. Open Settings.'));
    if (c.provider !== 'gemini' && !c.baseUrl) return Promise.reject(new Error('No Base URL set. Open Settings.'));
    var req = L.buildRequest(c, messages, system, opts);
    var ctl = new AbortController(); var to = setTimeout(function () { ctl.abort(); }, 60000);
    return fetch(req.url, { method: 'POST', headers: req.headers, body: JSON.stringify(req.body), signal: ctl.signal })
      .then(function (r) {
        return r.text().then(function (txt) {
          if (!r.ok) throw new Error(L.friendlyError(r.status, txt));
          var json; try { json = JSON.parse(txt); } catch (e) { throw new Error('The AI sent a response I could not read.'); }
          return L.extractText(c.provider, json);
        });
      })
      .catch(function (e) {
        if (e.name === 'AbortError') throw new Error('The AI took too long (60 s). Try again.');
        if (e instanceof TypeError) throw new Error(navigator.onLine ? 'Could not reach the AI service. Check the Base URL/provider, or try again.' : 'You are offline. JARVIS needs internet for AI replies.');
        throw e;
      })
      .then(function (v) { clearTimeout(to); return v; }, function (e) { clearTimeout(to); throw e; });
  }

  /* ---------------- chat UI ---------------- */
  var messagesEl = $('#messages');
  function scrollDown() { messagesEl.scrollTop = messagesEl.scrollHeight; }
  function addMsg(role, content, chips, isError) {
    var m = el('div', 'msg ' + role + (isError ? ' error' : ''));
    var b = el('div', 'bubble');
    if (role === 'user') b.textContent = content; else b.innerHTML = L.mdToHtml(content);
    m.appendChild(b);
    if (chips && chips.length) {
      var cw = el('div', 'chips');
      chips.forEach(function (c) {
        var n;
        if (c.href) { n = el('a', 'chip', c.text); n.href = c.href; n.target = '_blank'; n.rel = 'noopener noreferrer'; }
        else n = el('span', 'chip', c.text);
        cw.appendChild(n);
      });
      m.appendChild(cw);
    }
    messagesEl.appendChild(m); scrollDown(); return m;
  }
  function addTyping() { var m = el('div', 'msg jarvis'); var b = el('div', 'bubble typing'); b.innerHTML = '<i></i><i></i><i></i>'; m.appendChild(b); messagesEl.appendChild(m); scrollDown(); return m; }
  function persistChat() { Store.set('chat', S.saveChat ? chat.slice(-60) : []); }

  function greet() {
    var name = S.userName ? ', ' + S.userName : '';
    var h = new Date().getHours();
    var part = h < 5 ? 'Good evening' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
    addMsg('jarvis', part + name + '. ' + (hasKey() ? 'All systems online. How can I help?' : 'I am online, but I need an API key before I can think. Open Settings and paste a free key.'));
  }

  /* ---------------- web search (Wikipedia, free, no key) ---------------- */
  function wikiSearch(q) {
    var lang = L.detectLang(q);
    var url = 'https://' + lang + '.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=' + encodeURIComponent(q) +
      '&gsrlimit=3&prop=extracts&exintro=1&explaintext=1&exchars=600&format=json&origin=*';
    return fetch(url).then(function (r) { if (!r.ok) throw new Error('wiki ' + r.status); return r.json(); }).then(function (j) {
      var pages = j.query && j.query.pages ? Object.keys(j.query.pages).map(function (k) { return j.query.pages[k]; }) : [];
      pages.sort(function (a, b) { return a.index - b.index; });
      return pages.map(function (p) { return p.title + ': ' + (p.extract || '').replace(/\s+/g, ' '); });
    });
  }

  /* ---------------- actions ---------------- */
  function addNote(text) { notes.unshift({ id: uid(), text: text, ts: Date.now() }); Store.set('notes', notes); renderPlanner(); }
  function addTask(text) { tasks.unshift({ id: uid(), text: text, done: false, date: todayStr(), ts: Date.now() }); Store.set('tasks', tasks); renderPlanner(); }
  function addReminder(text, at) { var r = { id: uid(), text: text, at: at, done: false }; reminders.push(r); Store.set('reminders', reminders); renderPlanner(); ensureNotifPermission(); return r; }
  function addMemory(text) {
    if (!S.memoryOn) return false;
    if (memories.some(function (m) { return m.text.toLowerCase() === text.toLowerCase(); })) return true;
    memories.push({ id: uid(), text: text, ts: Date.now() }); memories = memories.slice(-100); Store.set('memories', memories); return true;
  }
  function executeActions(actions) {
    var chips = [];
    actions.forEach(function (a) {
      if (a.type === 'note') { addNote(a.text); chips.push({ text: '📝 Note saved' }); }
      else if (a.type === 'task') { addTask(a.text); chips.push({ text: '✅ Task added' }); }
      else if (a.type === 'reminder') {
        var ts = L.resolveReminderTime(a);
        if (ts) { addReminder(a.text, ts); chips.push({ text: '⏰ Reminder ' + fmtWhen(ts) }); }
        else chips.push({ text: '⚠ Reminder time was invalid, not set' });
      }
      else if (a.type === 'remember') {
        if (addMemory(a.text)) chips.push({ text: '🧠 Remembered' }); else chips.push({ text: '🧠 Memory is switched off in Settings' });
      }
      else if (a.type === 'open') chips.push({ text: '↗ ' + a.label, href: a.url });
    });
    return chips;
  }

  /* ---------------- main send flow ---------------- */
  var busy = false;
  function history() { return chat.slice(-20).map(function (m) { return { role: m.role, content: m.content }; }); }

  function handleUserText(text) {
    text = String(text || '').trim();
    if (!text || busy) return Promise.resolve();
    busy = true; stopSpeaking();
    addMsg('user', text); chat.push({ role: 'user', content: text, ts: Date.now() });
    var typing = null;
    var local = L.localIntent(text, new Date());
    var work;
    if (local) work = Promise.resolve({ reply: local.text, chips: [] });
    else {
      setState('thinking'); typing = addTyping();
      var system = L.buildSystemPrompt({ name: S.assistantName, userName: S.userName, memories: S.memoryOn ? memories.map(function (m) { return m.text; }) : [], nowText: nowText() });
      work = callAI(history(), system).then(function (raw) {
        var p = L.parseActions(raw);
        var search = p.actions.filter(function (a) { return a.type === 'search'; })[0];
        if (!search) return p;
        return wikiSearch(search.query).then(function (res) {
          return res.length ? 'SEARCH RESULTS from Wikipedia for "' + search.query + '":\n' + res.join('\n') + '\n\nAnswer the user using these results and say they come from Wikipedia. Do not use a search action again.'
            : 'SEARCH: no Wikipedia results for "' + search.query + '". Answer from your own knowledge and say you could not verify it online. Do not use a search action again.';
        }, function () {
          return 'SEARCH FAILED (offline or blocked). Answer from your own knowledge and say you could not verify it online. Do not use a search action again.';
        }).then(function (note) {
          return callAI(history().concat([{ role: 'assistant', content: p.clean || 'Let me check.' }, { role: 'user', content: note }]), system).then(function (raw2) {
            var p2 = L.parseActions(raw2);
            p2.actions = p.actions.filter(function (a) { return a.type !== 'search'; }).concat(p2.actions.filter(function (a) { return a.type !== 'search'; }));
            p2.searched = search.query; return p2;
          });
        });
      }).then(function (p) {
        var chips = executeActions(p.actions);
        if (p.searched) chips.push({ text: '🔎 Wikipedia: ' + p.searched, href: 'https://www.google.com/search?q=' + encodeURIComponent(p.searched) });
        return { reply: p.clean || (chips.length ? 'Done.' : '…'), chips: chips };
      });
    }
    return work.then(function (r) {
      if (typing) typing.remove();
      addMsg('jarvis', r.reply, r.chips);
      chat.push({ role: 'assistant', content: r.reply, ts: Date.now() }); persistChat();
      setState('idle');
      return speak(r.reply);
    }).catch(function (e) {
      if (typing) typing.remove();
      addMsg('jarvis', e.message || String(e), null, true);
      chat.pop(); persistChat(); // drop the unanswered user message from history
      setState('idle');
    }).then(function () { busy = false; resumeWake(); });
  }

  /* ---------------- text to speech ---------------- */
  var voices = [];
  function loadVoices() { voices = window.speechSynthesis ? speechSynthesis.getVoices() : []; if ($('#view-settings').classList.contains('active')) renderVoiceSelects(); }
  if (window.speechSynthesis) { loadVoices(); speechSynthesis.onvoiceschanged = loadVoices; }
  var MALE_RE = /(^|[^a-z])male([^a-z]|$)|\b(david|mark|guy|daniel|george|james|ryan|thomas|alex|fred|ravi|hemant|prabhat|madhur|rishi|aarav|rjs|ene)\b/i;
  var FEMALE_RE = /female|\b(zira|susan|hazel|heera|kalpana|swara|aria|jenny|samantha|karen|priya|neerja)\b/i;
  function pickVoice(l) {
    var list = voices.filter(function (v) { return v.lang.toLowerCase().replace('_', '-').indexOf(l) === 0; });
    var chosen = S.voices[l];
    if (chosen) { var f = list.filter(function (v) { return v.voiceURI === chosen; })[0]; if (f) return f; }
    var male = list.filter(function (v) { return MALE_RE.test(v.name + ' ' + v.voiceURI) && !FEMALE_RE.test(v.name); })[0];
    if (male) return male;
    var pref = list.filter(function (v) { return /-IN/i.test(v.lang); })[0];
    return pref || list[0] || null;
  }
  var speakToken = 0;
  function stopSpeaking() { speakToken++; if (window.speechSynthesis) speechSynthesis.cancel(); $('#stopSpeak').classList.add('hidden'); if (state === 'speaking') setState('idle'); }
  function speak(text, force) {
    if (!window.speechSynthesis || (!S.speak && !force)) return Promise.resolve();
    var clean = L.stripForSpeech(text); if (!clean) return Promise.resolve();
    var chunks = L.chunkForSpeech(clean, 180);
    var my = ++speakToken; speechSynthesis.cancel();
    pauseWake(); setState('speaking'); $('#stopSpeak').classList.remove('hidden');
    var codes = { en: 'en-IN', hi: 'hi-IN', gu: 'gu-IN' };
    return new Promise(function (resolve) {
      var i = 0;
      function finish() { if (my === speakToken) { setState('idle'); $('#stopSpeak').classList.add('hidden'); } resolve(); }
      function next() {
        if (my !== speakToken) return resolve();
        if (i >= chunks.length) return finish();
        var piece = chunks[i++], l = L.detectLang(piece);
        var u = new SpeechSynthesisUtterance(piece);
        var v = pickVoice(l);
        if (v) { u.voice = v; u.lang = v.lang; } else u.lang = codes[l];
        u.rate = S.rate; u.pitch = S.pitch;
        u.onend = next; u.onerror = function () { if (my === speakToken) next(); else resolve(); };
        try { speechSynthesis.speak(u); } catch (e) { finish(); }
      }
      next();
    });
  }
  $('#stopSpeak').addEventListener('click', function () { stopSpeaking(); resumeWake(); });

  /* ---------------- speech to text + wake word ---------------- */
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  var rec = null, micMode = 'off', awaiting = false, awaitTimer = null, wakeWanted = false;

  function beep() {
    try {
      var A = window.AudioContext || window.webkitAudioContext; var ac = new A(); var o = ac.createOscillator(); var g = ac.createGain();
      o.frequency.value = 880; g.gain.value = 0.05; o.connect(g); g.connect(ac.destination); o.start(); o.stop(ac.currentTime + 0.12);
      setTimeout(function () { ac.close(); }, 400);
    } catch (e) { /* ignore */ }
  }
  function killRec() { if (rec) { var r = rec; rec = null; r.onend = r.onerror = r.onresult = null; try { r.abort(); } catch (e) { /* ignore */ } } }

  function micErrorMessage(code) {
    return { 'not-allowed': 'Microphone permission is blocked. Tap the lock icon in Chrome’s address bar, allow Microphone, then retry.',
      'service-not-allowed': 'Speech recognition is blocked on this device/browser.',
      'network': 'Speech recognition needs internet.', 'audio-capture': 'No microphone found.', 'language-not-supported': 'That language is not supported for voice input on this phone.' }[code] || null;
  }

  function startPTT() {
    if (!SR) { toast('Voice input is not supported in this browser. Use Chrome on Android.', 4000); return; }
    if (busy) return;
    stopSpeaking(); killRec(); micMode = 'ptt';
    var r = new SR(); rec = r; r.lang = S.listenLang; r.interimResults = true; r.continuous = false; r.maxAlternatives = 1;
    var finalText = '';
    r.onstart = function () { setState('listening'); };
    r.onresult = function (e) {
      var interim = '';
      for (var i = e.resultIndex; i < e.results.length; i++) { if (e.results[i].isFinal) finalText += e.results[i][0].transcript; else interim += e.results[i][0].transcript; }
      $('#input').value = (finalText + interim).trim();
    };
    r.onerror = function (e) { var m = micErrorMessage(e.error); if (m) toast(m, 5000); };
    r.onend = function () {
      if (rec !== r) return; rec = null; micMode = 'off'; setState('idle');
      var txt = (finalText || $('#input').value).trim();
      if (txt) { $('#input').value = ''; autosize(); handleUserText(txt); } else resumeWake();
    };
    try { r.start(); } catch (e) { toast('Could not start the microphone.'); setState('idle'); micMode = 'off'; }
  }
  function stopPTT() { if (rec && micMode === 'ptt') { try { rec.stop(); } catch (e) { /* ignore */ } } }

  function wakeStart() {
    if (!SR || !wakeWanted || micMode === 'ptt' || busy) return;
    if (rec) return;
    micMode = 'wake';
    var r = new SR(); rec = r; r.lang = S.listenLang; r.continuous = true; r.interimResults = false;
    r.onresult = function (e) {
      for (var i = e.resultIndex; i < e.results.length; i++) {
        if (!e.results[i].isFinal) continue;
        var tx = e.results[i][0].transcript.trim(); if (!tx) continue;
        if (awaiting) { awaiting = false; clearTimeout(awaitTimer); setState('idle'); handleUserText(tx); return; }
        var w = L.detectWake(tx);
        if (w.woke) {
          if (w.rest.length > 1) { handleUserText(w.rest); return; }
          awaiting = true; beep(); setState('listening'); toast('Yes? I am listening…');
          clearTimeout(awaitTimer); awaitTimer = setTimeout(function () { awaiting = false; if (state === 'listening') setState('idle'); }, 9000);
        }
      }
    };
    r.onerror = function (e) {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { wakeWanted = false; S.wake = false; saveSettings(); updateWakeUI(); toast(micErrorMessage(e.error), 5000); }
    };
    r.onend = function () { if (rec !== r) return; rec = null; micMode = 'off'; if (wakeWanted && !busy) setTimeout(wakeStart, 350); };
    try { r.start(); } catch (e) { rec = null; micMode = 'off'; }
  }
  function pauseWake() { if (micMode === 'wake') { killRec(); micMode = 'off'; } }
  function resumeWake() { if (wakeWanted && micMode === 'off' && !busy && state !== 'speaking') setTimeout(wakeStart, 400); }
  function updateWakeUI() { $('#wakeBadge').classList.toggle('hidden', !wakeWanted); }
  function setWake(on) {
    wakeWanted = !!on && !!SR; updateWakeUI();
    if (on && !SR) toast('Voice activation needs Chrome on Android.', 4000);
    if (wakeWanted) { killRec(); micMode = 'off'; wakeStart(); } else { awaiting = false; if (micMode === 'wake') { killRec(); micMode = 'off'; } }
  }
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { if (micMode === 'wake') { killRec(); micMode = 'off'; } } else resumeWake();
  });

  $('#micBtn').addEventListener('click', function () { if (micMode === 'ptt') stopPTT(); else { killRec(); micMode = 'off'; startPTT(); } });
  $('#coreBtn').addEventListener('click', function () { $('#micBtn').click(); });
  $$('#langRow [data-ll]').forEach(function (b) {
    b.addEventListener('click', function () {
      S.listenLang = b.dataset.ll; saveSettings(); syncLangChips();
      toast('Listening in ' + ({ 'en-IN': 'English', 'hi-IN': 'Hindi', 'gu-IN': 'Gujarati' }[S.listenLang]));
      if (wakeWanted) { killRec(); micMode = 'off'; wakeStart(); }
    });
  });
  function syncLangChips() { $$('#langRow [data-ll]').forEach(function (b) { b.classList.toggle('sel', b.dataset.ll === S.listenLang); }); }

  /* ---------------- composer ---------------- */
  var input = $('#input');
  function autosize() { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 110) + 'px'; }
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendFromInput(); } });
  function sendFromInput() { var t = input.value; input.value = ''; autosize(); handleUserText(t); }
  $('#sendBtn').addEventListener('click', sendFromInput);

  /* ---------------- planner ---------------- */
  var notifAsked = false;
  function ensureNotifPermission() {
    if (!('Notification' in window)) return;
    if (Notification.permission === 'default' && !notifAsked) { notifAsked = true; try { Notification.requestPermission().then(renderPlanner); } catch (e) { /* ignore */ } }
  }
  function notify(title, body) {
    try {
      if (!('Notification' in window) || Notification.permission !== 'granted') return;
      if (navigator.serviceWorker && navigator.serviceWorker.ready) {
        navigator.serviceWorker.ready.then(function (reg) { reg.showNotification(title, { body: body, icon: 'icon-192.png', vibrate: [200, 100, 200], tag: 'jarvis-' + body.slice(0, 20) }); });
      } else new Notification(title, { body: body, icon: 'icon-192.png' });
    } catch (e) { /* ignore */ }
  }
  var alertQueue = [];
  function showAlert() {
    if (!alertQueue.length || !$('#alertBox').classList.contains('hidden')) return;
    var r = alertQueue.shift(); $('#alertText').textContent = r.text; $('#alertBox').classList.remove('hidden');
    try { navigator.vibrate && navigator.vibrate([300, 150, 300]); } catch (e) { /* ignore */ }
    beep(); speak('Reminder: ' + r.text);
  }
  $('#alertOk').addEventListener('click', function () { $('#alertBox').classList.add('hidden'); stopSpeaking(); showAlert(); });
  function checkReminders() {
    var now = Date.now(), fired = false;
    reminders.forEach(function (r) {
      if (!r.done && r.at <= now) { r.done = true; fired = true; notify('JARVIS reminder', r.text); alertQueue.push(r); }
    });
    if (fired) { Store.set('reminders', reminders); renderPlanner(); showAlert(); }
  }
  setInterval(checkReminders, 10000);

  $$('#plannerSeg button').forEach(function (b) {
    b.addEventListener('click', function () {
      $$('#plannerSeg button').forEach(function (x) { x.classList.toggle('sel', x === b); });
      ['tasks', 'notes', 'reminders'].forEach(function (p) { $('#p-' + p).classList.toggle('hidden', p !== b.dataset.p); });
    });
  });
  function rowEl(text, sub, opts) {
    opts = opts || {};
    var r = el('div', 'row' + (opts.done ? ' done' : ''));
    if (opts.check) { var cb = el('input'); cb.type = 'checkbox'; cb.checked = !!opts.done; cb.addEventListener('change', opts.check); r.appendChild(cb); }
    var g = el('div', 'grow'); g.appendChild(document.createTextNode(text)); if (sub) g.appendChild(el('small', null, sub)); r.appendChild(g);
    (opts.extra || []).forEach(function (x) { r.appendChild(x); });
    if (opts.del) { var x = el('button', 'x', '✕'); x.setAttribute('aria-label', 'Delete'); x.addEventListener('click', opts.del); r.appendChild(x); }
    return r;
  }
  function renderPlanner() {
    var today = todayStr();
    var tl = $('#taskList'); tl.textContent = '';
    var open = tasks.filter(function (t) { return !t.done; }), done = tasks.filter(function (t) { return t.done; });
    var todays = open.filter(function (t) { return t.date === today; }), older = open.filter(function (t) { return t.date !== today; });
    function group(title, arr) {
      if (!arr.length) return; tl.appendChild(el('div', 'sec', title));
      arr.forEach(function (t) {
        tl.appendChild(rowEl(t.text, t.date !== today && !t.done ? 'from ' + t.date : '', {
          done: t.done, check: function () { t.done = !t.done; Store.set('tasks', tasks); renderPlanner(); },
          del: function () { tasks = tasks.filter(function (x) { return x !== t; }); Store.set('tasks', tasks); renderPlanner(); }
        }));
      });
    }
    group('Today', todays); group('Carried over', older); group('Done', done);
    if (!tasks.length) tl.appendChild(el('p', 'hint', 'No tasks yet. Add one above, or say “add a task to…”.'));
    $('#clearDone').classList.toggle('hidden', !done.length);

    var nl = $('#noteList'); nl.textContent = '';
    notes.forEach(function (n) {
      var cp = el('button', 'x', '⧉'); cp.setAttribute('aria-label', 'Copy'); cp.addEventListener('click', function () { copyText(n.text); });
      nl.appendChild(rowEl(n.text, fmtWhen(n.ts), { extra: [cp], del: function () { notes = notes.filter(function (x) { return x !== n; }); Store.set('notes', notes); renderPlanner(); } }));
    });
    if (!notes.length) nl.appendChild(el('p', 'hint', 'No notes yet.'));

    var rl = $('#remList'); rl.textContent = '';
    reminders.slice().sort(function (a, b) { return a.at - b.at; }).forEach(function (r) {
      var cal = el('button', 'x', '📅'); cal.setAttribute('aria-label', 'Add to phone calendar'); cal.addEventListener('click', function () { download('jarvis-reminder.ics', L.buildICS(r), 'text/calendar'); toast('Open the downloaded file to add it to your calendar'); });
      rl.appendChild(rowEl(r.text, (r.done ? 'done · ' : '') + fmtWhen(r.at), { done: r.done, extra: r.done ? [] : [cal], del: function () { reminders = reminders.filter(function (x) { return x !== r; }); Store.set('reminders', reminders); renderPlanner(); } }));
    });
    if (!reminders.length) rl.appendChild(el('p', 'hint', 'No reminders yet.'));
    var perm = 'Notification' in window ? Notification.permission : 'unsupported';
    $('#remHint').textContent = 'Reminders ring while JARVIS is open (a notification + voice). Android may not wake a closed web app, so tap 📅 to also add important ones to your phone calendar. Notifications: ' + perm + '.';
  }
  $('#taskForm').addEventListener('submit', function (e) { e.preventDefault(); var v = $('#taskIn').value.trim(); if (v) { addTask(v); $('#taskIn').value = ''; } });
  $('#noteForm').addEventListener('submit', function (e) { e.preventDefault(); var v = $('#noteIn').value.trim(); if (v) { addNote(v); $('#noteIn').value = ''; } });
  $('#remForm').addEventListener('submit', function (e) {
    e.preventDefault(); var t = $('#remText').value.trim(), at = $('#remAt').value;
    if (!t || !at) return toast('Enter what and when');
    var ts = new Date(at).getTime(); if (isNaN(ts) || ts <= Date.now()) return toast('Pick a time in the future');
    addReminder(t, ts); $('#remText').value = ''; $('#remAt').value = ''; toast('Reminder set');
  });
  $('#clearDone').addEventListener('click', function () { tasks = tasks.filter(function (t) { return !t.done; }); Store.set('tasks', tasks); renderPlanner(); });

  /* ---------------- generic "generate + show output" cards ---------------- */
  function outputCard(container, title, text, type) {
    container.textContent = '';
    var card = el('div', 'card'); var h = el('h3', null, title); card.appendChild(h);
    var body = el('div', 'bubble'); body.innerHTML = L.mdToHtml(text); card.appendChild(body);
    var acts = el('div', 'acts');
    var b1 = el('button', 'btn small', '⧉ Copy'); b1.addEventListener('click', function () { copyText(text); });
    var b2 = el('button', 'btn small', '💾 Save'); b2.addEventListener('click', function () { saveToLibrary(type, title, text); b2.textContent = '✓ Saved'; });
    var b3 = el('button', 'btn small', '↗ Share'); b3.addEventListener('click', function () { shareText(title, text); });
    var b4 = el('button', 'btn small', '🔊 Read'); b4.addEventListener('click', function () { speak(text, true); });
    [b1, b2, b3, b4].forEach(function (b) { acts.appendChild(b); }); card.appendChild(acts);
    container.appendChild(card); container.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return card;
  }
  function saveToLibrary(type, title, text, extra) {
    library.unshift({ id: uid(), type: type, title: title, text: text, extra: extra || null, ts: Date.now() }); library = library.slice(0, 60);
    Store.set('library', library); renderLibrary(); toast('Saved');
  }
  function renderLibrary() {
    [['yt', '#ytSaved'], ['reel', '#rlSaved']].forEach(function (p) {
      var box = $(p[1]); box.textContent = '';
      var items = library.filter(function (x) { return x.type === p[0]; });
      if (!items.length) return; box.appendChild(el('div', 'sec', 'Saved'));
      items.forEach(function (it) {
        var r = rowEl(it.title, fmtWhen(it.ts), { del: function () { library = library.filter(function (x) { return x !== it; }); Store.set('library', library); renderLibrary(); } });
        r.querySelector('.grow').addEventListener('click', function () {
          if (it.type === 'reel' && it.extra) { currentReel = it.extra; showReel(it.extra); } else outputCard($(p[0] === 'yt' ? '#ytOut' : '#rlOut'), it.title, it.text, it.type);
        });
        box.appendChild(r);
      });
    });
  }
  function runGeneration(btns, fn) {
    if (busy) return Promise.resolve(); busy = true; setState('thinking');
    btns.forEach(function (b) { b.disabled = true; });
    return fn().catch(function (e) { toast(e.message || String(e), 5000); addMsg('jarvis', e.message || String(e), null, true); })
      .then(function () { busy = false; setState('idle'); btns.forEach(function (b) { b.disabled = false; }); });
  }

  /* ---------------- YouTube ---------------- */
  var YT_TITLES = { ideas: 'Video ideas', script: 'Script', seo: 'Titles, description & tags', thumbs: 'Thumbnail concepts', package: 'Full upload package' };
  $$('[data-yt]').forEach(function (b) {
    b.addEventListener('click', function () {
      var kind = b.dataset.yt;
      var p = { niche: $('#ytNiche').value.trim(), topic: $('#ytTopic').value.trim(), lang: $('#ytLang').value, length: $('#ytLen').value, tone: $('#ytTone').value };
      if (kind !== 'ideas' && !p.topic) return toast('Enter a video topic first');
      var pr = L.ytPrompt(kind, p);
      $('#ytOut').textContent = ''; var typ = el('div', 'bubble typing'); typ.innerHTML = '<i></i><i></i><i></i>'; $('#ytOut').appendChild(typ);
      runGeneration($$('[data-yt]'), function () {
        return callAI([{ role: 'user', content: pr.user }], pr.system, { maxTokens: pr.maxTokens }).then(function (text) {
          outputCard($('#ytOut'), YT_TITLES[kind] + (p.topic ? ': ' + p.topic.slice(0, 40) : ''), text, 'yt');
        }).catch(function (e) { $('#ytOut').textContent = ''; throw e; });
      });
    });
  });

  /* ---------------- Reels ---------------- */
  var currentReel = null, bgImages = [];
  function normalizeReel(j) {
    if (!j || !Array.isArray(j.scenes) || !j.scenes.length) throw new Error('The AI did not return scenes.');
    return {
      title: String(j.title || 'Reel'), hook: String(j.hook || ''), caption: String(j.caption || ''),
      hashtags: Array.isArray(j.hashtags) ? j.hashtags.map(String) : [],
      scenes: j.scenes.map(function (s) { return { narration: String(s.narration || ''), onscreen: String(s.onscreen || ''), visual: String(s.visual || '') }; }).filter(function (s) { return s.narration || s.onscreen; })
    };
  }
  function reelToText(r) {
    return '# ' + r.title + '\nHook: ' + r.hook + '\n\n' + r.scenes.map(function (s, i) { return '**Scene ' + (i + 1) + '**\nSay: ' + s.narration + '\nOn screen: ' + s.onscreen + '\nShow: ' + s.visual; }).join('\n\n') + '\n\nCaption: ' + r.caption + '\n' + r.hashtags.join(' ');
  }
  function showReel(r) {
    var out = $('#rlOut'); out.textContent = '';
    var card = el('div', 'card'); card.appendChild(el('h3', null, r.title));
    if (r.hook) { var hk = el('p'); hk.innerHTML = '<b>Hook:</b> '; hk.appendChild(document.createTextNode(r.hook)); card.appendChild(hk); }
    r.scenes.forEach(function (s, i) {
      var d = el('div', 'scene'); var b = el('b', null, 'Scene ' + (i + 1) + ' '); d.appendChild(b);
      d.appendChild(document.createTextNode(s.narration));
      if (s.onscreen) d.appendChild(el('em', null, 'On screen: ' + s.onscreen));
      if (s.visual) d.appendChild(el('em', null, 'Show: ' + s.visual));
      card.appendChild(d);
    });
    var cap = el('p'); cap.appendChild(el('b', null, 'Caption: ')); cap.appendChild(document.createTextNode(r.caption + ' ' + r.hashtags.join(' '))); card.appendChild(cap);
    var acts = el('div', 'acts'); var txt = reelToText(r);
    var c1 = el('button', 'btn small', '⧉ Copy all'); c1.addEventListener('click', function () { copyText(txt); });
    var c2 = el('button', 'btn small', '💾 Save'); c2.addEventListener('click', function () { saveToLibrary('reel', r.title, txt, r); c2.textContent = '✓ Saved'; });
    var c3 = el('button', 'btn small', '↗ Share'); c3.addEventListener('click', function () { shareText(r.title, txt); });
    [c1, c2, c3].forEach(function (b) { acts.appendChild(b); }); card.appendChild(acts); out.appendChild(card);
    $('#rlTools').classList.remove('hidden'); $('#rlVideo').classList.add('hidden'); $('#rlDl').classList.add('hidden'); $('#rlMsg').textContent = '';
    out.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  $('#rlGo').addEventListener('click', function () {
    var p = { topic: $('#rlTopic').value.trim(), lang: $('#rlLang').value, seconds: Number($('#rlSec').value), style: $('#rlStyle').value };
    var pr = L.reelPrompt(p);
    $('#rlOut').textContent = ''; var typ = el('div', 'bubble typing'); typ.innerHTML = '<i></i><i></i><i></i>'; $('#rlOut').appendChild(typ);
    runGeneration([$('#rlGo')], function () {
      return callAI([{ role: 'user', content: pr.user }], pr.system, { maxTokens: pr.maxTokens }).then(function (raw) {
        var j; try { j = L.parseJSONLoose(raw); } catch (e) { throw new Error('The AI reply was not in the expected format. Press Generate again.'); }
        currentReel = normalizeReel(j); showReel(currentReel);
      }).catch(function (e) { $('#rlOut').textContent = ''; throw e; });
    });
  });
  $('#rlImgs').addEventListener('change', function (e) {
    bgImages = []; var files = Array.prototype.slice.call(e.target.files || []).slice(0, 8);
    files.forEach(function (f) { var img = new Image(); img.onload = function () { bgImages.push(img); }; img.src = URL.createObjectURL(f); });
  });
  $('#rlSrt').addEventListener('click', function () {
    if (!currentReel) return;
    var tl = L.buildTimeline(currentReel.scenes); download('jarvis-reel.srt', L.buildSRT(L.buildCues(tl, 5)), 'application/x-subrip');
  });

  var PALETTES = [['#05131f', '#0b5d86'], ['#1a0b2e', '#8a2be2'], ['#1f0a0a', '#c2410c'], ['#041a12', '#0f9d6b'], ['#0b1020', '#2563eb']];
  function wrap(ctx, text, maxW) {
    var words = String(text).split(/\s+/), lines = [], cur = '';
    words.forEach(function (w) { var t = cur ? cur + ' ' + w : w; if (ctx.measureText(t).width > maxW && cur) { lines.push(cur); cur = w; } else cur = t; });
    if (cur) lines.push(cur); return lines;
  }
  function pickMime() {
    if (!window.MediaRecorder) return '';
    var c = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'];
    for (var i = 0; i < c.length; i++) { if (MediaRecorder.isTypeSupported(c[i])) return c[i]; } return '';
  }
  function renderReelVideo(reel, onProgress, opts) {
    opts = opts || {};
    return new Promise(function (resolve, reject) {
      if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) return reject(new Error('This browser cannot record video. Use Chrome on Android.'));
      var W = 720, H = 1280, canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
      var ctx = canvas.getContext('2d'), tl = L.buildTimeline(reel.scenes, opts.wps, opts.minSec), cues = L.buildCues(tl, 5), total = tl.total;
      var mime = pickMime(), chunks = [], stream = canvas.captureStream(30), mr;
      try { mr = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 3000000 } : {}); } catch (e) { return reject(new Error('Video recording is not available here.')); }
      mr.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
      mr.onerror = function () { reject(new Error('Recording failed.')); };
      mr.onstop = function () { resolve({ blob: new Blob(chunks, { type: mr.mimeType || mime || 'video/webm' }), mime: mr.mimeType || mime }); };
      var FONT = '"Noto Sans Gujarati","Noto Sans Devanagari",system-ui,sans-serif';
      var t0 = performance.now(), stopped = false;
      function draw(t) {
        var si = 0; for (var i = 0; i < tl.scenes.length; i++) if (t >= tl.scenes[i].start) si = i;
        var sc = tl.scenes[si], pal = PALETTES[si % PALETTES.length], lt = t - sc.start;
        var g = ctx.createLinearGradient(0, 0, W * 0.3, H); g.addColorStop(0, pal[0]); g.addColorStop(1, pal[1]); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
        if (bgImages.length) {
          var im = bgImages[si % bgImages.length], k = Math.max(W / im.width, H / im.height) * (1 + 0.06 * (lt / Math.max(1, sc.end - sc.start)));
          var iw = im.width * k, ih = im.height * k; ctx.drawImage(im, (W - iw) / 2, (H - ih) / 2, iw, ih);
          ctx.fillStyle = 'rgba(0,0,0,.45)'; ctx.fillRect(0, 0, W, H);
        } else {
          for (var j = 0; j < 7; j++) {
            var a = t * 0.4 + j * 1.3, x = W / 2 + Math.cos(a * (0.6 + j * 0.07)) * W * 0.42, y = H * (0.15 + 0.7 * ((j * 0.137 + t * 0.03 * (1 + j * 0.1)) % 1));
            ctx.beginPath(); ctx.arc(x, y, 40 + j * 22, 0, 6.283); ctx.fillStyle = 'rgba(255,255,255,' + (0.03 + 0.012 * j) + ')'; ctx.fill();
          }
        }
        // arc-reactor ring accent
        ctx.save(); ctx.translate(W / 2, 170); ctx.rotate(t * 0.8); ctx.strokeStyle = 'rgba(25,227,255,.55)'; ctx.lineWidth = 4;
        ctx.beginPath(); ctx.arc(0, 0, 54, 0, 4.2); ctx.stroke(); ctx.rotate(-t * 1.6); ctx.strokeStyle = 'rgba(255,180,58,.6)'; ctx.beginPath(); ctx.arc(0, 0, 36, 0, 3.2); ctx.stroke(); ctx.restore();
        // on-screen text with pop-in
        var big = sc.onscreen || sc.narration.split(/\s+/).slice(0, 6).join(' ');
        var pop = Math.min(1, lt / 0.35), sc2 = 0.85 + 0.15 * (1 - Math.pow(1 - pop, 3));
        ctx.save(); ctx.globalAlpha = pop; ctx.translate(W / 2, H * 0.42); ctx.scale(sc2, sc2);
        ctx.font = '800 68px ' + FONT; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.shadowColor = 'rgba(0,0,0,.7)'; ctx.shadowBlur = 14; ctx.fillStyle = '#fff';
        var lines = wrap(ctx, big, W - 120), lh = 82, y0 = -((lines.length - 1) * lh) / 2;
        lines.forEach(function (ln, n) { ctx.fillText(ln, 0, y0 + n * lh); }); ctx.restore();
        // subtitles
        var cue = null; for (var c = 0; c < cues.length; c++) if (t >= cues[c].start && t < cues[c].end) { cue = cues[c]; break; }
        if (cue) {
          ctx.font = '700 46px ' + FONT; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          var cl = wrap(ctx, cue.text, W - 140), ch = 60, bh = cl.length * ch + 24, by = H * 0.76;
          ctx.fillStyle = 'rgba(0,0,0,.6)'; ctx.fillRect(40, by - bh / 2, W - 80, bh);
          ctx.fillStyle = '#ffe9a8'; cl.forEach(function (ln, n) { ctx.fillText(ln, W / 2, by - bh / 2 + 12 + ch / 2 + n * ch); });
        }
        ctx.fillStyle = 'rgba(255,255,255,.18)'; ctx.fillRect(0, H - 10, W, 10); ctx.fillStyle = '#19e3ff'; ctx.fillRect(0, H - 10, W * Math.min(1, t / total), 10);
      }
      function frame() {
        if (stopped) return;
        var t = (performance.now() - t0) / 1000;
        if (t >= total) { stopped = true; draw(total - 0.001); setTimeout(function () { try { mr.stop(); } catch (e) { /* ignore */ } }, 250); onProgress(1); return; }
        draw(t); onProgress(t / total); requestAnimationFrame(frame);
      }
      draw(0); mr.start(250); requestAnimationFrame(frame);
    });
  }
  var wakeLock = null;
  $('#rlMake').addEventListener('click', function () {
    if (!currentReel) return; var btn = $('#rlMake'); btn.disabled = true;
    $('#rlProg').classList.remove('hidden'); $('#rlVideo').classList.add('hidden'); $('#rlDl').classList.add('hidden');
    $('#rlMsg').textContent = 'Rendering in real time. Keep this screen on and do not switch apps.';
    try { if (navigator.wakeLock) navigator.wakeLock.request('screen').then(function (l) { wakeLock = l; }, function () {}); } catch (e) { /* ignore */ }
    renderReelVideo(currentReel, function (p) { $('#rlProg > div').style.width = Math.round(p * 100) + '%'; }, {}).then(function (res) {
      var url = URL.createObjectURL(res.blob), ext = /mp4/.test(res.mime) ? 'mp4' : 'webm';
      var v = $('#rlVideo'); v.src = url; v.classList.remove('hidden');
      var a = $('#rlDl'); a.href = url; a.download = 'jarvis-reel.' + ext; a.classList.remove('hidden');
      $('#rlMsg').textContent = 'Done: ' + (res.blob.size / 1048576).toFixed(1) + ' MB (' + ext + '). Silent video: add voice/music in an editor.';
    }).catch(function (e) { $('#rlMsg').textContent = e.message || String(e); })
      .then(function () { btn.disabled = false; $('#rlProg').classList.add('hidden'); try { wakeLock && wakeLock.release(); } catch (e) { /* ignore */ } });
  });

  /* ---------------- settings ---------------- */
  function renderVoiceSelects() {
    [['en', '#sVoiceEn'], ['hi', '#sVoiceHi'], ['gu', '#sVoiceGu']].forEach(function (p) {
      var sel = $(p[1]); sel.textContent = '';
      var auto = el('option', null, 'Automatic (prefers male)'); auto.value = ''; sel.appendChild(auto);
      voices.filter(function (v) { return v.lang.toLowerCase().replace('_', '-').indexOf(p[0]) === 0; }).forEach(function (v) {
        var o = el('option', null, v.name + ' (' + v.lang + ')'); o.value = v.voiceURI; sel.appendChild(o);
      });
      sel.value = S.voices[p[0]] || '';
    });
    var missing = ['hi', 'gu'].filter(function (l) { return !voices.some(function (v) { return v.lang.toLowerCase().replace('_', '-').indexOf(l) === 0; }); });
    $('#voiceHint').textContent = !window.speechSynthesis ? 'Speech output is not supported in this browser.' :
      (missing.length ? 'No ' + missing.map(function (l) { return l === 'hi' ? 'Hindi' : 'Gujarati'; }).join(' / ') + ' voice found on this phone. Install it: Android Settings → System → Languages → Text-to-speech → Google Text-to-speech → Install voice data. Voice gender depends on the voices installed; pitch is lowered for a deeper tone.' : 'Voices found for all three languages. Gender depends on the voices installed on your phone.');
  }
  function renderMemories() {
    var box = $('#memList'); box.textContent = '';
    memories.forEach(function (m) { box.appendChild(rowEl(m.text, '', { del: function () { memories = memories.filter(function (x) { return x !== m; }); Store.set('memories', memories); renderMemories(); } })); });
    if (!memories.length) box.appendChild(el('p', 'hint', 'Nothing remembered yet. Say “remember that I like short answers”.'));
  }
  function renderSettings() {
    var sp = $('#sProvider'); if (!sp.options.length) Object.keys(L.PRESETS).forEach(function (k) { var o = el('option', null, L.PRESETS[k].label); o.value = k; sp.appendChild(o); });
    sp.value = S.provider; var pre = L.PRESETS[S.provider];
    $('#sKey').value = S.keys[S.provider] || ''; $('#sModel').value = S.models[S.provider] || pre.model;
    $('#sBase').value = S.bases[S.provider] || pre.base; $('#sBaseWrap').classList.toggle('hidden', S.provider === 'gemini');
    var kl = $('#sKeyLink'); kl.textContent = pre.keyUrl ? 'Get a free key: ' + pre.keyUrl.replace('https://', '') : ''; kl.href = pre.keyUrl || '#';
    $('#sUser').value = S.userName; $('#sName').value = S.assistantName;
    $('#sSpeak').checked = S.speak; $('#sWake').checked = S.wake; $('#sMemOn').checked = S.memoryOn; $('#sSaveChat').checked = S.saveChat;
    $('#sRate').value = S.rate; $('#sPitch').value = S.pitch; $('#rateVal').textContent = S.rate; $('#pitchVal').textContent = S.pitch;
    renderVoiceSelects(); renderMemories();
  }
  function bind(id, fn, evt) { $(id).addEventListener(evt || 'change', fn); }
  bind('#sProvider', function () { S.provider = $('#sProvider').value; saveSettings(); renderSettings(); updateBanner(); $('#sMsg').textContent = ''; });
  bind('#sKey', function () { S.keys[S.provider] = $('#sKey').value.trim(); saveSettings(); updateBanner(); });
  bind('#sModel', function () { S.models[S.provider] = $('#sModel').value.trim(); saveSettings(); });
  bind('#sBase', function () { S.bases[S.provider] = $('#sBase').value.trim(); saveSettings(); });
  bind('#sUser', function () { S.userName = $('#sUser').value.trim(); saveSettings(); });
  bind('#sName', function () { S.assistantName = $('#sName').value.trim() || 'JARVIS'; saveSettings(); $('#brandName').textContent = S.assistantName.toUpperCase(); });
  bind('#sSpeak', function () { S.speak = $('#sSpeak').checked; saveSettings(); if (!S.speak) stopSpeaking(); });
  bind('#sWake', function () { S.wake = $('#sWake').checked; saveSettings(); setWake(S.wake); });
  bind('#sMemOn', function () { S.memoryOn = $('#sMemOn').checked; saveSettings(); });
  bind('#sSaveChat', function () { S.saveChat = $('#sSaveChat').checked; saveSettings(); persistChat(); });
  [['#sVoiceEn', 'en'], ['#sVoiceHi', 'hi'], ['#sVoiceGu', 'gu']].forEach(function (p) { bind(p[0], function () { S.voices[p[1]] = $(p[0]).value; saveSettings(); }); });
  bind('#sRate', function () { S.rate = Number($('#sRate').value); $('#rateVal').textContent = S.rate; saveSettings(); }, 'input');
  bind('#sPitch', function () { S.pitch = Number($('#sPitch').value); $('#pitchVal').textContent = S.pitch; saveSettings(); }, 'input');
  $('#sShowKey').addEventListener('click', function () { var k = $('#sKey'); var show = k.type === 'password'; k.type = show ? 'text' : 'password'; $('#sShowKey').textContent = show ? 'Hide' : 'Show'; });
  $('#sTestVoice').addEventListener('click', function () {
    var l = S.listenLang.slice(0, 2); var line = { en: 'Hello. I am Jarvis, your personal assistant.', hi: 'नमस्ते। मैं जार्विस हूँ, आपका निजी सहायक।', gu: 'નમસ્તે. હું જાર્વિસ છું, તમારો અંગત સહાયક.' }[l] || 'Hello.';
    if (!window.speechSynthesis) return toast('Speech output is not supported here.'); speak(line, true);
  });
  $('#sTest').addEventListener('click', function () {
    var m = $('#sMsg'); m.textContent = 'Testing…'; var b = $('#sTest'); b.disabled = true;
    callAI([{ role: 'user', content: 'Reply with exactly: Connection OK' }], 'You are a connection test.', { maxTokens: 64 })
      .then(function (t) { m.textContent = '✅ Working. The AI said: ' + t.slice(0, 80); updateBanner(); }, function (e) { m.textContent = '❌ ' + e.message; })
      .then(function () { b.disabled = false; });
  });
  $('#sLoadModels').addEventListener('click', function () {
    var c = cfg(), m = $('#sMsg'); if (!c.apiKey) { m.textContent = 'Paste your API key first.'; return; }
    var url, headers = {};
    if (c.provider === 'gemini') { url = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=200'; headers['x-goog-api-key'] = c.apiKey; }
    else { if (!c.baseUrl) { m.textContent = 'Set the Base URL first.'; return; } url = c.baseUrl.replace(/\/+$/, '') + '/models'; headers.Authorization = 'Bearer ' + c.apiKey; }
    m.textContent = 'Loading…';
    fetch(url, { headers: headers }).then(function (r) { return r.text().then(function (t) { if (!r.ok) throw new Error(L.friendlyError(r.status, t)); return JSON.parse(t); }); }).then(function (j) {
      var ids = c.provider === 'gemini'
        ? (j.models || []).filter(function (x) { return (x.supportedGenerationMethods || []).indexOf('generateContent') !== -1; }).map(function (x) { return x.name.replace(/^models\//, ''); })
        : (j.data || []).map(function (x) { return x.id; });
      var dl = $('#modelList'); dl.textContent = ''; ids.forEach(function (id) { var o = el('option'); o.value = id; dl.appendChild(o); });
      m.textContent = ids.length ? 'Found ' + ids.length + ' models. Tap the Model box to pick one (names with "flash" are fastest/cheapest).' : 'No models returned.';
    }).catch(function (e) { m.textContent = '❌ ' + (e instanceof TypeError ? 'Could not reach the service.' : e.message); });
  });
  $('#memAdd').addEventListener('click', function () { var v = $('#memIn').value.trim(); if (!v) return; if (!S.memoryOn) return toast('Turn memory on first'); addMemory(v.slice(0, 300)); $('#memIn').value = ''; renderMemories(); });
  $('#exportBtn').addEventListener('click', function () {
    var data = { app: 'jarvis', version: 1, exportedAt: new Date().toISOString(), settings: Object.assign({}, S, { keys: {} }), memories: memories, notes: notes, tasks: tasks, reminders: reminders, library: library };
    download('jarvis-backup.json', JSON.stringify(data, null, 2), 'application/json'); toast('Backup saved (API keys are not included)');
  });
  $('#importFile').addEventListener('change', function (e) {
    var f = e.target.files && e.target.files[0]; if (!f) return; var rd = new FileReader();
    rd.onload = function () {
      try {
        var d = JSON.parse(rd.result); if (d.app !== 'jarvis') throw new Error('Not a JARVIS backup');
        var keep = S.keys; S = Object.assign({}, DEFAULTS, d.settings || {}); S.keys = keep; saveSettings();
        memories = d.memories || []; notes = d.notes || []; tasks = d.tasks || []; reminders = d.reminders || []; library = d.library || [];
        Store.set('memories', memories); Store.set('notes', notes); Store.set('tasks', tasks); Store.set('reminders', reminders); Store.set('library', library);
        renderSettings(); renderPlanner(); renderLibrary(); toast('Backup imported');
      } catch (err) { toast('Import failed: ' + err.message, 4000); }
    }; rd.readAsText(f); e.target.value = '';
  });
  $('#wipeBtn').addEventListener('click', function () {
    if (!confirm('Erase ALL JARVIS data on this phone (key, notes, tasks, memories, chats)?')) return;
    Store.wipe(); toast('Erased. Reloading…'); setTimeout(function () { location.reload(); }, 800);
  });

  /* ---------------- boot ---------------- */
  $('#brandName').textContent = S.assistantName.toUpperCase();
  syncLangChips(); updateBanner(); renderPlanner(); renderLibrary();
  if (S.saveChat && chat.length) { chat.slice(-12).forEach(function (m) { addMsg(m.role === 'user' ? 'user' : 'jarvis', m.content); }); }
  else greet();
  setTimeout(checkReminders, 1500);
  if (S.wake) { /* browsers need a tap before the mic can start: arm on first touch */
    var arm = function () { document.removeEventListener('click', arm); setWake(true); };
    document.addEventListener('click', arm); toast('Tap anywhere once to arm “Hey Jarvis”', 4000);
  }
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(function () { /* offline install unavailable */ });
  window.__jarvis = { handleUserText: handleUserText, state: function () { return { S: S, notes: notes, tasks: tasks, reminders: reminders, memories: memories }; }, renderReelVideo: renderReelVideo };
})();
