// 发送前的长度硬闸：超过 50 个 Unicode 码点就让模型压一次，压不下来就不发。
// 只做长度判断和提示词构造，不碰网络，方便单测。

export const LIMIT = 50;

export function stripCq(text) {
  return String(text || '').replace(/\[CQ:[^\]]+\]/g, '');
}

export function cpLen(text) {
  return [...String(text || '')].length;
}

export function tooLong(text, limit = LIMIT) {
  return cpLen(stripCq(text)) > limit;
}

// 让模型把这句话压短：只输出结果，不要解释、不要换行、不要客套。
export function buildShortenPrompt(text, limit = LIMIT) {
  return `把下面这句话压缩到 ${limit} 个字以内，保留原本的意思和口气，只输出压缩后的一句话，不要解释、不要加引号、不要换行：\n${String(text || '')}`;
}

// 压缩结果验收：长度够短、不是拒答壳子、不是空话
const CANNED = /(?:未找到相关(?:的)?(?:结果|内容|信息)|没有(?:找到)?相关(?:的)?(?:结果|内容|信息)|我无法(?:回答|给到|提供|告知)|(?:无法|不能|没办法)(?:给到|提供|告知|回答)|无法(?:识别|理解)|不能帮助(?:你|您))/i;

export function acceptShortened(shortened, limit = LIMIT) {
  const t = String(shortened || '').trim();
  if (!t) return null;
  if (CANNED.test(t)) return null;
  if (cpLen(stripCq(t)) > limit) return null;
  return t;
}
