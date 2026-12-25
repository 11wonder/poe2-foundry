// Browser-only .build document engine. No ID normalization, sorting or implicit schema migration.
(() => {
  'use strict';
  const dict = v => v !== null && typeof v === 'object' && !Array.isArray(v) && !JSON.isRawJSON?.(v);
  const dump = v => JSON.stringify(v, null, 2);
  function parse(text) {
    text = text.replace(/^\uFEFF/, '');
    // JSON.parse alone silently discards earlier duplicate keys. Check while
    // scanning, then retain numeric literals (including oversized integers).
    const stack = [];
    for (const m of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:|"(?:[^"\\]|\\.)*"|[{}\[\]]/g)) {
      const token = m[0];
      if (token === '{' || token === '[') stack.push(new Set());
      else if (token === '}' || token === ']') stack.pop();
      else if (token.endsWith(':') && stack.length) {
        const key = JSON.parse(token.slice(0, -1)), set = stack[stack.length - 1];
        if (set.has(key)) throw Error(`发现重复字段 ${key}，请先在源文件中消除歧义。`);
        set.add(key);
      }
      if (stack.length > 160) throw Error('嵌套超过 160 层，已停止解析。');
    }
    const data = JSON.parse(text, (key, value, context) => {
      if (typeof value !== 'number') return value;
      if (context?.source && JSON.rawJSON && JSON.stringify(value) !== context.source) return JSON.rawJSON(context.source);
      if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) throw Error('请用新版 Chrome 或 Edge 打开高精度数字存档。');
      return value;
    });
    validate(data);
    return data;
  }
  function validate(data) {
    if (!dict(data) || (!Object.hasOwn(data,'passives') && !Object.hasOwn(data,'skills'))) throw Error('不是 poe.ninja 构筑：缺少 passives 或 skills。');
    for (const key of ['name','author','ascendancy']) if (Object.hasOwn(data,key) && typeof data[key] !== 'string') throw Error(`${key} 应是文字。`);
    function rows(arr, path, allowSupports) {
      if (!Array.isArray(arr)) throw Error(`${path} 应是数组。`);
      arr.forEach((item,i) => {
        if (!dict(item) || typeof item.id !== 'string' || !item.id.trim()) throw Error(`${path}[${i}].id 应为非空字符串。`);
        if (allowSupports && Object.hasOwn(item,'support_skills')) rows(item.support_skills, `${path}[${i}].support_skills`,false);
      });
    }
    if (Object.hasOwn(data,'passives')) rows(data.passives,'passives',false);
    if (Object.hasOwn(data,'skills')) rows(data.skills,'skills',true);
  }
  function read(bytes) {
    if (bytes.length > 10*1024*1024) throw Error('请选择不超过 10 MB 的构筑文件。');
    const text = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    const model = parse(text);
    return {text, model, baseline: dump(model)};
  }
  function encode(doc, model) {
    validate(model);
    const body = dump(model);
    if (body === doc.baseline) return doc.text;
    const eol = doc.text.includes('\r\n') ? '\r\n' : '\n';
    const output = (doc.text.startsWith('\uFEFF') ? '\uFEFF' : '') + body.replace(/\n/g,eol) + (doc.text.endsWith('\n') ? eol : '');
    if (dump(parse(output)) !== body) throw Error('导出复核失败，未写入文件。');
    if (new TextEncoder().encode(output).length > 10*1024*1024) throw Error('导出超出 10 MB 限制。');
    return output;
  }
  window.NinjaCodec = Object.freeze({parse,read,dump,validate,encode});
})();
