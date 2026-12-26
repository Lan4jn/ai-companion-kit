// 跨会话桥：读群聊（只读）+ 队列式发群消息（写），两条链路互不依赖。
//
// 读：read_group_chat  —— 直接问 NapCat 要历史消息，查不到就返回空，不写任何状态
// 写：queue_group_message —— 只入队；真正发送由 startOutboxWorker 后台按节奏出队
//
// 这样她"能去群里看、能去群里说"，但说不出格：白名单群、每日上限、随机间隔。
import fs from 'node:fs';
import path from 'node:path';

let bridge = null;
let currentChat = '';

/** 当前轮次正在说话的会话（group:xxx / private:xxx），用于防止在当前群里重复发言 */
export function setCurrentChat(key) {
  currentChat = String(key || '');
}

export function initGroupBridge({ bot, human = null, dataDir = './data', limits = {} } = {}) {
  bridge = {
    bot,
    human,
    dataDir,
    limits: {
      maxPerCommand: limits.maxPerCommand ?? 2,
      commandWindowMs: limits.commandWindowMs ?? 60000,
      dailyPerGroup: limits.dailyPerGroup ?? 30,
      minGapMs: limits.minGapMs ?? 8000,
      maxGapMs: limits.maxGapMs ?? 18000,
      allowedGroups: Array.isArray(limits.allowedGroups) ? limits.allowedGroups.map(String) : null,
      readLimit: limits.readLimit ?? 30,
    },
    queue: [],
    sentToday: {},
    cmdWindowAt: 0,
    cmdWindowCount: 0,
    dayKey: '',
    nextAt: 0,
    timer: null,
    sending: false,
    storageFailed: false,
  };
  loadQueue();
  return bridge;
}

function queueFile() {
  return path.join(bridge.dataDir, 'outbox.json');
}

function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function loadQueue() {
  try {
    if (!fs.existsSync(queueFile())) return;
    const j = JSON.parse(fs.readFileSync(queueFile(), 'utf8'));
    bridge.queue = Array.isArray(j.pending) ? j.pending : [];
    // 进程可能在发包后、确认落盘前退出；不能自动重发。
    for (const item of bridge.queue) if (item.deliveryState === 'inflight') item.deliveryState = 'unknown';
    bridge.sentToday = j.sentToday || {};
    bridge.dayKey = j.dayKey || todayKey();
  } catch (e) {
    bridge.storageFailed = true;
    console.warn('[群桥] 队列读取失败：' + e.message);
  }
}

function saveQueue() {
  if (bridge.storageFailed) return false;
  const tmp = queueFile() + '.tmp';
  try {
    fs.mkdirSync(bridge.dataDir, { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify({
      pending: bridge.queue,
      sentToday: bridge.sentToday,
      dayKey: bridge.dayKey,
    }, null, 1));
    fs.renameSync(tmp, queueFile());
    return true;
  } catch (e) {
    bridge.storageFailed = true;
    console.warn('[群桥] 队列写入失败，停止出队：' + e.message);
    return false;
  }
}

function allowed(gid) {
  const g = String(gid);
  if (bridge.limits.allowedGroups) return bridge.limits.allowedGroups.includes(g);
  return bridge.bot.groupMembers.has(g);
}

function displayName(m) {
  return m?.sender?.card || m?.sender?.nickname || String(m?.sender?.user_id || '?');
}

/** 读群聊：不传 groupId 就看她所在的所有群（最多 4 个），只返回最近若干条 */
export async function readGroupChat({ groupId = '', limit } = {}) {
  if (!bridge) return { status: 'error', message: '群桥未初始化' };
  const n = Math.min(Math.max(Number(limit) || bridge.limits.readLimit, 5), 50);
  const targets = groupId
    ? [String(groupId).trim()]
    : [...bridge.bot.groupMembers.keys()].slice(0, 4);

  const blocks = [];
  const errors = [];
  for (const gid of targets) {
    if (!gid || !allowed(gid)) { errors.push(`${gid}: 不在可读范围`); continue; }
    try {
      const res = await bridge.bot.api('get_group_msg_history', { group_id: Number(gid), count: n });
      const d = res?.data?.data ?? res?.data;
      const msgs = Array.isArray(d?.messages) ? d.messages : [];
      const lines = msgs.slice(-n).map((m) => {
        const txt = String(m?.raw_message || '')
          .replace(/\[CQ:[^\]]+\]/g, '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 60);
        return txt ? `${displayName(m)}: ${txt}` : '';
      }).filter(Boolean);
      if (lines.length) blocks.push(`【群 ${gid}】\n${lines.join('\n')}`);
      else errors.push(`${gid}: 最近没人说话`);
    } catch (e) {
      errors.push(`${gid}: ${e.message}`);
    }
  }

  if (!blocks.length) {
    return { status: 'ok', message: '群里最近没什么动静' + (errors.length ? `（${errors.join('；')}）` : '') };
  }
  return { status: 'ok', message: blocks.join('\n\n') };
}

/** 写群消息：只入队，不立即发送 */
export function enqueueGroupMessage({ groupId, text, atQq } = {}) {
  if (!bridge) return { status: 'error', message: '群桥未初始化' };
  const gid = String(groupId || '').trim();
  const body = String(text || '').trim().slice(0, 200);
  if (!gid || !body) return { status: 'error', message: '群号或内容为空' };
  if (!allowed(gid)) return { status: 'error', message: `我不能往群 ${gid} 发消息` };
  if (currentChat === `group:${gid}`) {
    return { status: 'error', message: '你现在就在这个群里说话，直接说就行，不用排队' };
  }

  // 按"一次命令"计数：60 秒内的连续入队算同一条命令，最多 maxPerCommand 条
  const now = Date.now();
  if (now - bridge.cmdWindowAt > bridge.limits.commandWindowMs) {
    bridge.cmdWindowAt = now;
    bridge.cmdWindowCount = 0;
  }
  if (bridge.cmdWindowCount >= bridge.limits.maxPerCommand) {
    return { status: 'error', message: `一句话顶多带 ${bridge.limits.maxPerCommand} 句，再说就成刷屏了，等会儿` };
  }
  bridge.cmdWindowCount += 1;

  const at = atQq ? `[CQ:at,qq=${String(atQq).replace(/\D/g, '')}] ` : '';
  bridge.queue.push({ gid, text: at + body, queuedAt: Date.now() });
  if (!saveQueue()) return { status: 'error', message: '队列持久化失败，出队已停止' };
  return {
    status: 'ok',
    message: `已排在队里，过一会儿会发到群 ${gid}（前面还有 ${bridge.queue.length - 1} 条）`,
  };
}

export function stopOutboxWorker() {
  if (!bridge) return;
  clearInterval(bridge.timer);
  bridge.timer = null;
  return bridge.activeTick;
}

function runTick() {
  if (bridge.activeTick) return;
  const operation = tick();
  bridge.activeTick = operation;
  operation.finally(() => { if (bridge?.activeTick === operation) bridge.activeTick = null; }).catch(() => {});
}

/** 后台出队：随机间隔 + 每群每日上限 */
export function startOutboxWorker() {
  if (!bridge || bridge.timer) return;
  bridge.timer = setInterval(runTick, 3000);
  runTick();
  console.log(`[群桥] 出队服务已启动（单次命令 ≤${bridge.limits.maxPerCommand} 条，每日兜底 ${bridge.limits.dailyPerGroup} 条/群）`);
}

async function tick() {
  if (!bridge || !bridge.queue.length || bridge.sending || bridge.storageFailed) return;

  const k = todayKey();
  if (bridge.dayKey !== k) {
    bridge.dayKey = k;
    bridge.sentToday = {};
    saveQueue();
  }

  const now = Date.now();
  if (now < bridge.nextAt) return;

  const blockedGroups = new Set();
  const index = bridge.queue.findIndex(entry => {
    if (entry.deliveryState === 'unknown' || entry.deliveryState === 'permanent' || entry.deliveryState === 'inflight') {
      blockedGroups.add(entry.gid);
      return false;
    }
    return !blockedGroups.has(entry.gid);
  });
  if (index < 0) return;
  const item = bridge.queue[index];
  const sent = bridge.sentToday[item.gid] || 0;
  if (item.deliveryState === 'confirmed') {
    bridge.queue.splice(index, 1);
    bridge.sentToday[item.gid] = sent + 1;
    saveQueue();
    return;
  }
  if (sent >= bridge.limits.dailyPerGroup) {
    bridge.queue.splice(index, 1);
    saveQueue();
    console.log(`[群桥] 群 ${item.gid} 今日额度已满，丢弃 1 条`);
    return;
  }

  bridge.sending = true;
  const key = `group:${item.gid}`;
  // 先持久化发送中；若进程中断或结果落盘失败，重启后视为未知。
  const sendPart = async (message) => {
    item.deliveryState = 'inflight';
    if (!saveQueue()) throw new Error('无法持久化发送状态');
    let result;
    try { result = await bridge.bot.send(key, message); }
    catch (e) { result = { ok: false, outcome: 'unknown', error: String(e?.message || e) }; }
    if (result?.ok === true && result?.blocked !== true) {
      if (item.parts) item.parts.shift();
      item.deliveryState = !item.parts || !item.parts.length ? 'confirmed' : 'retry';
    } else {
      item.deliveryState = result?.outcome === 'unknown' || result?.ok !== false && result?.blocked !== true
        ? 'unknown' : result?.outcome === 'permanent' || result?.blocked === true ? 'permanent' : 'retry';
    }
    if (!saveQueue()) throw new Error('无法持久化发送结果');
    return result?.ok === true && result?.blocked !== true ? result : { ok: false, error: result?.error || result?.reason || '发送结果未知' };
  };
  try {
    if (bridge.human) {
      if (!item.parts) {
        item.parts = bridge.human.split(item.text);
        if (!saveQueue()) throw new Error('无法持久化分段');
      }
      const r = await bridge.human.say(item.parts, {
        setTyping: (on) => bridge.bot.setTyping(key, on),
        send: sendPart,
      });
      if (r.ok === false) throw new Error(r.error || '发送返回失败');
      if (item.parts.length) throw new Error('仍有未发送的消息');
    } else {
      const r = await sendPart(item.text);
      if (r.ok === false) throw new Error(r.error || '发送返回失败');
    }
    bridge.queue.splice(index, 1);
    bridge.sentToday[item.gid] = sent + 1;
    console.log(`[群桥] 已发到群 ${item.gid}：${item.text.slice(0, 40)}`);
  } catch (e) {
    console.warn('[群桥] 发送失败，保留队列：' + e.message);
  } finally {
    const gap = bridge.limits.minGapMs + Math.random() * Math.max(0, bridge.limits.maxGapMs - bridge.limits.minGapMs);
    bridge.nextAt = Date.now() + gap;
    bridge.sending = false;
    saveQueue();
  }
}

export function getOutboxStatus() {
  if (!bridge) return { status: 'error', message: '群桥未初始化' };
  return {
    status: 'ok',
    pending: bridge.queue.length,
    storageFailed: bridge.storageFailed,
    deliveryStates: bridge.queue.reduce((counts, item) => {
      const state = item.deliveryState || 'queued';
      counts[state] = (counts[state] || 0) + 1;
      return counts;
    }, {}),
    sentToday: { ...bridge.sentToday },
    groups: [...bridge.bot.groupMembers.keys()],
  };
}
