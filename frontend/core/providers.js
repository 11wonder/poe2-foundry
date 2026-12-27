const BUILTIN_PRESETS = {
  deepseek: {
    label: "DeepSeek",
    url: "https://api.deepseek.com/v1",
    model: "deepseek-v4-pro",
    models: ["deepseek-v4-pro", "deepseek-flash", "deepseek-chat", "deepseek-reasoner"],
  },
  qwen: {
    label: "通义千问",
    label_en: "Qwen",
    url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: "qwen-plus",
    models: ["qwen-plus", "qwen-max", "qwen-turbo", "qwen3-235b-a22b", "qwq-32b"],
  },
  silicon: {
    label: "硅基流动",
    label_en: "SiliconFlow",
    url: "https://api.siliconflow.cn/v1",
    model: "deepseek-ai/DeepSeek-V3",
    models: [
      "deepseek-ai/DeepSeek-V3",
      "deepseek-ai/DeepSeek-R1",
      "Qwen/Qwen2.5-72B-Instruct",
      "Qwen/Qwen2.5-32B-Instruct",
    ],
  },
  openai: {
    label: "OpenAI",
    url: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    models: ["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini", "gpt-4.1", "o3-mini"],
  },
  chatgpt_oauth: {
    label: "ChatGPT 订阅 (OAuth)",
    label_en: "ChatGPT Plus/Pro (OAuth)",
    url: "https://api.openai.com/v1",
    model: "gpt-5.4",
    models: ["gpt-5.4", "gpt-5.4-mini", "gpt-5.2", "o3", "o4-mini"],
    isOAuth: true,
  },
};

/* ---- 服务商与 API Key 存储模型 ----
 * 每个服务商（内置或自定义）各占一个 Key 槽位：localStorage["poe2_provider_keys"] = {providerId: apiKey}
 * 自定义服务商定义存在 localStorage["poe2_custom_providers"]，当前选中项存在 localStorage["poe2_active_provider"]。
 * 只填了 Base URL、不属于任何服务商的手动配置，用 MANUAL_PROVIDER_ID 这个独立槽位。
 */
const MANUAL_PROVIDER_ID = "__manual__";
const LS_PROVIDER_KEYS = "poe2_provider_keys";
const LS_CUSTOM_PROVIDERS = "poe2_custom_providers";
const LS_ACTIVE_PROVIDER = "poe2_active_provider";
