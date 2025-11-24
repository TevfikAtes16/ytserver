FROM node:18-bullseye

# Install ffmpeg, python3 and pip
RUN apt-get update && apt-get install -y ffmpeg python3 python3-pip ca-certificates && rm -rf /var/lib/apt/lists/*

# Install yt-dlp
RUN python3 -m pip install -U yt-dlp

WORKDIR /app
COPY package*.json ./
RUN npm install --production
COPY . .

EXPOSE 3000
CMD ["node", "server.js"]
