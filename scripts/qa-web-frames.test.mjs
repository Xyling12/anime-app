import { test } from 'node:test';
import assert from 'node:assert/strict';
import { watchFixture, validSample } from './qa-web-frames.mjs';

async function feed(times) {
    let next;
    const video = { duration: 12, play: async () => {}, requestVideoFrameCallback(cb) { next = cb; } };
    await watchFixture(video);
    const start = performance.now();
    times.forEach((mediaTime, i) => next(start + i * 1000, { mediaTime }));
    return video.qaView;
}

test('Отображены два полных круга и ещё шесть секунд', async () => {
    const m = await feed(Array.from({ length: 31 }, (_, i) => i % 12));
    assert.equal(m.loops, 2);
    assert.equal(m.seconds, 30);
    assert.ok(validSample(m, 30000, 25));
    assert.ok(!validSample(m, 30000, 31));
    assert.ok(!validSample(m, 15000, 0));
    assert.ok(!validSample(m, 45000, 0));
    assert.ok(!validSample({ ...m, gap: 5100 }, 30000, 0));
});

test('Повтор первой секунды не заменяет просмотр до конца', async () => {
    const m = await feed([0, 1, 0, 1, 0]);
    assert.equal(m.loops, 0);
    assert.equal(m.invalid, true);
    assert.ok(!validSample(m, 4000, 0));
});
