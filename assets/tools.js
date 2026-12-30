/* FrameForge browser video tools.
   Everything runs locally: the file you pick is read by your own browser
   (canvas captureStream + MediaRecorder, Web Audio). Nothing is uploaded.
   Honest limits: recording happens in real time, and the output formats
   available depend on what your browser's MediaRecorder can encode. */
(function (global) {
"use strict";

/* ---------- Pure helpers (also unit-tested in Node) ---------- */
function formatBytes(bytes) {
  if (!isFinite(bytes) || bytes < 0) return "—";
  if (bytes === 0) return "0 B";
  var units = ["B", "KB", "MB", "GB"], i = 0, n = bytes;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return (i === 0 ? n : parseFloat(n.toFixed(n >= 100 ? 0 : n >= 10 ? 1 : 2))) + " " + units[i];
}
function formatTime(sec) {
  if (!isFinite(sec) || sec < 0) return "—";
  sec = Math.round(sec * 10) / 10;
  var m = Math.floor(sec / 60), s = sec - m * 60;
  var sTxt = (s < 10 ? "0" : "") + (Number.isInteger(s) ? s : s.toFixed(1));
  if (m < 60) return m + ":" + sTxt;
  var h = Math.floor(m / 60);
  return h + ":" + ("0" + (m % 60)).slice(-2) + ":" + sTxt;
}
function clampTrim(start, end, duration) {
  if (!isFinite(duration) || duration <= 0) return { start: 0, end: 0 };
  start = Math.min(Math.max(0, +start || 0), duration);
  end = Math.min(Math.max(0, isFinite(+end) ? +end : duration), duration);
  if (end <= start) end = Math.min(duration, start + 0.1);
  if (end - start < 0.1) start = Math.max(0, end - 0.1);
  return { start: Math.round(start * 100) / 100, end: Math.round(end * 100) / 100 };
}
var MIME_CANDIDATES = {
  mp4: ["video/mp4;codecs=avc1.640028,mp4a.40.2", "video/mp4;codecs=avc1,mp4a.40.2", "video/mp4"],
  webm: ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"]
};
function pickMime(format, isSupported) {
  var list = MIME_CANDIDATES[format] || [];
  for (var i = 0; i < list.length; i++) {
    try { if (isSupported(list[i])) return list[i]; } catch (e) { /* keep looking */ }
  }
  return null;
}
function estimateBytes(bitrateKbps, seconds) {
  return Math.round(bitrateKbps * 1000 / 8 * seconds);
}
function even(n) { n = Math.max(2, Math.round(n)); return n % 2 ? n + 1 : n; }
function scaledSize(w, h, scale) {
  return { width: even(w * scale), height: even(h * scale) };
}
function floatTo16BitPCM(input) {
  var out = new Int16Array(input.length);
  for (var i = 0; i < input.length; i++) {
    var s = Math.max(-1, Math.min(1, input[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
  }
  return out;
}
/* Encode an AudioBuffer-like object {numberOfChannels,sampleRate,length,getChannelData} as 16-bit WAV. */
function encodeWAV(buffer, forceMono) {
  var channels = forceMono ? 1 : Math.min(2, buffer.numberOfChannels);
  var rate = buffer.sampleRate, len = buffer.length;
  var data = [];
  for (var c = 0; c < channels; c++) data.push(buffer.getChannelData(c));
  var bytesPerSample = 2, blockAlign = channels * bytesPerSample;
  var out = new ArrayBuffer(44 + len * blockAlign), v = new DataView(out);
  function str(off, s) { for (var i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i)); }
  str(0, "RIFF"); v.setUint32(4, 36 + len * blockAlign, true); str(8, "WAVE");
  str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
  v.setUint16(22, channels, true); v.setUint32(24, rate, true);
  v.setUint32(28, rate * blockAlign, true); v.setUint16(32, blockAlign, true);
  v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, len * blockAlign, true);
  var off = 44;
  for (var i = 0; i < len; i++) {
    for (var ch = 0; ch < channels; ch++) {
      var s = Math.max(-1, Math.min(1, data[ch][i]));
      v.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7FFF, true); off += 2;
    }
  }
  return out;
}
var api = { formatBytes: formatBytes, formatTime: formatTime, clampTrim: clampTrim,
  pickMime: pickMime, estimateBytes: estimateBytes, scaledSize: scaledSize,
  floatTo16BitPCM: floatTo16BitPCM, encodeWAV: encodeWAV, MIME_CANDIDATES: MIME_CANDIDATES };
if (typeof module !== "undefined" && module.exports) module.exports = api;
global.FrameForge = api;
if (typeof document === "undefined") return;

/* ---------- Browser tool wiring ---------- */
var $ = function (id) { return document.getElementById(id); };
var file = null, objectUrl = null, resultUrl = null, cancelled = false, busy = false;
var audioCtx = null, mediaSource = null, gainNode = null;

function status(msg, kind) {
  var el = $("status"); if (!el) return;
  el.textContent = msg; el.className = "status" + (kind ? " " + kind : "");
}
function progress(frac) {
  var wrap = $("progressWrap"), bar = $("progressBar");
  if (!wrap || !bar) return;
  if (frac === null) { wrap.style.display = "none"; bar.style.width = "0"; return; }
  wrap.style.display = "block";
  bar.style.width = Math.min(100, Math.max(0, frac * 100)) + "%";
}
function showResult(blob, filename, note) {
  var box = $("result"); if (!box) return;
  if (resultUrl) URL.revokeObjectURL(resultUrl);
  resultUrl = URL.createObjectURL(blob);
  box.innerHTML = "";
  var p = document.createElement("p");
  p.innerHTML = "<strong>Ready:</strong> " + filename + " · " + formatBytes(blob.size) +
    (note ? "<br>" + note : "");
  var a = document.createElement("a");
  a.className = "btn"; a.href = resultUrl; a.download = filename;
  a.textContent = "⬇ Download " + filename;
  box.appendChild(p); box.appendChild(a);
  box.classList.remove("hidden");
}
function baseName() {
  return (file ? file.name.replace(/\.[^.]+$/, "") : "video").replace(/[^\w\- ]+/g, "").trim() || "video";
}
function isSupported(mime) {
  return typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(mime);
}
function supportSummary() {
  return { mp4: pickMime("mp4", isSupported), webm: pickMime("webm", isSupported) };
}
function fillSupportNote() {
  var el = $("supportNote"); if (!el) return;
  var s = supportSummary();
  el.innerHTML = "Your browser can record: <strong>" +
    [s.mp4 ? "MP4" : null, s.webm ? "WebM" : null].filter(Boolean).join(" and ") +
    "</strong>" + (!s.mp4 ? " — MP4 recording is not supported here (common in Firefox); WebM will be used instead. Chrome/Edge/Safari 17+ usually support MP4 recording." : ".") +
    " Recording runs in real time, so a 2-minute video takes about 2 minutes. Keep this tab open and visible.";
}

function loadFile(f) {
  if (!f) return;
  var okType = /^video\//.test(f.type) || /\.(mp4|webm|mov|m4v|ogv|mkv)$/i.test(f.name);
  if (!okType) { status("That does not look like a video file. Pick an MP4, WebM or MOV file.", "err"); return; }
  file = f;
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = URL.createObjectURL(f);
  var video = $("preview");
  video.src = objectUrl;
  video.classList.remove("hidden");
  var info = $("fileInfo");
  if (info) info.innerHTML = "<strong>" + f.name + "</strong> · " + formatBytes(f.size) +
    " · " + (f.type || "unknown type");
  status("Loading video…");
  var box = $("result"); if (box) box.classList.add("hidden");
  video.onloadedmetadata = function () {
    status("Loaded: " + video.videoWidth + "×" + video.videoHeight + " · " +
      formatTime(video.duration) + " · " + formatBytes(f.size), "ok");
    if (typeof window.__ffOnLoaded === "function") window.__ffOnLoaded(video);
  };
  video.onerror = function () {
    status("Your browser cannot play this file (codec not supported — MKV/HEVC often fail). " +
      "Try an MP4 (H.264) or WebM file. Nothing was uploaded anywhere.", "err");
  };
}

function wireDrop() {
  var drop = $("drop"), input = $("fileInput");
  if (!drop || !input) return;
  drop.addEventListener("click", function () { input.click(); });
  drop.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") input.click(); });
  input.addEventListener("change", function () { loadFile(input.files[0]); });
  ["dragover", "dragenter"].forEach(function (ev) {
    drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add("over"); });
  });
  ["dragleave", "drop"].forEach(function (ev) {
    drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove("over"); });
  });
  drop.addEventListener("drop", function (e) {
    var f = e.dataTransfer.files && e.dataTransfer.files[0];
    loadFile(f);
  });
}

/* Record video[start..end] through a canvas at the given size/bitrate. */
function recordSegment(opts) {
  return new Promise(function (resolve, reject) {
    var video = $("preview");
    if (!file || !video.videoWidth) return reject(new Error("Load a video first."));
    var mime = pickMime(opts.format, isSupported);
    if (!mime) return reject(new Error("Your browser cannot record " + opts.format.toUpperCase() +
      ". Try the other format, or Chrome/Edge/Safari."));
    var canvas = document.createElement("canvas");
    canvas.width = opts.width; canvas.height = opts.height;
    var ctx = canvas.getContext("2d");
    if (!canvas.captureStream) return reject(new Error("Canvas captureStream is not supported in this browser."));
    var stream = canvas.captureStream(opts.fps || 30);
    /* Audio: route the element through Web Audio into the recording. */
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (!mediaSource) {
        mediaSource = audioCtx.createMediaElementSource(video);
        gainNode = audioCtx.createGain();
        mediaSource.connect(gainNode); gainNode.connect(audioCtx.destination);
      }
      var dest = audioCtx.createMediaStreamDestination();
      mediaSource.connect(dest);
      dest.stream.getAudioTracks().forEach(function (t) { stream.addTrack(t); });
      if (gainNode) gainNode.gain.value = opts.muteMonitor ? 0 : 1;
      if (audioCtx.state === "suspended") audioCtx.resume();
    } catch (e) {
      try {
        var vs = video.captureStream && video.captureStream();
        if (vs) vs.getAudioTracks().forEach(function (t) { stream.addTrack(t); });
      } catch (e2) { /* video-only recording */ }
    }
    var chunks = [], recorder;
    try {
      recorder = new MediaRecorder(stream, { mimeType: mime,
        videoBitsPerSecond: opts.bitrateKbps * 1000, audioBitsPerSecond: 128000 });
    } catch (e) { return reject(new Error("MediaRecorder failed to start: " + e.message)); }
    recorder.ondataavailable = function (e) { if (e.data.size) chunks.push(e.data); };
    var raf = 0, timer = 0, done = false;
    function finish(err) {
      if (done) return; done = true;
      cancelAnimationFrame(raf); clearInterval(timer);
      video.pause();
      if (gainNode) gainNode.gain.value = 1;
      if (err) return reject(err);
      resolve(new Blob(chunks, { type: mime.split(";")[0] }));
    }
    recorder.onstop = function () { finish(cancelled ? new Error("Cancelled.") : null); };
    recorder.onerror = function (e) { finish(new Error("Recording error: " + (e.error && e.error.message || "unknown"))); };
    function draw() {
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      raf = requestAnimationFrame(draw);
    }
    function begin() {
      cancelled = false;
      recorder.start(250);
      draw();
      video.play().catch(function () { finish(new Error("Playback was blocked. Press play on the preview once, then try again.")); });
      timer = setInterval(function () {
        var span = Math.max(0.1, opts.end - opts.start);
        if (opts.onProgress) opts.onProgress((video.currentTime - opts.start) / span, video.currentTime);
        if (cancelled || video.ended || video.currentTime >= opts.end) {
          if (recorder.state !== "inactive") recorder.stop();
        }
      }, 100);
    }
    if (Math.abs(video.currentTime - opts.start) < 0.05 && video.readyState >= 2) begin();
    else {
      var onSeeked = function () { video.removeEventListener("seeked", onSeeked); begin(); };
      video.addEventListener("seeked", onSeeked);
      video.currentTime = opts.start;
      setTimeout(function () { if (!done && recorder.state === "inactive") { video.removeEventListener("seeked", onSeeked); begin(); } }, 3000);
    }
  });
}

function guardBusy(btn, fn) {
  return function () {
    if (busy) return;
    if (!file) { status("Choose a video file first.", "warn"); return; }
    busy = true; btn.disabled = true;
    var cancel = $("cancelBtn"); if (cancel) cancel.classList.remove("hidden");
    Promise.resolve().then(fn).catch(function (e) {
      status(e.message || String(e), "err");
    }).then(function () {
      busy = false; btn.disabled = false; progress(null);
      if (cancel) cancel.classList.add("hidden");
    });
  };
}
function chosenFormat(selId) {
  var v = $(selId) ? $(selId).value : "auto";
  if (v !== "auto") return v;
  var s = supportSummary();
  return s.webm ? "webm" : "mp4"; /* WebM usually compresses smaller */
}

document.addEventListener("DOMContentLoaded", function () {
  wireDrop(); fillSupportNote();
  var cancel = $("cancelBtn");
  if (cancel) cancel.addEventListener("click", function () { cancelled = true; status("Cancelling…", "warn"); });
  var tool = document.body.getAttribute("data-tool-key");

  if (tool === "compressor") {
    var updateEst = function () {
      var v = $("preview"), el = $("estimate");
      if (!el || !v.duration) return;
      var kbps = +$("bitrateSel").value;
      el.textContent = "Estimated output: about " + formatBytes(estimateBytes(kbps + 128, v.duration)) +
        " (original " + formatBytes(file.size) + "). Actual size varies with the scene.";
    };
    window.__ffOnLoaded = updateEst;
    $("bitrateSel").addEventListener("change", updateEst);
    $("runBtn").addEventListener("click", guardBusy($("runBtn"), function () {
      var v = $("preview"), scale = parseFloat($("scaleSel").value);
      var size = scaledSize(v.videoWidth, v.videoHeight, scale);
      var format = chosenFormat("formatSel"), kbps = +$("bitrateSel").value;
      status("Compressing in real time (" + size.width + "×" + size.height + ", " + kbps +
        " kbps, " + format.toUpperCase() + ")… keep this tab visible.");
      return recordSegment({ start: 0, end: v.duration, width: size.width, height: size.height,
        bitrateKbps: kbps, format: format, muteMonitor: $("muteChk").checked,
        onProgress: function (f, t) { progress(f); status("Compressing… " + formatTime(t) + " / " + formatTime(v.duration)); } })
        .then(function (blob) {
          var saved = file.size ? Math.round((1 - blob.size / file.size) * 100) : 0;
          showResult(blob, baseName() + "-compressed." + format,
            saved > 0 ? "That is about " + saved + "% smaller than the original." :
              "Note: this came out larger than the original — pick a lower bitrate or smaller resolution and try again.");
          status("Done.", "ok");
        });
    }));
  }

  if (tool === "trimmer") {
    var v = $("preview");
    function sync(from) {
      var dur = v.duration || 0;
      var t = clampTrim(+$("startNum").value, +$("endNum").value, dur);
      $("startNum").value = t.start; $("endNum").value = t.end;
      $("startRange").max = dur; $("endRange").max = dur;
      $("startRange").value = t.start; $("endRange").value = t.end;
      $("trimInfo").textContent = "Clip length: " + formatTime(t.end - t.start) +
        " (from " + formatTime(t.start) + " to " + formatTime(t.end) + " of " + formatTime(dur) + ")";
      return t;
    }
    window.__ffOnLoaded = function () { $("endNum").value = Math.round(v.duration * 100) / 100; sync(); };
    ["startNum", "endNum"].forEach(function (id) { $(id).addEventListener("change", sync); });
    $("startRange").addEventListener("input", function () { $("startNum").value = this.value; sync(); });
    $("endRange").addEventListener("input", function () { $("endNum").value = this.value; sync(); });
    $("setStartBtn").addEventListener("click", function () { $("startNum").value = Math.round(v.currentTime * 100) / 100; sync(); });
    $("setEndBtn").addEventListener("click", function () { $("endNum").value = Math.round(v.currentTime * 100) / 100; sync(); });
    $("previewBtn").addEventListener("click", function () {
      var t = sync(); v.currentTime = t.start; v.play();
      var iv = setInterval(function () {
        if (v.paused || v.currentTime >= t.end) { v.pause(); clearInterval(iv); }
      }, 100);
    });
    $("runBtn").addEventListener("click", guardBusy($("runBtn"), function () {
      var t = sync(), format = chosenFormat("formatSel");
      status("Recording your clip in real time… keep this tab visible.");
      return recordSegment({ start: t.start, end: t.end, width: even(v.videoWidth), height: even(v.videoHeight),
        bitrateKbps: +$("bitrateSel").value, format: format, muteMonitor: $("muteChk").checked,
        onProgress: function (f) { progress(f); } })
        .then(function (blob) {
          showResult(blob, baseName() + "-trimmed." + format,
            "Clip: " + formatTime(t.start) + " → " + formatTime(t.end) + " (" + formatTime(t.end - t.start) + ").");
          status("Done.", "ok");
        });
    }));
  }

  if (tool === "converter") {
    var s = supportSummary();
    var rows = [["MP4 (H.264 + AAC)", s.mp4], ["WebM (VP9/VP8 + Opus)", s.webm]];
    $("supportTable").innerHTML = rows.map(function (r) {
      return "<tr><th>" + r[0] + "</th><td>" + (r[1] ? "✅ Supported — <code>" + r[1] + "</code>"
        : "❌ Not supported by this browser's recorder") + "</td></tr>";
    }).join("");
    function checkTarget() {
      var target = $("targetSel").value, ok = !!supportSummary()[target];
      $("runBtn").disabled = !ok;
      if (!ok) status("This browser cannot encode " + target.toUpperCase() +
        ". Choose the other format, or use Chrome/Edge/Safari 17+ for MP4.", "warn");
      else status("Ready. Conversion records the video in real time in your browser.", "ok");
    }
    $("targetSel").addEventListener("change", checkTarget); checkTarget();
    $("runBtn").addEventListener("click", guardBusy($("runBtn"), function () {
      var v = $("preview"), target = $("targetSel").value;
      status("Converting to " + target.toUpperCase() + " in real time… keep this tab visible.");
      return recordSegment({ start: 0, end: v.duration, width: even(v.videoWidth), height: even(v.videoHeight),
        bitrateKbps: +$("bitrateSel").value, format: target, muteMonitor: $("muteChk").checked,
        onProgress: function (f, t) { progress(f); status("Converting… " + formatTime(t) + " / " + formatTime(v.duration)); } })
        .then(function (blob) {
          showResult(blob, baseName() + "." + target,
            "Converted locally. Note: this is a re-recording, so quality is set by the bitrate you picked, not a lossless remux.");
          status("Done.", "ok");
        });
    }));
  }

  if (tool === "metadata") {
    var v2 = $("preview");
    function capture(label) {
      if (!v2.videoWidth) { status("Load a video first.", "warn"); return; }
      var c = document.createElement("canvas");
      c.width = v2.videoWidth; c.height = v2.videoHeight;
      c.getContext("2d").drawImage(v2, 0, 0);
      c.toBlob(function (blob) {
        if (!blob) { status("Thumbnail capture failed in this browser.", "err"); return; }
        var url = URL.createObjectURL(blob);
        var fig = document.createElement("figure");
        fig.innerHTML = '<img alt="Video thumbnail at ' + label + '" src="' + url + '">' +
          "<figcaption>" + label + ' · <a download="' + baseName() + "-thumb-" +
          label.replace(/[:.]/g, "-") + '.png" href="' + url + '">Download PNG</a></figcaption>';
        $("thumbs").prepend(fig);
        status("Thumbnail captured at " + label + " (" + c.width + "×" + c.height + ").", "ok");
      }, "image/png");
    }
    window.__ffOnLoaded = function () {
      var dur = v2.duration, ratio = v2.videoWidth / v2.videoHeight;
      var gcd = function (a, b) { return b ? gcd(b, a % b) : a; };
      var g = gcd(v2.videoWidth, v2.videoHeight) || 1;
      var rows = [
        ["File name", file.name], ["File size", formatBytes(file.size) + " (" + file.size.toLocaleString() + " bytes)"],
        ["MIME type", file.type || "unknown (browser did not report one)"],
        ["Last modified", file.lastModified ? new Date(file.lastModified).toLocaleString() : "—"],
        ["Duration", formatTime(dur) + " (" + dur.toFixed(2) + " seconds)"],
        ["Dimensions", v2.videoWidth + " × " + v2.videoHeight + " px"],
        ["Aspect ratio", (v2.videoWidth / g) + ":" + (v2.videoHeight / g) + " (" + ratio.toFixed(3) + ")"],
        ["Estimated overall bitrate", dur ? Math.round(file.size * 8 / dur / 1000).toLocaleString() + " kbps (file size ÷ duration)" : "—"],
        ["Browser can play MP4", v2.canPlayType('video/mp4; codecs="avc1.640028"') || "no"],
        ["Browser can play WebM", v2.canPlayType('video/webm; codecs="vp9"') || "no"],
        ["Browser can record MP4", supportSummary().mp4 ? "yes" : "no"],
        ["Browser can record WebM", supportSummary().webm ? "yes" : "no"]
      ];
      $("metaBody").innerHTML = rows.map(function (r) {
        return "<tr><th>" + r[0] + "</th><td>" + String(r[1]).replace(/</g, "&lt;") + "</td></tr>";
      }).join("");
      $("metaPanel").classList.remove("hidden");
      $("thumbRange").max = dur; $("thumbRange").value = Math.min(1, dur / 10);
      $("thumbTime").textContent = formatTime(+$("thumbRange").value);
      /* Auto thumbnail near the start */
      var seekTo = Math.min(1, dur / 10);
      var onSeeked = function () { v2.removeEventListener("seeked", onSeeked); capture(formatTime(v2.currentTime)); };
      v2.addEventListener("seeked", onSeeked); v2.currentTime = seekTo;
    };
    $("thumbRange").addEventListener("input", function () {
      $("thumbTime").textContent = formatTime(+this.value);
      if (v2.videoWidth) v2.currentTime = +this.value;
    });
    $("captureBtn").addEventListener("click", function () { capture(formatTime(v2.currentTime)); });
  }

  if (tool === "audio") {
    var decoded = null;
    window.__ffOnLoaded = function () { decoded = null; $("wave").classList.add("hidden"); };
    function drawWave(buffer) {
      var c = $("wave"); c.classList.remove("hidden");
      var dpr = window.devicePixelRatio || 1;
      c.width = c.clientWidth * dpr; c.height = 110 * dpr;
      var ctx = c.getContext("2d"), data = buffer.getChannelData(0);
      var step = Math.max(1, Math.floor(data.length / c.width));
      ctx.fillStyle = "#7c3aed";
      for (var x = 0; x < c.width; x++) {
        var peak = 0, start = x * step;
        for (var i = 0; i < step; i += Math.max(1, step >> 4)) {
          var a = Math.abs(data[start + i] || 0); if (a > peak) peak = a;
        }
        var h = Math.max(2, peak * c.height);
        ctx.fillRect(x, (c.height - h) / 2, 1, h);
      }
    }
    function decode() {
      if (decoded) return Promise.resolve(decoded);
      status("Decoding the audio track with Web Audio… (large files can take a while and use a lot of memory)");
      return file.arrayBuffer().then(function (buf) {
        var ctx = new (window.AudioContext || window.webkitAudioContext)();
        return ctx.decodeAudioData(buf.slice(0));
      }).then(function (buffer) {
        decoded = buffer; drawWave(buffer);
        status("Audio decoded: " + formatTime(buffer.duration) + " · " + buffer.sampleRate +
          " Hz · " + buffer.numberOfChannels + " channel(s).", "ok");
        return buffer;
      }).catch(function (e) {
        throw new Error("Web Audio could not decode this file's audio (" + (e.message || e) +
          "). This happens with some MP4 codecs and very large files. Try a shorter clip or a WebM/MP4 with AAC audio.");
      });
    }
    function loadLame() {
      if (window.lamejs) return Promise.resolve(true);
      return new Promise(function (resolve) {
        var s = document.createElement("script");
        s.src = "https://cdn.jsdelivr.net/npm/lamejs@1.2.1/lame.min.js";
        s.onload = function () { resolve(!!window.lamejs); };
        s.onerror = function () { resolve(false); };
        document.head.appendChild(s);
      });
    }
    function encodeMP3(buffer, kbps, mono) {
      var channels = mono ? 1 : Math.min(2, buffer.numberOfChannels);
      var enc = new window.lamejs.Mp3Encoder(channels, buffer.sampleRate, kbps);
      var left = floatTo16BitPCM(buffer.getChannelData(0));
      var right = channels > 1 ? floatTo16BitPCM(buffer.getChannelData(1)) : null;
      var parts = [], block = 1152;
      return new Promise(function (resolve) {
        var i = 0;
        (function step() {
          var end = Math.min(left.length, i + block * 200);
          for (; i < end; i += block) {
            var l = left.subarray(i, i + block);
            var d = channels > 1 ? enc.encodeBuffer(l, right.subarray(i, i + block)) : enc.encodeBuffer(l);
            if (d.length) parts.push(new Uint8Array(d));
          }
          progress(left.length ? i / left.length : 1);
          if (i < left.length) setTimeout(step, 0);
          else {
            var tail = enc.flush(); if (tail.length) parts.push(new Uint8Array(tail));
            resolve(new Blob(parts, { type: "audio/mpeg" }));
          }
        })();
      });
    }
    $("runBtn").addEventListener("click", guardBusy($("runBtn"), function () {
      var format = $("formatSel").value, mono = $("channelsSel").value === "mono";
      return decode().then(function (buffer) {
        if (format === "wav") {
          progress(0.9);
          var blob = new Blob([encodeWAV(buffer, mono)], { type: "audio/wav" });
          showResult(blob, baseName() + ".wav", "Uncompressed WAV — large but lossless from the decoded audio.");
          status("Done.", "ok"); return;
        }
        status("Loading the MP3 encoder (lamejs)…");
        return loadLame().then(function (ok) {
          if (!ok) {
            var blob = new Blob([encodeWAV(buffer, mono)], { type: "audio/wav" });
            showResult(blob, baseName() + ".wav",
              "The MP3 encoder library could not be loaded (network/CDN), so here is a WAV instead — same audio, bigger file.");
            status("MP3 encoder unavailable — WAV provided instead.", "warn"); return;
          }
          status("Encoding MP3…");
          return encodeMP3(buffer, +$("bitrateSel").value, mono).then(function (blob) {
            showResult(blob, baseName() + ".mp3", "MP3 at " + $("bitrateSel").value + " kbps, encoded locally with lamejs.");
            status("Done.", "ok");
          });
        });
      });
    }));
  }
});
})(typeof window !== "undefined" ? window : this);
