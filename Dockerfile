FROM oven/bun:1-slim
WORKDIR /app
COPY package.json bun.lock* ./
RUN bun install --frozen-lockfile --production
VOLUME /data
COPY index.ts upload.html ./
CMD ["bun", "index.ts"]