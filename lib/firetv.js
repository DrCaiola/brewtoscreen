// Amazon Fire TV support. A Fire TV can't be cast to like a Chromecast, but
// once "ADB debugging" is switched on in its Developer Options, the board can
// tell it over the network to open the tap list in a browser, using Android's
// debug bridge (the `adb` command, installed by deploy/install-pi.sh).
//
// The first time the board connects, the TV shows "Allow USB debugging?".
// Tick "Always allow from this computer" and press OK; it never asks again.

import { execFile } from 'node:child_process';
import { scanPort } from './netscan.js';

// ADB_PATH may hold a command with arguments (used by the tests).
const [ADB, ...ADB_ARGS] = (process.env.ADB_PATH || 'adb').split(' ');

const SILK = 'com.amazon.cloud9';
const FULLY = 'de.ozerov.fully';
const LAUNCHER = 'com.amazon.tv.launcher';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function adb(args, timeoutMs = 15000) {
  return new Promise((resolve) => {
    execFile(ADB, [...ADB_ARGS, ...args], { timeout: timeoutMs }, (err, stdout, stderr) => {
      resolve({ ok: !err, missing: err?.code === 'ENOENT', out: String(stdout ?? '').trim(), err: String(stderr ?? '').trim() });
    });
  });
}

const target = (host) => (host.includes(':') ? host : `${host}:5555`);
const shell = (host, cmd, timeoutMs) => adb(['-s', target(host), 'shell', cmd], timeoutMs);

export async function adbAvailable() {
  const r = await adb(['version'], 5000);
  return r.ok;
}

// Fire TVs (or any Android device) with network ADB switched on.
export async function scanFireTvs() {
  return (await scanPort(5555)).map((r) => ({ host: r.host, name: `Fire TV at ${r.host}`, type: 'firetv' }));
}

// 'device' (ready), 'unauthorized' (waiting for the Allow prompt on the TV),
// 'offline', or 'unreachable'.
async function state(host) {
  const r = await adb(['-s', target(host), 'get-state'], 8000);
  if (r.ok && r.out === 'device') return 'device';
  const text = `${r.out} ${r.err}`;
  if (/unauthori[sz]ed/i.test(text)) return 'unauthorized';
  if (/offline/i.test(text)) return 'offline';
  return 'unreachable';
}

// Connect, and if the TV is showing the Allow prompt, wait up to approvalWaitMs
// for someone to press OK.
export async function connectFireTv(host, { approvalWaitMs = 60000, onWaiting } = {}) {
  const r = await adb(['connect', target(host)], 12000);
  if (r.missing) throw new Error('adb is not installed on this box. Run deploy/install-pi.sh again (it installs adb).');
  const text = `${r.out} ${r.err}`;
  if (/refused|unable to connect|no route|timed out|cannot connect/i.test(text) && !/connected to/i.test(text)) {
    throw new Error(`Could not reach a Fire TV at ${host}. Is it on, on this Wi-Fi, and is ADB debugging turned on in its Developer Options?`);
  }
  const deadline = Date.now() + approvalWaitMs;
  let s = await state(host);
  let told = false;
  while (s !== 'device' && Date.now() < deadline) {
    if (s === 'unauthorized' && !told) { told = true; onWaiting?.(); }
    if (s === 'offline' || s === 'unreachable') await adb(['connect', target(host)], 12000);
    await sleep(3000);
    s = await state(host);
  }
  if (s === 'unauthorized') throw new Error('The TV is asking "Allow USB debugging?". Tick "Always allow from this computer", press OK, then try again.');
  if (s !== 'device') throw new Error(`The Fire TV at ${host} did not accept the connection (${s}).`);
  const [model, name] = await Promise.all([
    shell(host, 'getprop ro.product.model'),
    shell(host, 'settings get global device_name'),
  ]);
  return { model: model.out || null, name: name.out && name.out !== 'null' ? name.out : null };
}

async function hasPackage(host, pkg) {
  const r = await shell(host, `pm list packages ${pkg}`);
  return r.out.split('\n').some((l) => l.trim() === `package:${pkg}`);
}

// Open url on the TV. Prefers Fully Kiosk Browser if installed (no address
// bar), then Silk, then whatever browser Android picks.
export async function openOnFireTv(host, url) {
  const safe = String(url).replace(/'/g, '');
  const tries = [];
  if (await hasPackage(host, FULLY)) tries.push(['Fully Kiosk Browser', `-p ${FULLY}`]);
  if (await hasPackage(host, SILK)) tries.push(['Silk', `-p ${SILK}`]);
  tries.push(['the default browser', '']);
  for (const [label, pkg] of tries) {
    const r = await shell(host, `am start -a android.intent.action.VIEW -d '${safe}' ${pkg}`.trim());
    const text = `${r.out} ${r.err}`;
    if (r.ok && !/Error|Exception|unable to resolve/i.test(text)) return { browser: label };
  }
  throw new Error('The Fire TV would not open the page in any browser. Is Silk installed?');
}

export async function homeFireTv(host) {
  await adb(['connect', target(host)], 12000);
  const r = await shell(host, 'input keyevent 3');
  return { ok: r.ok };
}

// What the TV is doing right now: { awake, onHome }. Used to bring the taps
// back when the Fire TV has been sitting on its home screen.
export async function fireTvActivity(host) {
  if ((await state(host)) !== 'device') {
    await adb(['connect', target(host)], 12000);
    if ((await state(host)) !== 'device') return null;
  }
  const power = await shell(host, 'dumpsys power | grep -m1 mWakefulness=');
  const act = await shell(host, "dumpsys activity activities | grep -m1 -E 'mResumedActivity|topResumedActivity|ResumedActivity'");
  return {
    awake: /Awake/i.test(power.out),
    onHome: act.out.includes(LAUNCHER),
    top: act.out.trim(),
  };
}
