/* Offline affix translation from the paired, local build catalog. */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BuildMods = api;
  if (root.window && root.window !== root) root.window.BuildMods = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // One bounded scan per template.  Translation is table lookup, not a scan of
  // catalog rows or a collection of backtracking regular expressions.
  // Parentheses belong to a roll range, not to the surrounding phrase.  PoB
  // emits "+87" where the catalog spells the same affix "+(5—8)".
  var VALUE = /\(?\d+(?:\.\d+)?(?:\s*[—–－-]\s*\d+(?:\.\d+)?)?\)?/g;
  var DASHES = /[\u2010-\u2015\u2212]/g;

  function normalize(text) {
    return text.normalize('NFKC').replace(DASHES, '-').replace(/\s+/g, '')
      .replace(/\u3000/g, '').toLowerCase();
  }

  function skeleton(text) {
    return normalize(text).replace(VALUE, '\u0000');
  }

  function numericSpans(text) {
    var spans = [];
    var match;
    VALUE.lastIndex = 0;
    while ((match = VALUE.exec(text)) !== null) {
      spans.push({ start: match.index, end: VALUE.lastIndex, value: match[0] });
    }
    return spans;
  }

  function create(catalog) {
    var buckets = Object.create(null);
    var mods = catalog && Array.isArray(catalog.mods) ? catalog.mods : [];

    for (var i = 0; i < mods.length; i++) {
      var mod = mods[i];
      if (!mod || typeof mod.en !== 'string' || typeof mod.text !== 'string') continue;
      var en = mod.en.trim();
      var zh = mod.text.trim();
      if (!en || !zh) continue;
      var enSpans = numericSpans(en);
      var zhSpans = numericSpans(zh);
      // A missing number on either side cannot be aligned without inventing
      // information (some source pairs omit a leading gem level in English).
      if (enSpans.length !== zhSpans.length) continue;
      var key = skeleton(en);
      if (!key) continue;
      var bucket = buckets[key] || (buckets[key] = []);
      var duplicate = false;
      for (var j = 0; j < bucket.length; j++) {
          if (bucket[j].pattern === skeleton(zh)) { duplicate = true; break; }
      }
      if (!duplicate) bucket.push({ zh: zh, spans: zhSpans, pattern: skeleton(zh) });
    }

    // Collapse only templates whose Chinese source is genuinely identical.
    // Different Chinese readings of one skeleton are intentionally unknown.
    var index = Object.create(null);
    Object.keys(buckets).forEach(function (key) {
      var bucket = buckets[key];
      if (bucket.length === 1) index[key] = bucket[0];
    });

    function translate(line) {
      if (typeof line !== 'string') return '';
      var text = line.trim();
      if (!text || /[<>]/.test(text)) return '';
      var template = index[skeleton(text)];
      if (!template) return '';
      var values = numericSpans(text);
      if (values.length !== template.spans.length) return '';
      var result = '';
      var cursor = 0;
      for (var i = 0; i < template.spans.length; i++) {
        var span = template.spans[i];
        result += template.zh.slice(cursor, span.start) + values[i].value;
        cursor = span.end;
      }
      return result + template.zh.slice(cursor);
    }

    return { translate: translate };
  }

  return { create: create };
});
