FROM node:22-alpine
ENV NODE_ENV=production PORT=8788 HOST=0.0.0.0
WORKDIR /app
COPY dashboard/broker/package.json ./package.json
RUN npm install --omit=dev --no-audit --no-fund
COPY dashboard/broker/server.js ./server.js
COPY dashboard/broker/billing.js ./billing.js
COPY dashboard/broker/workspaces-provider.js ./workspaces-provider.js
COPY dashboard/broker/aws-workspaces-worker.js ./aws-workspaces-worker.js
USER 1000:1000
EXPOSE 8788
CMD ["node", "server.js"]
