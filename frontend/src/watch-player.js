/** 看剧页专用的播放器，按需读取公开 HLS 片源的音视频分片。
 * 片源由 WatchCatalog 接口和 kanju.js 传入。切换片目、关闭播放器和发生播放错误时都要核对媒体资源的释放。
 */
import Hls from 'hls.js';
const startupTimeoutMs = 10_000;
window.playWatchStream = (video, manifest, mp4, onError) => {
    let stream;
    let startupTimer;
    let usingMp4 = false;
    function stopStartupCheck() {
        window.clearTimeout(startupTimer);
        startupTimer = undefined;
    }
    function playFallback() {
        if (usingMp4)
            return;
        usingMp4 = true;
        stopStartupCheck();
        video.removeEventListener('error', playFallback);
        stream?.destroy();
        stream = undefined;
        video.src = mp4;
        void video.play().catch(() => { });
    }
    function checkStartup() {
        if (usingMp4 || startupTimer !== undefined || video.currentTime > 0)
            return;
        startupTimer = window.setTimeout(() => {
            startupTimer = undefined;
            // 有可用画面且处于暂停时，保留用户手动播放的机会。
            if (video.currentTime === 0 && (!video.paused || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA)) {
                playFallback();
            }
        }, startupTimeoutMs);
    }
    function playbackAdvanced() {
        if (video.currentTime > 0)
            stopStartupCheck();
    }
    function videoError() {
        if (usingMp4 && video.getAttribute('src') === mp4)
            onError();
    }
    video.addEventListener('play', checkStartup);
    video.addEventListener('timeupdate', playbackAdvanced);
    video.addEventListener('error', videoError);
    // HLS 用清单描述许多小视频片段。优先用 hls.js 加载，其次尝试浏览器原生支持，最后才直接播放 MP4。
    if (Hls.isSupported()) {
        checkStartup();
        stream = new Hls({ capLevelToPlayerSize: true, startLevel: 0, maxBufferLength: 18 });
        stream.on(Hls.Events.ERROR, (_type, data) => { if (data.fatal)
            playFallback(); });
        stream.on(Hls.Events.MANIFEST_PARSED, () => { void video.play().catch(() => { }); });
        stream.attachMedia(video);
        stream.loadSource(manifest);
    }
    else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        checkStartup();
        video.src = manifest;
        video.addEventListener('error', playFallback, { once: true });
        void video.play().catch(() => { });
    }
    else {
        playFallback();
    }
    // 返回的是函数而非播放结果。kanju.js 在切换视频时调用它，防止前一个视频在后台继续占用资源。
    return () => {
        stopStartupCheck();
        video.removeEventListener('play', checkStartup);
        video.removeEventListener('timeupdate', playbackAdvanced);
        video.removeEventListener('error', videoError);
        video.removeEventListener('error', playFallback);
        stream?.destroy();
        video.pause();
        video.removeAttribute('src');
        video.load();
    };
};
