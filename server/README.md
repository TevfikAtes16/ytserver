# yt-downloader-server

Minimal Express server using `yt-dlp` to download YouTube videos and return them as attachments.

Endpoints
- `POST /youtube` - body: `{ url: string, type: 'video'|'audio', quality: '320p'|'480p'|'720p'|'1080p' }`
  - Returns the downloaded file as attachment (streams to client). Server removes the temporary file after sending.

Run locally (without Docker)
1. Install dependencies and system packages:
```bash
sudo apt update && sudo apt install -y python3 python3-pip ffmpeg nodejs npm
python3 -m pip install -U yt-dlp
```
2. Install node deps and start:
```bash
cd server
npm install
node server.js
```

Run with Docker (recommended for Fly.io / portable deploy):
```bash
# build
docker build -t yt-downloader-server:latest ./server
# run locally
docker run -p 3000:3000 yt-downloader-server:latest
```

Deploy to Fly.io (quick steps)
1. Install Fly CLI: https://fly.io/docs/hands-on/install-flyctl/
2. Login and launch:
```bash
fly auth login
cd server
fly launch
# follow prompts (choose app name, region). fly will detect Dockerfile.
fly deploy
```
3. After deploy, use the app's URL as `BACKEND_URL` in the mobile client.

Security / Production notes
- Add rate-limiting and authentication to prevent abuse.
- Consider a job queue for concurrent downloads.
- Clean up /tmp files older than X minutes if using temporary storage.
- Serving large files will use bandwidth on the host — consider limits or CDN if needed.

Legal notice
Downloading YouTube content may violate YouTube's Terms of Service and/or copyright law. Ensure you have rights to download the content and inform your users accordingly.
