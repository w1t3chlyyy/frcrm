FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
ENV PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium
RUN apt-get update && apt-get install -y --no-install-recommends \
    chromium \
    fonts-liberation \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY social-worker/package.json ./social-worker/package.json
RUN cd social-worker && npm install --omit=dev
COPY lib/supabase.js lib/social-secrets.js lib/social-queue.js lib/browser-session.js \
     lib/threads-api.js lib/youtube-oauth.js lib/youtube-upload.js lib/instagram-api.js \
     lib/threads-content.js lib/threads-policy.js lib/gemini.js ./lib/
COPY social-worker ./social-worker/
# Chromium is heavy; free Railway 512MB may OOM. Prefer a paid instance for browser jobs.
USER node
CMD ["node", "social-worker/server.js"]
