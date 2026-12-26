// 把一条回复拆成最多 3 个独立气泡发出去。
// 只在自然的断点拆：连续空格（她自己的分句习惯）、句末标点。拆出来太碎的并回去，
// 拆不动就原样一条。总长度红线不在这里，由 length-gate 负责。

export const MAX_PARTS = 3;
const MIN_SPLIT_LEN = 20;   // 整句太短就不拆
const MIN_PART_LEN = 8;     // 单个气泡至少这么长，否则并回去

function cpLen(s) {
  return [...String(s || '')].length;
}

// 连续空格是模型常用的分句符；按位置切，保留原文（不重组，避免丢逗号）
function splitByGap(text) {
  return String(text).split(/\s{2,}/).map((s) => s.trim()).filter(Boolean);
}

function splitBySentenceEnd(text) {
  const out = [];
  let buf = '';
  for (const ch of [...String(text)]) {
    buf += ch;
    if ('。！？!?'.includes(ch)) { out.push(buf.trim()); buf = ''; }
  }
  if (buf.trim()) out.push(buf.trim());
  return out.filter(Boolean);
}

// 段数超了就合并最短的相邻两段；太碎的段也并到相邻段去
function coalesce(parts, maxParts) {
  const list = [...parts];
  while (list.length > maxParts) {
    let idx = 0; let best = Infinity;
    for (let i = 0; i < list.length - 1; i++) {
      const sum = cpLen(list[i]) + cpLen(list[i + 1]);
      if (sum < best) { best = sum; idx = i; }
    }
    list.splice(idx, 2, `${list[idx]} ${list[idx + 1]}`.trim());
  }
  for (let i = list.length - 1; i > 0; i--) {
    if (cpLen(list[i]) < MIN_PART_LEN || cpLen(list[i - 1]) < MIN_PART_LEN) {
      list.splice(i - 1, 2, `${list[i - 1]} ${list[i]}`.trim());
    }
  }
  return list.filter(Boolean);
}


// 含 CQ 码时：CQ 码单独成一段，其余文本按常规规则拆，最后整体不超过 maxParts 条
function splitWithCq(raw, maxParts) {
  const chunks = [];
  const re = /\[CQ:[^\]]+\]/g;
  let last = 0; let m;
  while ((m = re.exec(raw)) !== null) {
    const before = raw.slice(last, m.index).trim();
    if (before) chunks.push({ text: before });
    chunks.push({ cq: m[0] });
    last = m.index + m[0].length;
  }
  const tail = raw.slice(last).trim();
  if (tail) chunks.push({ text: tail });

  // 文本段各自内部再按断点拆细
  const expanded = [];
  for (const c of chunks) {
    if (c.cq) { expanded.push(c.cq); continue; }
    const sub = splitPlain(c.text, maxParts);
    for (const t of sub) expanded.push(t);
  }

  // 合并太碎的纯文本气泡（不动 CQ 码段），保证不超过 maxParts
  const merged = [];
  for (const part of expanded) {
    const prev = merged[merged.length - 1];
    const isCq = /^\[CQ:/.test(part);
    const prevIsCq = prev !== undefined && /^\[CQ:/.test(prev);
    if (prev !== undefined && !isCq && !prevIsCq && (cpLen(part) < MIN_PART_LEN || cpLen(prev) < MIN_PART_LEN)) {
      merged[merged.length - 1] = `${prev} ${part}`.trim();
    } else {
      merged.push(part);
    }
  }
  while (merged.length > maxParts) {
    let idx = 0; let best = Infinity;
    for (let i = 0; i < merged.length - 1; i++) {
      const a = /^\[CQ:/.test(merged[i]) ? 0 : cpLen(merged[i]);
      const b = /^\[CQ:/.test(merged[i + 1]) ? 0 : cpLen(merged[i + 1]);
      if (a + b < best) { best = a + b; idx = i; }
    }
    merged.splice(idx, 2, `${merged[idx]} ${merged[idx + 1]}`.trim());
  }
  return merged.filter(Boolean);
}

// 纯文本分句（给 splitWithCq 复用）
function splitPlain(text, maxParts) {
  const t = String(text || '').trim();
  if (!t) return [];
  if (cpLen(t) < MIN_SPLIT_LEN) return [t];
  const byGap = splitByGap(t);
  if (byGap.length > 1) {
    const merged = coalesce(byGap, maxParts);
    if (merged.length > 1) return merged;
  }
  const bySentence = splitBySentenceEnd(t);
  if (bySentence.length > 1) {
    const merged = coalesce(bySentence, maxParts);
    if (merged.length > 1) return merged;
  }
  return [t];
}

export function splitBurst(text, { maxParts = MAX_PARTS } = {}) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  if (cpLen(raw) < MIN_SPLIT_LEN) return [raw];
  // 带 CQ 码（表情包图片 / @）：先把 CQ 码摘出来当独立气泡，文本部分照常分句，最后再合起来
  if (/\[CQ:[^\]]+\]/.test(raw)) return splitWithCq(raw, maxParts);

  // 模型自己给了多行，直接按行
  const lines = raw.split(/\n+/).map((s) => s.trim()).filter(Boolean);
  if (lines.length > 1) return coalesce(lines, maxParts).slice(0, maxParts);

  const byGap = splitByGap(raw);
  if (byGap.length > 1) {
    const merged = coalesce(byGap, maxParts);
    if (merged.length > 1) return merged.slice(0, maxParts);
  }

  const bySentence = splitBySentenceEnd(raw);
  if (bySentence.length > 1) {
    const merged = coalesce(bySentence, maxParts);
    if (merged.length > 1) return merged.slice(0, maxParts);
  }

  return [raw];
}
