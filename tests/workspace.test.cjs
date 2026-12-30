const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = path => fs.readFileSync(require('node:path').join(__dirname,'..',path),'utf8');

test('five pinned categories and six secondary categories, with no duplicates', () => {
  const html = read('web_ui.html');
  const tabs = id => Array.from(html.split('id="'+id+'"')[1].split('</div>')[0].matchAll(/id="tab-(\w+)"/g), m => m[1]);
  assert.deepEqual(tabs('atlas-nav-tabs'), ['uniques','tree','skills','asc','timeless']);
  assert.deepEqual(tabs('extra-sections'), ['mods','bases','craft','anoint','monsters','logic']);
});

test('chat image transfer accepts clipboard items and files without double insertion', () => {
  const src = read('frontend/chat/vision.js');
  const fn = vm.runInNewContext('(' + src.slice(src.indexOf('function transferredImages('), src.indexOf('chatPane.addEventListener("paste"')) + ')');
  const file = {type:'image/png'}, items = [{kind:'file',getAsFile:()=>file}];
  assert.equal(fn({items})[0],file);
  assert.equal(fn({files:[file],items}).length,1);
  assert.equal(fn({files:[{type:'text/plain'}]}).length,0);
});
