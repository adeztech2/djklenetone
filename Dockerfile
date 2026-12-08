FROM node:22-bookworm-slim

ENV NODE_ENV=production
WORKDIR /app

# git is needed because Baileys is installed from GitHub; ffmpeg + yt-dlp for media commands
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates ffmpeg python3 python3-pip \
 && pip3 install --no-cache-dir --break-system-packages "yt-dlp[default]" \
 && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
RUN npm install --omit=dev

COPY . .

EXPOSE 10000
CMD ["npm", "start"]
