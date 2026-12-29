function renderPendingChatImages() {
  if(visionCache && (visionCache.images.length!==pendingChatImages.length || visionCache.images.some((x,i)=>x!==pendingChatImages[i])))visionCache=null;
  const strip = document.getElementById("image-preview-strip");
  const reviewOptIn=document.getElementById('vision-review-opt-in');
  if(reviewOptIn){reviewOptIn.style.display=pendingChatImages.length?'flex':'none';reviewOptIn.querySelector('input').checked=visionReviewRequested;}
  if (!strip) return;
  strip.replaceChildren();
  pendingChatImages.forEach((image, index) => {
    const card = document.createElement("div");
    card.className = "image-preview-card";
    const preview = document.createElement("img");
    preview.src = image.dataUrl;
    preview.alt = image.name;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.title = `移除 ${image.name}`;
    remove.setAttribute("aria-label", remove.title);
    remove.textContent = "×";
    remove.addEventListener("click", () => { pendingChatImages.splice(index, 1); renderPendingChatImages(); });
    card.append(preview, remove);
    strip.appendChild(card);
  });
  const button = document.getElementById("chat-image-btn");
  if (button) button.disabled = visionBusy || pendingChatImages.length >= MAX_CHAT_IMAGES;
  const previewButton=document.getElementById('vision-preview-btn');
  if(previewButton){previewButton.style.display=pendingChatImages.length&&visionReviewRequested?'inline-block':'none';previewButton.disabled=loadingImages>0||isBusy||visionBusy}
}
const visionReviewOptIn=document.getElementById('vision-review-before-send');
try{visionReviewRequested=localStorage.getItem('p2f.vision.review-before-send')==='true'}catch{}
visionReviewOptIn.addEventListener('change',()=>{visionReviewRequested=visionReviewOptIn.checked;try{localStorage.setItem('p2f.vision.review-before-send',String(visionReviewRequested))}catch{}renderPendingChatImages()});

async function loadChatImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("无法读取图片"));
    image.src = dataUrl;
  });
}

async function compressChatImage(file, dataUrl) {
  const source = await loadChatImage(dataUrl);
  const scale = Math.min(1, 1800 / Math.max(source.naturalWidth, source.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(source.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(source.naturalHeight * scale));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  const compressed = canvas.toDataURL("image/jpeg", 0.82);
  if (compressed.length > 4_000_000) throw new Error("图片压缩后仍过大，请先缩小后重试");
  return { name: file.name || "pasted-image.jpg", mediaType: "image/jpeg", dataUrl: compressed };
}

async function makeChatImagePreview(dataUrl) {
  const source = await loadChatImage(dataUrl);
  const scale = Math.min(1, 160 / Math.max(source.naturalWidth, source.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(source.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(source.naturalHeight * scale));
  canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.68);
}

let loadingImages = 0;
async function addChatImageFiles(fileList) {
  if(visionBusy||isBusy)return;
  const owner = activeConvId;
  const queue = pendingChatImages;
  loadingImages++;
  document.getElementById('send-btn').disabled = true;
  try {
  for (const file of Array.from(fileList || [])) {
    if (!file || !file.type.startsWith("image/")) continue;
    if (!ALLOWED_CHAT_IMAGE_TYPES.has(file.type)) {
      appendMessage("error", `图片“${file.name}”格式不支持，请使用 PNG、JPEG 或 WebP。`, null, null, null, null, null, false);
      continue;
    }
    if (file.size > MAX_CHAT_IMAGE_BYTES) {
      appendMessage("error", `图片“${file.name}”超过 5 MB，请先缩小后重试。`, null, null, null, null, null, false);
      continue;
    }
    if (pendingChatImages.length >= MAX_CHAT_IMAGES) {
      appendMessage("error", `每条消息最多附加 ${MAX_CHAT_IMAGES} 张图片。`, null, null, null, null, null, false);
      break;
    }
    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(reader.error || new Error("读取文件失败"));
        reader.readAsDataURL(file);
      });
      const compressed = await compressChatImage(file, dataUrl);
      const previewUrl = await makeChatImagePreview(compressed.dataUrl);
      if (owner !== activeConvId || queue !== pendingChatImages) break;
      if (queue.length < MAX_CHAT_IMAGES) queue.push({ ...compressed, previewUrl });
    } catch (error) {
      appendMessage("error", `处理图片“${file.name}”失败：${error.message}`, null, null, null, null, null, false);
    }
  }
  } finally {
    document.getElementById('send-btn').disabled = --loadingImages > 0;
    renderPendingChatImages();
  }
}

const chatImageInput = document.getElementById("chat-image-input");
chatImageInput.addEventListener("change", async () => { await addChatImageFiles(chatImageInput.files); chatImageInput.value = ""; });
const chatPane = document.getElementById("pane-chat");
const chatComposer = document.getElementById("chat-composer");

function transferredImages(data) {
  const files = Array.from(data?.files || []);
  if (!files.length) {
    for (const item of data?.items || []) {
      if (item.kind === "file") files.push(item.getAsFile());
    }
  }
  return files.filter(file => file?.type.startsWith("image/"));
}

chatPane.addEventListener("paste", event => {
  if (event.target !== elInput && event.target.closest("input,textarea,[contenteditable]")) return;
  const files = transferredImages(event.clipboardData);
  if (files.length) {
    event.preventDefault();
    addChatImageFiles(files);
  }
});
chatPane.addEventListener("dragover", event => {
  if (!Array.from(event.dataTransfer?.types || []).includes("Files")) return;
  event.preventDefault();
  chatComposer.classList.add("drag-over");
});
chatPane.addEventListener("dragleave", event => {
  if (!chatPane.contains(event.relatedTarget)) chatComposer.classList.remove("drag-over");
});
chatPane.addEventListener("drop", event => {
  chatComposer.classList.remove("drag-over");
  if (!event.dataTransfer?.files.length) return;
  event.preventDefault();
  const files = transferredImages(event.dataTransfer);
  if (files.length) addChatImageFiles(files);
});

function resolveVisionReview(value) {
  const modal=document.getElementById('vision-review');modal.classList.remove('open');
  document.removeEventListener('keydown',visionReviewEsc,true);
  document.getElementById('vision-image-stage').replaceChildren();visionImageSet=[];visionImageIndex=0;
  document.getElementById('vision-text').value='';
  const resolve=visionReviewResolve;visionReviewResolve=null;if(resolve)resolve(value);
}
function visionReviewEsc(event){if(event.key==='Escape'&&visionReviewResolve){event.preventDefault();event.stopImmediatePropagation();resolveVisionReview(null)}}
let visionReviewData=null,visionReviewDocument=null;
function visionRenderAffixes(){
  const t=UI_I18N[ACTIVE_LANG]||UI_I18N.cn;
  const host=document.getElementById('vision-affixes');host.replaceChildren();
  const rows=visionReviewData?.affixes||[];
  if(visionReviewData?.image_type && visionReviewData.image_type!=='equipment'){host.hidden=true;return;}
  host.hidden=false;
  if(!rows.length){const empty=document.createElement('p');empty.className='vision-empty';empty.textContent=t.visionAffixEmpty||'没有逐条装备词缀记录。下方可编辑完整识别文字。';host.append(empty);return;}
  const header=document.createElement('div');header.className='vision-affix-row head';
  for(const label of (t.visionAffixHead||['词缀原文','分区','右侧原标签','颜色'])){const el=document.createElement('span');el.textContent=label;header.append(el)}host.append(header);
  rows.forEach((row,index)=>{
    const card=document.createElement('div');card.className='vision-affix-row data';card.dataset.index=String(index);
    const add=(field,value,placeholder,cls)=>{const input=document.createElement('input');input.type='text';input.value=typeof value==='string'?value:'';input.dataset.field=field;input.placeholder=placeholder;input.setAttribute('aria-label',field);input.className=cls||'';input.addEventListener('input',()=>{const idx=Number(card.dataset.index),item=visionReviewData?.affixes?.[idx];if(!item)return;item[field]=input.value;if(field==='right_label'){const match=input.value.match(/^T(\d+)$/i);item.tier=match?input.value:null}visionSyncStructured()});card.append(input)};
    add('text',row.text,'词缀文字','vision-affix-text');
    add('section_label',row.section_label||row.section||'unknown','固定 / 前缀 / 后缀 / unknown','vision-affix-section');
     add('right_label',row.right_label,'unknown','vision-affix-label');
     add('observed_color',row.observed_color,'unknown','vision-affix-color');
     if(row.local_candidates?.length){const c=document.createElement('small');c.className='vision-affix-candidates';c.textContent=(t.visionLocalCandLabel||'本地词缀候选：')+row.local_candidates.slice(0,3).map(x=>x.text||x.name||'').filter(Boolean).join(' · ');card.append(c)}
     host.append(card);
  });
}
function visionSyncStructured(){
  if(!visionReviewData)return;
  visionReviewData.affixes=Array.from(document.querySelectorAll('#vision-affixes .vision-affix-row.data'),card=>{
    const index=Number(card.dataset.index),row={...(visionReviewData.affixes[index]||{})};
    card.querySelectorAll('[data-field]').forEach(input=>{row[input.dataset.field]=input.value});
    const match=(row.right_label||'').match(/^T(\d+)$/i);row.tier=match?row.right_label:null;row.section_label=row.section_label||'unknown';return row;
  });
  if(visionReviewDocument?.images?.[visionImageIndex])visionReviewDocument.images[visionImageIndex]=visionReviewData;
}
function visionImageReadable(image,index){
  const type=image.image_type||'unknown',name=type==='equipment'?'装备':type==='skills'?'技能面板':type==='character_stats'?'属性面板':type==='passive_tree'?'天赋树':type;
  const text=image.text||'';
  const lines=['图片 '+(index+1)+'（'+name+'）'];
  if(text)lines.push(text);
  if(type==='equipment'&&image.affixes?.length){lines.push('装备词缀：');for(const row of image.affixes)lines.push('- '+[row.text,row.section_label,row.right_label,row.raw_marker,row.observed_color].filter(Boolean).join(' | '))}
  return lines.join('\n');
}
function visionCommitCurrentText(){
  const image=visionReviewDocument?.images?.[visionImageIndex];
  if(image && image.image_type!=='equipment')image.text=document.getElementById('vision-text').value;
}
function visionSelectReviewImage(index){
  if(!visionReviewDocument?.images?.length)return;
  visionCommitCurrentText();
  visionShowReviewImage(index);
}
function visionShowReviewImage(index){
  visionImageIndex=(index+visionReviewDocument.images.length)%visionReviewDocument.images.length;
  showVisionImage(visionImageIndex);
  visionReviewData=visionReviewDocument.images[visionImageIndex];
  document.getElementById('vision-human-wrap').hidden=visionReviewData.image_type!=='equipment';
  document.getElementById('vision-text').value=visionReviewData.text||'';
  document.getElementById('vision-text').hidden=visionReviewData.image_type==='equipment';
  document.getElementById('vision-text').style.display=visionReviewData.image_type==='equipment'?'none':'';
  visionRenderAffixes();
}
function visionReviewRows(analysis,images,structured){
  const rows=Array.isArray(structured?.images)?structured.images:[];
  const indexed=new Map(rows.filter(row=>Number.isInteger(row?.index)).map(row=>[row.index,row]));
  const hasIndexedRows=indexed.size>0;
  return images.map((_,index)=>{
    const row=hasIndexedRows?indexed.get(index):rows[index];
    const fallback=rows.length===0&&index===0;
    return {...(row||{}),index,image_type:row?.image_type||(fallback?structured?.image_type:null)||'unknown',
      text:row?.text??(fallback?analysis:''),affixes:structuredClone(row?.affixes??(fallback?structured?.affixes:[])??[])};
  });
}
function askVisionReview(analysis,images,structured){
  const t=UI_I18N[ACTIVE_LANG]||UI_I18N.cn,modal=document.getElementById('vision-review'),editor=document.getElementById('vision-text');
  if(visionReviewResolve)resolveVisionReview(null);
  document.getElementById('vision-title').textContent=t.visionReviewTitle;
  document.getElementById('vision-hint').textContent=t.visionReviewHint||'';
  editor.placeholder=t.visionReviewHint||'';
  document.getElementById('vision-confirm').textContent=t.visionConfirmBtn||'确认并继续';
  document.getElementById('vision-cancel').textContent=t.visionBackBtn||'返回修改';
  document.getElementById('vision-restore').textContent=t.visionRestoreBtn||'恢复';
  document.getElementById('vision-reidentify').textContent=t.visionReidentifyBtn||'重新识别';
  visionReviewDocument={...structured,images:visionReviewRows(analysis,images,structured)};
  visionImageSet=images.slice();visionShowReviewImage(0);
  modal.classList.add('open');
  document.addEventListener('keydown',visionReviewEsc,true);
  (editor.hidden?document.querySelector('#vision-affixes input')||document.getElementById('vision-confirm'):editor).focus();
  return new Promise(resolve=>{visionReviewResolve=resolve});
}
document.getElementById('vision-confirm').addEventListener('click',()=>{visionCommitCurrentText();const images=visionReviewDocument.images;const doc={...visionReviewDocument,images,text:images.map((row,i)=>visionImageReadable(row,i)).join('\n\n'),affixes:images.filter(x=>x.image_type==='equipment').flatMap(x=>x.affixes||[])};resolveVisionReview({text:doc.text,structured:JSON.stringify(doc),images:visionImageSet.length})});
document.getElementById('vision-restore').addEventListener('click',()=>{if(!visionCache)return;visionReviewDocument.images[visionImageIndex]=visionReviewRows(visionCache.originalAnalysis,visionImageSet,visionCache.originalStructured)[visionImageIndex];visionShowReviewImage(visionImageIndex);});
document.getElementById('vision-reidentify').addEventListener('click',()=>resolveVisionReview({reidentify:true}));
let visionImageSet=[],visionImageIndex=0;
function showVisionImage(index){
  if(!visionImageSet.length)return;
  visionImageIndex=(index+visionImageSet.length)%visionImageSet.length;
  const stage=document.getElementById('vision-image-stage'),img=document.createElement('img'),item=visionImageSet[visionImageIndex];
  img.src=item.dataUrl;img.alt=item.name||'';stage.replaceChildren(img);
  document.getElementById('vision-image-count').textContent=(visionImageIndex+1)+' / '+visionImageSet.length;
  document.getElementById('vision-image-prev').disabled=visionImageSet.length<2;
  document.getElementById('vision-image-next').disabled=visionImageSet.length<2;
}
document.getElementById('vision-image-prev').addEventListener('click',()=>visionSelectReviewImage(visionImageIndex-1));
document.getElementById('vision-image-next').addEventListener('click',()=>visionSelectReviewImage(visionImageIndex+1));
document.getElementById('vision-review').addEventListener('keydown',event=>{if(event.target.matches('textarea,input,select'))return;if(event.key==='ArrowLeft'){event.preventDefault();visionSelectReviewImage(visionImageIndex-1)}else if(event.key==='ArrowRight'){event.preventDefault();visionSelectReviewImage(visionImageIndex+1)}});
document.getElementById('vision-cancel').addEventListener('click',()=>resolveVisionReview(null));
document.getElementById('vision-review').addEventListener('click',e=>{if(e.target.id==='vision-review')resolveVisionReview(null)});
async function previewVisionImages(force=false,manualReview=false){
  if(isBusy||visionBusy||loadingImages||!pendingChatImages.length)return false;
  const queue=pendingChatImages,images=queue.slice(),owner=activeConvId;
  const t=UI_I18N[ACTIVE_LANG]||UI_I18N.cn;
  const token=[visionKey(),visionProtocol.value,elVisionModel.value.trim()||elModel.value.trim(),elVisionBaseUrl.value.trim(),Boolean(elVisionApiKey.value.trim()),ACTIVE_LANG].join('|');
  const same=()=>owner===activeConvId && queue===pendingChatImages && images.length===queue.length && images.every((x,i)=>x===queue[i]);
  const previewButton=document.getElementById('vision-preview-btn');
  const send=document.getElementById('send-btn');
  visionBusy=true;send.disabled=true;previewButton.disabled=true;previewButton.textContent=t.visionBusy;
  try{
    if(force || !visionCache || visionCache.token!==token || visionCache.images.length!==images.length || images.some((x,i)=>x!==visionCache.images[i])){
      const isOAuth=ACTIVE_PROVIDER==='chatgpt_oauth';
      const response=await fetch('/api/vision/parse',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
        lang:ACTIVE_LANG,model:elModel.value.trim(),vision_model:elVisionModel.value.trim(),vision_protocol:visionProtocol.value,base_url:elUrl.value.trim(),
        vision_base_url:elVisionBaseUrl.value.trim(),vision_api_key:elVisionApiKey.value.trim(),
        api_key:isOAuth?SIWC_SENTINEL:elKey.value.trim(),auth_mode:isOAuth?'chatgpt_oauth':'api_key',
        messages:[{role:'user',content:images.map(image=>({type:'image_url',image_url:{url:image.dataUrl}}))}]
      })});
      const result=await response.json();
      if(!response.ok||!result.analysis)throw Error(result.error||response.statusText);
      if(!same())return false;
       visionCache={token,images,analysis:result.analysis,structured:result.structured,originalAnalysis:result.analysis,originalStructured:result.structured};
    }
    if(!manualReview&&!visionReviewRequested){visionCache.confirmed=true;return {confirmed:true,analysis:visionCache.analysis,structured:visionCache.structured};}
    const review=await askVisionReview(visionCache.analysis,images,visionCache.structured);
    if(review?.reidentify){visionCache=null;setTimeout(()=>previewVisionImages(true,true),0);return false}
    if(!review||!same())return false;
    if(review.images){visionCache.analysis=review.text;visionCache.structured=JSON.parse(review.structured);visionCache.confirmed=true}
    else {pendingChatImages=[];visionCache=null;return {confirmed:true,analysis:'',structured:{}}}
    return {confirmed:true,analysis:review.text,structured:JSON.parse(review.structured)};
  }catch(error){
    if(same())appendMessage('error',t.visionError+': '+error.message,null,null,null,null,null,false);
    return false;
  }finally{
    visionBusy=false;send.disabled=loadingImages>0;previewButton.textContent=(UI_I18N[ACTIVE_LANG]||UI_I18N.cn).visionPreviewBtn;
    renderPendingChatImages();
  }
}
