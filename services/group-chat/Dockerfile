FROM node:22-alpine
WORKDIR /app
COPY package.json server.js ./
COPY public ./public
ENV PORT=3000
EXPOSE 3000
RUN mkdir -p /app/data && chown node:node /app/data
USER node
CMD ["node", "server.js"]
