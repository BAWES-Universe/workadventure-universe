# The device gateway as its own service. Build from this folder: docker build -t device-gateway .
FROM node:22-bookworm-slim

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

COPY src ./src

USER node
ENV DEVICE_GATEWAY_HOST=0.0.0.0
EXPOSE 8840
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.DEVICE_GATEWAY_PORT || 8840) + '/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "--import", "tsx", "src/main.ts"]
