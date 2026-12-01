#!/usr/bin/env node
/**
 * Bộ thu Bingo18 chạy trên máy Windows của bạn.
 *
 * Vì sao cần: vietlott.vn từ chối máy chủ Cloudflare nhưng cho máy tính cá nhân đọc trang kết quả công khai.
 * Bộ thu đọc trang đó ở phút +2 và +5 sau mỗi kỳ quay (06:05 đến 21:53, mỗi 6 phút; trang lưu đệm vài phút),
 * rồi gửi nguyên trang lên quantum.vanquang.xyz để máy chủ phân tích, chấm và khoá dự báo.
 * Đọc lịch sự: tối đa 2 lần mỗi kỳ, User-Agent ghi đúng tên; bị từ chối thì tự dừng 1 giờ, không vượt chặn.
 *
 * Lệnh:
 *   node scripts/bingo-collector.mjs setup [--endpoint https://quantum.vanquang.xyz]
 *       Tạo token bộ thu (chỉ lưu trên máy này) và in SHA-256 của token để khai báo ở máy chủ.
 *   node scripts/bingo-collector.mjs install     Chạy ẩn khi đăng nhập Windows (Task Scheduler) và khởi động ngay.
 *   node scripts/bingo-collector.mjs uninstall   Gỡ tác vụ và dừng bộ thu.
 *   node scripts/bingo-collector.mjs status      Xem cấu hình, trạng thái, nhật ký gần nhất.
 *   node scripts/bingo-collector.mjs once        Đọc và gửi ngay một lần (bỏ qua nhịp, để thử).
 *   node scripts/bingo-collector.mjs run         Vòng lặp (tác vụ ẩn dùng lệnh này).
 */
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const VIETLOTT_URL = 'https://vietlott.vn/vi/trung-thuong/ket-qua-trung-thuong/winning-number-bingo18';
const USER_AGENT = 'QuantumFull-Collector/1.0 (+https://quantum.vanquang.xyz; doc trang ket qua cong khai, toi da 2 lan moi ky)';
const TASK_NAME = 'QuantumFull Bingo18 Collector';
const FIRST = 6 * 60 + 5; // 06:05
const LAST = 21 * 60 + 53; // 21:53
const WINDOW = { fromSec: 110, toSec: 335, retryGapSec: 170, maxPerDraw: 2, pauseMs: 3600_000 };
const TICK_MS = 15_000;

const dir = join(process.env.LOCALAPPDATA ?? join(process.env.HOME ?? '.', '.local'), 'QuantumFull');
const paths = {
  config: join(dir, 'bingo-collector.json'),
  state: join(dir, 'bingo-collector-state.json'),
  log: join(dir, 'bingo-collector.log'),
  pid: join(dir, 'bingo-collector.pid'),
  vbs: join(dir, 'bingo-collector.vbs'),
};
const self = resolve(fileURLToPath(import.meta.url));

const readJson = (p, fallback) => {
  try {
    return JSON.parse(readFileSync(p, 'utf8'));
  } catch {
    return fallback;
  }
};
const writeJson = (p, v) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(p, JSON.stringify(v, null, 2));
};

function log(msg) {
  const line = `${new Date().toISOString()} ${msg}\n`;
  try {
    mkdirSync(dir, { recursive: true });
    if (existsSync(paths.log) && statSync(paths.log).size > 512 * 1024) renameSync(paths.log, `${paths.log}.1`);
    appendFileSync(paths.log, line);
  } catch {
    /* không ghi được nhật ký: bỏ qua */
  }
  if (process.stdout.isTTY) process.stdout.write(line);
}

/** Giờ Việt Nam: ngày, giây trong ngày, kỳ vừa quay (phút trong ngày) hoặc null. */
function vnNow(ms = Date.now()) {
  const t = new Date(ms + 7 * 3600_000);
  const sec = t.getUTCHours() * 3600 + t.getUTCMinutes() * 60 + t.getUTCSeconds();
  let last = null;
  for (let m = FIRST; m <= LAST; m += 6) if (m * 60 <= sec) last = m;
  const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  return { date: t.toISOString().slice(0, 10), sec, last, slot: last == null ? null : `${t.toISOString().slice(0, 10)} ${hhmm(last)}` };
}

async function readVietlott() {
  try {
    const res = await fetch(VIETLOTT_URL, { headers: { 'user-agent': USER_AGENT, accept: 'text/html' }, signal: AbortSignal.timeout(20_000) });
    return { http_status: res.status, html: res.status === 200 ? await res.text() : '', error: null };
  } catch (e) {
    return { http_status: null, html: '', error: String(e?.message ?? e).slice(0, 400) };
  }
}

async function postToServer(cfg, payload) {
  const res = await fetch(`${cfg.endpoint.replace(/\/$/, '')}/api/v1/bingo18/ingest`, {
    method: 'POST',
    headers: { authorization: `Bearer ${cfg.token}`, 'content-type': 'application/json', 'user-agent': USER_AGENT },
    body: JSON.stringify({ ...payload, fetched_at: new Date().toISOString() }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`Máy chủ trả HTTP ${res.status}: ${body?.error?.message ?? 'không rõ'}`);
  return body.data;
}

function loadConfig() {
  const cfg = readJson(paths.config, null);
  if (!cfg?.token || !cfg?.endpoint) throw new Error(`Chưa có cấu hình. Chạy: node "${self}" setup`);
  // Thử với máy chủ cục bộ: QUANTUM_COLLECTOR_ENDPOINT=http://localhost:5190
  return { ...cfg, endpoint: process.env.QUANTUM_COLLECTOR_ENDPOINT ?? cfg.endpoint };
}

/** Một nhịp: đọc nếu đúng khung (hoặc `force`), gửi lên máy chủ, cập nhật trạng thái. */
async function tick(force = false) {
  const cfg = loadConfig();
  const st = readJson(paths.state, { slot: null, attempts: 0, found: false, lastAttemptAt: 0, pausedUntil: 0 });
  const now = Date.now();
  const v = vnNow(now);
  if (!force) {
    if (st.pausedUntil > now) return;
    if (!v.slot) return;
    const since = v.sec - v.last * 60;
    if (since < WINDOW.fromSec || since > WINDOW.toSec) return;
    if (st.slot === v.slot && (st.found || st.attempts >= WINDOW.maxPerDraw)) return;
    if (st.slot === v.slot && now - st.lastAttemptAt < WINDOW.retryGapSec * 1000) return;
  }
  const page = await readVietlott();
  const next = { ...st, slot: v.slot, attempts: st.slot === v.slot ? st.attempts + 1 : 1, lastAttemptAt: now };
  try {
    const out = await postToServer(cfg, page);
    next.found = st.slot === v.slot ? st.found || out.fresh : out.fresh;
    if (out.pause) next.pausedUntil = now + WINDOW.pauseMs;
    log(`kỳ ${v.slot ?? '-'}: vietlott HTTP ${page.http_status ?? 'lỗi mạng'}, máy chủ: ${out.status}, mới ${out.inserted}, xác minh ${out.verified}, kỳ mới nhất #${out.latestCode ?? '-'}${out.advance?.locked ? `, khoá dự báo #${out.advance.locked}` : ''}${out.pause ? ', TẠM DỪNG 1 GIỜ' : ''}`);
  } catch (e) {
    log(`kỳ ${v.slot ?? '-'}: gửi máy chủ lỗi: ${e.message}`);
  }
  writeJson(paths.state, next);
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function run() {
  const old = Number(readJson(paths.pid, 0));
  if (old && old !== process.pid && alive(old)) {
    log(`đang có bộ thu chạy (pid ${old}); thoát.`);
    return;
  }
  writeJson(paths.pid, process.pid);
  log(`bộ thu khởi động (pid ${process.pid}), máy chủ ${loadConfig().endpoint}`);
  for (;;) {
    try {
      await tick();
    } catch (e) {
      log(`lỗi: ${e.message}`);
    }
    await new Promise((r) => setTimeout(r, TICK_MS));
  }
}

function setup(args) {
  const i = args.indexOf('--endpoint');
  const endpoint = i >= 0 ? args[i + 1] : 'https://quantum.vanquang.xyz';
  const existing = readJson(paths.config, null);
  const token = existing?.token ?? randomBytes(32).toString('hex');
  writeJson(paths.config, { endpoint, token });
  const hash = createHash('sha256').update(token).digest('hex');
  console.log(`Cấu hình: ${paths.config}`);
  console.log(`Máy chủ: ${endpoint}`);
  console.log(`SHA-256 của token (khai báo BINGO_INGEST_TOKEN_SHA256 trong wrangler.jsonc):`);
  console.log(hash);
}

function install() {
  loadConfig();
  const vbs = `' Chạy bộ thu Bingo18 ẩn (không hiện cửa sổ)\r\nCreateObject("WScript.Shell").Run """${process.execPath}"" ""${self}"" run", 0, False\r\n`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(paths.vbs, `﻿${vbs}`, 'utf16le'); // UTF-16LE có BOM: wscript đọc đúng đường dẫn
  execFileSync('schtasks', ['/Create', '/TN', TASK_NAME, '/SC', 'ONLOGON', '/TR', `wscript.exe "${paths.vbs}"`, '/RL', 'LIMITED', '/F'], { stdio: 'inherit' });
  execFileSync('schtasks', ['/Run', '/TN', TASK_NAME], { stdio: 'inherit' });
  console.log(`Đã cài tác vụ "${TASK_NAME}" (chạy ẩn khi đăng nhập) và khởi động. Nhật ký: ${paths.log}`);
}

function uninstall() {
  try {
    execFileSync('schtasks', ['/Delete', '/TN', TASK_NAME, '/F'], { stdio: 'inherit' });
  } catch {
    console.log('Không có tác vụ để gỡ.');
  }
  const pid = Number(readJson(paths.pid, 0));
  if (pid && alive(pid)) {
    process.kill(pid);
    console.log(`Đã dừng bộ thu (pid ${pid}).`);
  }
}

function status() {
  const cfg = readJson(paths.config, null);
  const pid = Number(readJson(paths.pid, 0));
  console.log(`Cấu hình: ${cfg ? `${paths.config} (máy chủ ${cfg.endpoint}, SHA-256 token ${createHash('sha256').update(cfg.token).digest('hex').slice(0, 12)}…)` : 'chưa có'}`);
  console.log(`Tiến trình: ${pid && alive(pid) ? `đang chạy (pid ${pid})` : 'không chạy'}`);
  console.log(`Trạng thái: ${JSON.stringify(readJson(paths.state, {}))}`);
  try {
    execFileSync('schtasks', ['/Query', '/TN', TASK_NAME], { stdio: 'pipe' });
    console.log(`Tác vụ Windows: có ("${TASK_NAME}")`);
  } catch {
    console.log('Tác vụ Windows: chưa cài');
  }
  if (existsSync(paths.log)) console.log(`Nhật ký gần nhất:\n${readFileSync(paths.log, 'utf8').trim().split('\n').slice(-8).join('\n')}`);
}

const [cmd, ...args] = process.argv.slice(2);
try {
  if (cmd === 'setup') setup(args);
  else if (cmd === 'install') install();
  else if (cmd === 'uninstall') uninstall();
  else if (cmd === 'status') status();
  else if (cmd === 'once') await tick(true);
  else if (cmd === 'run') await run();
  else {
    console.log('Lệnh: setup | install | uninstall | status | once | run');
    process.exitCode = 1;
  }
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
