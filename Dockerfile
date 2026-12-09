FROM node:20-slim
RUN apt-get update && apt-get install -y --no-install-recommends g++ && rm -rf /var/lib/apt/lists/*
# Precompiled header for <bits/stdc++.h>: student code almost always
# includes it, and parsing it costs ~3s per compile on the free tier.
# With this one-time build, each compile drops to ~0.5s.
RUN H=$(find /usr/include -name stdc++.h -path "*bits*" | head -1) && \
    [ -n "$H" ] && g++ -O2 -std=c++17 -x c++-header "$H" -o "$H.gch" || true
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --omit=dev
COPY . .
ENV NODE_ENV=production
EXPOSE 3000
CMD ["node", "server.js"]
