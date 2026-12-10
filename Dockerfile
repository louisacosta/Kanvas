FROM node:22-alpine
WORKDIR /app
COPY package.json server.js ./
COPY public ./public
RUN mkdir -p /data && chown node:node /data
USER node
# Docker can only publish a port the app opens beyond loopback. Who gets in is up to `ports:` or `docker run -p`.
ENV HOST=0.0.0.0 PORT=3000 DATA_DIR=/data NODE_ENV=production
EXPOSE 3000
VOLUME /data
CMD ["node", "server.js"]
