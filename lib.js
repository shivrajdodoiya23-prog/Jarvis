/* JARVIS core library: pure functions (no DOM), unit-tested in tests/run-tests.js */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.JLib = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ---------- text helpers ---------- */
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function inlineMd(s) {
    s = esc(s);
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    return s;
  }

  /* Small, safe markdown renderer (escapes everything first). */
  function mdToHtml(text) {
    var lines = String(text || '').replace(/\r/g, '').split('\n');
    var out = [], para = [], list = null, inCode = false, code = [];
    function flushPara() { if (para.length) { out.push('<p>' + para.join('<br>') + '</p>'); para = []; } }
    function flushList() { if (list) { out.push('</' + list + '>'); list = null; } }
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (/^```/.test(line.trim())) {
        if (inCode) { out.push('<pre><code>' + esc(code.join('\n')) + '</code></pre>'); code = []; inCode = false; }
        else { flushPara(); flushList(); inCode = true; }
        continue;
      }
      if (inCode) { code.push(line); continue; }
      var h = line.match(/^(#{1,4})\s+(.*)$/);
      var ul = line.match(/^\s*[-*•]\s+(.*)$/);
      var ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
      if (h) { flushPara(); flushList(); var n = Math.min(h[1].length + 2, 6); out.push('<h' + n + '>' + inlineMd(h[2]) + '</h' + n + '>'); }
      else if (ul) { flushPara(); if (list !== 'ul') { flushList(); out.push('<ul>'); list = 'ul'; } out.push('<li>' + inlineMd(ul[1]) + '</li>'); }
      else if (ol) { flushPara(); if (list !== 'ol') { flushList(); out.push('<ol>'); list = 'ol'; } out.push('<li>' + inlineMd(ol[1]) + '</li>'); }
      else if (!line.trim()) { flushPara(); flushList(); }
      else { flushList(); para.push(inlineMd(line)); }
    }
    if (inCode) out.push('<pre><code>' + esc(code.join('\n')) + '</code></pre>');
    flushPara(); flushList();
    return out.join('');
  }

  /* Language of a text by script: 'gu' | 'hi' | 'en' */
  function detectLang(text) {
    var gu = (String(text).match(/[\u0A80-\u0AFF]/g) || []).length;
    var hi = (String(text).match(/[\u0900-\u097F]/g) || []).length;
    var latin = (String(text).match(/[A-Za-z]/g) || []).length;
    var total = gu + hi + latin;
    if (!total) return 'en';
    if (gu / total > 0.2 && gu >= hi) return 'gu';
    if (hi / total > 0.2) return 'hi';
    return 'en';
  }

  function stripForSpeech(text) {
    var s = String(text || '');
    s = s.replace(/```[\s\S]*?```/g, ' (code omitted) ');
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1');
    s = s.replace(/https?:\/\/\S+/g, ' link ');
    s = s.replace(/[`*_#>~|]/g, '');
    s = s.replace(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF\uFE0F]/gu, '');
    s = s.replace(/\n+/g, '. ').replace(/([.!?।])\s*\./g, '$1');
    return s.replace(/\s+/g, ' ').trim();
  }

  /* Split into short pieces: Android TTS cuts off very long utterances. */
  function chunkForSpeech(text, max) {
    max = max || 200;
    var sentences = String(text).replace(/\s+/g, ' ').trim().match(/[^.!?।]+[.!?।]*\s*/g) || [];
    var out = [], cur = '';
    sentences.forEach(function (s) {
      if (cur && (cur + s).length > max) { out.push(cur.trim()); cur = ''; }
      if (s.length > max) {
        var buf = '';
        s.split(' ').forEach(function (w) {
          if ((buf + ' ' + w).length > max && buf) { out.push(buf.trim()); buf = w; } else buf += ' ' + w;
        });
        cur = buf + ' ';
      } else cur += s;
    });
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  /* ---------- actions (AI -> app) ---------- */
  var ACTION_RE = /\[\[ACTION:\s*(\{[\s\S]*?\})\s*\]\]/g;

  function cleanStr(s, n) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n || 500); }

  function validateAction(a) {
    if (!a || typeof a !== 'object') return null;
    var t = a.type;
    if (t === 'note' || t === 'task' || t === 'remember') {
      var txt = cleanStr(a.text);
      return txt ? { type: t, text: txt } : null;
    }
    if (t === 'search') {
      var q = cleanStr(a.query, 200);
      return q ? { type: t, query: q } : null;
    }
    if (t === 'open') {
      var url = cleanStr(a.url, 800);
      if (!/^(https?:\/\/|tel:|sms:|mailto:|geo:)/i.test(url)) return null;
      return { type: t, url: url, label: cleanStr(a.label || 'Open', 60) };
    }
    if (t === 'reminder') {
      var rt = cleanStr(a.text);
      if (!rt) return null;
      var out = { type: t, text: rt };
      var m = Number(a.in_minutes);
      if (isFinite(m) && m > 0 && m <= 525600) out.in_minutes = m;
      else if (a.at && !isNaN(new Date(a.at).getTime())) out.at = String(a.at);
      else return null;
      return out;
    }
    return null;
  }

  function parseActions(text) {
    var actions = [];
    var clean = String(text || '').replace(ACTION_RE, function (_, json) {
      try { var a = validateAction(JSON.parse(json)); if (a) actions.push(a); } catch (e) { /* ignore bad JSON */ }
      return '';
    });
    clean = clean.replace(/\[\[ACTION:[\s\S]*$/, '').replace(/\n{3,}/g, '\n\n').trim();
    return { clean: clean, actions: actions };
  }

  function resolveReminderTime(a, now) {
    now = now || Date.now();
    var ts = null;
    if (a.in_minutes) ts = now + a.in_minutes * 60000;
    else if (a.at) ts = new Date(a.at).getTime();
    if (!ts || isNaN(ts) || ts <= now) return null;
    return ts;
  }

  function buildSystemPrompt(o) {
    var mem = (o.memories || []).map(function (m) { return '- ' + m; }).join('\n');
    return [
      'You are ' + (o.name || 'JARVIS') + ', a personal AI assistant running inside an Android web app, inspired by the Iron Man AI. ' +
      'Tone: calm, capable, warm, with light dry wit. Never over-explain.',
      o.userName ? 'The user\'s name is ' + o.userName + '. Use it occasionally. Do not assume their gender.' : 'Do not assume the user\'s gender.',
      'Current local date/time: ' + (o.nowText || 'unknown') + '.',
      'LANGUAGE: Reply in the language the user wrote in (English, Hindi or Gujarati). If they write Hindi/Gujarati in Roman letters, reply in Roman letters. Use the native script when they use it.',
      'STYLE: Your replies are often read aloud. Keep them short (1-4 sentences) unless the user asks for something long like a script or plan. Avoid tables and heavy markdown in short replies.',
      'HONESTY: You can only do what is listed under ACTIONS. Never claim you did something (sent a message, made a call, posted a video) that you cannot do. If unsure about a fact, say so.',
      'ACTIONS: To make the app do something, append one or more action tags at the very END of your reply, each on its own line, exactly in this format (valid JSON inside):',
      '[[ACTION:{"type":"note","text":"..."}]]  save a note',
      '[[ACTION:{"type":"task","text":"..."}]]  add a to-do task for today',
      '[[ACTION:{"type":"reminder","text":"...","in_minutes":10}]]  reminder after N minutes; OR use "at":"YYYY-MM-DDTHH:MM" (local time) for a specific time',
      '[[ACTION:{"type":"remember","text":"..."}]]  store a lasting fact/preference about the user (only when they ask you to remember, or state a clear lasting preference)',
      '[[ACTION:{"type":"search","query":"..."}]]  look up Wikipedia for facts you are unsure about or that may have changed',
      '[[ACTION:{"type":"open","label":"Open YouTube","url":"https://..."}]]  show a tappable link (https, tel:, sms:, mailto:, geo:)',
      'Only use an action when the user clearly asks for it. After an action, still write a short confirmation sentence before the tag. Never mention the tags themselves.',
      mem ? 'WHAT THE USER ASKED YOU TO REMEMBER (user-controlled):\n' + mem : 'No saved memories yet.'
    ].join('\n');
  }

  /* ---------- offline intents (no API needed) ---------- */
  function localIntent(text, now) {
    now = now || new Date();
    var t = String(text || '').toLowerCase().trim();
    var lang = detectLang(text);
    var loc = lang === 'gu' ? 'gu-IN' : lang === 'hi' ? 'hi-IN' : 'en-IN';
    // English: only match short, whole-sentence questions so "time complexity of X" goes to the AI.
    var en = t.replace(/^(hey |ok |okay )?jarvis[,.!]?\s*/, '').replace(/\s*(please|now)?\s*[?.!]*$/, '');
    var enTime = /^(what('?s| is)( the)?( current)? time( is it)?|what time is it|current time|time|tell me the time|kitne baje hain|kitne baje|time kya hua hai|time kya hai)$/;
    var enDate = /^(what('?s| is)( the)?( today'?s)? date( today)?|today'?s date|date today|what day is (it|today)|what is today|aaj ki date|aaj ki tarikh|aaj kaun sa din hai)$/;
    var short = t.length <= 45;
    var nonEnTime = /समय क्या|कितने बजे|टाइम क्या|अभी समय|કેટલા વાગ્યા|સમય શું|અત્યારે સમય/;
    var nonEnDate = /आज की तारीख|आज कौन सा दिन|आज क्या तारीख|આજની તારીખ|આજે કયો દિવસ|આજે શું તારીખ/;
    if (enTime.test(en) || (short && nonEnTime.test(t))) {
      return { type: 'reply', text: now.toLocaleTimeString(loc, { hour: 'numeric', minute: '2-digit', hour12: true }) };
    }
    if (enDate.test(en) || (short && nonEnDate.test(t))) {
      return { type: 'reply', text: now.toLocaleDateString(loc, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) };
    }
    return null;
  }

  /* ---------- wake word ---------- */
  var WAKE = ['jarvis', 'jarvish', 'jarwis', 'jaarvis', 'जार्विस', 'जारविस', 'जार्विश', 'જાર્વિસ', 'જારવિસ', 'ઝાર્વિસ'];
  function detectWake(transcript, extra) {
    var t = String(transcript || '').trim();
    var low = t.toLowerCase();
    var words = WAKE.concat(extra ? [String(extra).toLowerCase()] : []);
    for (var i = 0; i < words.length; i++) {
      var idx = low.indexOf(words[i]);
      if (idx !== -1) {
        var rest = t.slice(idx + words[i].length).replace(/^[\s,.:;!?-]+/, '');
        return { woke: true, rest: rest };
      }
    }
    return { woke: false, rest: '' };
  }

  /* ---------- AI provider request/response ---------- */
  var PRESETS = {
    gemini: { label: 'Google Gemini (free key)', model: 'gemini-flash-latest', base: '', keyUrl: 'https://aistudio.google.com/apikey' },
    groq: { label: 'Groq (free key)', model: 'llama-3.3-70b-versatile', base: 'https://api.groq.com/openai/v1', keyUrl: 'https://console.groq.com/keys' },
    openrouter: { label: 'OpenRouter (free models)', model: 'meta-llama/llama-3.3-70b-instruct:free', base: 'https://openrouter.ai/api/v1', keyUrl: 'https://openrouter.ai/keys' },
    custom: { label: 'Custom (OpenAI-compatible)', model: '', base: '', keyUrl: '' }
  };

  function buildRequest(cfg, messages, system, opts) {
    opts = opts || {};
    var model = String(cfg.model || '').replace(/^models\//, '');
    var temp = cfg.temperature == null ? 0.7 : cfg.temperature;
    var maxTokens = opts.maxTokens || 2048;
    if (cfg.provider === 'gemini') {
      var contents = messages.map(function (m) {
        return { role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] };
      });
      while (contents.length && contents[0].role !== 'user') contents.shift();
      return {
        url: 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': cfg.apiKey },
        body: {
          systemInstruction: { parts: [{ text: system }] },
          contents: contents,
          generationConfig: { temperature: temp, maxOutputTokens: maxTokens }
        }
      };
    }
    var base = String(cfg.baseUrl || (PRESETS[cfg.provider] || {}).base || '').replace(/\/+$/, '');
    var msgs = [{ role: 'system', content: system }].concat(messages.map(function (m) { return { role: m.role, content: m.content }; }));
    return {
      url: base + '/chat/completions',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + cfg.apiKey },
      body: { model: model, messages: msgs, temperature: temp, max_tokens: maxTokens }
    };
  }

  function extractText(provider, json) {
    if (provider === 'gemini') {
      var c = json && json.candidates && json.candidates[0];
      var parts = c && c.content && c.content.parts;
      var text = (parts || []).filter(function (p) { return !p.thought && p.text; }).map(function (p) { return p.text; }).join('');
      if (!text) {
        var br = json && json.promptFeedback && json.promptFeedback.blockReason;
        throw new Error(br ? 'The request was blocked by the AI provider (' + br + ').' : 'The AI returned an empty answer. Try again or rephrase.');
      }
      return text;
    }
    var ch = json && json.choices && json.choices[0];
    var t = ch && ch.message && ch.message.content;
    if (!t) throw new Error('The AI returned an empty answer. Try again or rephrase.');
    return t;
  }

  function friendlyError(status, bodyText) {
    var detail = '';
    try { var j = JSON.parse(bodyText); detail = (j.error && (j.error.message || j.error)) || j.message || ''; if (typeof detail !== 'string') detail = JSON.stringify(detail); } catch (e) { detail = String(bodyText || '').slice(0, 160); }
    detail = detail.slice(0, 200);
    if (status === 400 && /api key|API_KEY/i.test(detail)) return 'Your API key looks invalid. Open Settings and paste the key again.';
    if (status === 400) return 'The AI provider rejected the request (400): ' + detail;
    if (status === 401 || status === 403) return 'The API key was not accepted (' + status + '). Check the key in Settings, and that it belongs to the selected provider.';
    if (status === 404) return 'Model not found (404). Open Settings and press "Load models", or pick another model name.';
    if (status === 429) return 'Free usage limit reached (429). Wait a minute and try again, or the daily limit may be used up. It resets automatically.';
    if (status >= 500) return 'The AI provider is having trouble (' + status + '). Try again shortly.';
    return 'AI error ' + status + ': ' + detail;
  }

  /* ---------- JSON from model output ---------- */
  function parseJSONLoose(text) {
    var s = String(text || '').replace(/```(?:json)?/gi, '').trim();
    var a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a === -1 || b <= a) throw new Error('No JSON found');
    return JSON.parse(s.slice(a, b + 1));
  }

  /* ---------- reels: timeline, captions, SRT ---------- */
  function wordCount(s) { return String(s || '').trim().split(/\s+/).filter(Boolean).length; }

  function buildTimeline(scenes, wps, minSec) {
    wps = wps || 2.6; minSec = minSec || 2.5;
    var t = 0;
    var out = scenes.map(function (sc) {
      var d = Math.max(minSec, wordCount(sc.narration) / wps);
      var o = { narration: sc.narration || '', visual: sc.visual || '', onscreen: sc.onscreen || '', start: t, end: t + d };
      t += d; return o;
    });
    return { scenes: out, total: t };
  }

  function splitCaption(text, maxWords) {
    maxWords = maxWords || 5;
    var words = String(text || '').trim().split(/\s+/).filter(Boolean), chunks = [], cur = [];
    words.forEach(function (w) {
      cur.push(w);
      if (cur.length >= maxWords || /[,.!?।;:]$/.test(w)) { chunks.push(cur.join(' ')); cur = []; }
    });
    if (cur.length) chunks.push(cur.join(' '));
    return chunks;
  }

  function buildCues(timeline, maxWords) {
    var cues = [];
    timeline.scenes.forEach(function (sc) {
      var chunks = splitCaption(sc.narration, maxWords);
      var total = chunks.reduce(function (a, c) { return a + wordCount(c); }, 0) || 1;
      var t = sc.start, dur = sc.end - sc.start;
      chunks.forEach(function (c) {
        var d = dur * wordCount(c) / total;
        cues.push({ start: t, end: t + d, text: c });
        t += d;
      });
    });
    return cues;
  }

  function pad(n, w) { n = String(n); while (n.length < w) n = '0' + n; return n; }
  function fmtSrtTime(sec) {
    var ms = Math.round(sec * 1000);
    var h = Math.floor(ms / 3600000); ms -= h * 3600000;
    var m = Math.floor(ms / 60000); ms -= m * 60000;
    var s = Math.floor(ms / 1000); ms -= s * 1000;
    return pad(h, 2) + ':' + pad(m, 2) + ':' + pad(s, 2) + ',' + pad(ms, 3);
  }
  function buildSRT(cues) {
    return cues.map(function (c, i) {
      return (i + 1) + '\n' + fmtSrtTime(c.start) + ' --> ' + fmtSrtTime(c.end) + '\n' + c.text + '\n';
    }).join('\n');
  }

  /* ---------- calendar file (.ics) for reminders ---------- */
  function icsStamp(ts) {
    var d = new Date(ts);
    return d.getUTCFullYear() + pad(d.getUTCMonth() + 1, 2) + pad(d.getUTCDate(), 2) + 'T' +
      pad(d.getUTCHours(), 2) + pad(d.getUTCMinutes(), 2) + pad(d.getUTCSeconds(), 2) + 'Z';
  }
  function icsEscape(s) { return String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n'); }
  function buildICS(rem) {
    return [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//JARVIS//EN', 'BEGIN:VEVENT',
      'UID:' + rem.id + '@jarvis.local', 'DTSTAMP:' + icsStamp(Date.now()),
      'DTSTART:' + icsStamp(rem.at), 'DTEND:' + icsStamp(rem.at + 15 * 60000),
      'SUMMARY:' + icsEscape(rem.text),
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + icsEscape(rem.text), 'TRIGGER:PT0S', 'END:VALARM',
      'END:VEVENT', 'END:VCALENDAR'
    ].join('\r\n');
  }

  /* ---------- YouTube + Reel prompts ---------- */
  var LANG_NAMES = { en: 'English', hi: 'Hindi (Devanagari script)', gu: 'Gujarati (Gujarati script)', hinglish: 'Hinglish (Hindi in Roman letters)' };

  function ytPrompt(kind, p) {
    var ctx = 'Channel niche: ' + (p.niche || 'general') + '\nTopic / idea: ' + (p.topic || '(suggest)') +
      '\nLanguage of output: ' + (LANG_NAMES[p.lang] || 'English') + '\nVideo length: ' + (p.length || '8 minutes') + '\nTone: ' + (p.tone || 'engaging');
    var tasks = {
      ideas: 'Give 10 original YouTube video ideas for this channel. For each: a catchy working title, a one-line hook, and why it can perform. Use a numbered list.',
      script: 'Write a complete YouTube script with these sections: HOOK (first 15 seconds), INTRO, MAIN POINTS (with timestamps), CALL TO ACTION, OUTRO. Put spoken lines plainly and visual notes in [brackets].',
      seo: 'Produce: (1) 10 title options under 70 characters, ranked best first; (2) one SEO-optimised description of about 150 words with the key phrase in the first 2 lines and a short chapter list; (3) 20 tags as one comma-separated line; (4) 5 hashtags.',
      thumbs: 'Create 4 thumbnail concepts. For each: the big text (max 4 words), main visual, facial expression/pose, color scheme, and one reason it will get clicks.',
      package: 'Create a full upload package: (1) best title + 4 alternatives; (2) thumbnail concept (text, visual, colors); (3) full script with HOOK, INTRO, MAIN POINTS, CTA, OUTRO; (4) description; (5) 20 tags; (6) pinned-comment idea.'
    };
    return { system: 'You are an expert YouTube strategist and scriptwriter. Be specific and practical. Do not invent statistics.', user: ctx + '\n\nTASK: ' + (tasks[kind] || tasks.ideas), maxTokens: kind === 'package' || kind === 'script' ? 8192 : 4096 };
  }

  function reelPrompt(p) {
    return {
      system: 'You are an expert short-form video (Instagram Reels / YouTube Shorts) creator. Reply with ONLY valid JSON, no markdown fences, no commentary.',
      user: 'Create a ' + (p.seconds || 30) + '-second vertical reel.\nTopic: ' + (p.topic || '(suggest a trending-style idea)') +
        '\nStyle: ' + (p.style || 'energetic') + '\nLanguage for narration, on-screen text and caption: ' + (LANG_NAMES[p.lang] || 'English') +
        '\nJSON shape: {"title":"","hook":"","scenes":[{"narration":"spoken line","onscreen":"max 6 words shown big on screen","visual":"what to film or show"}],"caption":"post caption with emojis","hashtags":["#tag"]}' +
        '\nRules: ' + Math.max(3, Math.round((p.seconds || 30) / 6)) + ' to ' + Math.max(4, Math.round((p.seconds || 30) / 4)) +
        ' scenes; total narration about ' + Math.round((p.seconds || 30) * 2.4) + ' words; scene 1 must be a strong hook; last scene has a call to action.',
      maxTokens: 4096
    };
  }

  return {
    esc: esc, mdToHtml: mdToHtml, detectLang: detectLang, stripForSpeech: stripForSpeech, chunkForSpeech: chunkForSpeech,
    validateAction: validateAction, parseActions: parseActions, resolveReminderTime: resolveReminderTime,
    buildSystemPrompt: buildSystemPrompt, localIntent: localIntent, detectWake: detectWake,
    PRESETS: PRESETS, buildRequest: buildRequest, extractText: extractText, friendlyError: friendlyError,
    parseJSONLoose: parseJSONLoose, wordCount: wordCount, buildTimeline: buildTimeline, splitCaption: splitCaption,
    buildCues: buildCues, fmtSrtTime: fmtSrtTime, buildSRT: buildSRT, buildICS: buildICS,
    ytPrompt: ytPrompt, reelPrompt: reelPrompt, LANG_NAMES: LANG_NAMES
  };
});
