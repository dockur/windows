FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY dashboard/provisioner/package.json ./package.json
RUN npm install --omit=dev --no-audit --no-fund
COPY dashboard/provisioner/worker.js ./worker.js
USER 1000:1000
CMD ["node", "worker.js"]
