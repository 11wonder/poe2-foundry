const SIWC_SENTINEL = "__chatgpt_oauth__";
let CHATGPT_OAUTH_STATE = { logged_in: false, account: {}, pending: false, error: "" };
let OAUTH_POLL_TIMER = null;
let CUSTOM_PROVIDERS = [];
let ACTIVE_PROVIDER = MANUAL_PROVIDER_ID;
let PE_EDITING_ID = "";     // 自定义服务商编辑器正在编辑的 id，空=新增
let CURRENT_MODEL_LIST = [...BUILTIN_PRESETS.deepseek.models];

const CONV_STORAGE_KEY = "poe2_conversations_v1";
let conversations = [];    // [{id, title, messages: [{role, content, toolTrace, toolSkills, routeInfo, expertTrace, passivePath}]}]
let activeConvId = "";
let chatHistory = [];
let isBusy = false;
let currentAbortController = null;
let currentRequestId = "";
let pendingChatImages = [];
let pendingChatBuilds = [];
let pendingChatTrees = [];
const MAX_CHAT_IMAGES = 3;
const MAX_CHAT_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_CHAT_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
let visionReviewResolve = null, visionBusy = false, visionCache = null;
let visionReviewRequested = false;

const WELCOME_HTML = document.getElementById("welcome").outerHTML;
let UNIQUE_INDEX = [];     // [{name, slug, item_class}] sorted by name length desc
let UNIQUE_NAME_TO_SLUG = {};
let SKILL_INDEX = [];      // [{name, slug, category}] sorted by name length desc
let BASE_INDEX = [];       // [{name, slug, category}] sorted by name length desc
let PASSIVE_INDEX = [];    // [{id, name, cn, en, type, asc}] keystones / notables / ascendancies
const PASSIVE_STOPWORDS = new Set([
  "力量", "敏捷", "智慧", "属性", "护甲", "闪避", "生命", "魔力", "精魂", "护盾",
  "暴击", "攻击", "法术", "伤害", "抗性", "速度", "图腾", "战吼", "药剂", "穿刺",
  "余震", "流血", "中毒", "点燃", "冰冻", "感电", "诅咒", "印记", "陷阱", "地雷",
  "投射物", "近战", "召唤", "火焰", "冰霜", "闪电", "混沌", "物理", "元素", "格挡",
  "重踏", "雪崩", "腐朽", "掠夺", "剑圣", "破灭", "巨剑", "战舞", "觅食者",
]);
const SKILL_STOPWORDS = new Set([
  "闪电", "冻结", "感电", "击退", "献祭", "奉献", "完美", "招架", "触电",
  "瘫痪", "脆弱", "腐蚀", "衰弱", "分叉", "穿刺", "齐射", "过载", "忠诚",
  "冰川", "动量", "扩展", "康复", "机动", "残破", "绝望", "无常", "运势",
]);
let HOVER_KEYWORDS = {};   // alias -> {name, description}（仅关键词，技能详情走 openSkillDetail 按需拉取）
let CURRENT_DETAIL_ITEM = null;

const elUrl = document.getElementById("cfg-base-url");
const elModel = document.getElementById("cfg-model");
const elFastModel = document.getElementById("cfg-fast-model");
const elVisionModel = document.getElementById("cfg-vision-model");
const elVisionBaseUrl = document.getElementById("cfg-vision-base-url");
const elVisionApiKey = document.getElementById("cfg-vision-api-key");
const visionProtocol = document.getElementById('cfg-vision-protocol');
function visionKey(){return 'p2f.vision.'+ACTIVE_PROVIDER+':'+normalizeUrl(elUrl.value).split('?')[0]}
function syncVisionProtocolDisabled(){
  const usesDedicated = !!(elVisionBaseUrl.value.trim() || elVisionApiKey.value.trim());
  visionProtocol.disabled = (ACTIVE_PROVIDER === 'chatgpt_oauth') && !usesDedicated;
  if (visionProtocol.disabled) visionProtocol.value = 'openai-responses';
}
function loadVisionSettings(){
  let cfg={};try{cfg=JSON.parse(localStorage.getItem(visionKey())||'{}')||{}}catch{}
  elVisionModel.value=cfg.model||'';
  elVisionBaseUrl.value=cfg.baseUrl||'';
  elVisionApiKey.value=cfg.apiKey||'';
  visionProtocol.value=cfg.protocol||'openai-chat';
  syncVisionProtocolDisabled();
}
function saveVisionSettings(){
  syncVisionProtocolDisabled();
  try{localStorage.setItem(visionKey(),JSON.stringify({
    model:elVisionModel.value.trim(),
    protocol:visionProtocol.value,
    baseUrl:elVisionBaseUrl.value.trim(),
    apiKey:elVisionApiKey.value.trim(),
  }))}catch{}
}
visionProtocol.onchange=saveVisionSettings;
elVisionModel.oninput=saveVisionSettings;
elVisionBaseUrl.oninput=saveVisionSettings;
elVisionApiKey.oninput=saveVisionSettings;
const elKey = document.getElementById("cfg-api-key");
let CONCISE_MODE = localStorage.getItem("poe2_concise") !== "false";
const elInput = document.getElementById("chat-input");
const elScroll = document.getElementById("chat-scroll");
const elTooltip = document.getElementById("hover-tooltip");
