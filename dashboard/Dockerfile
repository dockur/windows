FROM node:22-alpine
ENV NODE_ENV=production PORT=8080 STATIC_ROOT=/app API_HOST=dashboard-api API_PORT=8787
WORKDIR /app
COPY dashboard/web-server.js ./web-server.js
COPY dashboard/index.html ./index.html
COPY dashboard/connection.js ./connection.js
EXPOSE 8080
USER node
CMD ["node", "web-server.js"]
