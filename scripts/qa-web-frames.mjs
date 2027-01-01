// Выполняется внутри страницы через Playwright, без зависимостей от Node.
export async function watchFixture(video) {
    video.loop = true;
    video.currentTime = 0;
    await video.play();
    const m = video.qaView = { frames: 0, loops: 0, seconds: 0, gap: 0, invalid: false };
    let then = performance.now(), last = null;
    function tick(now, frame) {
        const t = frame.mediaTime;
        if (last !== null) {
            if (t < last) {
                // Скачок назад в середине ролика не должен засчитываться за полный круг.
                if (!Number.isFinite(video.duration) || last < video.duration - 1 || t > 1) {
                    m.invalid = true;
                    return;
                }
                m.loops++;
                m.seconds += video.duration - last + t;
            } else {
                m.seconds += t - last;
            }
        }
        last = t;
        m.frames++;
        m.gap = Math.max(m.gap, now - then);
        then = now;
        video.requestVideoFrameCallback(tick);
    }
    video.requestVideoFrameCallback(tick);
}

export function validSample(m, ms, lastFrames) {
    return !m.invalid && m.frames > lastFrames && m.gap <= 5000 &&
        Number.isFinite(m.seconds) && Math.abs(m.seconds - ms / 1000) <= 1 + 0.05 * ms / 1000;
}
