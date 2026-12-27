# This is the official docker.io/library/node multi-platform manifest.
# Use Google's mirror so shared runners need no Docker Hub or ECR quota.
FROM mirror.gcr.io/library/node:24.23-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54
WORKDIR /app
ENV NODE_ENV=production
COPY package.json ./
COPY bin ./bin
COPY src ./src
# The tests ship in the image so QA suites can run them inside the booted
# service (docker compose exec web node --test ...).
COPY test ./test
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 3000
CMD ["node", "src/server.js"]
