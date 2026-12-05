FROM node:22-alpine
WORKDIR /app
COPY package.json server.js ./
COPY public ./public
RUN mkdir -p /data && chown node:node /data
USER node
# Loopback only: the Tailscale container shares this network namespace and is the only way in.
ENV HOST=127.0.0.1 PORT=3000 DATA_DIR=/data NODE_ENV=production
VOLUME /data
CMD ["node", "server.js"]
