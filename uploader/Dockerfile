# final production image
FROM node:24.24-bookworm-slim
EXPOSE 8080
WORKDIR /usr/src
RUN apt-get update && apt-get install -y git
COPY package.json package-lock.json ./
COPY uploader/package.json uploader/package.json
ENV NODE_ENV=production
RUN npm ci --omit=dev --workspace workadventureuploader
COPY uploader uploader
# The one file of libs the uploader imports
COPY libs/shared-utils/src/SentryRequest.ts libs/shared-utils/src/SentryRequest.ts
COPY libs/shared-utils/src/Sentry/withoutCredentials.ts libs/shared-utils/src/Sentry/withoutCredentials.ts

WORKDIR /usr/src/uploader
USER node
CMD ["npm", "run", "start"]
