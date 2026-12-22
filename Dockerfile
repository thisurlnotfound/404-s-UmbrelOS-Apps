FROM node:24-alpine
WORKDIR /app
COPY server.mjs miners.mjs kryptex.mjs wallet.mjs news.mjs umbrel-proxy.mjs ./
COPY public/ ./public/
RUN mkdir -p /run/mining-monitor /var/lib/mining-monitor \
    && chown node:node /run/mining-monitor /var/lib/mining-monitor
USER node
EXPOSE 3248
CMD ["node", "server.mjs"]
