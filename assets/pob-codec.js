// PoB2 export = UTF-8 XML, zlib (not gzip), URL-safe Base64.
(() => {
  'use strict';
  const LIMIT = 8*1024*1024;
  const encoder = new TextEncoder();
  function parse(text) {
    if (text.length>LIMIT || encoder.encode(text).length>LIMIT) throw Error('XML 超过 8 MiB。');
    if (/<!\s*(DOCTYPE|ENTITY)\b|<\?xml-stylesheet/i.test(text)) throw Error('不支持外部文档声明、实体或样式表。');
    const doc=new DOMParser().parseFromString(text,'application/xml');
    if(doc.querySelector('parsererror')) throw Error('XML 格式错误：'+doc.querySelector('parsererror').textContent.slice(0,180));
    if(doc.documentElement.tagName!=='PathOfBuilding2'||!doc.documentElement.querySelector(':scope > Build')) throw Error('这不是 PoB2 构筑。若是 .build 文件，请使用忍者构筑入口。');
    if(doc.getElementsByTagName('*').length>80000) throw Error('文档节点过多。');
    return doc;
  }
  function serialize(doc){
    const s=new XMLSerializer().serializeToString(doc).replace(/^\s*<\?xml\s[^?]*\?>\s*/i,'');
    return '<?xml version="1.0" encoding="UTF-8"?>\n'+s+'\n';
  }
  async function transform(bytes,decode) {
    if(!window.DecompressionStream||!window.CompressionStream)throw Error('请使用新版 Chrome 或 Edge 打开。');
    const stream=decode?new DecompressionStream('deflate'):new CompressionStream('deflate');
    const reader=new Blob([bytes]).stream().pipeThrough(stream).getReader();
    let size=0;const parts=[];
    for(;;){
      const {value,done}=await reader.read();if(done)break;
      size+=value.length;if(size>LIMIT){await reader.cancel();throw Error('构筑超过 8 MiB 安全限制。')}
      parts.push(value);
    }
    return new Uint8Array(await new Blob(parts).arrayBuffer());
  }
  async function decode(source){
    if(source.length>LIMIT*1.5)throw Error('输入过大。');
    if(source.trimStart().startsWith('<')){parse(source);return {xml:source,code:''}}
    const code=source.replace(/\s/g,'');
    if(!/^[A-Za-z0-9+/_-]+={0,2}$/.test(code)||code.length%4===1)throw Error('请粘贴完整的 PoB2 代码，不是角色网址或 .build JSON。');
    let xml;
    try{
      const compressed=Uint8Array.from(atob(code.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
      xml=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await transform(compressed,true));
    }catch(e){throw Error('无法解压 PoB2 代码，请检查是否复制完整，解压后不能超过 8 MiB。')}
    parse(xml);return {xml,code};
  }
  async function encode(xml){
    parse(xml);const bytes=await transform(encoder.encode(xml),false);
    let binary='';for(let i=0;i<bytes.length;i+=16384)binary+=String.fromCharCode(...bytes.subarray(i,i+16384));
    const code=btoa(binary).replace(/\+/g,'-').replace(/\//g,'_');
    if((await decode(code)).xml!==xml)throw Error('压缩后复核失败，未导出。');
    return code;
  }
  // The editor can mark panel-free edits explicitly; otherwise untouched XML is returned verbatim.
  function invalidate(source,modified=false){
    const doc=parse(source),build=doc.documentElement.querySelector(':scope > Build');
    const stale=Array.from(build.children||[]).filter(node=>['PlayerStat','MinionStat','Buffs'].includes(node.tagName));
    if(!stale.length&&(!modified||build.getAttribute('p2fStale')==='true'))return source;
    for(const node of stale)build.removeChild(node);
    build.setAttribute('p2fStale','true');
    return serialize(doc);
  }
  window.PobCodec=Object.freeze({decode,encode,parse,serialize,invalidate});
})();
