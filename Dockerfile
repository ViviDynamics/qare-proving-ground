# The app has no dependencies to install: node's standard library is all it
# uses, so the image is the node runtime and the source.
FROM node:24.23-alpine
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
