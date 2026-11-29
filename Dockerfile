FROM node:24-alpine
WORKDIR /app
COPY server.mjs miners.mjs umbrel-proxy.mjs ./
COPY public/ ./public/
RUN mkdir /run/mining-monitor && chown node:node /run/mining-monitor
USER node
EXPOSE 3248
CMD ["node", "server.mjs"]
