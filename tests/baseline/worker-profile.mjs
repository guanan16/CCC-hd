import { measure } from './lib.mjs';

// Chrome splits each isolate's samples and stack definitions across trace chunks.
// Count self time only. IR's callees include rendering, HLE and blocking waits.
export function workers(events) {
  const names = new Map(), profiles = new Map();
  for (const e of events) {
    if (e.name === 'thread_name') names.set(e.pid + ':' + e.tid, e.args.name);
    if (e.name === 'Profile') profiles.set(e.pid + ':' + e.id, {
      tid: e.tid, nodes: new Map(), chunks: [],
    });
  }
  for (const e of events) {
    if (e.name !== 'ProfileChunk') continue;
    const p = profiles.get(e.pid + ':' + e.id);
    const data = e.args.data;
    if (!p || !data.cpuProfile) continue;
    for (const node of data.cpuProfile.nodes ?? []) p.nodes.set(node.id, node);
    p.chunks.push(data);
  }
  const rows = [];
  for (const [key, p] of profiles) {
    const thread = names.get(key.split(':')[0] + ':' + p.tid);
    if (!/Worker/i.test(thread)) continue;
    const totals = new Map(), waits = new Map();
    let wait = 0, unknown = 0, active = 0, ir = 0;
    for (const {cpuProfile, timeDeltas} of p.chunks) {
      for (const [i, id] of (cpuProfile.samples ?? []).entries()) {
        const us = timeDeltas?.[i];
        if (!Number.isFinite(us) || us < 0) throw Error('Invalid sample timing');
        const node = p.nodes.get(id);
        const name = node?.callFrame.functionName;
        if (!name || /^\((program|root)\)$/.test(name)) { unknown += us; continue; }
        let blocked = false, site;
        for (let n = node; n; n = p.nodes.get(n.parent)) {
          const fn = n.callFrame.functionName;
          if (/\(idle\)|Atomics[._]?wait|futex_wait|pthread_cond_.*wait|nanosleep|emscripten_sleep|WaitForSingleObject/i.test(fn)) {
            blocked = true;
          } else if (blocked && /NativeFrame|::(?:FlushSync|WaitUntil|RunLoopUntil|WaitFor|WaitIdle|CopyFramebuffer|SwapBuffers|SubmitFrame)/.test(fn)) {
            site = fn;
            break;
          }
        }
        if (blocked) {
          wait += us;
          const caller = site ?? '(other)';
          waits.set(caller, (waits.get(caller) ?? 0) + us);
          continue;
        }
        active += us;
        totals.set(name, (totals.get(name) ?? 0) + us);
        if (/IRInterpret(?:\(|$|[A-Z0-9_])|IRJit(?:::|12)RunLoopUntil/.test(name)) ir += us;
      }
    }
    const ms = us => Math.round(us / 100) / 10;
    const top = map => [...map].sort((a,b) => b[1]-a[1]).slice(0, 8).map(([name,us]) => [name,ms(us)]);
    rows.push({ thread, tid: p.tid, activeMs: ms(active), waitMs: ms(wait), unknownMs: ms(unknown),
      irSelfMs: ms(ir), irTotalPct: ir ? Math.round(ir * 1000 / (active + wait + unknown)) / 10 : null,
      irPct: ir && active ? Math.round(ir * 1000 / active) / 10 : null,
      top: top(totals), waitSites: top(waits) });
  }
  return rows.sort((a,b) => b.activeMs - a.activeMs);
}

async function snapshot(page) {
  return page.evaluate(() => ({
    visible: !document.hidden, worker: !!Module.hdDiscWorker,
    lost: __stats.contextLost,
    heap: window.HEAPU8?.byteLength, fbo: Object.keys(__stats.fboSizes),
    audio: { ...audioDebug },
  }));
}

export async function capture(page, seconds = 10) {
  if (!Number.isFinite(seconds) || seconds < 1 || seconds > 60) throw Error('Invalid duration');
  const cdp = await page.context().newCDPSession(page);
  const events = [];
  cdp.on('Tracing.dataCollected', ({value}) => {
    for (const event of value)
      if (['Profile','ProfileChunk','thread_name'].includes(event.name)) events.push(event);
  });
  let tracing = false;
  try {
    await cdp.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: {
      includedCategories: ['disabled-by-default-v8.cpu_profiler','__metadata'],
    }});
    tracing = true;
    const before = await snapshot(page);
    // Keep the browser responsive and avoid per-frame CDP traffic.
    const [frames, samples] = await Promise.all([
      measure(page, seconds),
      page.evaluate(duration => new Promise(resolve => {
        const rows = [], start = performance.now();
        const timer = setInterval(() => {
          const elapsed = performance.now() - start;
          rows.push([elapsed, audioDebug.softwareQueuedMs, document.hidden, audioDebug.mixerQueuedMs, audioDebug.ringQueuedMs]);
          if (elapsed >= duration) {
            clearInterval(timer);
            resolve(rows);
          }
        }, 100);
      }), seconds * 1000),
    ]);
    const after = await snapshot(page);
    const done = new Promise(resolve => cdp.once('Tracing.tracingComplete', resolve));
    await cdp.send('Tracing.end');
    tracing = false;
    const result = await done;
    if (result.dataLossOccurred) throw Error('Chrome dropped trace events');
    const audioDelta = {};
    for (const key of ['callbacks','underruns','mixerUnderruns','mixerOverruns','ringDropped','deferredPulls']) {
      const delta = after.audio[key] - before.audio[key];
      audioDelta[key] = Number.isFinite(delta) && delta >= 0 ? delta : null;
    }
    const threads = workers(events);
    const queue = samples.map(row => row[1]).filter(Number.isFinite).sort((a,b) => a-b);
    const queueMs = { samples: queue.length, p50: queue[Math.floor(queue.length * .5)] ?? null,
      p95: queue[Math.floor(queue.length * .95)] ?? null };
    const visible = before.visible && after.visible && !samples.some(row => row[2]);
    const summary = { frames, audioDelta, queueMs, visible,
      threads: threads.filter(t => t.irPct !== null) };
    return { summary, before, after, samples, threads, events };
  } finally {
    if (tracing) await cdp.send('Tracing.end').catch(() => {});
    await cdp.detach();
  }
}
