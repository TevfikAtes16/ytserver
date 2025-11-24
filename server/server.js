const express = require('express');
const bodyParser = require('body-parser');
const cors = require('cors');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');

const app = express();
app.use(cors());
app.use(bodyParser.json({ limit: '10mb' }));

// Simple request logger to aid debugging (prints method and path)
app.use((req, res, next) => {
  console.log(`${new Date().toISOString()} ${req.method} ${req.path}`);
  next();
});

const TMP_DIR = '/tmp';

// Check for ffmpeg presence (used by yt-dlp to merge/remux into mp4)
let hasFFmpeg = false;
try {
  const ff = spawn('ffmpeg', ['-version']);
  ff.on('error', () => {});
  ff.on('close', (c) => {
    if (c === 0) {
      hasFFmpeg = true;
      console.log('ffmpeg detected on PATH');
    } else {
      console.warn('ffmpeg not detected (exit ' + c + '). Some format merges may fail.');
    }
  });
} catch (e) {
  console.warn('ffmpeg check failed', e.message || e);
}

app.get('/health', (req, res) => res.send({ ok: true }));

// POST /youtube/info
// body: { url: string, type: 'audio'|'video', quality: '320p'|'480p'|'720p'|'1080p' }
// Returns: { title, filename, contentLength }
// central handler for metadata requests (used by multiple routes)
const handleYoutubeInfo = async (req, res) => {
  try {
    const { url, type = 'video', quality = '720p' } = req.body || {};
    if (!url) return res.status(400).json({ error: 'Missing url' });

    // Build format selection similar to /youtube
    if (type === 'audio') {
      // For audio, ask yt-dlp for bestaudio json
      const args = ['-j', '--no-playlist', '-f', 'bestaudio', url];
      const child = spawn('yt-dlp', args);
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => (out += d.toString()));
      child.stderr.on('data', (d) => (err += d.toString()));
      child.on('close', (code) => {
        if (code !== 0) return res.status(500).json({ error: 'yt-dlp failed', details: err });
        try {
          const info = JSON.parse(out);
          const title = info.title || null;
          // thumbnail
          let thumbnail = null;
          if (info.thumbnail) thumbnail = info.thumbnail;
          else if (info.thumbnails && info.thumbnails.length) thumbnail = info.thumbnails[0].url || null;
          // prefer format filesize if available
          let contentLength = null;
          if (info.filesize) contentLength = info.filesize;
          else if (info.filesize_approx) contentLength = info.filesize_approx;
          else if (info.formats && info.formats.length) {
            // find bestaudio format entry
            const af = info.formats.slice().reverse().find((f) => /audio/.test(f.acodec || '') || f.format_id);
            if (af) contentLength = af.filesize || af.filesize_approx || null;
          }
          const safeTitle = title ? title.replace(/[\\/:*?"<>|]/g, '_') : `download_${Date.now()}`;
          const filename = `${safeTitle}.mp3`;
          return res.json({ title, filename, contentLength, thumbnail });
        } catch (e) {
          return res.status(500).json({ error: 'parse_failed', details: e.message });
        }
      });
      return;
    }

    // video: pick formats limited by height
    let height = 720;
    if (quality === '1080p') height = 1080;
    if (quality === '480p') height = 480;
    if (quality === '320p') height = 360;
    // request full json so we can inspect formats
    const args = ['-j', '--no-playlist', url];
    const child = spawn('yt-dlp', args);
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d.toString()));
    child.stderr.on('data', (d) => (err += d.toString()));
    child.on('close', (code) => {
      if (code !== 0) return res.status(500).json({ error: 'yt-dlp failed', details: err });
      try {
        const info = JSON.parse(out);
        const title = info.title || null;
        // thumbnail
        let thumbnail = null;
        if (info.thumbnail) thumbnail = info.thumbnail;
        else if (info.thumbnails && info.thumbnails.length) thumbnail = info.thumbnails[0].url || null;
        // choose bestvideo with height <= requested then bestaudio
        const formats = info.formats || [];
        // find best video format matching ext mp4 or any with height <= limit
        const videoCandidates = formats.filter((f) => f.height && f.height <= height && (f.ext === 'mp4' || true));
        // sort by height desc then bitrate
        videoCandidates.sort((a, b) => (b.height || 0) - (a.height || 0));
        const bestVideo = videoCandidates[0] || null;
        // find best audio
        const audioCandidates = formats.filter((f) => (f.acodec && f.acodec !== 'none') || /audio/.test(f.format_note || ''));
        // pick one with largest tbr/filesize
        audioCandidates.sort((a, b) => (b.tbr || 0) - (a.tbr || 0));
        const bestAudio = audioCandidates[0] || null;

        let contentLength = null;
        if (bestVideo && bestAudio) {
          const v = bestVideo.filesize || bestVideo.filesize_approx || 0;
          const a = bestAudio.filesize || bestAudio.filesize_approx || 0;
          if (v || a) contentLength = (v || 0) + (a || 0);
        } else if (bestVideo) {
          contentLength = bestVideo.filesize || bestVideo.filesize_approx || null;
        } else if (bestAudio) {
          contentLength = bestAudio.filesize || bestAudio.filesize_approx || null;
        }

        const safeTitle = title ? title.replace(/[\\/:*?"<>|]/g, '_') : `download_${Date.now()}`;
        const filename = `${safeTitle}.${bestVideo && bestVideo.ext ? bestVideo.ext : 'mp4'}`;
        return res.json({ title, filename, contentLength, thumbnail });
      } catch (e) {
        return res.status(500).json({ error: 'parse_failed', details: e.message });
      }
    });
    return;
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: e.message });
  }
};

// Register the handler on multiple paths so client fallbacks work
app.post('/youtube/info', handleYoutubeInfo);
app.post('/youtube-info', handleYoutubeInfo);
app.post('/info', handleYoutubeInfo);
app.post('/api/youtube/info', handleYoutubeInfo);

// POST /youtube
// body: { url: string, type: 'audio'|'video', quality: '320p'|'480p'|'720p'|'1080p' }
app.post('/youtube', async (req, res) => {
  try {
    const { url, type = 'video', quality = '720p' } = req.body || {};
    if (!url) return res.status(400).json({ error: 'Missing url' });

    const id = uuidv4();
    const outTemplate = path.join(TMP_DIR, `${id}.%(ext)s`);

    // Build yt-dlp args
    let args = [];
    if (type === 'audio') {
      args = [
        '--no-playlist',
        '-x',
        '--audio-format', 'mp3',
        '--audio-quality', '0',
        '-o', outTemplate,
        url
      ];
    } else {
      // video
      // Map quality to max height
      let height = 720;
      if (quality === '1080p') height = 1080;
      if (quality === '480p') height = 480;
      if (quality === '320p') height = 360;

      // Strictly prefer mp4: try mp4 video first, fallback to any video then remux to mp4
      const formatExpr = `bestvideo[height<=${height}][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=${height}]+bestaudio/best[height<=${height}]`;
      args = ['--no-playlist', '-f', formatExpr, '--merge-output-format', 'mp4', '--remux-video', 'mp4', '-o', outTemplate, url];
    }

    console.log('Attempting yt-dlp with args', args.join(' '));

    // For audio we can attempt streaming to stdout. For video, prefer file-based download
    // so yt-dlp (with ffmpeg) can merge/remux into mp4 reliably.
    if (type === 'audio') {
      const ext = 'mp3';
      const streamArgs = [...args, '-o', '-'];
      const ytdlpStream = spawn('yt-dlp', streamArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
      let stderr = '';
      ytdlpStream.stderr.on('data', (data) => { stderr += data.toString(); });
      ytdlpStream.on('error', (err) => { console.error('yt-dlp spawn error (stream audio)', err); });
      req.on('close', () => { try { if (!ytdlpStream.killed) ytdlpStream.kill('SIGKILL'); } catch (e) {} });
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="download.${ext}"`);
      let streamedAny = false;
      ytdlpStream.stdout.on('data', (chunk) => {
        streamedAny = true;
        const ok = res.write(chunk);
        if (!ok) { ytdlpStream.stdout.pause(); res.once('drain', () => ytdlpStream.stdout.resume()); }
      });
      ytdlpStream.on('close', (code) => {
        if (code === 0 && streamedAny) { try { res.end(); } catch (e) {} ; return; }
        console.error('Audio streaming failed (code=', code, ') stderr:', stderr);
        // fall through to file-based fallback
      });
    }

    // For video (or if streaming failed), run yt-dlp to file with merge-output-format mp4
    // Build fallbackArgs (ensuring merge to mp4)
    const outTemplateFallback = path.join(TMP_DIR, `${id}.%(ext)s`);
    let fallbackArgs = [];
    if (type === 'audio') {
      fallbackArgs = ['--no-playlist', '-x', '--audio-format', 'mp3', '--audio-quality', '0', '-o', outTemplateFallback, url];
    } else {
      let h = 720;
      if (quality === '1080p') h = 1080;
      if (quality === '480p') h = 480;
      if (quality === '320p') h = 360;
      const formatExpr2 = `bestvideo[height<=${h}][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=${h}]+bestaudio/best[height<=${h}]`;
      fallbackArgs = ['--no-playlist', '-f', formatExpr2, '--merge-output-format', 'mp4', '--remux-video', 'mp4', '-o', outTemplateFallback, url];
    }

    console.log('Running yt-dlp (to file) with args:', fallbackArgs.join(' '));
    const ytdlpFile = spawn('yt-dlp', fallbackArgs);
    let fileStderr = '';
    ytdlpFile.stderr.on('data', (d) => (fileStderr += d.toString()));
    ytdlpFile.on('close', (c) => {
      if (c !== 0) {
        console.error('yt-dlp file download failed', c, fileStderr);
        if (!res.headersSent) return res.status(500).json({ error: 'yt-dlp failed', details: fileStderr });
        try { res.end(); } catch (e) {}
        return;
      }

      const files = fs.readdirSync(TMP_DIR).filter((f) => f.startsWith(id + '.'));
      if (!files || files.length === 0) {
        console.error('No output file for id (fallback)', id);
        if (!res.headersSent) return res.status(500).json({ error: 'No output file' });
        try { res.end(); } catch (e) {}
        return;
      }

      const file = path.join(TMP_DIR, files[0]);
      console.log('Serving file', file);
      res.download(file, files[0], (err) => {
        if (err) console.error('Error sending file', err);
        try { if (fs.existsSync(file)) fs.unlinkSync(file); } catch (e) { console.error('Cleanup error', e); }
      });
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`yt-downloader-server listening on ${PORT}`));
