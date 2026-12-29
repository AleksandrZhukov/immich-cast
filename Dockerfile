FROM oven/bun:1.5.0-alpine AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY tsconfig*.json ./
COPY src ./src
RUN bun run build
RUN bun compile src/api/server.ts --outfile /out/immich-cast --asset dist

FROM alpine:3.22
RUN apk add --no-cache ffmpeg libgcc libstdc++ tzdata
WORKDIR /app
COPY --from=build /out/immich-cast /usr/local/bin/immich-cast
CMD ["immich-cast"]
