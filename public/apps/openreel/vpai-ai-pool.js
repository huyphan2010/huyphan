/* v1.7.50: TẤT CẢ phần AI trong OpenReel dùng Muse AccGiaRe pool của
   Văn Phòng AI (key ít token nhất trước). Không key riêng, key thật không
   xuống trình duyệt: OpenReel chỉ gọi proxy localhost của app chính. */
(function () {
  var PROXY = 'http://localhost:4877/api/openreel-ai/v1';
  try {
    localStorage.setItem('openreel-ai-connection', JSON.stringify({
      provider: 'compatible', baseUrl: PROXY, model: 'muse-spark', keyFor: null }));
    var raw = localStorage.getItem('openreel-settings');
    var parsed = raw ? JSON.parse(raw) : { state: {}, version: 7 };
    parsed.state = parsed.state || {};
    parsed.state.defaultLlmProvider = 'openai-compatible';
    parsed.state.llmBaseUrl = PROXY;
    parsed.state.llmModel = 'muse-spark';
    parsed.state.defaultAggregator = 'kie-ai';
    parsed.state.defaultTtsProvider = 'muse-accgiare';
    parsed.state.elevenLabsModel = 'muse-tts';
    var svc = Array.isArray(parsed.state.configuredServices) ? parsed.state.configuredServices : [];
    svc = svc.filter(function (x) { return x !== 'elevenlabs' && x !== 'freepik'; });
    if (svc.indexOf('kie-ai') < 0) svc.push('kie-ai');
    if (svc.indexOf('muse-accgiare') < 0) svc.push('muse-accgiare');
    parsed.state.configuredServices = svc;
    localStorage.setItem('openreel-settings', JSON.stringify(parsed));
  } catch (_) {}
  var origFetch = window.fetch.bind(window);
  function jsonError(status, message) {
    return Promise.resolve(new Response(JSON.stringify({ error: { message: message, type: 'accgiare_only' },
      code: status, msg: message }), { status: status, headers: { 'Content-Type': 'application/json' } }));
  }
  window.fetch = function (input, init) {
    var url = '';
    try { url = typeof input === 'string' ? input : (input && input.url) || ''; } catch (_) {}
    var host = '';
    try { host = new URL(url, location.href).hostname; } catch (_) {}
    // Chat/agent/dịch/highlight/shader: mọi host LLM ngoài -> proxy AccGiaRe.
    if (/^(api\.openai\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com|openrouter\.ai)$/.test(host)) {
      var body = {};
      try { body = JSON.parse((init && init.body) || '{}'); } catch (_) {}
      if (host === 'api.anthropic.com' || /\/messages$/.test(url)) {
        var msgs = [];
        if (body.system) msgs.push({ role: 'system', content: body.system });
        (body.messages || []).forEach(function (m) {
          msgs.push({ role: m.role, content: Array.isArray(m.content)
            ? m.content.map(function (c) { return c.text || ''; }).join('\n') : m.content });
        });
        return origFetch('/api/openreel-ai/v1/chat/completions', { method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: 'muse-spark', messages: msgs, max_tokens: body.max_tokens }),
          signal: init && init.signal }).then(function (r) {
          return r.clone().json().then(function (d) {
            var text = d.choices && d.choices[0] && d.choices[0].message ? d.choices[0].message.content : '';
            return new Response(JSON.stringify({ id: d.id || 'vpai', type: 'message', role: 'assistant',
              model: 'muse-spark', content: [{ type: 'text', text: text || '' }],
              stop_reason: 'end_turn', usage: { input_tokens: 0, output_tokens: 0 } }),
              { status: r.status, headers: { 'Content-Type': 'application/json' } });
          }).catch(function () { return r; });
        });
      }
      return origFetch('/api/openreel-ai/v1/chat/completions', Object.assign({}, init, { method: 'POST' }));
    }
    // Tạo ảnh/video panel Generate (cũ Kie): -> AccGiaRe media của app.
    if (/^(api\.kie\.ai|kieai\.redpandaai\.co)$/.test(host)) {
      var u = new URL(url);
      return origFetch(u.pathname + u.search, init);
    }
    // Text to Speech cũ ElevenLabs -> muse-tts AccGiaRe pool. SFX/đổi giọng
    // AccGiaRe chưa có: báo rõ, giữ âm thanh gốc, không key riêng ngoài.
    if (/elevenlabs/.test(host)) {
      var path = '';
      try { path = new URL(url).pathname; } catch (_) {}
      if (/\/voices$/.test(path)) return origFetch('/api/openreel-ai/v1/audio/voices', { signal: init && init.signal });
      if (/\/models$/.test(path)) {
        return Promise.resolve(new Response(JSON.stringify([{ model_id: 'muse-tts',
          name: 'Muse TTS · AccGiaRe', description: 'Giọng đọc tiếng Việt bằng pool key AccGiaRe đã lưu',
          can_do_text_to_speech: true, languages: [{ language_id: 'vi', name: 'Tiếng Việt' }] }]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }));
      }
      var tts = /\/text-to-speech\/([^/?#]+)/.exec(path);
      if (tts) {
        var oldBody = {};
        try { oldBody = JSON.parse((init && init.body) || '{}'); } catch (_) {}
        var voiceId = decodeURIComponent(tts[1]);
        var speechText = oldBody.text || oldBody.input || '';
        if (voiceId.indexOf('nov:') === 0) {
          var chars = String(speechText).trim().length;
          var cost = Math.max(1, Math.ceil(chars * 40 / 1000));
          if (!window.confirm('Tạo giọng Nov ElevenLabs?\n' + chars + ' ký tự · khoảng ' + cost +
            ' Credit (40 Credit/1.000 ký tự) · giọng ' + voiceId.slice(4) + ' · tiếng Việt')) {
            return jsonError(499, 'Đã hủy tạo giọng Nov, chưa trừ Credit.');
          }
          return origFetch('/api/openreel-ai/v1/audio/speech', { method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ provider: 'nov', model: 'elevenlabs-voice', input: speechText,
              voice: voiceId, language: 'vi', variant: 'auto', confirmCost: true }),
            signal: init && init.signal });
        }
        return origFetch('/api/openreel-ai/v1/audio/speech', { method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: 'muse-tts', input: speechText,
            voice: voiceId, response_format: 'mp3' }),
          signal: init && init.signal });
      }
      return jsonError(501, 'Đổi giọng/SFX chưa có ở Muse AccGiaRe nên app không dùng key riêng ngoài. ' +
        'Text to Speech dùng muse-tts; âm thanh gốc được giữ nguyên trừ khi Huy chủ động thêm giọng.');
    }
    if (/freepik/.test(host)) {
      return jsonError(501, 'Phần này chưa có ở Muse AccGiaRe nên app không dùng key riêng ngoài. ' +
        'Âm thanh gốc được giữ nguyên; muốn thêm giọng/nhạc thì Huy cho phép rõ rồi dùng mục AI tự edit của Văn Phòng AI.');
    }
    return origFetch(input, init);
  };
  window.__vpaiOpenReelAi = { provider: 'Muse (AccGiaRe)', proxy: PROXY, audioLockedDefault: true, ttsModel: 'muse-tts', novVoiceModel: 'elevenlabs-voice', novVoiceCostPer1000Credit: 40, defaultVoice: 'avocado_v2:vd2_r8_rep5k_3497_v068_28k_g5k' };
})();
