FROM node:22-alpine
ENV NODE_ENV=production PORT=8080 STATIC_ROOT=/app
WORKDIR /app
COPY dashboard/web-server.js ./web-server.js
COPY dashboard/index.html ./index.html
COPY dashboard/app.js ./app.js
COPY dashboard/broker-client.js ./broker-client.js
COPY dashboard/remote-input.js ./remote-input.js
COPY dashboard/remote-session.js ./remote-session.js
COPY dashboard/remote-guacamole.js ./remote-guacamole.js
COPY dashboard/manifest.webmanifest ./manifest.webmanifest
COPY dashboard/apex-icon.svg ./apex-icon.svg
COPY dashboard/service-worker.js ./service-worker.js
EXPOSE 8080
USER 1000:1000
CMD ["node", "web-server.js"]
