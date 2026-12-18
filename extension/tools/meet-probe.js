/*
 * Minuvo meeting probe (READ-ONLY). Paste into the DevTools console of a real meeting tab (Google Meet, Teams web,
 * Zoom web client) while a few people take turns talking. For ~20 seconds it records, every 200 ms, which candidate
 * elements look like "speaking" under each detection strategy, plus the structure of the participant tiles. Then it
 * prints ONE JSON line (also copied to the clipboard when DevTools allows `copy()`): send that JSON back to the team.
 *
 * What it does NOT do: send anything anywhere (no fetch, no XHR, no beacon, no sockets, no postMessage), click,
 * type, scroll, focus, or change the page in any way (no DOM writes, no attributes, no styles, no storage, no globals).
 * It only reads, and observes class changes with a passive MutationObserver. Everything stays in this console.
 *
 * Privacy: display names are replaced by <NAME> everywhere (in attribute values, aria-labels and text). Participant
 * ids are printed as shapes only (spaces/<ID>/devices/<N>), tiles get tags P1, P2, ... and only the FIRST LETTER of a
 * name is kept so you can say "P2 was Bora". Class tokens of animated elements are printed as they are: they are
 * obfuscated build tokens, not personal data. Read the JSON before you send it.
 *
 * How to use: 1) join the call, 2) paste this, 3) for 20 s: person A talks ~5 s, then silence ~3 s, then person B
 * talks ~5 s, then you talk ~4 s; keep the Meet tab visible, do not click. 4) copy the JSON that is printed.
 */
(function () {
  'use strict';

  var DURATION_MS = 20000;
  var SAMPLE_MS = 200;
  var PROBE_VERSION = 1;

  /* ---- platform table: how each platform marks tiles. Extend when a new platform is added. ---- */
  var PLATFORMS = {
    meet: {
      hosts: /(^|\.)meet\.google\.com$/,
      tile: '[data-participant-id],[data-requested-participant-id]',
      idAttrs: ['data-participant-id', 'data-requested-participant-id', 'data-tile-media-id', 'data-initial-participant-id'],
      name: ['span.notranslate', '[data-self-name]', '[data-participant-name]', '.zWGUib'],
      meter: '[jsname="QgSmzd"]',
      self: '[jsname="nsKqzb"],[jsname="Ac69Jc"],[data-self-name]',
      listRow: '[role="listitem"]',
      extraNames: function () { return []; },
      flags: []
    },
    teams: {
      hosts: /(^|\.)teams\.(microsoft\.com|live\.com|cloud\.microsoft)$/,
      tile: '[data-tid^="video-item-container-"],[data-tid="voice-level-stream-outline"]',
      idAttrs: [],
      name: ['[data-tid="participant-info-nametag"]', '[data-stream-type][data-tid]'],
      meter: '[data-tid="voice-level-stream-outline"]',
      self: '[data-tid="myself-video"],[data-tid="me-control-displayname"]',
      listRow: '[data-tid="roster-participant"]',
      // The tile's data-tid carries the name after the prefix; stream wrappers carry it whole.
      extraNames: function (el) {
        var out = [];
        var tid = el.getAttribute('data-tid') || '';
        if (tid.indexOf('video-item-container-') === 0) out.push(tid.slice('video-item-container-'.length));
        all(el, '[data-stream-type][data-tid]').forEach(function (d) { out.push(d.getAttribute('data-tid') || ''); });
        return out;
      },
      // The speaking ring is drawn by ::before of the outline; its computed opacity is the signal.
      flags: [{ id: 'ringOpacity', selector: '[data-tid="voice-level-stream-outline"]', pseudo: '::before' }]
    },
    zoom: {
      hosts: /(^|\.)zoom\.us$/,
      // Frames (thumbnail, gallery), the large tile that repeats the dominant speaker, and the participants-pane rows.
      tile: '.speaker-bar-container__video-frame,.gallery-video-container__video-frame,.speaker-active-container__video-frame,.participants-li',
      idAttrs: [],
      name: ['.video-avatar__avatar-footer span', '.video-avatar__avatar-footer', '.video-avatar__avatar-name', '.participants-item__display-name'],
      meter: '[class*="video-frame"]',
      self: '.participants-li[aria-label*="me)"]',
      listRow: '.participants-li',
      extraNames: function () { return []; },
      // 'present' flags: 1 when the element exists inside (or is) the tile.
      flags: [
        { id: 'activeFrame', selector: '[class*="video-frame--active"]', kind: 'present' },
        { id: 'rowSpeakingIcon', selector: '.participants-icon__voip-speaking-icon', kind: 'present' },
        { id: 'nodeId', selector: 'video-player[node-id]', kind: 'present' }
      ]
    }
  };

  var host = location.hostname;
  var platformId = null;
  Object.keys(PLATFORMS).forEach(function (k) {
    if (PLATFORMS[k].hosts.test(host)) platformId = k;
  });
  var P = platformId ? PLATFORMS[platformId] : null;
  var detected = platformId || 'unknown';
  if (!P) {
    // Platform without a table yet: report only that, so the team knows what to add.
    var unsupported = JSON.stringify({ probe: 'minuvo', version: PROBE_VERSION, platform: detected, note: 'no selector table for this platform yet' });
    console.log('MINUVO_PROBE_JSON ' + unsupported);
    return;
  }

  var SPEAK_POS = /\b(is speaking|konuşuyor)\b/i;
  var SPEAK_NEG = /\b(not speaking|isn't speaking|konuşmuyor)\b/i;

  /* ---- helpers (read-only) ---- */
  function all(root, sel) {
    try { return Array.prototype.slice.call(root.querySelectorAll(sel)); } catch (e) { return []; }
  }
  function textOf(el) { return (el.textContent || '').replace(/\s+/g, ' ').trim(); }
  function isIconSpan(span) {
    return !!span.querySelector('i') || !!span.closest('i') || /material-(icons|symbols)|google-symbols|google-material-icons/i.test(span.getAttribute('class') || '');
  }
  function pidOf(el) {
    for (var i = 0; i < P.idAttrs.length; i++) {
      var v = el.getAttribute(P.idAttrs[i]);
      if (v) return v;
    }
    return null;
  }
  function idShape(v) {
    return String(v).split('/').map(function (seg) {
      if (/^\d+$/.test(seg)) return '<N>';
      if (/^(spaces|devices|presentation|screen|share|users|participants)$/i.test(seg)) return seg;
      return '<ID:' + seg.length + '>';
    }).join('/');
  }
  function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  var tiles = all(document, P.tile);
  // Nested matches (a tile inside a tile) describe the same person: keep the outermost.
  tiles = tiles.filter(function (el) { return !tiles.some(function (o) { return o !== el && o.contains(el); }); });
  var tileTag = new Map(); // element -> 'P1'
  var tagByPid = new Map();
  var nameSet = {};
  var tagInfo = {};

  function collectNames(el) {
    var out = [];
    P.name.forEach(function (sel) {
      all(el, sel).forEach(function (n) {
        if (n.tagName === 'SPAN' && isIconSpan(n)) return;
        var v = n.getAttribute && (n.getAttribute('data-self-name') || n.getAttribute('data-participant-name'));
        var t = v || textOf(n);
        if (t && t.length < 120) out.push(t);
      });
    });
    P.extraNames(el).forEach(function (t) { if (t && t.length < 120) out.push(t); });
    // The tile's own aria-label is a name only when nothing else names the tile (it usually is a phrase around the name).
    var aria = el.getAttribute('aria-label');
    if (!out.length && aria && aria.length < 120) out.push(aria);
    return out;
  }
  tiles.forEach(function (el) {
    collectNames(el).forEach(function (n) { nameSet[n] = true; });
  });
  // Also every name-looking leaf in People-list rows.
  all(document, P.listRow).forEach(function (el) {
    collectNames(el).forEach(function (n) { nameSet[n] = true; });
  });
  var nameTokens = [];
  Object.keys(nameSet).forEach(function (n) {
    nameTokens.push(n);
    n.split(/\s+/).forEach(function (w) { if (w.length >= 2) nameTokens.push(w); });
  });
  nameTokens.sort(function (a, b) { return b.length - a.length; });
  var nameRe = nameTokens.length ? new RegExp(nameTokens.map(escapeRe).join('|'), 'gi') : null;
  function redact(s) {
    if (s == null) return s;
    var out = String(s);
    if (nameRe) out = out.replace(nameRe, '<NAME>');
    return out.length > 120 ? out.slice(0, 120) + '…(' + out.length + ')' : out;
  }

  /* ---- tags ---- */
  var n = 0;
  tiles.forEach(function (el) {
    var first0 = collectNames(el)[0];
    var pid = pidOf(el) || (first0 ? 'name:' + first0.toLowerCase() : 'noid-' + (n + 1));
    var tag = tagByPid.get(pid);
    if (!tag) { tag = 'P' + (++n); tagByPid.set(pid, tag); tagInfo[tag] = { idShape: pidOf(el) ? idShape(pid) : 'none (platform has no participant id attribute)', elements: 0, initial: null }; }
    tileTag.set(el, tag);
    tagInfo[tag].elements++;
    if (first0 && !tagInfo[tag].initial) tagInfo[tag].initial = first0.charAt(0).toUpperCase();
  });

  function tileOf(target) {
    var el = target;
    while (el && el.nodeType === 1) {
      if (tileTag.has(el)) return el;
      el = el.parentElement;
    }
    return null;
  }

  /* ---- structure ---- */
  function describeTile(el) {
    var tag = tileTag.get(el);
    var attrs = {};
    var attrNames = [];
    Array.prototype.forEach.call(el.attributes, function (a) {
      attrNames.push(a.name);
      if (a.name === 'class') return;
      attrs[a.name] = P.idAttrs.indexOf(a.name) >= 0 ? idShape(a.value) : redact(a.value);
    });
    var classTokens = (el.getAttribute('class') || '').split(/\s+/).filter(Boolean);
    var ariaLabels = {};
    all(el, '[aria-label]').concat(el.hasAttribute('aria-label') ? [el] : []).forEach(function (a) {
      var k = redact(a.getAttribute('aria-label'));
      ariaLabels[k] = (ariaLabels[k] || 0) + 1;
    });
    var jsnames = {};
    var dataAttrNames = {};
    var roles = {};
    all(el, '*').forEach(function (d) {
      var j = d.getAttribute('jsname');
      if (j) jsnames[j] = (jsnames[j] || 0) + 1;
      var r = d.getAttribute('role');
      if (r) roles[r] = (roles[r] || 0) + 1;
      Array.prototype.forEach.call(d.attributes, function (a) {
        if (a.name.indexOf('data-') === 0) dataAttrNames[a.name] = (dataAttrNames[a.name] || 0) + 1;
      });
    });
    var ids = P.idAttrs.map(function (a) { return el.getAttribute(a); });
    var flagsPresent = {};
    P.flags.forEach(function (f) { flagsPresent[f.id] = all(el, f.selector).length + (el.matches(f.selector) ? 1 : 0); });
    return {
      tag: tag,
      elementTag: el.tagName.toLowerCase(),
      attrNames: attrNames,
      attrs: attrs,
      classTokenCount: classTokens.length,
      descendants: el.getElementsByTagName('*').length,
      isListRow: el.getAttribute('role') === 'listitem',
      mediaIdEqualsPid: ids[0] && ids[2] ? ids[0] === ids[2] : null,
      jsnames: jsnames,
      roles: roles,
      dataAttrNames: dataAttrNames,
      ariaLabels: ariaLabels,
      meterCount: all(el, P.meter).length,
      flagElements: flagsPresent,
      selfMarkers: all(el, P.self).length + (el.matches(P.self) ? 1 : 0),
      iconLigatures: all(el, 'i').map(function (i) { return textOf(i); }).filter(function (t) { return t && t.length < 30; }),
      youLabelText: /\(\s*(you|siz)\s*\)/i.test(textOf(el)),
      nameLeafCount: all(el, 'span.notranslate').filter(function (s) { return !isIconSpan(s); }).length
    };
  }
  var structure = tiles.slice(0, 60).map(describeTile);

  /* ---- sampling ---- */
  var startedAt = Date.now();
  var series = {}; // tag -> {strategy: [counts per sample]}
  var window_ = {}; // tag -> {tile, leaf, meter} mutation counts in the current sample window
  var animated = new Map(); // element -> {count, added:{}, removed:{}}
  var samples = 0;

  function slot(tag) {
    if (!window_[tag]) window_[tag] = { tile: 0, leaf: 0, meter: 0 };
    return window_[tag];
  }
  function pushSeries(tag, key, value) {
    if (!series[tag]) series[tag] = {};
    if (!series[tag][key]) series[tag][key] = [];
    var arr = series[tag][key];
    while (arr.length < samples) arr.push(0);
    arr.push(value);
  }
  function tokens(s) { return (s || '').split(/\s+/).filter(Boolean); }

  var observer = new MutationObserver(function (records) {
    try {
      records.forEach(function (r) {
        if (r.type !== 'attributes' || r.attributeName !== 'class') return;
        var tileEl = tileOf(r.target);
        if (!tileEl) return;
        var tag = tileTag.get(tileEl);
        var w = slot(tag);
        w.tile++;
        var t = r.target;
        if (t.childElementCount === 0 && textOf(t) === '') w.leaf++;
        if (t.closest && t.closest(P.meter)) w.meter++;
        var rec = animated.get(t);
        if (!rec) { rec = { count: 0, added: {}, removed: {}, tag: tag }; animated.set(t, rec); }
        rec.count++;
        var before = tokens(r.oldValue);
        var after = tokens(t.getAttribute('class'));
        after.forEach(function (x) { if (before.indexOf(x) < 0) rec.added[x] = (rec.added[x] || 0) + 1; });
        before.forEach(function (x) { if (after.indexOf(x) < 0) rec.removed[x] = (rec.removed[x] || 0) + 1; });
      });
    } catch (e) { /* never break the page */ }
  });
  observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true });

  function sample() {
    tileTag.forEach(function (tag, el) {
      var attrHit = 0;
      if (el.getAttribute('data-is-speaking') === 'true' || el.getAttribute('data-speaking') === 'true') attrHit = 1;
      all(el, '[data-is-speaking="true"],[data-speaking="true"]').forEach(function () { attrHit = 1; });
      all(el, '[data-audio-level]').forEach(function (a) { if (parseFloat(a.getAttribute('data-audio-level')) > 0) attrHit = 1; });
      var ariaHit = 0;
      all(el, '[aria-label]').concat([el]).forEach(function (a) {
        var l = a.getAttribute('aria-label') || '';
        if (SPEAK_POS.test(l) && !SPEAK_NEG.test(l)) ariaHit = 1;
      });
      P.flags.forEach(function (f) {
        if (f.kind === 'present') {
          if (all(el, f.selector).length || el.matches(f.selector)) pushSeries(tag, f.id, 1);
          return;
        }
        var best = 0;
        all(el, f.selector).concat(el.matches(f.selector) ? [el] : []).forEach(function (t) {
          try {
            var o = parseFloat((f.pseudo ? getComputedStyle(t, f.pseudo) : getComputedStyle(t)).opacity);
            if (o > best) best = o;
          } catch (e) { /* unreadable */ }
        });
        if (best > 0) pushSeries(tag, f.id, Math.round(best * 100) / 100);
      });
      var w = window_[tag] || { tile: 0, leaf: 0, meter: 0 };
      if (attrHit) pushSeries(tag, 'attr', 1);
      if (ariaHit) pushSeries(tag, 'aria', 1);
      if (w.meter) pushSeries(tag, 'meterMutations', w.meter);
      if (w.leaf) pushSeries(tag, 'leafMutations', w.leaf);
      if (w.tile) pushSeries(tag, 'tileMutations', w.tile);
    });
    window_ = {};
    samples++;
  }

  function describeElement(el, rec) {
    var depth = 0;
    var p = el;
    while (p && !tileTag.has(p)) { depth++; p = p.parentElement; }
    return {
      tile: rec.tag,
      tag: el.tagName.toLowerCase(),
      depthInTile: depth,
      jsname: el.getAttribute('jsname'),
      role: el.getAttribute('role'),
      attrNames: Array.prototype.map.call(el.attributes, function (a) { return a.name; }),
      children: el.childElementCount,
      hasText: textOf(el) !== '',
      classTokens: tokens(el.getAttribute('class')),
      mutations: rec.count,
      tokensAdded: rec.added,
      tokensRemoved: rec.removed
    };
  }

  function finish() {
    clearInterval(timer);
    observer.disconnect();
    var tags = Object.keys(tagInfo);
    var summary = {};
    tags.forEach(function (tag) {
      var s = series[tag] || {};
      summary[tag] = {};
      Object.keys(s).forEach(function (k) {
        var arr = s[k];
        summary[tag][k] = { samplesActive: arr.filter(function (v) { return v > 0; }).length, total: arr.reduce(function (a, b) { return a + b; }, 0) };
      });
    });
    var top = [];
    animated.forEach(function (rec, el) { top.push([el, rec]); });
    top.sort(function (a, b) { return b[1].count - a[1].count; });
    var result = {
      probe: 'minuvo',
      version: PROBE_VERSION,
      platform: detected,
      userAgent: navigator.userAgent.replace(/\s+/g, ' ').slice(0, 160),
      durationMs: Date.now() - startedAt,
      sampleMs: SAMPLE_MS,
      samples: samples,
      participantTags: tagInfo,
      selfLikeTags: structure.filter(function (s) { return s.selfMarkers > 0 || s.youLabelText; }).map(function (s) { return s.tag; }),
      structure: structure,
      summaryPerTag: summary,
      seriesPerTag: series,
      topAnimatedElements: top.slice(0, 12).map(function (e) { return describeElement(e[0], e[1]); }),
      peopleRows: all(document, P.listRow).filter(function (r) { return pidOf(r); }).length,
      note: 'Names are replaced by <NAME>; ids are shapes only; read before sending.'
    };
    var json = JSON.stringify(result);
    console.log('MINUVO_PROBE_JSON ' + json);
    try { if (typeof copy === 'function') copy(json); } catch (e) { /* DevTools helper not available */ }
    console.log('Minuvo probe finished: ' + tags.length + ' participant tags, ' + samples + ' samples. JSON printed above (copied if allowed).');
  }

  console.log('Minuvo probe started (' + detected + ', ' + tags_count() + ' tiles). Talk in turns for ' + DURATION_MS / 1000 + ' s. Read-only: nothing is sent.');
  function tags_count() { return Object.keys(tagInfo).length; }
  var timer = setInterval(function () {
    sample();
    if (Date.now() - startedAt >= DURATION_MS) finish();
  }, SAMPLE_MS);
})();
