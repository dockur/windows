FROM node:22-alpine
ENV NODE_ENV=production PORT=8787 HOST=0.0.0.0
WORKDIR /app
COPY dashboard/api/server.js ./server.js
EXPOSE 8787
USER node
CMD ["node", "server.js"]
