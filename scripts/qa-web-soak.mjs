// Запуск на E: после офлайн-сборки next. Данные и журнал сети остаются в одноразовой папке.
import { validSample, watchFixture } from './qa-web-frames.mjs';
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { strict as assert } from 'node:assert';
const root = path.resolve(import.meta.dirname, '..'), web = path.resolve(root, '../anipulse-web');
const req = createRequire(path.join(web, 'package.json'));
// Каждый длинный сценарий запускаем в отдельном процессе. Время покоя одинаково.
const mode = process.argv[2] ?? '--smoke';
assert(['--smoke', '--cards', '--episodes', '--history', '--view-check', '--view-6h'].includes(mode) && process.argv.length <= 3);
const viewMs = mode === '--view-6h' ? 6 * 60 * 60 * 1000 : mode === '--view-check' ? 30000 : 0;
const history = mode === '--history' || viewMs > 0;
const cards = mode === '--cards' ? 500 : mode === '--smoke' ? 4 : 0;
const changes = mode === '--episodes' ? 100 : mode === '--smoke' ? 4 : 0;
assert(fs.existsSync(path.join(web, '.next', 'BUILD_ID')), 'Сначала нужна локальная сборка Next.js');
const reportDir = path.join(root, 'qa-report');
fs.mkdirSync(reportDir, { recursive: true });
const temp = fs.mkdtempSync(path.join(reportDir, 'q3-browser-'));
let cancelled = false;
if (viewMs) {
    // В Windows остановить можно также созданием пустого файла stop в каталоге прогона.
    console.log(JSON.stringify({ stopFile: path.basename(temp) + '/stop' }));
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK']) {
        process.on(signal, () => { cancelled = true; });
    }
}
const log = path.join(temp, 'net.log'), probe = path.join(temp, 'meter.cjs');
const source = path.join(root, 'scripts'), guard = path.join(source, 'q1-local.cjs');
const base = 'http://127.0.0.1:3005', backend = 'http://127.0.0.1:8099';
Object.assign(process.env, { TEMP: temp, TMP: temp, TMPDIR: temp, QA_OFFLINE: '1', Q1_NETWORK_LOG: log, NEXT_TELEMETRY_DISABLED: '1',
    NODE_OPTIONS: '--require="' + guard.replaceAll('\\', '/') + '"', QA_FRONT_PORT: '', QA_SANDBOX_PORT: '8099', QA_WEB_UPSTREAM: '', GATEWAY_INTERNAL_URL: backend + '/alapi/' });
req(guard);
fs.writeFileSync(probe, `process.on('message',m=>{if(m==='snapshot'){global.gc();global.gc();process.send({metric:process.memoryUsage(),handles:process.getActiveResourcesInfo().length})}})`);
let opened = 0, switched = 0, sandbox, next, browser, invalid = 0, unexpected = 0, errors = 0, loads = 0, frames = 0, phase = 'sandbox';
const port = '3006', opt = { cwd: web, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] };
const deadline = (p, ms = 8000) => Promise.race([p, sleep(ms, 0, { ref: false }).then(() => { throw Error('timeout'); })]);
const stop = async (c, grace = false) => {
    if (!c || c.exitCode !== null || c.signalCode)
        return;
    const closed = once(c, 'exit');
    if (grace && c.connected)
        c.disconnect();
    else
        c.kill();
    try {
        await deadline(closed);
    }
    catch {
        c.kill();
        await deadline(closed);
    }
};
const mib = n => Math.round(100 * n / (1024 * 1024)) / 100;
try {
    const { chromium } = req('@playwright/test');
    sandbox = fork(path.join(source, 'qa-sandbox-gateway.mjs'), ['--offline', '--port', '8099', '--front-port', '3005', '--web-upstream', 'http://127.0.0.1:' + port, '--public-url', base], opt);
    sandbox.stderr.resume();
    await deadline(new Promise((ok, fail) => {
        let pending = '';
        sandbox.stdout.on('data', chunk => {
            pending = (pending + chunk).slice(-4096);
            if (pending.includes('"ready":true')) ok();
        });
        sandbox.once('exit', () => fail(Error('sandbox')));
    }), 30000);
    const health = await fetch(base + '/__qa/health').then(r => r.json());
    assert(health.ok && health.offline && health.sandboxPort === 8099);
    phase = 'next';
    next = fork(path.join(web, 'node_modules/next/dist/bin/next'), ['start', '-p', port, '-H', '127.0.0.1'], { ...opt, execArgv: ['--expose-gc', '--require', probe], env: { ...process.env, NODE_ENV: 'production' } });
    next.stderr.resume();
    next.stdout.resume();
    for (let i = 0; i < 60; i++) {
        if (next.exitCode !== null)
            throw Error('next');
        if (await fetch('http://127.0.0.1:' + port + '/privacy').then(async (r) => { await r.text(); return r.ok; }).catch(() => false))
            break;
        if (i === 59) throw Error('Сайт не запустился');
        await sleep(300);
    }
    phase = 'browser';
    browser = await chromium.launch({ headless: true, channel: history ? 'chrome' : undefined, ignoreDefaultArgs: history ? ['--disable-back-forward-cache'] : [], args: ['--disable-background-networking', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--mute-audio'] });
    const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 860 }, locale: 'ru-RU' });
    await ctx.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin === base || ['blob:', 'data:', 'about:'].includes(url.protocol)) {
            return route.continue();
        }
        invalid++;
        return route.abort();
    });
    await ctx.routeWebSocket(/.*/, s => { invalid++; return s.close(); });
    const page = await ctx.newPage();
    page.setDefaultTimeout(11000);
    page.on('pageerror', () => errors++);
    page.on('response', r => { if (r.status() >= 500)
        unexpected++; });
    page.on('load', () => loads++);
    await page.addInitScript(() => {
        let serial = 0;
        document.addEventListener('loadstart', e => {
            const v = e.target;
            if (!(v instanceof HTMLVideoElement))
                return;
            v.muted = true;
            const episode = location.pathname, load = String(++serial);
            v.dataset.load = load;
            delete v.dataset.shown;
            v.requestVideoFrameCallback((_, frame) => {
                if (v.isConnected && frame.width === 320 && frame.height === 180 &&
                    v.dataset.load === load && location.pathname === episode)
                    v.dataset.shown = episode;
            });
        }, true);
    });
    const cdp = await ctx.newCDPSession(page);
    const sample = async (n) => {
        await sleep(2000);
        await cdp.send('HeapProfiler.collectGarbage');
        await sleep(125);
        await cdp.send('HeapProfiler.collectGarbage');
        const { usedSize } = await cdp.send('Runtime.getHeapUsage');
        const dom = await cdp.send('Memory.getDOMCounters');
        const { metric, handles } = await deadline(new Promise(resolve => {
            function receive(message) {
                if (!message?.metric) return;
                next.off('message', receive);
                resolve(message);
            }
            next.on('message', receive);
            next.send('snapshot');
        }));
        const point = { n, opened, switched, frames, loads, js: mib(usedSize), ...dom, nextHeap: mib(metric.heapUsed), nextRss: mib(metric.rss), handles };
        console.log(JSON.stringify(point));
    };
    const pathIs = pathname => page.waitForURL(u => u.pathname === pathname, { waitUntil: 'commit' });
    const active = () => {
        if (cancelled || (viewMs && fs.existsSync(path.join(temp, 'stop')))) throw Error('cancelled');
        assert.equal(invalid + unexpected + errors, 0);
        assert.equal(next.exitCode, null);
        assert.equal(sandbox.exitCode, null);
    };
    if (cards) {
        phase = 'catalog';
        const catalog = '/catalog';
        assert.equal((await page.goto(base + catalog, { waitUntil: 'domcontentloaded' })).status(), 200);
        const titles = [[56524, 'Пожиратель'], [52991, 'Фрирен'], [32281, 'Твоё имя'], [5114, 'Стальной алхимик']];
        const link = id => page.locator('a[href="/anime/' + id + '"]').first();
        await link(titles[0][0]).waitFor();
        const origin = await page.evaluate(() => performance.timeOrigin);
        await sample('catalog');
        for (let i = 0; i < cards; i++) {
            active();
            const [id, title] = titles[i % titles.length];
            phase = 'card-' + (i + 1);
            await link(id).click();
            await pathIs('/anime/' + id);
            await page.locator('h1').filter({ hasText: title }).first().waitFor();
            await page.locator('button.title-watch').first().waitFor();
            opened++;
            phase = 'back-' + opened;
            await page.goBack({ waitUntil: 'commit' });
            await pathIs(catalog);
            await link(id).waitFor();
            assert.equal(await page.evaluate(() => performance.timeOrigin), origin);
            if (opened === 10 || opened % 100 === 0 || opened === cards)
                await sample('back');
        }
    }
    if (changes) {
        phase = 'player';
        const route = ep => '/watch/56524/' + ep;
        const video = page.locator('video').first();
        const frame = async (ep) => {
            await pathIs(route(ep));
            await video.waitFor({ state: 'attached' });
            await page.waitForFunction(path => {
                const v = document.querySelector('video');
                return v?.dataset.shown === path && v.readyState >= 2 && v.currentTime > 0;
            }, route(ep));
            await video.evaluate(v => v.pause());
            frames++;
        };
        assert.equal((await page.goto(base + route(1) + '?dub=' + encodeURIComponent('Студия 2'), { waitUntil: 'domcontentloaded' })).status(), 200);
        await frame(1);
        await sample('initial');
        const start = await page.evaluate(() => performance.timeOrigin);
        let ep = 1, step = 1;
        while (switched < changes) {
            active();
            if (ep === 28)
                step = -1;
            if (ep === 1)
                step = 1;
            phase = 'switch-' + (switched + 1);
            const label = step === 1 ? 'Следующая серия' : 'Предыдущая серия';
            await page.locator('button[aria-label="' + label + '"]').first().click();
            ep += step;
            await frame(ep);
            assert.equal(await page.evaluate(() => performance.timeOrigin), start);
            assert.equal(await page.locator('video').count(), 1);
            switched++;
            if (switched === 10 || switched % 20 === 0 || switched === changes)
                await sample('episode');
        }
    }
    if (history) {
        phase = 'history-entry';
        const v = page.locator('video').first();
        const route = '/watch/56524/1';
        assert.equal((await page.goto(base + route + '?dub=' + encodeURIComponent('Студия 2'), { waitUntil: 'domcontentloaded' })).status(), 200);
        await page.waitForFunction(path => document.querySelector('video')?.dataset.shown === path, route);
        if (viewMs) {
            // Зацикливаем только ролик стенда. Реальное переключение серий проверяется отдельно.
            phase = 'view';
            await v.evaluate(watchFixture);
            const start = performance.now();
            let nextSample = 0, lastFrames = 0;
            while (true) {
                await sleep(5000);
                active();
                const ms = performance.now() - start;
                const m = await v.evaluate(video => {
                    if (video.paused || video.error || !video.loop) throw Error('stopped');
                    return video.qaView;
                });
                assert(validSample(m, ms, lastFrames));
                lastFrames = m.frames;
                if (ms >= nextSample || ms >= viewMs) {
                    console.log(JSON.stringify({ elapsed: Math.round(ms / 1000), ...m }));
                    await sample('view');
                    nextSample += 15 * 60 * 1000;
                }
                if (ms >= viewMs) {
                    assert(m.loops >= 2 && m.seconds >= 0.95 * ms / 1000);
                    break;
                }
            }
            // После 80% сайт запоминает факт просмотра даже при повторной перемотке.
            await page.waitForFunction(() => {
                const v = document.querySelector('video');
                if (!v || v.currentTime < 0.83 * v.duration || v.currentTime > 0.94 * v.duration) return false;
                v.pause();
                return true;
            }, null, { timeout: 17000 });
            await page.waitForFunction(() => JSON.parse(localStorage.getItem('anipulse_progress_v2') || '{}')['56524:1']?.watched);
            await v.evaluate(async video => {
                video.loop = false;
                video.currentTime = 5.5;
                await video.play();
            });
        }
        await v.evaluate(video => {
            // События настоящего перехода. Повторная загрузка не засчитывается как восстановление из кеша.
            document.addEventListener('visibilitychange', event => {
                if (event.isTrusted && document.hidden)
                    sessionStorage.setItem('q3-at', String(video.currentTime));
            }, true);
            window.addEventListener('pageshow', e => {
                if (e.isTrusted && e.persisted)
                    sessionStorage.setItem('q3-bfcache', 'yes');
            });
            // Плеер не возобновляет первые и последние 5 секунд. Длина фикстуры 12 секунд.
            video.currentTime = 5.5;
        });
        await page.waitForFunction(() => document.querySelector('video').currentTime > 5.6);
        frames++;
        phase = 'history-departure';
        const cover = base + '/__qa_pause';
        await page.route(cover, r => r.fulfill({ contentType: 'text/html', body: '<p>QA</p>' }), { times: 1 });
        await page.goto(cover);
        const progress = await page.evaluate(() => ({
            position: Number(sessionStorage.getItem('q3-at')),
            watched: JSON.parse(localStorage.getItem('anipulse_progress_v2') || '{}')['56524:1']?.watched === true,
            saved: JSON.parse(localStorage.getItem('anipulse_progress_v2') || '{}')['56524:1']?.positionSec
        }));
        assert.equal(progress.watched, viewMs > 0);
        assert(progress.position > 5 && progress.position < 7 && Math.abs(progress.saved - progress.position) < 0.2);
        phase = 'history-return';
        await page.goBack({ waitUntil: 'commit' });
        await pathIs(route);
        await page.waitForFunction(() => document.querySelector('video')?.videoWidth === 320);
        const restored = await page.evaluate(() => sessionStorage.getItem('q3-bfcache') === 'yes');
        const position = await v.evaluate(video => { video.pause(); return video.currentTime; });
        console.log(JSON.stringify({ ...progress, restored, after: position }));
        await page.waitForFunction(saved => Math.abs(document.querySelector('video')?.currentTime - saved) <= 1, viewMs ? 0 : progress.saved, { timeout: 1600 });
        await deadline(v.evaluate(async (video) => {
            const initial = video.currentTime;
            await video.play();
            await new Promise(resolve => {
                function check(_, frame) {
                    if (frame.mediaTime > initial + 0.1)
                        resolve();
                    else
                        video.requestVideoFrameCallback(check);
                }
                video.requestVideoFrameCallback(check);
            });
            video.pause();
        }));
        frames++;
    }
    phase = 'idle';
    await sleep(10000);
    await sample('idle12');
    active();
    await ctx.close();
}
catch (e) {
    process.exitCode = 1;
    console.log(JSON.stringify({ failure: phase, type: e.name, opened, switched }));
}
finally {
    for (const close of [() => browser?.close(), () => stop(next), () => stop(sandbox, true)]) {
        try {
            await close();
        }
        catch {
            process.exitCode = 1;
        }
    }
    const blocked = (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '').split(/\r?\n/).filter(x => x.startsWith('blocked-')).length;
    console.log(JSON.stringify({ invalid, unexpected, errors, loads, opened, switched, frames, blocked }));
    if (cancelled || (!history && loads !== (mode === '--smoke' ? 2 : 1)) || !fs.existsSync(log) || invalid || unexpected || errors || blocked || opened !== cards || switched !== changes || frames !== (changes ? changes + 1 : history ? 2 : 0))
        process.exitCode = 1;
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
}
