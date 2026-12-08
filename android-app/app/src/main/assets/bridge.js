/*
 * Runs inside the eHealth AI Android app, in every page it shows.
 * Android's built-in browser view lacks a few things Chrome has; this fills them in with the
 * phone's own features (through window.EhNative, see MainActivity.java):
 *  - speech recognition (voice typing)   -> Android SpeechRecognizer
 *  - speechSynthesis (reading aloud)     -> Android TextToSpeech
 *  - saving blob:/data: downloads        -> the phone's Downloads folder
 */
(function () {
  if (window.__ehBridge || !window.EhNative) return;
  window.__ehBridge = true;
  var N = window.EhNative;

  function Emitter() {
    this._l = {};
  }
  Emitter.prototype.addEventListener = function (t, f) {
    (this._l[t] = this._l[t] || []).push(f);
  };
  Emitter.prototype.removeEventListener = function (t, f) {
    var a = this._l[t];
    if (a) {
      var i = a.indexOf(f);
      if (i >= 0) a.splice(i, 1);
    }
  };
  Emitter.prototype._fire = function (t, ev) {
    ev = ev || {};
    ev.type = t;
    ev.target = this;
    ev.currentTarget = this;
    var self = this;
    var h = this['on' + t];
    try {
      if (typeof h === 'function') h.call(this, ev);
    } catch (e) {
      console.error(e);
    }
    (this._l[t] || []).slice().forEach(function (f) {
      try {
        f.call(self, ev);
      } catch (e) {
        console.error(e);
      }
    });
  };
  function define(name, value) {
    try {
      Object.defineProperty(window, name, { value: value, configurable: true, writable: true });
    } catch (e) {
      try {
        window[name] = value;
      } catch (e2) {}
    }
  }

  // ---------- Speech recognition ----------
  var recs = {};
  var nextRec = 1;
  function SpeechRecognition() {
    Emitter.call(this);
    this.lang = document.documentElement.lang || navigator.language || 'en-US';
    this.interimResults = false;
    this.continuous = false;
    this.maxAlternatives = 1;
    this._id = nextRec++;
    this._finals = [];
  }
  SpeechRecognition.prototype = Object.create(Emitter.prototype);
  SpeechRecognition.prototype.constructor = SpeechRecognition;
  SpeechRecognition.prototype.start = function () {
    recs[this._id] = this;
    this._finals = [];
    N.speechStart(this._id, String(this.lang || ''), !!this.interimResults, !!this.continuous);
  };
  SpeechRecognition.prototype.stop = function () {
    N.speechStop(this._id);
  };
  SpeechRecognition.prototype.abort = function () {
    N.speechAbort(this._id);
  };
  function result(text, confidence, isFinal) {
    var r = [{ transcript: text, confidence: confidence }];
    r.isFinal = isFinal;
    r.item = function (i) {
      return this[i];
    };
    return r;
  }
  window.__ehSpeech = function (id, type, text, confidence, isFinal, error) {
    var r = recs[id];
    if (!r) return;
    if (type === 'result') {
      var cur = result(String(text || ''), confidence || 0, !!isFinal);
      var list = r._finals.slice();
      list.push(cur);
      if (isFinal) r._finals.push(cur);
      list.item = function (i) {
        return this[i];
      };
      r._fire('result', { resultIndex: list.length - 1, results: list });
    } else if (type === 'error') {
      r._fire('error', { error: error, message: error });
    } else {
      r._fire(type, {});
      if (type === 'end') delete recs[id];
    }
  };
  define('SpeechRecognition', SpeechRecognition);
  define('webkitSpeechRecognition', SpeechRecognition);

  // ---------- Reading aloud ----------
  function SpeechSynthesisUtterance(text) {
    Emitter.call(this);
    this.text = text == null ? '' : String(text);
    this.lang = '';
    this.rate = 1;
    this.pitch = 1;
    this.volume = 1;
    this.voice = null;
  }
  SpeechSynthesisUtterance.prototype = Object.create(Emitter.prototype);
  SpeechSynthesisUtterance.prototype.constructor = SpeechSynthesisUtterance;

  var utts = {};
  var nextUtt = 1;
  var voices = [];
  var synth = new Emitter();
  synth.speaking = false;
  synth.pending = false;
  synth.paused = false;
  function refresh() {
    var n = Object.keys(utts).length;
    synth.speaking = n > 0;
    synth.pending = n > 1;
  }
  synth.getVoices = function () {
    if (!voices.length) {
      try {
        voices = JSON.parse(N.ttsVoices() || '[]');
      } catch (e) {
        voices = [];
      }
    }
    return voices.slice();
  };
  synth.speak = function (u) {
    if (!u) return;
    var id = 'u' + nextUtt++;
    utts[id] = u;
    refresh();
    var v = u.voice ? String(u.voice.voiceURI || u.voice.name || '') : '';
    N.ttsSpeak(id, String(u.text || ''), String(u.lang || (u.voice && u.voice.lang) || ''), +u.rate || 1, +u.pitch || 1, v);
  };
  synth.cancel = function () {
    N.ttsStop();
    var list = utts;
    utts = {};
    refresh();
    Object.keys(list).forEach(function (k) {
      list[k]._fire('end', { charIndex: 0, elapsedTime: 0 });
    });
  };
  synth.pause = function () {};
  synth.resume = function () {};
  window.__ehTts = function (id, type) {
    var u = utts[id];
    if (!u) return;
    if (type === 'start') {
      u._fire('start', { charIndex: 0, elapsedTime: 0 });
      return;
    }
    delete utts[id];
    refresh();
    if (type === 'error') u._fire('error', { error: 'synthesis-failed' });
    else u._fire('end', { charIndex: u.text.length, elapsedTime: 0 });
  };
  window.__ehTtsVoicesChanged = function () {
    voices = [];
    synth._fire('voiceschanged', {});
  };
  define('speechSynthesis', synth);
  define('SpeechSynthesisUtterance', SpeechSynthesisUtterance);

  // ---------- Saving files made in the page (blob: / data: links) ----------
  function save(href, name) {
    fetch(href)
      .then(function (r) {
        return r.blob();
      })
      .then(function (b) {
        return new Promise(function (resolve, reject) {
          var fr = new FileReader();
          fr.onload = function () {
            resolve([b.type, String(fr.result)]);
          };
          fr.onerror = reject;
          fr.readAsDataURL(b);
        });
      })
      .then(function (x) {
        var i = x[1].indexOf(',');
        N.saveFile(String(name || 'download'), x[0] || 'application/octet-stream', i >= 0 ? x[1].slice(i + 1) : '');
      })
      .catch(function (e) {
        console.error('Could not save file', e);
        N.toast('Could not save the file.');
      });
  }
  window.__ehSave = save;
  function local(a) {
    return a && a.hasAttribute && a.hasAttribute('download') && /^(blob|data):/i.test(a.href || '');
  }
  var click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (local(this)) return save(this.href, this.getAttribute('download'));
    return click.apply(this, arguments);
  };
  document.addEventListener(
    'click',
    function (e) {
      var a = e.target && e.target.closest ? e.target.closest('a[download]') : null;
      if (local(a)) {
        e.preventDefault();
        save(a.href, a.getAttribute('download'));
      }
    },
    true
  );
})();
