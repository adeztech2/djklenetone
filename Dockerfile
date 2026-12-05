FROM node:22-bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates ffmpeg python3 python3-pip \
 && pip3 install --break-system-packages --no-cache-dir "yt-dlp[default]" \
 && rm -rf /var/lib/apt/lists/*
COPY package*.json ./
RUN npm install --omit=dev
COPY . .
CMD ["npm", "start"]
