# The shop in a container: docker compose up (see docker-compose.yml).
FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY integration ./integration
COPY app ./app
ENV PORT=8080
EXPOSE 8080
USER node
CMD ["node", "app/server.ts"]
