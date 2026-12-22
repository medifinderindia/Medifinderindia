FROM node:22-bookworm-slim

ENV NODE_ENV=production
ENV PORT=8080
ENV WA_SESSION_DATA_PATH=/data/openwa

WORKDIR /app
COPY package.json ./

RUN mkdir -p /data/openwa && chown -R node:node /data
USER node

EXPOSE 8080
CMD ["sh", "-c", "npx --yes @open-wa/wa-automate@latest --port ${PORT} --api-key \"${OPENWA_API_KEY}\""]
